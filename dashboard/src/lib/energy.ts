// 1분 기록(log) -> 분 단위 배열 -> 하루 요약 계산
// 모든 계산은 Firebase에 실제로 있는 값(e, ea~ec, q, va~vc, ia~ic)만 사용한다.
import type { DayLog, DaySummary, EnergyMode, LogRec } from "./types";
import { MINUTES, SLOTS, hmToMinute } from "./kst";

export const SUMMARY_VERSION = 2; // 2: 역률은 q>0일 때만, 계측 일관성(psr·psx) 추가

type Arr = (number | null)[];

/** 하루치 분 단위 배열 (인덱스 = 한국시간 0시부터 분, 값 없으면 null) */
export interface MinuteSeries {
  date: string;
  n: number; // 기록된 분 수
  mode: EnergyMode;
  e: Arr; ea: Arr; eb: Arr; ec: Arr; q: Arr; // Wh, VARh (1분 사용량으로 정규화)
  va: Arr; vb: Arr; vc: Arr; ia: Arr; ib: Arr; ic: Arr;
  lastMinute: number; // 마지막 기록 분 (-1 = 없음)
}

const blank = (): Arr => new Array(MINUTES).fill(null);

/**
 * 물리적으로 불가능한 1분 사용량은 버림 (emoncms wh_accumulator 방식 참고).
 * 400A CT × 3상 × 상전압 최대 260V ≈ 312kW -> 1분 약 5.2kWh. 여유를 두고 6kWh 초과·음수는 결측 처리.
 */
export const MAX_WH_PER_MIN = 6000;

/**
 * README 미검증 2번: 1분 기록의 e가 "그 1분 사용량"인지 "누적값"인지 공식 문서에 없음.
 * 누적값이면 거의 모든 연속 기록에서 e가 증가한다. 1분 사용량이면 부하 변동으로 오르내린다.
 * 연속 기록 30쌍 이상에서 95% 넘게 증가하고 전체가 1% 이상 늘었으면 누적값으로 판단.
 */
export function detectMode(recs: LogRec[]): EnergyMode {
  const s = [...recs].sort((a, b) => a.ts - b.ts);
  let pairs = 0, inc = 0;
  for (let i = 1; i < s.length; i++) {
    if (s[i].ts - s[i - 1].ts !== 60) continue;
    pairs++;
    if (s[i].e > s[i - 1].e) inc++;
  }
  if (pairs < 30) return "interval";
  const first = s[0].e, last = s[s.length - 1].e;
  return inc / pairs > 0.95 && last > first * 1.01 + 1 ? "cumulative" : "interval";
}

export function toSeries(date: string, log: DayLog | null | undefined, forceMode?: EnergyMode): MinuteSeries {
  const S: MinuteSeries = {
    date, n: 0, mode: "interval", lastMinute: -1,
    e: blank(), ea: blank(), eb: blank(), ec: blank(), q: blank(),
    va: blank(), vb: blank(), vc: blank(), ia: blank(), ib: blank(), ic: blank(),
  };
  if (!log) return S;
  const recs = Object.entries(log).filter(([k, r]) => /^\d{4}$/.test(k) && r && typeof r === "object");
  const mode = forceMode ?? detectMode(recs.map(([, r]) => r));
  S.mode = mode;
  const num = (x: unknown) => (typeof x === "number" && isFinite(x) ? x : null);
  for (const [k, r] of recs) {
    const i = hmToMinute(k);
    if (i < 0 || i >= MINUTES) continue;
    S.e[i] = num(r.e); S.ea[i] = num(r.ea); S.eb[i] = num(r.eb); S.ec[i] = num(r.ec); S.q[i] = num(r.q);
    S.va[i] = num(r.va); S.vb[i] = num(r.vb); S.vc[i] = num(r.vc);
    S.ia[i] = num(r.ia); S.ib[i] = num(r.ib); S.ic[i] = num(r.ic);
    S.n++;
    if (i > S.lastMinute) S.lastMinute = i;
  }
  if (mode === "cumulative") {
    // 누적값 -> 앞 분과의 차이. 앞 분이 없으면 그 분 사용량은 알 수 없음(null)
    for (const key of ["e", "ea", "eb", "ec", "q"] as const) {
      const src = S[key].slice();
      for (let i = 0; i < MINUTES; i++) {
        const a = src[i], b = i > 0 ? src[i - 1] : null;
        S[key][i] = a !== null && b !== null && a >= b ? a - b : null;
      }
    }
  }
  // 비정상값 제거 (e가 이상하면 그 분 전체를 결측으로)
  for (let i = 0; i < MINUTES; i++) {
    const v = S.e[i];
    if (v !== null && (v < 0 || v > MAX_WH_PER_MIN)) {
      for (const key of ["e", "ea", "eb", "ec", "q"] as const) S[key][i] = null;
    }
  }
  return S;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r1 = (x: number) => Math.round(x * 10) / 10;

/** 분 배열 -> 15분 구간 [사용량 kWh, 기록된 분 수] */
export function slotsOf(e: Arr): { kwh: number[]; cnt: number[] } {
  const kwh = new Array(SLOTS).fill(0), cnt = new Array(SLOTS).fill(0);
  for (let i = 0; i < MINUTES; i++) {
    const v = e[i];
    if (v === null) continue;
    const s = Math.floor(i / 15);
    kwh[s] += v / 1000;
    cnt[s]++;
  }
  return { kwh, cnt };
}

/** 3상 전류 불평형률(%) = 평균에서 가장 많이 벗어난 상의 차이 / 평균 × 100 (NEMA 정의) */
export function unbalance(a: number, b: number, c: number): number {
  const avg = (a + b + c) / 3;
  if (avg <= 0) return 0;
  return (Math.max(Math.abs(a - avg), Math.abs(b - avg), Math.abs(c - avg)) / avg) * 100;
}

/**
 * 역률 = P / √(P² + Q²). Q는 지상 무효전력량만 기록되므로 진상 구간은 반영되지 않음.
 * 실제 오산 기기(2026-12-17 표본)는 q가 모두 0 -> 이때는 역률을 계산하지 않음(100%로 잘못 보이지 않게).
 */
export function powerFactor(p: number, q: number): number | null {
  if (p <= 0 || q <= 0) return null;
  return p / Math.sqrt(p * p + Math.max(0, q) * Math.max(0, q));
}

/** 불평형률은 전류가 작으면(경부하) 의미가 없어 평균 1A 이상인 분만 사용 */
const UB_MIN_AMP = 1;

export function summarize(S: MinuteSeries, fin: boolean): DaySummary {
  const { kwh: d, cnt } = slotsOf(S.e);
  let tot = 0, totQ = 0;
  const ph = [0, 0, 0];
  for (let i = 0; i < MINUTES; i++) {
    if (S.e[i] !== null) tot += S.e[i]!;
    if (S.q[i] !== null) totQ += S.q[i]!;
    if (S.ea[i] !== null) ph[0] += S.ea[i]!;
    if (S.eb[i] !== null) ph[1] += S.eb[i]!;
    if (S.ec[i] !== null) ph[2] += S.ec[i]!;
  }
  // 15분 수요전력: 15분이 모두 기록된 구간만 (빠진 분이 있으면 실제보다 작게 나오므로 제외)
  let pk: number | undefined, pki: number | undefined, bl: number | undefined;
  for (let s = 0; s < SLOTS; s++) {
    if (cnt[s] !== 15) continue;
    const kw = d[s] * 4;
    if (pk === undefined || kw > pk) { pk = kw; pki = s; }
    if (bl === undefined || kw < bl) bl = kw;
  }
  const vs = [S.va, S.vb, S.vc], is = [S.ia, S.ib, S.ic];
  const vmin: number[] = [], vavg: number[] = [], vmax: number[] = [], iavg: number[] = [], imax: number[] = [];
  let hasV = false, hasI = false;
  for (let p = 0; p < 3; p++) {
    let mn = Infinity, mx = -Infinity, sum = 0, n = 0, isum = 0, imx = 0, in_ = 0;
    for (let i = 0; i < MINUTES; i++) {
      const v = vs[p][i];
      if (v !== null && v > 0) { mn = Math.min(mn, v); mx = Math.max(mx, v); sum += v; n++; }
      const a = is[p][i];
      if (a !== null) { isum += a; imx = Math.max(imx, a); in_++; }
    }
    if (n) { hasV = true; vmin.push(r1(mn)); vmax.push(r1(mx)); vavg.push(r1(sum / n)); } else { vmin.push(0); vmax.push(0); vavg.push(0); }
    if (in_) { hasI = true; iavg.push(r3(isum / in_)); imax.push(r3(imx)); } else { iavg.push(0); imax.push(0); }
  }
  let ubSum = 0, ubN = 0;
  for (let i = 0; i < MINUTES; i++) {
    const a = S.ia[i], b = S.ib[i], c = S.ic[i];
    if (a === null || b === null || c === null) continue;
    if ((a + b + c) / 3 < UB_MIN_AMP) continue;
    ubSum += unbalance(a, b, c);
    ubN++;
  }
  const pf = powerFactor(tot, totQ);
  // 계측 일관성: 1분 사용량으로 구한 유효전력(P = Wh×60)은 평균 전압×평균 전류(피상전력 S)를 넘을 수 없음.
  // 공개된 실제 Shelly EMData(psi-4ward 126건)는 P/S 중앙값 0.97, 위반 0건. 위반이 많으면 CT 설정·결선·전류값 확인 필요.
  const ratios: number[] = [];
  const es = [S.ea, S.eb, S.ec];
  for (let i = 0; i < MINUTES; i++) {
    for (let p = 0; p < 3; p++) {
      const e = es[p][i], v = vs[p][i], a = is[p][i];
      if (e === null || v === null || a === null) continue;
      const va = v * a;
      if (va < 100) continue; // 부하가 거의 없을 때는 제외
      ratios.push((e * 60) / va);
    }
  }
  ratios.sort((x, y) => x - y);
  const out: DaySummary = {
    v: SUMMARY_VERSION,
    n: S.n,
    kwh: r3(tot / 1000),
    kvarh: r3(totQ / 1000),
    d: d.map(r3),
    m: cnt.map((c) => c.toString(16)).join(""),
    ph: ph.map((x) => r3(x / 1000)),
    mode: S.mode === "cumulative" ? "c" : "i",
    fin,
    at: Date.now(),
  };
  if (pk !== undefined) { out.pk = r3(pk); out.pki = pki; out.bl = r3(bl!); }
  if (hasV) { out.vmin = vmin; out.vavg = vavg; out.vmax = vmax; }
  if (hasI) { out.iavg = iavg; out.imax = imax; }
  if (ubN) out.ub = r1(ubSum / ubN);
  if (pf !== null) out.pf = Math.round(pf * 1000) / 1000;
  if (ratios.length >= 10) {
    out.psr = Math.round(ratios[Math.floor(ratios.length / 2)] * 100) / 100;
    out.psx = Math.round((ratios.filter((r) => r > 1.05).length / ratios.length) * 1000) / 10;
  }
  return out;
}

/** 요약의 15분 구간별 기록 분 수 */
export function coverage(s: DaySummary): number[] {
  const m = s.m || "";
  return Array.from({ length: SLOTS }, (_, i) => parseInt(m[i] ?? "0", 16) || 0);
}

/** 요약 -> 15분 수요전력(kW). 기록이 모자란 구간은 null */
export function demandOf(s: DaySummary, requireFull = true): (number | null)[] {
  const c = coverage(s);
  return (s.d || []).map((x, i) => (c[i] === 0 || (requireFull && c[i] < 15) ? null : x * 4));
}

/** 요약 -> 시간별 사용량 (kWh). 그 시간에 기록이 하나도 없으면 null */
export function hourlyOf(s: DaySummary): (number | null)[] {
  const c = coverage(s);
  return Array.from({ length: 24 }, (_, h) => {
    let sum = 0, n = 0;
    for (let k = 0; k < 4; k++) { sum += s.d?.[h * 4 + k] ?? 0; n += c[h * 4 + k]; }
    return n ? sum : null;
  });
}

/** 여러 계량기 요약을 합쳐 공장 전체 요약으로 (구간 기록 수는 가장 적은 값) */
export function mergeSummaries(list: DaySummary[]): DaySummary | null {
  const d = new Array(SLOTS).fill(0);
  // 15분 구간 합계는 "그날 기록이 있는 계량기가 모두 15분을 채운" 구간만 유효(최대수요가 덜 잡히지 않도록).
  // 그날 기록이 하나도 없는 계량기(설치 전·철거)는 합계에서 뺌
  list = list.filter((s) => s.n > 0);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const cov = new Array(SLOTS).fill(15);
  let kwh = 0, kvarh = 0, n = 1440;
  const ph = [0, 0, 0];
  for (const s of list) {
    const c = coverage(s);
    for (let i = 0; i < SLOTS; i++) { d[i] += s.d?.[i] ?? 0; cov[i] = Math.min(cov[i], c[i]); }
    kwh += s.kwh; kvarh += s.kvarh; n = Math.min(n, s.n);
    for (let p = 0; p < 3; p++) ph[p] += s.ph?.[p] ?? 0;
  }
  let pk: number | undefined, pki: number | undefined, bl: number | undefined;
  for (let i = 0; i < SLOTS; i++) {
    if (cov[i] !== 15) continue;
    const kw = d[i] * 4;
    if (pk === undefined || kw > pk) { pk = kw; pki = i; }
    if (bl === undefined || kw < bl) bl = kw;
  }
  const pf = powerFactor(kwh, kvarh);
  const out: DaySummary = {
    v: SUMMARY_VERSION, n, kwh: r3(kwh), kvarh: r3(kvarh), d: d.map(r3),
    m: cov.map((c) => c.toString(16)).join(""), ph: ph.map(r3),
    mode: list.every((s) => s.mode === "i") ? "i" : "c", fin: list.every((s) => s.fin), at: Date.now(),
  };
  if (pk !== undefined) { out.pk = r3(pk); out.pki = pki; out.bl = r3(bl!); }
  if (pf !== null) out.pf = Math.round(pf * 1000) / 1000;
  return out;
}

/** 부하율(%) = 평균 수요 / 최대 수요 × 100 (기록된 시간 기준) */
export function loadFactor(s: DaySummary): number | null {
  if (!s.pk || !s.n) return null;
  const avgKw = s.kwh / (s.n / 60);
  return (avgKw / s.pk) * 100;
}

/** 분 배열 -> kW 배열 (1분 Wh × 60 / 1000) */
export function kwSeries(e: Arr): Arr {
  return e.map((v) => (v === null ? null : (v * 60) / 1000));
}

/** 여러 계량기 분 배열 합 (모든 계량기 값이 있을 때만) */
export function sumSeries(list: Arr[]): Arr {
  if (!list.length) return blank();
  return Array.from({ length: MINUTES }, (_, i) => {
    let s = 0;
    for (const a of list) { if (a[i] === null) return null; s += a[i]!; }
    return s;
  });
}

// ---------- 누적 계량값 대조 ----------
// latest.e_total(기기 누적 사용량)은 5분마다 덮어써지므로, 대시보드가 본 값들을 쌓아 두었다가
// 두 시점 사이의 누적값 증가와 그 사이 1분 기록 e 합계를 비교한다. 정상이면 비율 ≈ 1.
export interface CounterSnap { ts: number; up: number; e: number } // 마지막 기록 시각(초), 수신 시각(ms), e_total(Wh)

export interface CounterCheck {
  from: number; to: number; // 비교 구간: 1분 기록 ts (from, to]
  minutes: number; got: number; // 구간 분 수, 그중 기록이 있는 분 수
  sumE: number; dTotal: number; // 1분 기록 합(Wh), 누적값 증가(Wh)
  ratio: number | null; // sumE / dTotal
}

/** 같은 날짜 기록(log) 안에서 가장 긴 구간(10분 이상)을 골라 대조. 기록이 빠진 분이 있으면 got < minutes */
export function compareCounter(snaps: CounterSnap[], log: DayLog): CounterCheck | null {
  const recs = Object.values(log).filter((r) => typeof r?.ts === "number");
  if (!recs.length || snaps.length < 2) return null;
  const lo = Math.min(...recs.map((r) => r.ts)), hi = Math.max(...recs.map((r) => r.ts));
  const inDay = snaps.filter((s) => s.ts >= lo - 60 && s.ts <= hi).sort((a, b) => a.ts - b.ts);
  if (inDay.length < 2) return null;
  const a = inDay[0], b = inDay[inDay.length - 1];
  if (b.ts - a.ts < 600 || b.e < a.e) return null;
  let sumE = 0, got = 0;
  for (const r of recs) if (r.ts > a.ts && r.ts <= b.ts && r.e >= 0 && r.e <= MAX_WH_PER_MIN) { sumE += r.e; got++; }
  const dTotal = b.e - a.e;
  return { from: a.ts, to: b.ts, minutes: Math.round((b.ts - a.ts) / 60), got, sumE: r3(sumE), dTotal: r3(dTotal), ratio: dTotal > 0 ? sumE / dTotal : null };
}

/** 계량기 여러 대의 날짜별 요약을 날짜마다 합침 */
export function mergeByDate(hist: Record<string, Record<string, DaySummary>>, ids: string[]): Record<string, DaySummary> {
  const dates = new Set(ids.flatMap((id) => Object.keys(hist[id] ?? {})));
  const out: Record<string, DaySummary> = {};
  for (const d of dates) { const t = mergeSummaries(ids.map((id) => hist[id]?.[d]).filter((x): x is DaySummary => !!x)); if (t) out[d] = t; }
  return out;
}
