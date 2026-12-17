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

/** [기기 시각부터, 보정초] 목록 (기기 시각 오름차순) */
export type ClockHist = [number, number][];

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
  let off = 0;
  if (hist) for (const [from, o] of hist) { if (devTs >= from) off = o; else break; }
  return off;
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
  const offs = new Set<number>([0, ...(hist ?? []).map(([, o]) => o)]);
  const s = dateStartTs(date);
  const out = new Set<string>();
  for (const o of offs) { out.add(kstDate(s - o)); out.add(kstDate(s + 86399 - o)); }
  return [...out].sort();
}

/** 기기 기준 날짜별 원본들 -> 실제 시각으로 옮긴 date 하루치 */
export function remap(date: string, raws: DayLog[], hist: ClockHist | undefined): DayLog {
  const s = dateStartTs(date);
  const out: DayLog = {};
  for (const raw of raws) {
    for (const r of Object.values(raw)) {
      if (typeof r?.ts !== "number") continue;
      const t = r.ts + offsetAt(hist, r.ts);
      if (t < s || t >= s + 86400) continue;
      out[kstHM(t)] = t === r.ts ? r : ({ ...r, ts: t } as LogRec);
    }
  }
  return out;
}

/** 실제 날짜 목록 (기기 기준 날짜 + 보정) */
export function realDates(devDates: string[], hist: ClockHist | undefined, today: string): string[] {
  if (!hist?.length) return devDates;
  const offs = new Set<number>([0, ...hist.map(([, o]) => o)]);
  const out = new Set<string>();
  for (const d of devDates) {
    const s = dateStartTs(d);
    for (const o of offs) { out.add(kstDate(s + o)); out.add(kstDate(s + 86399 + o)); }
  }
  return [...out].filter((d) => d <= today).sort();
}
