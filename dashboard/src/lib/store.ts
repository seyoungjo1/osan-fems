// 데이터 저장소: Firebase에서 필요한 만큼만 읽고, 지난 날의 요약을 Firebase(_daily)에 남긴다.
//
// 읽기 경로 (README 4장 구조 + 대시보드가 만드는 _daily)
//   fems/{S}?shallow=true                        계량기 목록 (키만)
//   fems/{S}/{id}/latest                         현재 상태 (5분마다 갱신)
//   fems/{S}/{id}/log/{date}?orderBy=$key&startAt 오늘 기록 중 새로 생긴 분만
//   fems/{S}/{id}/log?shallow=true               기록이 있는 날짜 목록
//   fems/{S}/_daily/{id}?orderBy=$key&startAt&endAt  지난 날 요약 (한 번 계산하면 재사용)
import { Db } from "./firebase";
import type { DayLog, DaySummary, Latest, Meter, MeterInfo, MeterStatus } from "./types";
import { MinuteSeries, SUMMARY_VERSION, detectMode, summarize, toSeries } from "./energy";
import { addDays, diffDays, kstDate, kstHM, monthLast, todayKst } from "./kst";
import { meterColor } from "./palette";
import { type ClockHist, type ClockVal, detectOffset, deviceDates, nextEntry, offsetAt, realDates, remap, tzAt } from "./clock";

export const DAILY = "_daily";
export const MONTHLY = "_monthly";

/** 통신 상태 판정: Shelly는 5분마다 보내므로 12분 안이면 정상, 1시간 안이면 지연 */
export function statusOf(l: Latest | null): MeterStatus {
  if (!l) return "nodata";
  const t = l.up ?? (l.ts ? (l.ts + 60) * 1000 : 0);
  if (!t) return "nodata";
  const age = Date.now() - t;
  if (age < 12 * 60_000) return "online";
  if (age < 60 * 60_000) return "delayed";
  return "offline";
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const q = items.slice();
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => {
    while (q.length) await fn(q.shift()!);
  }));
}

export class FemsStore {
  db: Db;
  meters: Meter[] = [];
  /** 지난 날 원본 (메모리 캐시, 세션 동안만) */
  private rawCache = new Map<string, DayLog>();
  private recentRaw = new Map<string, { at: number; log: DayLog }>();
  /** 오늘 원본: 새 분만 이어 받음 */
  private today = new Map<string, { date: string; log: DayLog }>();
  private summaryCache = new Map<string, Record<string, DaySummary>>(); // id -> date -> 요약
  private summaryRangeLoaded = new Map<string, Set<string>>(); // id -> 불러온 달 "YYYY-MM"
  private logDates = new Map<string, { at: number; dates: string[] }>();
  private computing = new Map<string, Promise<void>>();
  private monthMem = new Map<string, number>(); // "id|YYYY-MM" -> 확정된 지난달 kWh
  /** 계량기별 시계 보정 이력 (fems/{S}/_meta/clock) */
  clock = new Map<string, ClockHist>();
  /** 기기 시계 기준 마지막 기록 시각 (latest.ts 원본) */
  private rawTs = new Map<string, number>();
  private rawLatest = new Map<string, Latest>();
  /** 시계 차이가 처음 보인 때·마지막으로 보인 때 (fems/{S}/_meta/clockobs) */
  private clockObs = new Map<string, { off: number; since: number; last: number }>();
  /** 요약을 Firebase에 쓰지 못하면(권한 등) 메모리에만 둠 */
  writeFailed = false;
  lastError: string | null = null;

  constructor(db: Db) {
    this.db = db;
  }

  // ---------- 계량기 ----------
  /** 전체 계량기 (숨김 포함, 설비 매핑 화면용). meters 는 숨김을 뺀 표시 목록 */
  all: Meter[] = [];

  async loadMeters(): Promise<Meter[]> {
    const ids = (await this.db.keys("")).filter((k) => !k.startsWith("_"));
    const [rawLatest, infos, clk, obs] = await Promise.all([
      Promise.all(ids.map((id) => this.db.get<Latest>(id + "/latest").catch(() => null))),
      this.db.get<Record<string, MeterInfo>>(META).catch(() => null),
      this.db.get<Record<string, Record<string, ClockVal>>>(CLOCK).catch(() => null),
      this.db.get<Record<string, { off: number; since: number; last: number }>>(CLOCK_OBS).catch(() => null),
    ]);
    this.clockObs = new Map(Object.entries(obs ?? {}));
    this.clock.clear();
    for (const [id, m] of Object.entries(clk ?? {})) {
      this.clock.set(id, Object.entries(m).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [Number(k), v] as [number, ClockVal]).sort((a, b) => a[0] - b[0]));
    }
    const latest = await Promise.all(ids.map((id, i) => this.applyClock(id, rawLatest[i])));
    const list: Meter[] = ids.map((id, i) => {
      const info = infos?.[id] ?? undefined;
      return { id, info, name: displayName(id, info, latest[i]), colorIndex: 0, color: "", latest: latest[i], status: statusOf(latest[i]), off: offsetAt(this.clock.get(id), rawLatest[i]?.ts ?? 0), clockObs: this.clockObs.get(id) };
    });
    list.sort((a, b) => (a.info?.order ?? 1e9) - (b.info?.order ?? 1e9) || a.name.localeCompare(b.name, "ko"));
    this.all = list;
    this.meters = list.filter((m) => !m.info?.hidden);
    this.meters.forEach((m, i) => { m.colorIndex = i; m.color = meterColor(i); });
    return this.meters;
  }

  /** 설비 매핑 저장 (빈 항목은 지움) */
  async saveInfo(id: string, info: MeterInfo): Promise<void> {
    const clean: MeterInfo = {};
    for (const [k, v] of Object.entries(info) as [keyof MeterInfo, unknown][]) {
      if (v === undefined || v === null || v === "" || v === false || (typeof v === "number" && Number.isNaN(v))) continue;
      (clean as Record<string, unknown>)[k] = typeof v === "string" ? v.trim() : v;
    }
    if (Object.keys(clean).length) await this.db.put(`${META}/${id}`, clean);
    else await this.db.del(`${META}/${id}`);
  }

  async refreshLatest(): Promise<boolean> {
    let changed = false;
    await Promise.all(this.meters.map(async (m) => {
      const raw = await this.db.get<Latest>(m.id + "/latest").catch(() => undefined);
      if (raw === undefined) return;
      const l = await this.applyClock(m.id, raw);
      if (l?.ts !== m.latest?.ts) changed = true;
      m.latest = l;
      m.off = offsetAt(this.clock.get(m.id), raw?.ts ?? 0);
      m.clockObs = this.clockObs.get(m.id);
      m.status = statusOf(l);
      m.name = displayName(m.id, m.info, l);
    }));
    return changed;
  }


  meter(id: string) {
    return this.meters.find((m) => m.id === id);
  }

  // ---------- 시계 보정 ----------
  /** latest 원본을 받아: 시계 차이를 감지해 기록하고, 보정한 latest 를 돌려줌 */
  /**
   * latest 원본을 받아 보정한 latest 를 돌려줌.
   * 시계 차이(정시 단위)가 보이면 _meta/clockobs 에 "언제부터 보였는지"를 남기고,
   * 같은 차이가 2시간 넘게 이어지면 그때 자동 보정(_meta/clock 기록). 바로 고치려면 correctClock().
   */
  private async applyClock(id: string, raw: Latest | null): Promise<Latest | null> {
    if (!raw?.ts) return raw;
    this.rawLatest.set(id, raw);
    this.rawTs.set(id, raw.ts);
    // 시간대를 직접 골랐어도 계속 감지: 기기 시계·시간대가 나중에 바뀌면(예: 영국 → 한국) 2시간 뒤 자동 보정, 그 전엔 화면에 경고
    const det = detectOffset(raw);
    const cur = offsetAt(this.clock.get(id), raw.ts);
    const obs = this.clockObs.get(id);
    if (det !== null && det === cur && obs) {
      // 차이가 사라짐(시계가 맞거나 이미 보정됨) -> 관찰 기록 지움
      this.clockObs.delete(id);
      await this.db.del(`${CLOCK_OBS}/${id}`).catch(() => {});
    } else if (det !== null && det !== cur) {
      if (!obs || obs.off !== det) {
        const o = { off: det, since: raw.up!, last: raw.up! };
        this.clockObs.set(id, o);
        await this.db.put(`${CLOCK_OBS}/${id}`, o).catch(() => {});
      } else if (raw.up! > obs.last) {
        obs.last = raw.up!;
        if (obs.last - obs.since >= CLOCK_AUTO_MS) {
          await this.addClock(id, raw.ts, det);
        } else {
          await this.db.patch(`${CLOCK_OBS}/${id}`, { last: obs.last }).catch(() => {});
        }
      }
    }
    const off = offsetAt(this.clock.get(id), raw.ts);
    return off ? { ...raw, ts: raw.ts + off } : raw;
  }

  /** 시계 차이 관찰 상태 (화면 표시용) */
  clockState(id: string): { off: number; tz?: string; pending?: { off: number; since: number; last: number } } {
    const ts = this.rawTs.get(id) ?? Math.floor(Date.now() / 1000);
    return { off: offsetAt(this.clock.get(id), ts), tz: tzAt(this.clock.get(id), ts), pending: this.clockObs.get(id) };
  }

  /**
   * 기기 시간대 직접 지정 (설비 매핑). 보정 이력이 없거나 처음부터 하나뿐이면 모든 기록에 적용,
   * 이미 바뀐 이력이 있으면 지금(마지막 기록) 이후 기록부터 적용.
   */
  async setTimezone(id: string, tz: string): Promise<void> {
    const hist = this.clock.get(id) ?? [];
    const raw = this.rawTs.get(id) ?? Math.floor(Date.now() / 1000);
    let next: ClockHist;
    if (hist.length <= 1 && (!hist.length || hist[0][0] === 0)) next = [[0, tz]];
    else next = [...hist.filter(([from]) => from <= raw), [raw + 1, tz]];
    await this.db.put(`${CLOCK}/${id}`, Object.fromEntries(next.map(([k, v]) => [String(k), v])));
    this.clock.set(id, next);
    this.clockObs.delete(id);
    await this.db.del(`${CLOCK_OBS}/${id}`).catch(() => {});
    await this.invalidate(id);
  }

  /** "한국시간으로 보정" 버튼: 최근 수신 기준으로 바로 보정. 바꿀 것이 없거나 판단 못 하면 오류 */
  async correctClock(id: string): Promise<number> {
    const raw = this.rawLatest.get(id);
    if (!raw?.ts || !raw.up) throw new Error("이 계량기의 최근 수신 기록이 없습니다");
    const det = detectOffset(raw, raw.up);
    if (det === null) throw new Error("지금은 수신 시각과 기록 시각의 차이가 정시 단위가 아닙니다 (밀린 기록을 보내는 중일 수 있음). 몇 분 뒤 다시 눌러 보세요");
    if (det === offsetAt(this.clock.get(id), raw.ts)) throw new Error("이미 한국 시간과 맞습니다");
    await this.addClock(id, raw.ts, det);
    return det;
  }

  /** 보정 해제: 이 계량기의 보정 이력을 모두 지움 */
  async resetClock(id: string): Promise<void> {
    await this.db.del(`${CLOCK}/${id}`);
    await this.db.del(`${CLOCK_OBS}/${id}`).catch(() => {});
    this.clock.delete(id);
    this.clockObs.delete(id);
    await this.invalidate(id);
  }

  private async addClock(id: string, rawTs: number, off: number) {
    const add = nextEntry(this.clock.get(id), rawTs, off);
    if (!add) return;
    await this.db.put(`${CLOCK}/${id}/${add[0]}`, add[1]);
    this.clock.set(id, [...(this.clock.get(id) ?? []), add].sort((a, b) => a[0] - b[0]));
    this.clockObs.delete(id);
    await this.db.del(`${CLOCK_OBS}/${id}`).catch(() => {});
    await this.invalidate(id);
  }

  /** 시계 보정이 바뀐 계량기: 캐시·일별 요약을 지우고 원본에서 다시 계산하게 함 */
  private async invalidate(id: string) {
    for (const k of [...this.rawCache.keys()]) if (k.startsWith(id + "|")) this.rawCache.delete(k);
    for (const k of [...this.recentRaw.keys()]) if (k.startsWith(id + "|")) this.recentRaw.delete(k);
    this.today.delete(id);
    this.summaryCache.delete(id);
    this.summaryRangeLoaded.delete(id);
    this.logDates.delete(id);
    for (const k of [...this.monthMem.keys()]) if (k.startsWith(id + "|")) this.monthMem.delete(k);
    await this.db.del(`${DAILY}/${id}`).catch((e) => { this.writeFailed = true; this.lastError = String(e); });
    await this.db.del(`${MONTHLY}/${id}`).catch(() => {});
  }

  // ---------- 원본 1분 기록 ----------
  /** 실제(한국) 날짜 date 의 1분 기록. 계량기 시계 보정이 있으면 기기 기준 날짜들을 읽어 옮김 */
  async dayLog(id: string, date: string): Promise<DayLog> {
    const hist = this.clock.get(id);
    if (!hist?.length) return this.rawDayLog(id, date);
    const raws = await Promise.all(deviceDates(date, hist).map((d) => this.rawDayLog(id, d)));
    return remap(date, raws, hist);
  }

  /** 기기 기준 날짜의 원본. 계량기의 "오늘"(기기 시계 기준)은 새로 생긴 분만 이어서 받음 */
  private async rawDayLog(id: string, date: string): Promise<DayLog> {
    const today = kstDate(Math.floor(Date.now() / 1000) - offsetAt(this.clock.get(id), this.rawTs.get(id) ?? 0));
    if (date === today) {
      let t = this.today.get(id);
      if (!t || t.date !== today) { t = { date: today, log: {} }; this.today.set(id, t); }
      const keys = Object.keys(t.log).sort();
      const last = keys[keys.length - 1];
      // 마지막 분 다음부터 받음 (마지막 분도 다시 받아 덮어씀: 크기 작고 안전)
      // latest 기준으로 새 기록이 없으면 요청 생략 (다운로드 절약)
      const lt = this.rawTs.get(id);
      if (last && lt && (kstDate(lt) < today || kstHM(lt) <= last)) return t.log;
      const got = await this.db.range<DayLog[string]>(`${id}/log/${date}`, last);
      if (got) Object.assign(t.log, got);
      return t.log;
    }
    const key = id + "|" + date;
    const c = this.rawCache.get(key);
    if (c) return c;
    const recent = this.recentRaw.get(key);
    if (recent && Date.now() - recent.at < 30 * 60_000) return recent.log;
    const got = (await this.db.get<DayLog>(`${id}/log/${date}`)) ?? {};
    // 지난 날은 바뀌지 않으므로 캐시. 어제는 늦게 도착할 수 있어 30분만 캐시
    if (diffDays(date, todayKst()) >= 2) this.rawCache.set(key, got);
    else this.recentRaw.set(key, { at: Date.now(), log: got });
    return got;
  }

  /**
   * 지금 전력 = 마지막 1분 기록의 평균 전력 (kW). latest.p 는 보내는 순간의 순간값이라 들쭉날쭉해서 쓰지 않음.
   * 오늘 원본을 아직 안 받았으면 null (그때는 latest.p 로 대신)
   */
  lastMinuteKw(id: string): number | null {
    const recs = Object.values(this.today.get(id)?.log ?? {}).filter((r) => r && typeof r.ts === "number").sort((a, b) => a.ts - b.ts);
    const last = recs[recs.length - 1];
    if (!last || typeof last.e !== "number") return null;
    let wh = last.e;
    if (detectMode(recs) === "cumulative") {
      const prev = recs[recs.length - 2];
      if (!prev || last.ts - prev.ts !== 60) return null;
      wh = last.e - prev.e;
    }
    return wh >= 0 ? (wh * 60) / 1000 : null;
  }

  async series(id: string, date: string): Promise<MinuteSeries> {
    return toSeries(date, await this.dayLog(id, date));
  }

  /** 기록이 있는 날짜 목록 (10분 캐시) */
  async datesOf(id: string): Promise<string[]> {
    const c = this.logDates.get(id);
    if (c && Date.now() - c.at < 10 * 60_000) return c.dates;
    const dates = realDates(await this.db.keys(`${id}/log`), this.clock.get(id), todayKst());
    this.logDates.set(id, { at: Date.now(), dates });
    return dates;
  }

  // ---------- 하루 요약 ----------
  /**
   * from~to 의 요약. 지난 날 중 요약이 없거나 미확정이면 원본으로 계산해 _daily 에 저장.
   * 오늘은 저장하지 않고 원본으로 즉석 계산.
   */
  async summaries(id: string, from: string, to: string): Promise<Record<string, DaySummary>> {
    const today = todayKst();
    const cache = this.summaryCache.get(id) ?? {};
    this.summaryCache.set(id, cache);
    const loaded = this.summaryRangeLoaded.get(id) ?? new Set<string>();
    this.summaryRangeLoaded.set(id, loaded);

    // 1) 저장된 요약 읽기 (한 번 읽은 달은 다시 읽지 않음)
    const months = new Set<string>();
    for (let d = from; d <= to; d = addDays(d, 1)) months.add(d.slice(0, 7));
    const need = [...months].filter((m) => !loaded.has(m));
    if (need.length) {
      const start = need[0] + "-01", end = need[need.length - 1] + "-31";
      const got = await this.db.range<DaySummary>(`${DAILY}/${id}`, start, end).catch(() => null);
      if (got) Object.assign(cache, got);
      need.forEach((m) => loaded.add(m));
    }

    // 2) 빠진 지난 날 계산
    const yesterday = addDays(today, -1);
    const last = to < yesterday ? to : yesterday;
    if (from <= last) {
      const dates = await this.datesOf(id).catch(() => [] as string[]);
      const todo = dates.filter((d) => {
        if (d < from || d > last) return false;
        const s = cache[d];
        if (!s || s.v !== SUMMARY_VERSION) return true;
        // 미확정 요약은 1시간마다 다시 계산 (Shelly가 밀린 기록을 나중에 채울 수 있음)
        return !s.fin && Date.now() - (s.at || 0) > 60 * 60_000;
      });
      await pool(todo, 3, (d) => this.computeDay(id, d, cache));
    }

    // 3) 오늘
    if (from <= today && today <= to) {
      const s = await this.series(id, today);
      if (s.n) cache[today] = summarize(s, false);
    }

    const out: Record<string, DaySummary> = {};
    for (const [d, s] of Object.entries(cache)) if (d >= from && d <= to) out[d] = s;
    return out;
  }

  private computeDay(id: string, date: string, cache: Record<string, DaySummary>): Promise<void> {
    const key = id + "|" + date;
    const running = this.computing.get(key);
    if (running) return running;
    const p = (async () => {
      const log = await this.dayLog(id, date);
      const s = toSeries(date, log);
      if (!s.n) return;
      // 하루가 다 찼거나 3일이 지나면 확정 (그 뒤에는 기록이 더 오지 않음)
      const fin = s.n >= 1440 || diffDays(date, todayKst()) > 3;
      const sum = summarize(s, fin);
      cache[date] = sum;
      if (!this.writeFailed) {
        try {
          await this.db.put(`${DAILY}/${id}/${date}`, sum);
        } catch (e) {
          this.writeFailed = true;
          this.lastError = "요약 저장 실패: " + (e as Error).message;
        }
      }
    })().finally(() => this.computing.delete(key));
    this.computing.set(key, p);
    return p;
  }

  /** 요약 강제 재계산 (데이터 관리 화면) */
  async recompute(id: string, date: string) {
    const cache = this.summaryCache.get(id) ?? {};
    this.summaryCache.set(id, cache);
    this.rawCache.delete(id + "|" + date);
    this.monthMem.delete(id + "|" + date.slice(0, 7));
    await this.computeDay(id, date, cache);
    return cache[date];
  }

  /** 모든 계량기 요약 */
  /**
   * 한 달 사용량(kWh). 지난달 이전은 fems/{S}/_monthly/{id}/{YYYY-MM} 에 저장해 두고 다시 계산하지 않음
   * (일별 요약이 모두 확정된 달만 저장). 기록이 시작되기 전 달은 0.
   */
  async monthKwh(id: string, ym: string): Promise<number> {
    const today = todayKst();
    const cur = today.slice(0, 7);
    const dates = await this.datesOf(id);
    if (!dates.length || ym < dates[0].slice(0, 7) || ym > cur) return 0;
    if (ym < cur) {
      // 확정된 지난달은 이번 세션 동안 기억 (모듈 칸 여러 개가 같은 값을 다시 받지 않게)
      const key = id + "|" + ym;
      const mem = this.monthMem.get(key);
      if (mem !== undefined) return mem;
      const c = await this.db.get<{ kwh: number; fin: boolean }>(`${MONTHLY}/${id}/${ym}`).catch(() => null);
      if (c?.fin) { this.monthMem.set(key, c.kwh); return c.kwh; }
    }
    const sums = Object.values(await this.summaries(id, ym + "-01", ym === cur ? today : monthLast(ym)));
    const kwh = Math.round(sums.reduce((a, s) => a + s.kwh, 0) * 1000) / 1000;
    if (ym < cur && sums.length && sums.every((s) => s.fin)) await this.db.put(`${MONTHLY}/${id}/${ym}`, { kwh, fin: true, n: sums.length }).catch(() => {});
    return kwh;
  }

  async allSummaries(from: string, to: string, ids = this.meters.map((m) => m.id)) {
    const out: Record<string, Record<string, DaySummary>> = {};
    await Promise.all(ids.map(async (id) => { out[id] = await this.summaries(id, from, to); }));
    return out;
  }

  // ---------- 원본 백업·정리 (데이터 관리) ----------
  async backupMonth(id: string, ym: string): Promise<Record<string, DayLog>> {
    return (await this.db.range<DayLog>(`${id}/log`, ym + "-01", ym + "-31")) ?? {};
  }

  async deleteLogDay(id: string, date: string) {
    await this.db.del(`${id}/log/${date}`);
    this.rawCache.delete(id + "|" + date);
    this.logDates.delete(id);
  }
}


export const META = "_meta/meters";
export const CLOCK = "_meta/clock";
export const CLOCK_OBS = "_meta/clockobs";
/** 같은 시계 차이가 이만큼 이어지면 자동 보정 */
export const CLOCK_AUTO_MS = 2 * 3600_000;
export function displayName(id: string, info: MeterInfo | undefined, l: Latest | null): string {
  return info?.name?.trim() || (l?.name || "").trim() || id;
}
