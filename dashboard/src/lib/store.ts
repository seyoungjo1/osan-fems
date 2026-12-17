// 데이터 저장소: Firebase에서 필요한 만큼만 읽고, 지난 날의 요약을 Firebase(_daily)에 남긴다.
//
// 읽기 경로 (README 4장 구조 + 대시보드가 만드는 _daily)
//   fems/{S}?shallow=true                        계량기 목록 (키만)
//   fems/{S}/{id}/latest                         현재 상태 (5분마다 갱신)
//   fems/{S}/{id}/log/{date}?orderBy=$key&startAt 오늘 기록 중 새로 생긴 분만
//   fems/{S}/{id}/log?shallow=true               기록이 있는 날짜 목록
//   fems/{S}/_daily/{id}?orderBy=$key&startAt&endAt  지난 날 요약 (한 번 계산하면 재사용)
import { Db } from "./firebase";
import type { DayLog, DaySummary, Latest, Meter, MeterStatus } from "./types";
import { type CounterCheck, type CounterSnap, MinuteSeries, SUMMARY_VERSION, compareCounter, summarize, toSeries } from "./energy";
import { addDays, diffDays, kstDate, kstHM, todayKst } from "./kst";
import { meterColor } from "./palette";

export const DAILY = "_daily";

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
  /** 오늘 원본: 새 분만 이어 받음 */
  private today = new Map<string, { date: string; log: DayLog }>();
  private summaryCache = new Map<string, Record<string, DaySummary>>(); // id -> date -> 요약
  private summaryRangeLoaded = new Map<string, Set<string>>(); // id -> 불러온 달 "YYYY-MM"
  private logDates = new Map<string, { at: number; dates: string[] }>();
  private computing = new Map<string, Promise<void>>();
  /** 요약을 Firebase에 쓰지 못하면(권한 등) 메모리에만 둠 */
  writeFailed = false;
  lastError: string | null = null;

  constructor(db: Db) {
    this.db = db;
  }

  // ---------- 계량기 ----------
  async loadMeters(): Promise<Meter[]> {
    const ids = (await this.db.keys("")).filter((k) => !k.startsWith("_"));
    const latest = await Promise.all(ids.map((id) => this.db.get<Latest>(id + "/latest").catch(() => null)));
    this.meters = ids.map((id, i) => ({
      id,
      name: (latest[i]?.name || "").trim() || id,
      colorIndex: i,
      color: meterColor(i),
      latest: latest[i],
      status: statusOf(latest[i]),
    }));
    this.meters.forEach((m) => noteSnap(m.id, m.latest));
    return this.meters;
  }

  async refreshLatest(): Promise<boolean> {
    let changed = false;
    await Promise.all(this.meters.map(async (m) => {
      const l = await this.db.get<Latest>(m.id + "/latest").catch(() => m.latest);
      if (l?.ts !== m.latest?.ts) changed = true;
      m.latest = l;
      m.status = statusOf(l);
      noteSnap(m.id, l);
      if (l?.name) m.name = l.name.trim() || m.id;
    }));
    return changed;
  }

  /** 누적 계량값(e_total) 증가 vs 1분 기록 합 — 이 브라우저가 지금까지 본 latest 값들로 비교 */
  async counterCheck(id: string): Promise<CounterCheck | null> {
    const l = this.meter(id)?.latest;
    if (!l?.ts) return null;
    const date = kstDate(l.ts);
    const log = await this.dayLog(id, date);
    return compareCounter(snapsOf(id), log);
  }

  meter(id: string) {
    return this.meters.find((m) => m.id === id);
  }

  // ---------- 원본 1분 기록 ----------
  /** 하루치 1분 기록. 오늘은 새로 생긴 분만 이어서 받음 */
  async dayLog(id: string, date: string): Promise<DayLog> {
    const today = todayKst();
    if (date === today) {
      let t = this.today.get(id);
      if (!t || t.date !== today) { t = { date: today, log: {} }; this.today.set(id, t); }
      const keys = Object.keys(t.log).sort();
      const last = keys[keys.length - 1];
      // 마지막 분 다음부터 받음 (마지막 분도 다시 받아 덮어씀: 크기 작고 안전)
      // latest 기준으로 새 기록이 없으면 요청 생략 (다운로드 절약)
      const lt = this.meter(id)?.latest?.ts;
      if (last && lt && (kstDate(lt) < today || kstHM(lt) <= last)) return t.log;
      const got = await this.db.range<DayLog[string]>(`${id}/log/${date}`, last);
      if (got) Object.assign(t.log, got);
      return t.log;
    }
    const key = id + "|" + date;
    const c = this.rawCache.get(key);
    if (c) return c;
    const got = (await this.db.get<DayLog>(`${id}/log/${date}`)) ?? {};
    // 지난 날은 바뀌지 않으므로 캐시 (어제는 늦게 도착할 수 있어 캐시하지 않음)
    if (diffDays(date, today) >= 2) this.rawCache.set(key, got);
    return got;
  }

  async series(id: string, date: string): Promise<MinuteSeries> {
    return toSeries(date, await this.dayLog(id, date));
  }

  /** 기록이 있는 날짜 목록 (10분 캐시) */
  async datesOf(id: string): Promise<string[]> {
    const c = this.logDates.get(id);
    if (c && Date.now() - c.at < 10 * 60_000) return c.dates;
    const dates = await this.db.keys(`${id}/log`);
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
    await this.computeDay(id, date, cache);
    return cache[date];
  }

  /** 모든 계량기 요약 */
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


// ---------- e_total 관측값 (브라우저 localStorage) ----------
const SNAP_KEY = (id: string) => "fems.etot." + id;
export function snapsOf(id: string): CounterSnap[] {
  try { return JSON.parse(localStorage.getItem(SNAP_KEY(id)) || "[]") as CounterSnap[]; } catch { return []; }
}
function noteSnap(id: string, l: Latest | null) {
  if (!l?.ts || !l.up || typeof l.e_total !== "number") return;
  const arr = snapsOf(id);
  const last = arr[arr.length - 1];
  if (last && last.up === l.up) return;
  arr.push({ ts: l.ts, up: l.up, e: l.e_total });
  try { localStorage.setItem(SNAP_KEY(id), JSON.stringify(arr.slice(-600))); } catch { /* 저장 공간 부족 등: 무시 */ }
}
