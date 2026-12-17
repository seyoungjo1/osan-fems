// 계량기 시계(시간대) 자동 보정 — Shelly 스크립트는 그대로 두고 대시보드가 읽을 때 고침
//
// 근거: latest.up 은 Firebase 서버가 찍은 수신 시각(정확), latest.ts 는 계량기 시계 기준 마지막 기록 시각.
// 정상이면 up ≈ ts + 60초 + 수십 초. 계량기 시간대가 틀리면 이 차이가 정시 단위(예: 9시간 = 한국↔UTC)로 벌어짐.
// 계량기마다 따로 판단. 같은 차이가 2시간 넘게 이어지거나(대시보드가 볼 때마다 _meta/clockobs 에 기록),
// 설비 매핑 화면의 "한국시간으로 보정" 버튼을 누르면 보정함.
//
// 보정값은 fems/{S}/_meta/clock/{계량기}/{기기시각부터} = 보정초 로 Firebase에 남김(대시보드가 자동 기록).
// 그래서 나중에 계량기 시계가 맞춰져도 그 전 기록은 옛 보정값, 그 뒤 기록은 새 보정값으로 읽힘.
import type { DayLog, Latest, LogRec } from "./types";
import { dateStartTs, kstDate, kstHM } from "./kst";

const TOL = 10 * 60; // 정시 단위에서 10분 넘게 벗어나면 시계 문제가 아니라 전송 지연으로 봄

/**
 * [기기 시각부터, 보정] 목록 (기기 시각 오름차순).
 * 보정 = 초(숫자, 자동 감지·버튼) 또는 기기 시간대 이름(문자열, 설비 매핑에서 직접 고른 값. 예: "Europe/London").
 * 시간대 이름이면 그 시각의 시간대 차이(서머타임 포함)만큼 옮김: 보정초 = 9시간 - 그 시간대의 UTC 차이.
 */
export type ClockVal = number | string;
export type ClockHist = [number, ClockVal][];

/** 기기 시간대 선택지 (설비 매핑 화면) */
export const DEVICE_TZ: { value: string; label: string }[] = [
  { value: "Asia/Seoul", label: "한국 (UTC+9)" },
  { value: "Europe/London", label: "영국·포르투갈 (겨울 UTC+0, 여름 +1)" },
  { value: "Europe/Berlin", label: "중부유럽 독일·프랑스 등 (겨울 UTC+1, 여름 +2)" },
  { value: "Europe/Athens", label: "동유럽 그리스 등 (겨울 UTC+2, 여름 +3)" },
  { value: "UTC", label: "UTC (서머타임 없음)" },
];

const tzCache = new Map<string, Intl.DateTimeFormat>();
/** 시간대 tz 의 ts 시각 UTC 차이(초). 모르는 이름이면 0 */
export function tzOffsetSec(tz: string, ts: number): number {
  try {
    let f = tzCache.get(tz);
    if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }); tzCache.set(tz, f); }
    const name = f.formatToParts(new Date(ts * 1000)).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
    return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3] ?? 0) * 60) : 0;
  } catch { return 0; }
}

/** 보정값 -> 보정초 (기기 시각 ts 기준) */
export function valAt(v: ClockVal, ts: number): number {
  return typeof v === "number" ? v : 9 * 3600 - tzOffsetSec(v, ts);
}

/** 한 날짜 범위에서 나올 수 있는 보정초들 */
function offsOf(hist: ClockHist | undefined, s: number): number[] {
  const out = new Set<number>([0]);
  for (const [, v] of hist ?? []) { out.add(valAt(v, s)); out.add(valAt(v, s + 86399)); }
  return [...out];
}

/**
 * 계량기별 최근 latest 로 시계 차이 추정 (정시 단위).
 * Shelly는 5분마다 보내므로 방금 들어온 latest 의 (서버 수신 시각 - 마지막 기록 시각)은 1~6분이어야 정상.
 * 그보다 크게 벌어져 정시 단위(1시간, 2시간 …)에 가까우면 그만큼 시계가 틀린 것.
 * 판단 못 하면 null (오래된 수신, 정시 단위가 아닌 차이 = 밀린 기록 전송 중 등)
 */
export function detectOffset(l: Latest | null | undefined, nowMs = Date.now()): number | null {
  if (!l?.ts || !l.up) return null;
  if (nowMs - l.up > 15 * 60_000) return null; // 최근에 받은 것만
  const lag = l.up / 1000 - (l.ts + 60) - 60; // 실제 - 기기 시각 (전송 대기 평균 1분 정도 뺌)
  const h = Math.round(lag / 3600) * 3600;
  if (Math.abs(lag - h) > TOL) return null;
  return h === 0 ? 0 : h; // -0 방지
}

export function offsetAt(hist: ClockHist | undefined, devTs: number): number {
  let v: ClockVal = 0;
  if (hist) for (const [from, o] of hist) { if (devTs >= from) v = o; else break; }
  return valAt(v, devTs);
}

/** 지금 적용 중인 시간대 이름 (직접 고른 경우). 없으면 undefined */
export function tzAt(hist: ClockHist | undefined, devTs: number): string | undefined {
  let v: ClockVal = 0;
  if (hist) for (const [from, o] of hist) { if (devTs >= from) v = o; else break; }
  return typeof v === "string" ? v : undefined;
}

/** 새 보정값이 지금 것과 다르면 추가할 항목. 경계 = 바뀌기 전·후 기기 시각의 중간 */
export function nextEntry(hist: ClockHist | undefined, rawTs: number, newOff: number): [number, number] | null {
  const cur = offsetAt(hist, rawTs);
  if (newOff === cur) return null;
  if (!hist?.length) return [0, newOff]; // 처음 발견: 모든 지난 기록에 적용
  return [Math.floor(rawTs + (newOff - cur) / 2), newOff];
}

/** 실제 날짜 date 를 만들려면 읽어야 하는 기기 기준 날짜들 */
export function deviceDates(date: string, hist: ClockHist | undefined): string[] {
  const s = dateStartTs(date);
  const out = new Set<string>();
  for (const o of offsOf(hist, s)) { out.add(kstDate(s - o)); out.add(kstDate(s + 86399 - o)); }
  return [...out].sort();
}

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);

/**
 * 같은 실제 분에 기록이 둘인 경우(그 분 중간에 기기 시계가 바뀌어 한 분이 두 이름으로 나뉘어 기록됨) 하나로 합침.
 * 전력량(e·ea·eb·ec·q)은 더하고, 최대전력은 큰 값, 평균 전압·전류는 전력량 비율로 가중 평균.
 */
export function mergeRec(a: LogRec, b: LogRec): LogRec {
  const wa = Math.max(0, num(a.e)), wb = Math.max(0, num(b.e));
  const avg = (x: unknown, y: unknown) => (wa + wb > 0 ? (num(x) * wa + num(y) * wb) / (wa + wb) : (num(x) + num(y)) / 2);
  return {
    ...a,
    ts: Math.min(a.ts, b.ts),
    e: num(a.e) + num(b.e), ea: num(a.ea) + num(b.ea), eb: num(a.eb) + num(b.eb), ec: num(a.ec) + num(b.ec), q: num(a.q) + num(b.q),
    pmax: Math.max(num(a.pmax), num(b.pmax)),
    va: avg(a.va, b.va), vb: avg(a.vb, b.vb), vc: avg(a.vc, b.vc),
    ia: avg(a.ia, b.ia), ib: avg(a.ib, b.ib), ic: avg(a.ic, b.ic),
  };
}

/** 기기 기준 날짜별 원본들 -> 실제 시각으로 옮긴 date 하루치 */
export function remap(date: string, raws: DayLog[], hist: ClockHist | undefined): DayLog {
  const s = dateStartTs(date);
  const out: DayLog = {};
  const rawTs = new Map<string, number>(); // 칸마다 원래 기기 시각 (같은 기록이 두 번 오면 합치지 않음)
  for (const raw of raws) {
    for (const r of Object.values(raw)) {
      if (typeof r?.ts !== "number") continue;
      const t = r.ts + offsetAt(hist, r.ts);
      if (t < s || t >= s + 86400) continue;
      const k = kstHM(t);
      const rec = t === r.ts ? r : ({ ...r, ts: t } as LogRec);
      // 예: 15:01 에 시계가 한국→영국으로 바뀌면 "1501"(한국)과 "0601"(영국, +9시간 → 15:01) 두 조각이 같은 분이 됨
      out[k] = out[k] && rawTs.get(k) !== r.ts ? mergeRec(out[k], rec) : rec;
      rawTs.set(k, r.ts);
    }
  }
  return out;
}

/** 실제 날짜 목록 (기기 기준 날짜 + 보정) */
export function realDates(devDates: string[], hist: ClockHist | undefined, today: string): string[] {
  if (!hist?.length) return devDates;
  const out = new Set<string>();
  for (const d of devDates) {
    const s = dateStartTs(d);
    for (const o of offsOf(hist, s)) { out.add(kstDate(s + o)); out.add(kstDate(s + 86399 + o)); }
  }
  return [...out].filter((d) => d <= today).sort();
}
