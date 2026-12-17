// 한국시간(KST, UTC+9) 날짜 계산. 브라우저 시간대와 무관하게 동작하도록 UTC 함수만 사용.
export const KST = 9 * 3600;
export const SLOTS = 96; // 하루 15분 구간 수
export const MINUTES = 1440;

const pad2 = (n: number) => (n < 10 ? "0" : "") + n;

/** 유닉스 초 -> 한국시간 "YYYY-MM-DD" (Shelly 스크립트 kstDate와 같은 결과) */
export function kstDate(tsSec: number): string {
  const d = new Date((tsSec + KST) * 1000);
  return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
}

/** 유닉스 초 -> 한국시간 "HHMM" (log 키) */
export function kstHM(tsSec: number): string {
  const s = (((tsSec + KST) % 86400) + 86400) % 86400;
  return pad2(Math.floor(s / 3600)) + pad2(Math.floor((s % 3600) / 60));
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function todayKst(): string {
  return kstDate(nowSec());
}

/** "YYYY-MM-DD" 의 한국시간 0시 -> 유닉스 초 */
export function dateStartTs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 1000 - KST;
}

export function addDays(date: string, n: number): string {
  return kstDate(dateStartTs(date) + n * 86400 + 3600);
}

/** 두 날짜 사이 일수 (b - a) */
export function diffDays(a: string, b: string): number {
  return Math.round((dateStartTs(b) - dateStartTs(a)) / 86400);
}

/** 요일 0=일 … 6=토 */
export function dow(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export const DOW_KO = ["일", "월", "화", "수", "목", "금", "토"];

export function isWeekend(date: string): boolean {
  const w = dow(date);
  return w === 0 || w === 6;
}

/** from ~ to (포함) 날짜 목록 */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function monthFirst(ym: string): string {
  return ym + "-01";
}

export function monthLast(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return ym + "-" + pad2(last);
}

export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return t.getUTCFullYear() + "-" + pad2(t.getUTCMonth() + 1);
}

/** "HHMM" -> 그날 0시부터 분 */
export function hmToMinute(hm: string): number {
  return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(2, 4));
}

export function minuteToHM(min: number): string {
  return pad2(Math.floor(min / 60)) + pad2(min % 60);
}

export function minuteLabel(min: number): string {
  return pad2(Math.floor(min / 60)) + ":" + pad2(min % 60);
}

/** 15분 구간 번호 -> "HH:MM~HH:MM" */
export function slotLabel(i: number): string {
  return minuteLabel(i * 15) + "~" + minuteLabel(i * 15 + 15); // 마지막 구간은 "23:45~24:00"
}

export function slotStart(i: number): string {
  return minuteLabel(i * 15);
}

/** 지금(한국시간) 그날 0시부터 지난 분 */
export function nowMinuteKst(): number {
  return Math.floor((((nowSec() + KST) % 86400) + 86400) % 86400 / 60);
}

export function fmtDateKo(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}월 ${d}일 (${DOW_KO[dow(date)]})`;
}

export function fmtTimeKst(tsSec: number): string {
  return kstDate(tsSec) + " " + minuteLabel(hmToMinute(kstHM(tsSec)));
}

export function fmtAgo(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return `${s}초 전`;
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
