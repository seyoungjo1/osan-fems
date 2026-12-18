// 화면 공용 데이터: 선택한 계량기들(ids)의 오늘·어제·지난주·이번 달·올해 사용량, 계량기별 현재 상태
import { useAsync, useFems } from "../state";
import { loadOverview } from "../overview-data";
import { coverage, mergeSummaries, projected } from "../lib/energy";
import { kwhUntil } from "../lib/analysis";
import { addDays, addMonths, nowMinuteKst } from "../lib/kst";
import type { DaySummary, Meter } from "../lib/types";
import type { Alert } from "../lib/analysis";

export interface MeterRow {
  m: Meter;
  kw: number | null; // 정상 수신(12분 이내)일 때만 현재 전력
  today?: DaySummary;
  todayKwh: number | null;
  share: number; // 오늘 사용량 비중 (%)
}

export interface Dash {
  today: string;
  rows: MeterRow[];
  curKw: number;
  online: number;
  t?: DaySummary; y?: DaySummary; w?: DaySummary; // 오늘·어제·지난주 같은 요일 (선택 계량기 합계)
  tSame: number | null; ySame: number | null; // 지금 시각(끝난 15분)까지 사용량
  // 그래프용: 일부 분만 기록된 구간은 구간 길이로 환산 (15분에 5분 → ×3). 계량기마다 환산 후 합
  hourly: { t: (number | null)[]; y: (number | null)[]; w: (number | null)[]; miss: number[]; tScaled: boolean[] };
  demand: { t: (number | null)[]; y: (number | null)[]; tScaled: boolean[]; yScaled: boolean[] }; // 15분 수요 (kW)
  missSlots: number[]; // 오늘 15분 구간별 기록 없는 계량기 수 (첫 기록 전·아직 안 끝난 구간은 0)
  noToday: string[]; // 오늘 기록이 하나도 없는 계량기
  notOnline: string[]; // 지금 정상 수신이 아닌 계량기
  month: number | null; prevMonth: number | null; year: number | null; prevMonthSame: number | null; // null = 그 기간 기록 없음
  monthPk: { kw: number; date: string; i: number } | null;
  months: { ym: string; kwh: number | null }[]; // 최근 12개월
  byDate: Record<string, DaySummary>;
  alerts: Alert[];
}

function listOf(hist: Record<string, Record<string, DaySummary>>, ids: string[], d: string) {
  return ids.map((id) => hist[id]?.[d]).filter((x): x is DaySummary => !!x && x.n > 0);
}
function merged(hist: Record<string, Record<string, DaySummary>>, ids: string[], d: string) {
  return mergeSummaries(listOf(hist, ids, d)) ?? undefined;
}

export function useDash(ids: string[]) {
  const { store, version, meters } = useFems();
  return useAsync<Dash>(async () => {
    const ov = await loadOverview(store, version);
    const { today, hist } = ov;
    const sel = meters.filter((m) => ids.includes(m.id));
    const t = merged(hist, ids, today), y = merged(hist, ids, addDays(today, -1)), w = merged(hist, ids, addDays(today, -7));
    const nowMin = nowMinuteKst();
    const todayKwhs = sel.map((m) => hist[m.id]?.[today]?.kwh ?? 0);
    const tot = todayKwhs.reduce((a, b) => a + b, 0);
    const rows: MeterRow[] = sel.map((m, i) => ({
      m, kw: m.status === "online" ? (store.lastMinuteKw(m.id) ?? (m.latest?.p ?? 0) / 1000) : null, // 마지막 1분 평균
      today: hist[m.id]?.[today], todayKwh: hist[m.id]?.[today]?.kwh ?? null,
      share: tot > 0 ? (todayKwhs[i] / tot) * 100 : 0,
    }));
    const byDate: Record<string, DaySummary> = {};
    for (let d = addDays(today, -35); d <= today; d = addDays(d, 1)) { const s = merged(hist, ids, d); if (s) byDate[d] = s; }
    const ym = today.slice(0, 7);
    let monthPk: Dash["monthPk"] = null;
    for (const [d, s] of Object.entries(byDate)) if (d.startsWith(ym) && s.pk !== undefined && (!monthPk || s.pk > monthPk.kw)) monthPk = { kw: s.pk, date: d, i: s.pki! };

    // 월별 (최근 12개월, 올해 합계용으로 1월까지)
    const list: string[] = [];
    const from = addMonths(ym, -11) < ym.slice(0, 4) + "-01" ? addMonths(ym, -11) : ym.slice(0, 4) + "-01";
    for (let x = from; x <= ym; x = addMonths(x, 1)) list.push(x);
    const firsts = await Promise.all(ids.map(async (id) => (await store.datesOf(id).catch(() => [] as string[]))[0]));
    const mk = await Promise.all(list.map(async (x) => {
      const vals = await Promise.all(ids.map(async (id, k) => (firsts[k] && x >= firsts[k]!.slice(0, 7) ? store.monthKwh(id, x) : null)));
      return vals.every((v) => v === null) ? null : vals.reduce<number>((a, b) => a + (b ?? 0), 0);
    }));
    const kwhOf = (x: string) => mk[list.indexOf(x)] ?? null;
    const yearList = list.filter((x) => x.startsWith(ym.slice(0, 4))).map(kwhOf);
    const year = yearList.every((v) => v === null) ? null : yearList.reduce<number>((a, v) => a + (v ?? 0), 0);
    const prev = addMonths(ym, -1);
    // 전월 같은 기간 (1일 ~ 오늘 날짜): 일별 요약이 남아 있는 범위에서만
    let prevMonthSame: number | null = null;
    const day = Number(today.slice(8, 10));
    const pd: string[] = [];
    for (let k = 1; k <= day; k++) pd.push(`${prev}-${String(k).padStart(2, "0")}`);
    if (pd.every((d) => d >= addDays(today, -35))) prevMonthSame = pd.reduce((a, d) => a + (byDate[d]?.kwh ?? 0), 0);

    // 오늘 15분 구간별 미수신 계량기 수: 끝난 지 10분 지난 구간만 (Shelly는 5분마다 묶어 보냄),
    // 계량기의 첫 기록보다 앞선 구간은 세지 않음 (설치 전은 "미수신"이 아님)
    const doneSlots = Math.max(0, Math.floor((nowMin - 10) / 15));
    const missSlots = new Array(96).fill(0);
    ids.forEach((id, k) => {
      const fd = firsts[k];
      if (!fd || fd > today) return;
      const s = hist[id]?.[today];
      const c = s ? coverage(s) : null;
      const start = fd < today ? 0 : Math.max(0, c ? c.findIndex((x) => x > 0) : 96);
      for (let i = start; i < doneSlots; i++) if (!c || c[i] === 0) missSlots[i]++;
    });
    const missHour = Array.from({ length: 24 }, (_, h) => Math.max(...missSlots.slice(h * 4, h * 4 + 4)));
    const [lt, ly, lw] = [today, addDays(today, -1), addDays(today, -7)].map((x) => listOf(hist, ids, x));
    const ht = projected(lt, 4), hy = projected(ly, 4), hw = projected(lw, 4);
    const dt = projected(lt, 1), dy = projected(ly, 1);
    return {
      today, rows, online: sel.filter((m) => m.status === "online").length,
      curKw: rows.reduce((a, r) => a + (r.kw ?? 0), 0),
      t, y, w, tSame: kwhUntil(t, nowMin), ySame: kwhUntil(y, nowMin),
      hourly: { t: ht.v, y: hy.v, w: hw.v, miss: missHour, tScaled: ht.scaled }, missSlots,
      demand: { t: dt.v.map((x) => (x === null ? null : x * 4)), y: dy.v.map((x) => (x === null ? null : x * 4)), tScaled: dt.scaled, yScaled: dy.scaled },
      noToday: sel.filter((m) => !hist[m.id]?.[today]).map((m) => m.name),
      notOnline: sel.filter((m) => m.status !== "online").map((m) => m.name),
      month: kwhOf(ym), prevMonth: kwhOf(prev), year, prevMonthSame,
      monthPk, months: list.slice(-12).map((x) => ({ ym: x, kwh: mk[list.indexOf(x)] })), byDate,
      alerts: ov.alerts.filter((a) => !a.meterId || ids.includes(a.meterId)),
    };
  }, [store, version, ids.join(",")]);
}

/** 대시보드 화면을 처음 불러올 때 문구 */
export const LOADING = "오늘 기록과 최근 5주 요약을 불러오는 중… (처음 한 번은 지난 기록으로 일별 요약을 만드느라 오래 걸립니다)";
