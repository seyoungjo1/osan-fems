// 앱 상태: 설정·저장소·계량기 목록·선택값(모든 화면에서 유지 — OED 방식)·자동 새로고침
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AppConfig, Meter } from "./lib/types";
import { FemsStore } from "./lib/store";
import { meterColor } from "./lib/palette";
import { todayKst } from "./lib/kst";
import { idsOf, isGroupSel, labelOf } from "./lib/groups";

export type Page = "overview" | "a" | "c" | "usage" | "load" | "peak" | "compare" | "quality" | "baseload" | "alerts" | "meters" | "data";
export const PAGES: Page[] = ["overview", "a", "c", "usage", "load", "peak", "compare", "quality", "baseload", "alerts", "meters", "data"];

interface Ctx {
  cfg: AppConfig;
  store: FemsStore;
  meters: Meter[];
  version: number; // 새 데이터가 오면 증가 -> 화면 다시 계산
  refreshing: boolean;
  lastRefresh: number;
  refresh: (full?: boolean) => Promise<void>;
  dark: boolean;
  toggleDark: () => void;
  page: Page;
  go: (p: Page) => void;
  sel: string; // "all" | 계량기 id | "grp:대분류>중분류>소분류"
  ids: string[]; // 선택값에 들어가는 계량기 id들
  multi: boolean; // 계량기 2대 이상을 합친 선택인지 (전체·묶음)
  setSel: (s: string) => void;
  date: string;
  setDate: (d: string) => void;
  colorOf: (id: string) => string;
  nameOf: (id: string) => string;
  traffic: { bytes: number; requests: number };
}

const C = createContext<Ctx | null>(null);

export function useFems() {
  const c = useContext(C);
  if (!c) throw new Error("FemsProvider 없음");
  return c;
}

const REFRESH_MS = 60_000;

function readHash(): Page {
  const h = location.hash.replace(/^#\/?/, "").split("?")[0];
  if (h === "b") return "usage"; // 시안 B 주소
  return PAGES.includes(h as Page) ? (h as Page) : "overview";
}

export function FemsProvider({ cfg, store, children }: { cfg: AppConfig; store: FemsStore; children: ReactNode }) {
  const [meters, setMeters] = useState<Meter[]>(() => [...store.meters]);
  const [version, setVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(Date.now());
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const [page, setPage] = useState<Page>(readHash);
  const [sel, setSelState] = useState(() => localStorage.getItem("fems.sel") || "all");
  const [date, setDate] = useState(todayKst());
  const [traffic, setTraffic] = useState({ bytes: 0, requests: 0 });
  const busy = useRef(false);

  useEffect(() => {
    store.db.onTraffic = () => setTraffic({ bytes: store.db.downloaded, requests: store.db.requests });
  }, [store]);

  useEffect(() => {
    const h = () => setPage(readHash());
    addEventListener("hashchange", h);
    return () => removeEventListener("hashchange", h);
  }, []);

  const refresh = useCallback(async (full = false) => {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    try {
      if (full) await store.loadMeters(); else await store.refreshLatest();
      setMeters([...store.meters]);
      setVersion((v) => v + 1);
      setLastRefresh(Date.now());
    } finally {
      busy.current = false;
      setRefreshing(false);
    }
  }, [store]);

  // 1분마다 latest만 확인 (탭이 보일 때만). 새 기록이 있을 때만 화면 갱신.
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.hidden || busy.current) return;
      busy.current = true;
      try {
        const changed = await store.refreshLatest();
        setMeters([...store.meters]);
        setLastRefresh(Date.now());
        if (changed) setVersion((v) => v + 1);
      } catch { /* 다음 회차에 다시 */ } finally { busy.current = false; }
    }, REFRESH_MS);
    const vis = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, [store, refresh]);

  // 날짜가 바뀌면(자정) 오늘 날짜 따라가기
  useEffect(() => {
    const t = setInterval(() => {
      const td = todayKst();
      setDate((d) => (d < td && d === prevDay(td) ? td : d));
    }, 60_000);
    return () => clearInterval(t);
  }, []);

  const toggleDark = useCallback(() => {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("fems.theme", next ? "dark" : "light");
    setDark(next);
  }, []);

  const go = useCallback((p: Page) => { location.hash = "/" + p; }, []);
  const setSel = useCallback((s: string) => { localStorage.setItem("fems.sel", s); setSelState(s); }, []);

  const value = useMemo<Ctx>(() => {
    const idx = new Map(meters.map((m) => [m.id, m]));
    const valid = sel === "all" || idx.has(sel) || (isGroupSel(sel) && idsOf(sel, meters).length > 0);
    const s = valid ? sel : "all";
    const ids = idsOf(s, meters);
    return {
      cfg, store, meters, version, refreshing, lastRefresh, refresh, dark, toggleDark, page, go,
      sel: s, ids, multi: s === "all" || isGroupSel(s), setSel, date, setDate, traffic,
      colorOf: (id) => (id === "all" || isGroupSel(id) ? (dark ? "#338ced" : "#257de0") : meterColor(idx.get(id)?.colorIndex ?? 99, dark)),
      nameOf: (id) => (id === "all" || isGroupSel(id) ? labelOf(id, meters) : idx.get(id)?.name ?? id),
    };
  }, [cfg, store, meters, version, refreshing, lastRefresh, refresh, dark, toggleDark, page, go, sel, setSel, date, traffic]);

  return <C.Provider value={value}>{children}</C.Provider>;
}

function prevDay(d: string) {
  const t = new Date(d + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

/** 비동기 데이터 훅: deps가 바뀌면 다시 불러오고, 늦게 도착한 이전 결과는 버림 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; loading: boolean; error?: unknown }>({ loading: true });
  useEffect(() => {
    let alive = true;
    setState((s) => ({ data: s.data, loading: true }));
    fn().then((data) => alive && setState({ data, loading: false }), (error) => alive && setState({ loading: false, error }));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}
