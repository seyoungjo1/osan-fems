// 앱 상태: 설정·저장소·계량기 목록·선택값(모든 화면에서 유지 — OED 방식)·자동 새로고침
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AppConfig, Meter } from "./lib/types";
import { FemsStore } from "./lib/store";
import { meterColor } from "./lib/palette";
import { todayKst } from "./lib/kst";
import { idsOf, isGroupSel, labelOf } from "./lib/groups";
import type { AuthApi, Prefs, Session, Theme, User } from "./lib/prefs";

export type Page = "overview" | "a" | "c" | "usage" | "load" | "peak" | "compare" | "quality" | "baseload" | "alerts" | "meters" | "data" | "settings";
export const PAGES: Page[] = ["overview", "a", "c", "usage", "load", "peak", "compare", "quality", "baseload", "alerts", "meters", "data", "settings"];

interface Ctx {
  cfg: AppConfig;
  store: FemsStore;
  meters: Meter[];
  version: number; // 새 데이터가 오면 증가 -> 화면 다시 계산
  refreshing: boolean;
  lastRefresh: number;
  refresh: (full?: boolean) => Promise<void>;
  dark: boolean;
  theme: Theme;
  setTheme: (t: Theme) => void;
  // 로그인 사용자와 사용자별 화면 설정 (바꾸면 자동 저장)
  user: User;
  auth: AuthApi;
  prefs: Prefs;
  setPrefs: (fn: (p: Prefs) => Prefs) => void;
  prefsSaving: "idle" | "saving" | "error";
  logout: () => Promise<void>;
  /** 비밀번호를 바꾼 뒤 "처음 비밀번호" 표시를 끔 */
  markPasswordChanged: () => void;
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

function readHash(home?: string): Page {
  const h = location.hash.replace(/^#\/?/, "").split("?")[0];
  if (h === "b") return "usage"; // 시안 B 주소
  if (PAGES.includes(h as Page)) return h as Page;
  return home && PAGES.includes(home as Page) ? (home as Page) : "a"; // 기본 첫 화면 = 종합 대시보드
}

/** 테마: html 에 dark(+navy) 또는 light 를 붙임. 로그인 전 화면도 같은 테마가 보이게 localStorage 에도 둠 */
export function applyTheme(t: Theme) {
  const el = document.documentElement;
  el.classList.toggle("dark", t === "dark");
  el.classList.toggle("navy", t === "dark");
  el.classList.toggle("light", t === "light");
  localStorage.setItem("fems.theme", t);
}

export function FemsProvider({ cfg, store, auth, session, children }: { cfg: AppConfig; store: FemsStore; auth: AuthApi; session: Session; children: ReactNode }) {
  const [user, setUser] = useState(session.user);
  const markPasswordChanged = useCallback(() => setUser((u) => (u.defaultPw ? { ...u, defaultPw: false } : u)), []);
  const [prefs, setPrefsState] = useState<Prefs>(session.prefs);
  const [prefsSaving, setPrefsSaving] = useState<"idle" | "saving" | "error">("idle");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Prefs | null>(null); // 아직 저장 안 된 설정 (로그아웃 때 먼저 저장)
  const setPrefs = useCallback((fn: (p: Prefs) => Prefs) => {
    setPrefsState((p) => {
      const next = fn(p);
      if (next === p) return p;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      setPrefsSaving("saving");
      pending.current = next;
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        pending.current = null;
        auth.savePrefs(next).then(() => setPrefsSaving("idle"), () => setPrefsSaving("error"));
      }, 700);
      return next;
    });
  }, [auth]);
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);
  const [meters, setMeters] = useState<Meter[]>(() => [...store.meters]);
  const [version, setVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(Date.now());
  const theme: Theme = prefs.theme ?? (localStorage.getItem("fems.theme") === "light" ? "light" : "dark");
  const dark = theme === "dark";
  useEffect(() => { applyTheme(theme); }, [theme]);
  const [page, setPage] = useState<Page>(() => readHash(prefs.home));
  const sel = prefs.sel || "all";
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

  const setTheme = useCallback((t: Theme) => setPrefs((p) => (p.theme === t ? p : { ...p, theme: t })), [setPrefs]);
  const go = useCallback((p: Page) => { location.hash = "/" + p; }, []);
  const setSel = useCallback((s: string) => setPrefs((p) => (p.sel === s ? p : { ...p, sel: s })), [setPrefs]);
  const logout = useCallback(async () => {
    // 바꾼 지 0.7초가 안 된 설정은 로그아웃 전에 저장
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const p = pending.current;
    pending.current = null;
    if (p) await auth.savePrefs(p).catch(() => undefined);
    try { await auth.logout(); } finally { location.hash = ""; location.reload(); }
  }, [auth]);

  const value = useMemo<Ctx>(() => {
    const idx = new Map(meters.map((m) => [m.id, m]));
    const valid = sel === "all" || idx.has(sel) || (isGroupSel(sel) && idsOf(sel, meters).length > 0);
    const s = valid ? sel : "all";
    const ids = idsOf(s, meters);
    return {
      cfg, store, meters, version, refreshing, lastRefresh, refresh, dark, theme, setTheme, user, auth, prefs, setPrefs, prefsSaving, logout, markPasswordChanged, page, go,
      sel: s, ids, multi: s === "all" || isGroupSel(s), setSel, date, setDate, traffic,
      colorOf: (id) => (id === "all" || isGroupSel(id) ? (dark ? "#338ced" : "#257de0") : meterColor(idx.get(id)?.colorIndex ?? 99, dark)),
      nameOf: (id) => (id === "all" || isGroupSel(id) ? labelOf(id, meters) : idx.get(id)?.name ?? id),
    };
  }, [cfg, store, meters, version, refreshing, lastRefresh, refresh, dark, theme, setTheme, user, auth, prefs, setPrefs, prefsSaving, logout, markPasswordChanged, page, go, sel, setSel, date, traffic]);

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
