// 분석: 평소 패턴, 예상 사용량, 이상 탐지(알림), 기간 비교, 분포
// 모두 Firebase 값(1분 기록 -> 하루 요약)만으로 계산. 요금·생산량 등 외부 값은 쓰지 않음.
import type { DaySummary, Meter } from "./types";
import { coverage, demandOf, loadFactor } from "./energy";
import { SLOTS, addDays, fmtTimeKst, isWeekend, nowMinuteKst, slotLabel, todayKst } from "./kst";

export type DayType = "weekday" | "weekend";
export const dayType = (d: string): DayType => (isWeekend(d) ? "weekend" : "weekday");

/**
 * 평소 패턴: 최근 4주 중 같은 종류(평일/주말)인 날의 15분 수요 평균·최소·최대.
 * (LG BECON의 "과거 사용 패턴 기반 이상 구간", OED의 이전 기간 비교를 참고)
 */
export interface Profile {
  avg: (number | null)[];
  lo: (number | null)[];
  hi: (number | null)[];
  days: number;
}

export function typicalProfile(byDate: Record<string, DaySummary>, target: string, weeks = 4): Profile {
  const t = dayType(target);
  const cols: number[][] = Array.from({ length: SLOTS }, () => []);
  let days = 0;
  for (let i = 1; i <= weeks * 7; i++) {
    const d = addDays(target, -i);
    const s = byDate[d];
    if (!s || dayType(d) !== t || s.n < 1200) continue; // 기록이 많이 빠진 날은 제외
    days++;
    demandOf(s).forEach((v, k) => { if (v !== null) cols[k].push(v); });
  }
  const pick = (f: (a: number[]) => number) => cols.map((a) => (a.length >= 2 ? f(a) : null));
  return {
    avg: pick((a) => a.reduce((x, y) => x + y, 0) / a.length),
    lo: pick((a) => Math.min(...a)),
    hi: pick((a) => Math.max(...a)),
    days,
  };
}

/** 오늘 예상 사용량 = 지금까지 실제 + 남은 구간은 평소 평균 */
export function forecastKwh(today: DaySummary | undefined, prof: Profile): number | null {
  if (!today || prof.days < 2) return null;
  const nowSlot = Math.floor(nowMinuteKst() / 15);
  let rest = 0;
  for (let s = nowSlot + 1; s < SLOTS; s++) {
    if (prof.avg[s] === null) return null;
    rest += prof.avg[s]! / 4;
  }
  // 현재 진행 중인 구간: 남은 분만큼 평소 값
  const c = coverage(today)[nowSlot] ?? 0;
  if (prof.avg[nowSlot] !== null) rest += (prof.avg[nowSlot]! / 4) * Math.max(0, 15 - c) / 15;
  return today.kwh + rest;
}

/** 같은 시각까지의 사용량 (OED: "지금까지 vs 어제 같은 시각까지" 공정 비교) */
export function kwhUntil(s: DaySummary | undefined, minute: number): number | null {
  if (!s) return null;
  const full = Math.floor(minute / 15);
  let sum = 0;
  for (let i = 0; i < full && i < SLOTS; i++) sum += s.d?.[i] ?? 0;
  return sum;
}

// ---------------- 알림 ----------------
export type Level = "critical" | "warning" | "info";
export interface Alert {
  level: Level;
  kind: string; // 분류 (통신, 시계, 누락, 전압, 역률, 계측, 수요, 이상, 불평형)
  meterId: string;
  meterName: string;
  title: string;
  detail: string;
  value?: number;
  threshold?: number;
  date?: string;
}

/** 공칭 전압 판정: 한국 표준전압(상전압) 110V·220V 중 가까운 값 (실측 225V -> 220V) */
export function nominalVoltage(v: number): number {
  const std = [110, 220];
  return std.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
}

/** 허용 범위: 220V는 ±13V(전기사업법 시행규칙 표준전압 허용오차), 그 밖은 ±6% */
export function voltageBand(nom: number): [number, number] {
  if (nom === 220) return [207, 233];
  if (nom === 110) return [104, 116];
  return [nom * 0.94, nom * 1.06];
}

export const PF_REF = 0.9; // 역률 참고 기준
export const UB_REF = 10; // 전류 불평형 참고 기준 (%)

interface AlertInput {
  meters: Meter[];
  today: Record<string, DaySummary | undefined>; // 계량기별 오늘 요약
  history: Record<string, Record<string, DaySummary>>; // 계량기별 최근 날짜 요약
}

export function buildAlerts({ meters, today, history }: AlertInput): Alert[] {
  const out: Alert[] = [];
  const td = todayKst();
  const nowMin = nowMinuteKst();
  for (const m of meters) {
    const base = { meterId: m.id, meterName: m.name };
    // 1) 침묵: 통신 끊김/지연 (grid-pulse "Silence")
    if (m.status === "offline" || m.status === "nodata") {
      out.push({ ...base, level: "critical", kind: "통신", title: "데이터 수신 끊김", detail: m.latest?.up ? "마지막 수신 이후 1시간 넘게 새 기록이 없습니다. 계량기 전원·Wi-Fi를 확인하세요." : "기록이 아직 없습니다." });
    } else if (m.status === "delayed") {
      out.push({ ...base, level: "warning", kind: "통신", title: "데이터 수신 지연", detail: "5분 주기 전송이 12분 넘게 오지 않았습니다." });
    }
    // 1-1) 기록 시각이 수신 시각보다 크게 늦음: 기기 시계(시간대·NTP) 문제 또는 밀린 기록 전송 중
    const lag = m.latest?.up && m.latest.ts ? m.latest.up / 1000 - (m.latest.ts + 60) : 0;
    if (m.status === "online" && lag > 30 * 60) {
      const hh = Math.floor(lag / 3600), mm = Math.round((lag % 3600) / 60);
      out.push({ ...base, level: "warning", kind: "시계", title: `기록 시각이 ${hh ? hh + "시간 " : ""}${mm}분 늦음`, detail: `마지막 1분 기록 시각(${fmtTimeKst(m.latest!.ts!)})이 Firebase 수신 시각보다 ${hh ? hh + "시간 " : ""}${mm}분 늦습니다. 밀린 기록을 보내는 중이 아니라면 계량기 시계(Settings > Date & Time의 시간대·NTP)를 확인하세요. 시계가 틀리면 기록이 다른 시각·날짜에 쌓입니다.`, value: lag });
    }
    const s = today[m.id];
    const h = history[m.id] ?? {};
    if (s) {
      // 2) 오늘 누락 분 (지금까지 기준, 마지막 전송 대기분 10분 제외)
      //    지난 기록이 없는 새 계량기는 오늘 첫 기록 구간부터 셈
      const isNew = !Object.keys(h).some((d) => d < td);
      const firstSlot = isNew ? coverage(s).findIndex((c) => c > 0) : 0;
      const expected = Math.max(0, nowMin - 10 - Math.max(0, firstSlot) * 15);
      const missing = expected - Math.min(s.n, expected);
      if (expected > 30 && missing >= 5) {
        out.push({ ...base, level: missing >= 60 ? "warning" : "info", kind: "누락", title: `오늘 1분 기록 ${missing}분 누락`, detail: `지금까지 ${expected}분 중 ${s.n}분 기록됨 (계량기 본체 기록이 남아 있으면 자동으로 채워짐)`, value: missing });
      }
      // 3) 전압 범위 이탈
      if (s.vmin && s.vmax && s.vavg) {
        const nom = nominalVoltage((s.vavg[0] + s.vavg[1] + s.vavg[2]) / 3);
        const [lo, hi] = voltageBand(nom);
        const vmin = Math.min(...s.vmin.filter((x) => x > 0)), vmax = Math.max(...s.vmax);
        if (vmin < lo || vmax > hi) {
          out.push({ ...base, level: "warning", kind: "전압", title: "전압 허용 범위 이탈", detail: `오늘 1분 평균 전압 ${vmin.toFixed(1)}~${vmax.toFixed(1)}V (기준 ${nom}V: ${lo}~${hi}V)`, value: vmin < lo ? vmin : vmax, threshold: vmin < lo ? lo : hi });
        }
      }
      // 4) 역률
      if (s.pf !== undefined && s.kwh > 5 && s.pf < PF_REF) {
        out.push({ ...base, level: "info", kind: "역률", title: `오늘 역률 ${(s.pf * 100).toFixed(1)}%`, detail: `참고 기준 ${PF_REF * 100}% 미만 (지상 무효전력량 기준). 진상 콘덴서 상태를 점검해 보세요.`, value: s.pf, threshold: PF_REF });
      }
      // 4-1) 계측 일관성 (사용량 vs 전압×전류)
      if (s.psx !== undefined && s.psx > 20) {
        out.push({ ...base, level: "warning", kind: "계측", title: "사용량과 전압×전류가 맞지 않음", detail: `1분 사용량으로 구한 전력이 전압×전류보다 큰 경우가 ${s.psx.toFixed(0)}% (정상 기기는 0%). CT 종류 설정·CT와 전압 상 결선 순서·전류값을 확인하세요.`, value: s.psx, threshold: 20 });
      }
      // 5) 불평형
      if (s.ub !== undefined && s.ub > UB_REF) {
        out.push({ ...base, level: "info", kind: "불평형", title: `전류 불평형 ${s.ub.toFixed(1)}%`, detail: `오늘 평균 전류 불평형률이 참고 기준 ${UB_REF}%를 넘습니다. 단상 부하 배분을 확인하세요.`, value: s.ub, threshold: UB_REF });
      }
      // 6) 이번 달 최대수요 갱신
      const month = td.slice(0, 7);
      const prevMax = Math.max(0, ...Object.entries(h).filter(([d]) => d.startsWith(month) && d < td).map(([, x]) => x.pk ?? 0));
      if (s.pk && prevMax > 0 && s.pk > prevMax) {
        out.push({ ...base, level: "warning", kind: "수요", title: "이번 달 최대수요 갱신", detail: `오늘 ${slotLabel(s.pki!)} ${s.pk.toFixed(1)}kW (이전 최대 ${prevMax.toFixed(1)}kW)`, value: s.pk, threshold: prevMax });
      }
      // 7) 평소 대비 이상 (grid-pulse Spike/Sustain, LG BECON 이상 구간)
      const prof = typicalProfile({ ...h, [td]: s }, td);
      if (prof.days >= 3) {
        const dem = demandOf(s);
        let spike: { i: number; v: number; ref: number } | null = null;
        let sustain = 0, sustainStart = -1, maxRun = 0, maxRunStart = -1;
        for (let i = 0; i < SLOTS; i++) {
          const v = dem[i], hi = prof.hi[i], avg = prof.avg[i];
          if (v === null || hi === null || avg === null) { sustain = 0; continue; }
          const margin = Math.max(hi * 1.2, avg + 5); // 4주 중 최대보다 20% 이상, 최소 5kW 차이
          if (v > margin && (!spike || v - margin > spike.v - spike.ref)) spike = { i, v, ref: margin };
          if (v > hi) { if (!sustain) sustainStart = i; sustain++; if (sustain > maxRun) { maxRun = sustain; maxRunStart = sustainStart; } } else sustain = 0;
        }
        if (spike) out.push({ ...base, level: "warning", kind: "이상", title: "평소보다 큰 순간 수요", detail: `${slotLabel(spike.i)} ${spike.v.toFixed(1)}kW — 최근 4주 같은 요일 종류 최대보다 20% 이상 큼`, value: spike.v, threshold: spike.ref });
        if (maxRun >= 8) out.push({ ...base, level: "info", kind: "이상", title: `평소보다 높은 부하 ${maxRun * 15}분 지속`, detail: `${slotLabel(maxRunStart)}부터 최근 4주 최대치를 계속 넘었습니다 (설비 가동 일정 변경 또는 정지 누락 확인).`, value: maxRun * 15 });
      }
    }
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ---------------- 기간 비교·집계 ----------------
export interface MeterStats {
  kwh: number;
  days: number; // 기록 있는 날
  fullDays: number; // 1440분 다 찬 날
  pk: number | null;
  pkDate: string | null;
  pki: number | null;
  avgKw: number | null;
  lf: number | null; // 부하율 %
  bl: number | null; // 기저부하 (일별 최솟값의 중앙값)
  night: number | null; // 야간 22~06시 사용 비율 %
  weekend: number | null; // 주말 사용 비율 %
  pf: number | null;
  ub: number | null;
  minutes: number;
}

const median = (a: number[]) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

export function statsOf(byDate: Record<string, DaySummary>): MeterStats {
  let kwh = 0, kvarh = 0, days = 0, fullDays = 0, minutes = 0, night = 0, weekend = 0;
  let pk: number | null = null, pkDate: string | null = null, pki: number | null = null;
  const bls: number[] = [];
  let ubSum = 0, ubN = 0;
  for (const [d, s] of Object.entries(byDate)) {
    days++;
    if (s.n >= 1440) fullDays++;
    kwh += s.kwh; kvarh += s.kvarh; minutes += s.n;
    if (s.pk !== undefined && (pk === null || s.pk > pk)) { pk = s.pk; pkDate = d; pki = s.pki ?? null; }
    if (s.bl !== undefined && s.n >= 1200) bls.push(s.bl);
    for (let i = 0; i < SLOTS; i++) if (i < 24 || i >= 88) night += s.d?.[i] ?? 0;
    if (isWeekend(d)) weekend += s.kwh;
    if (s.ub !== undefined) { ubSum += s.ub; ubN++; }
  }
  const avgKw = minutes ? kwh / (minutes / 60) : null;
  return {
    kwh, days, fullDays, pk, pkDate, pki, avgKw, minutes,
    lf: pk && avgKw !== null ? (avgKw / pk) * 100 : null,
    bl: median(bls),
    night: kwh > 0 ? (night / kwh) * 100 : null,
    weekend: kwh > 0 ? (weekend / kwh) * 100 : null,
    pf: kwh > 0 && kvarh > 0 ? kwh / Math.sqrt(kwh * kwh + kvarh * kvarh) : null,
    ub: ubN ? ubSum / ubN : null,
  };
}

export { loadFactor };

/** 15분 수요 분포: 구간별 시간(h)과 사용량(kWh) — emoncms histogram 참고 */
export function demandHistogram(list: DaySummary[], bins = 12) {
  const vals: number[] = [];
  for (const s of list) demandOf(s).forEach((v) => v !== null && vals.push(v));
  if (!vals.length) return [];
  const max = Math.max(...vals);
  const step = niceStep(max / bins);
  const n = Math.max(1, Math.ceil((max + 1e-9) / step));
  const out = Array.from({ length: n }, (_, i) => ({ from: i * step, to: (i + 1) * step, hours: 0, kwh: 0 }));
  for (const v of vals) {
    const b = Math.min(n - 1, Math.floor(v / step));
    out[b].hours += 0.25;
    out[b].kwh += v / 4;
  }
  return out;
}

export function niceStep(x: number): number {
  if (x <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/** 부하 지속 곡선: 15분 수요를 큰 순서로 */
export function durationCurve(list: DaySummary[]): number[] {
  const vals: number[] = [];
  for (const s of list) demandOf(s).forEach((v) => v !== null && vals.push(v));
  return vals.sort((a, b) => b - a);
}

