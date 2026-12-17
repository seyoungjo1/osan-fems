// 개요·알림·사이드바가 함께 쓰는 데이터 (같은 새로고침 회차에는 한 번만 불러옴)
import { useFems, useAsync } from "./state";
import type { DaySummary } from "./lib/types";
import { addDays, todayKst } from "./lib/kst";
import { type Alert, buildAlerts } from "./lib/analysis";
import { mergeSummaries } from "./lib/energy";
import type { FemsStore } from "./lib/store";

export interface OverviewData {
  today: string;
  hist: Record<string, Record<string, DaySummary>>; // 계량기 -> 날짜 -> 요약 (오늘 포함, 최근 35일)
  todayById: Record<string, DaySummary | undefined>;
  total: Record<string, DaySummary>; // 날짜 -> 전체 합산 요약
  alerts: Alert[];
}

let cache: { key: string; p: Promise<OverviewData> } | null = null;

export const HISTORY_DAYS = 35;

export function loadOverview(store: FemsStore, version: number): Promise<OverviewData> {
  const today = todayKst();
  const key = version + "|" + today + "|" + store.meters.map((m) => m.id).join(",");
  if (cache?.key === key) return cache.p;
  const p = (async () => {
    const from = addDays(today, -HISTORY_DAYS);
    const hist = await store.allSummaries(from, today);
    const todayById: Record<string, DaySummary | undefined> = {};
    for (const m of store.meters) todayById[m.id] = hist[m.id]?.[today];
    const total: Record<string, DaySummary> = {};
    for (let d = from; d <= today; d = addDays(d, 1)) {
      const list = store.meters.map((m) => hist[m.id]?.[d]).filter((x): x is DaySummary => !!x);
      const t = mergeSummaries(list);
      if (t) total[d] = t;
    }
    const alerts = buildAlerts({ meters: store.meters, today: todayById, history: hist });
    return { today, hist, todayById, total, alerts };
  })();
  cache = { key, p };
  p.catch(() => { if (cache?.p === p) cache = null; });
  return p;
}

export function useOverview() {
  const { store, version, meters } = useFems();
  return useAsync(() => loadOverview(store, version), [store, version, meters.length]);
}
