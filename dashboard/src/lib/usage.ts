// 사용량 그래프 공용 데이터: 단위(1분·5분·15분·시간·일·월)와 범위(X축)에 맞춰 계량기별·합계 구간값을 만듦
// 합계는 그 구간에 기록이 있는 계량기만 더함. 기록이 없던 계량기(miss)와 일부 분이 빠진 계량기(part)를 같이 돌려줌
// -> 화면에서 "n대 미수신"으로 표시해, 수신이 끊긴 것을 사용량이 줄어든 것으로 착각하지 않게 함
import type { FemsStore } from "./store";
import type { DaySummary } from "./types";
import { coverage } from "./energy";
import { addDays, addMonths, dateRange, dateStartTs, kstDate, monthOf, nowSec, todayKst } from "./kst";

export type Unit = "1m" | "5m" | "15m" | "1h" | "1d" | "1M";
export const UNITS: { value: Unit; label: string }[] = [
  { value: "1m", label: "1분" }, { value: "5m", label: "5분" }, { value: "15m", label: "15분" },
  { value: "1h", label: "시간별" }, { value: "1d", label: "일별" }, { value: "1M", label: "월별" },
];

/** X축 범위 선택지. days = 기준일까지 며칠, months = 기준월까지 몇 달, mins = 기준 시각까지 최근 몇 분 */
export interface RangeOpt { key: string; label: string; days?: number; months?: number; mins?: number }
export const RANGES: Record<Unit, RangeOpt[]> = {
  "1m": [{ key: "1h", label: "1시간", mins: 60 }, { key: "3h", label: "3시간", mins: 180 }, { key: "1d", label: "하루", days: 1 }, { key: "2d", label: "이틀", days: 2 }],
  "5m": [{ key: "6h", label: "6시간", mins: 360 }, { key: "1d", label: "하루", days: 1 }, { key: "2d", label: "이틀", days: 2 }],
  "15m": [{ key: "1d", label: "하루", days: 1 }, { key: "3d", label: "3일", days: 3 }, { key: "7d", label: "7일", days: 7 }],
  "1h": [{ key: "1d", label: "하루", days: 1 }, { key: "7d", label: "7일", days: 7 }, { key: "31d", label: "31일", days: 31 }],
  "1d": [{ key: "7d", label: "7일", days: 7 }, { key: "31d", label: "31일", days: 31 }, { key: "92d", label: "3개월", days: 92 }, { key: "366d", label: "1년", days: 366 }],
  "1M": [{ key: "12", label: "12개월", months: 12 }, { key: "24", label: "24개월", months: 24 }],
};
export const DEFAULT_RANGE: Record<Unit, string> = { "1m": "1d", "5m": "1d", "15m": "1d", "1h": "1d", "1d": "31d", "1M": "12" };
export const STEP_SEC: Record<Unit, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "1d": 86400, "1M": 0 };

export interface UsageData {
  unit: Unit;
  t: number[]; // 구간 시작 (유닉스 초). 월별은 그 달 1일 0시 KST
  labels: string[];
  total: (number | null)[]; // kWh (그 구간에 기록이 있는 계량기 합). 아직 오지 않은 구간·모두 없음 = null
  miss: number[]; // 그 구간에 기록이 하나도 없던 계량기 수
  part: number[]; // 기록은 있으나 일부 분이 빠진 계량기 수 (끝난 구간만)
  missNames: string[][];
  partNames: string[][];
  byMeter: Record<string, (number | null)[]>; // 계량기별 kWh
  ids: string[];
  startTs: number; endTs: number; // 보는 범위 [start, end)
  future: boolean[]; // 아직 오지 않은 구간
  // 그래프용 환산값: 일부 분만 기록된 구간은 구간 길이로 환산 (15분에 5분 기록 → ×3, 10분 → ×1.5). 5분·15분·시간별만.
  est: (number | null)[];
  estByMeter: Record<string, (number | null)[]>;
  scaled: { id: string; n: number }[][]; // 구간별로 환산한 계량기와 기록된 분 수
}

/** 구간 길이(분) 대비 기록된 분 수로 환산하는 단위 */
export const SCALE_UNITS: Unit[] = ["5m", "15m", "1h"];

const pad = (n: number) => String(n).padStart(2, "0");
export function bucketLabel(unit: Unit, ts: number, withDate = true): string {
  const d = new Date((ts + 9 * 3600) * 1000);
  const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (unit === "1M") return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}`;
  if (unit === "1d") return md;
  return withDate ? `${md} ${hm}` : hm;
}

/** 보는 범위 [startTs, endTs). end = 기준일(YYYY-MM-DD). 기준일이 오늘이면 "최근 n분"은 지금 기준 */
export function rangeOf(unit: Unit, end: string, r: RangeOpt): { startTs: number; endTs: number } {
  const today = todayKst();
  if (unit === "1M") {
    const ym = monthOf(end);
    return { startTs: dateStartTs(addMonths(ym, -(r.months! - 1)) + "-01"), endTs: dateStartTs(addMonths(ym, 1) + "-01") };
  }
  const dayEnd = dateStartTs(addDays(end, 1));
  if (r.mins) {
    const anchor = end === today ? Math.ceil(nowSec() / 60) * 60 : dayEnd;
    const step = STEP_SEC[unit];
    return { startTs: Math.floor((anchor - r.mins * 60) / step) * step, endTs: Math.ceil(anchor / step) * step };
  }
  return { startTs: dateStartTs(addDays(end, -(r.days! - 1))), endTs: dayEnd };
}

/**
 * ids: 계량기들, nameOf: id -> 이름. 계량기의 첫 기록 이전 구간은 "미수신"으로 세지 않음.
 */
export async function loadUsage(store: FemsStore, ids: string[], nameOf: (id: string) => string, unit: Unit, end: string, r: RangeOpt): Promise<UsageData> {
  const { startTs, endTs } = rangeOf(unit, end, r);
  const now = nowSec();
  const today = todayKst();
  const step = STEP_SEC[unit];
  const firstDate: Record<string, string | undefined> = {};
  await Promise.all(ids.map(async (id) => { firstDate[id] = (await store.datesOf(id).catch(() => [] as string[]))[0]; }));
  // 첫 기록 시각 (첫 날이 범위 안이면 아래에서 분 단위로 좁힘)
  const firstTs: Record<string, number> = {};
  for (const id of ids) firstTs[id] = firstDate[id] ? dateStartTs(firstDate[id]!) : Infinity;

  const t: number[] = [];
  const byMeter: Record<string, (number | null)[]> = Object.fromEntries(ids.map((id) => [id, [] as (number | null)[]]));
  const partOf: Record<string, boolean[]> = Object.fromEntries(ids.map((id) => [id, [] as boolean[]]));
  const minsOf: Record<string, number[]> = Object.fromEntries(ids.map((id) => [id, [] as number[]])); // 구간별 기록된 분 수

  if (unit === "1M") {
    const from = kstDate(startTs).slice(0, 7), to = kstDate(endTs - 1).slice(0, 7);
    for (let ym = from; ym <= to; ym = addMonths(ym, 1)) t.push(dateStartTs(ym + "-01"));
    await Promise.all(ids.map(async (id) => {
      const fd = firstDate[id];
      const vals = await Promise.all(t.map(async (ts) => {
        const ym = kstDate(ts).slice(0, 7);
        if (!fd || ym < fd.slice(0, 7) || ym > today.slice(0, 7)) return null;
        return store.monthKwh(id, ym);
      }));
      byMeter[id] = vals;
      partOf[id] = vals.map(() => false);
    }));
  } else {
    const from = kstDate(startTs), to = kstDate(endTs - 1);
    const dates = dateRange(from, to);
    for (let ts = startTs; ts < endTs; ts += step) t.push(ts);

    if (unit === "1d" || unit === "15m" || unit === "1h") {
      const sums = await store.allSummaries(from, to, ids);
      for (const id of ids) {
        const fd = firstDate[id];
        const s0 = fd && sums[id]?.[fd];
        if (s0) { const c = coverage(s0); const i = c.findIndex((x) => x > 0); if (i >= 0) firstTs[id] = dateStartTs(fd!) + i * 900; }
      }
      if (unit === "1d") {
        for (const id of ids) for (const ts of t) {
          const d = kstDate(ts);
          const s: DaySummary | undefined = sums[id]?.[d];
          byMeter[id].push(s ? s.kwh : null);
          // 하루 기록이 98% 미만이면 "일부 미수신" (오늘은 지난 시간 기준, 첫날은 첫 기록부터)
          const begin = Math.max(ts, firstTs[id]);
          const expect = Math.max(0, (Math.min(ts + 86400, now - 600) - begin) / 60);
          partOf[id].push(!!s && expect > 30 && s.n < expect * 0.98);
        }
      } else {
        const per = unit === "15m" ? 1 : 4;
        for (const id of ids) for (const ts of t) {
          const d = kstDate(ts);
          const s = sums[id]?.[d];
          const i0 = Math.round((ts - dateStartTs(d)) / 900);
          if (!s) { byMeter[id].push(null); partOf[id].push(false); minsOf[id].push(0); continue; }
          const c = coverage(s);
          let v = 0, n = 0;
          for (let k = 0; k < per; k++) if (c[i0 + k] > 0) { v += s.d?.[i0 + k] ?? 0; n += c[i0 + k]; }
          byMeter[id].push(n ? v : null);
          minsOf[id].push(n);
          const done = ts + step <= now - 600; // 끝난 지 10분 지난 구간만 (Shelly는 5분마다 묶어 보냄)
          const expect = (Math.min(ts + step, now) - Math.max(ts, firstTs[id])) / 60;
          partOf[id].push(n > 0 && done && n < expect - 0.5);
        }
      }
    } else {
      // 1분·5분: 원본 1분 기록
      const per = step / 60;
      for (const id of ids) {
        const ser = await Promise.all(dates.map((d) => store.series(id, d)));
        const fd = firstDate[id];
        const fi = fd ? dates.indexOf(fd) : -1;
        if (fi >= 0) { const m = ser[fi].e.findIndex((x) => x !== null); if (m >= 0) firstTs[id] = dateStartTs(fd!) + m * 60; }
        for (const ts of t) {
          const di = dates.indexOf(kstDate(ts));
          const m0 = Math.round((ts - dateStartTs(dates[di])) / 60);
          let v = 0, n = 0;
          for (let k = 0; k < per; k++) { const x = ser[di].e[m0 + k]; if (x !== null && x !== undefined) { v += x / 1000; n++; } }
          byMeter[id].push(n ? v : null);
          minsOf[id].push(n);
          const done = ts + step <= now - 600;
          const expect = (Math.min(ts + step, now) - Math.max(ts, firstTs[id])) / 60;
          partOf[id].push(n > 0 && done && n < expect - 0.5);
        }
      }
    }
  }

  // 합계·미수신. 아직 오지 않은 구간은 비움. 최근 10분은 Shelly 전송 주기(5분) 때문에 아직 안 온 것일 수 있어 미수신으로 세지 않음
  const total: (number | null)[] = [], miss: number[] = [], part: number[] = [];
  const missNames: string[][] = [], partNames: string[][] = [], future: boolean[] = [];
  for (let i = 0; i < t.length; i++) {
    const bEnd = unit === "1M" ? (i + 1 < t.length ? t[i + 1] : endTs) : t[i] + step;
    const fut = t[i] > now;
    const fresh = bEnd > now - 600;
    let v = 0, any = false;
    const mn: string[] = [], pn: string[] = [];
    for (const id of ids) {
      const x = byMeter[id][i];
      if (x !== null && x !== undefined) {
        v += x; any = true;
        if (partOf[id][i]) pn.push(nameOf(id));
        continue;
      }
      if (fut || bEnd <= firstTs[id]) continue; // 기록 시작 전
      if (fresh && unit !== "1d" && unit !== "1M") continue;
      mn.push(nameOf(id));
    }
    future.push(fut);
    total.push(fut || !any ? null : round(v));
    miss.push(mn.length); missNames.push(mn);
    part.push(pn.length); partNames.push(pn);
  }
  // 그래프용 환산값
  const len = step / 60;
  const canScale = SCALE_UNITS.includes(unit);
  const estByMeter: Record<string, (number | null)[]> = {};
  const scaled: { id: string; n: number }[][] = t.map(() => []);
  for (const id of ids) {
    estByMeter[id] = byMeter[id].map((x, i) => {
      if (x === null || x === undefined) return null;
      const n = minsOf[id][i] ?? len;
      if (!canScale || !n || n >= len) return round(x);
      scaled[i].push({ id, n });
      return round((x * len) / n);
    });
  }
  const est = total.map((x, i) => {
    if (x === null) return null;
    let v = 0;
    for (const id of ids) v += estByMeter[id][i] ?? 0;
    return round(v);
  });
  for (const id of ids) byMeter[id] = byMeter[id].map((x) => (x === null || x === undefined ? null : round(x)));
  const withDate = unit !== "1M" && unit !== "1d" && (endTs - startTs > 86400 || kstDate(startTs) !== today);
  return { unit, t, labels: t.map((x) => bucketLabel(unit, x, withDate)), total, miss, part, missNames, partNames, byMeter, ids, startTs, endTs, future, est, estByMeter, scaled };
}

const round = (x: number) => Math.round(x * 10000) / 10000;

/** 표용: 구간이 너무 많으면 여러 개씩 묶음 (최대 maxCols 열) */
export function regroup(u: UsageData, maxCols: number): { labels: string[]; byMeter: Record<string, (number | null)[]>; total: (number | null)[]; miss: number[]; factor: number } {
  const n = u.t.length;
  const nice = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 24, 30, 60, 96, 120, 144, 288];
  const factor = nice.find((f) => Math.ceil(n / f) <= maxCols) ?? Math.ceil(n / maxCols);
  if (factor === 1) return { labels: u.labels, byMeter: u.byMeter, total: u.total, miss: u.miss, factor };
  const groups: number[][] = [];
  for (let i = 0; i < n; i += factor) groups.push(Array.from({ length: Math.min(factor, n - i) }, (_, k) => i + k));
  const agg = (a: (number | null)[]) => groups.map((g) => { let s = 0, any = false; for (const i of g) if (a[i] !== null) { s += a[i]!; any = true; } return any ? round(s) : null; });
  const byMeter = Object.fromEntries(Object.entries(u.byMeter).map(([k, a]) => [k, agg(a)]));
  return { labels: groups.map((g) => u.labels[g[0]]), byMeter, total: agg(u.total), miss: groups.map((g) => Math.max(...g.map((i) => u.miss[i]))), factor };
}
