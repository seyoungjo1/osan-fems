// 화면 틀: 왼쪽 남색 사이드바(즐겨찾기·모니터링·분석·관리) + 위쪽 막대(☆ 즐겨찾기·대상 선택·시각·새로고침·테마·사용자)
// 국내 FEMS(LS ITC·동아TG·TEMS+)의 남색 종합 화면 + 왼쪽 메뉴 구성(Advantech iFactory·MyEMS),
// 즐겨찾기는 국내 업무 화면(MES·ERP)의 "즐겨찾기 메뉴" 방식: 위쪽 ☆로 지금 화면(대상 포함)을 넣고 사이드바 맨 위에서 바로 열기
import { useEffect, useState } from "react";
import { ChevronsLeft, ChevronsRight, LogOut, Moon, RefreshCw, Star, Sun, UserRound, X, Zap } from "lucide-react";
import { type Page, useFems } from "./state";
import { cn } from "./components/ui";
import { DOW_KO, dow, fmtAgo, todayKst } from "./lib/kst";
import { type GroupNode, buildTree, hasGroups } from "./lib/groups";
import type { Meter } from "./lib/types";
import { type Fav, ROLE_LABEL } from "./lib/prefs";
import { useOverview } from "./overview-data";
import { ALL, NAV, type NavItem } from "./nav";
import { LOGO } from "./brand";
import { DEFAULT_BOARD_ID, currentBoard } from "./dash/board/model";
import Dashboard from "./dash/Dashboard";
import ViewA from "./dash/ViewA";
import ViewC from "./dash/ViewC";
import Usage from "./dash/Usage";
import LoadCurve from "./pages/LoadCurve";
import Peak from "./pages/Peak";
import Compare from "./pages/Compare";
import Quality from "./pages/Quality";
import Baseload from "./pages/Baseload";
import Alerts from "./pages/Alerts";
import DataPage from "./pages/DataPage";
import MetersPage from "./pages/Meters";
import Settings from "./pages/Settings";

const WIDE: Page[] = ["overview", "a", "c", "usage"]; // 화면 가득 쓰는 대시보드
/** 대상(전체·묶음·계량기)을 고르는 화면 */
const usesSel = (p: Page) => !["data", "alerts", "compare", "meters", "settings"].includes(p);

/** 지금 화면을 즐겨찾기 형식으로 (대상·종합 대시보드 칸 배치 포함) */
function useCurrentFav() {
  const { page, sel, prefs, meters, nameOf } = useFems();
  const item = ALL.find((n) => n.page === page) ?? ALL[0];
  const s = usesSel(page) ? sel : undefined;
  const board = page === "a" ? currentBoard(prefs, meters.length) : undefined;
  const label = [item.label.replace(/ \([AC]\)$/, ""), s && s !== "all" ? nameOf(s) : null, board && board.id !== DEFAULT_BOARD_ID ? board.name : null].filter(Boolean).join(" · ");
  const same = (f: Fav) => f.page === page && (f.sel ?? undefined) === s && (page !== "a" || (f.board ?? DEFAULT_BOARD_ID) === board?.id);
  return { page, sel: s, board: board?.id, label, same };
}

export default function App() {
  const { page, go, cfg, prefs, setPrefs, dark } = useFems();
  const cur = ALL.find((n) => n.page === page) ?? ALL[0];
  const ov = useOverview();
  const alertCount = ov.data?.alerts.filter((a) => a.level !== "info").length ?? 0;
  const narrow = prefs.nav === "narrow";
  const favs = prefs.favs ?? [];
  const now = useCurrentFav();

  const openFav = (f: Fav) => {
    setPrefs((p) => ({ ...p, sel: f.sel ?? p.sel, board: f.board ?? p.board }));
    go(f.page as Page);
  };

  return (
    <div className="flex min-h-full">
      {/* 사이드바는 라이트 테마에서도 남색 그대로 (국내 FEMS·업무 화면에서 흔한 구성) */}
      <aside className={cn("dark navy no-print sticky top-0 hidden h-screen shrink-0 flex-col border-r text-foreground md:flex", narrow ? "w-[64px]" : "w-[216px]")}
        style={{ background: "linear-gradient(180deg, #0b1630 0%, #081022 100%)" }}>
        <div className={cn("flex h-[60px] shrink-0 items-center gap-2.5 border-b px-3", narrow && "justify-center px-0")}>
          {LOGO
            ? <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white p-1 shadow-[0_0_18px_-6px] shadow-sky-400/60"><img src={LOGO} alt="회사 로고" className="max-h-full max-w-full object-contain" /></span>
            : <span className="flex size-9 shrink-0 items-center justify-center rounded-lg text-white shadow-[0_0_18px_-4px] shadow-sky-500/70" style={{ background: "linear-gradient(135deg, #38bdf8, #2563eb)" }}><Zap className="size-4" /></span>}
          {!narrow && (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[15px] font-bold tracking-tight">{cfg.title ?? "오산공장 FEMS"}</div>
              <div className="text-[10.5px] text-muted-foreground">공장 에너지 관리 시스템</div>
            </div>
          )}
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
          <div>
            {!narrow && <div className="mb-1 flex items-center gap-1 px-2.5 text-[10.5px] font-semibold tracking-wider text-amber-300/90"><Star className="size-3 fill-current" />즐겨찾기</div>}
            {favs.length === 0
              ? !narrow && <p className="px-2.5 text-[11px] leading-snug text-muted-foreground/80">위쪽 막대의 ☆를 누르면 지금 화면이 여기에 들어갑니다</p>
              : (
                <div className="space-y-0.5">
                  {favs.map((f) => {
                    const it = ALL.find((n) => n.page === f.page) ?? ALL[0];
                    const on = now.same(f);
                    return (
                      <div key={f.id} className="group relative">
                        <button onClick={() => openFav(f)} title={f.label}
                          className={cn("relative flex w-full items-center gap-2.5 rounded-lg py-1.5 text-[13px] font-medium transition-colors", narrow ? "justify-center px-0" : "px-2.5 pr-7",
                            on ? "bg-amber-300/12 text-white" : "text-muted-foreground hover:bg-white/5 hover:text-foreground")}>
                          <span className="relative flex size-6 shrink-0 items-center justify-center rounded-md [&>svg]:size-4" style={{ color: it.color }}>
                            {it.icon}<Star className="absolute -right-1 -top-1 !size-2.5 fill-amber-300 text-amber-300" />
                          </span>
                          {!narrow && <span className="flex-1 truncate text-left">{f.label}</span>}
                        </button>
                        {!narrow && (
                          <button onClick={() => setPrefs((p) => ({ ...p, favs: (p.favs ?? []).filter((x) => x.id !== f.id) }))} title="즐겨찾기에서 빼기"
                            className="absolute right-1.5 top-1/2 hidden size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-white/10 hover:text-foreground group-hover:flex"><X className="size-3.5" /></button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
          </div>
          {NAV.map((g) => (
            <div key={g.group}>
              {!narrow && <div className="mb-1 px-2.5 text-[10.5px] font-semibold tracking-wider text-muted-foreground/80">{g.group}</div>}
              <div className="space-y-0.5">
                {g.items.map((n) => {
                  const on = page === n.page;
                  return (
                    <button key={n.page} onClick={() => go(n.page)} title={narrow ? n.label : n.desc}
                      className={cn("relative flex w-full items-center gap-2.5 rounded-lg py-2 text-[13.5px] font-medium transition-colors", narrow ? "justify-center px-0" : "px-2.5",
                        on ? "text-white" : "text-muted-foreground hover:bg-white/5 hover:text-foreground")}
                      style={on ? { background: `linear-gradient(90deg, ${n.color}38, ${n.color}10)` } : undefined}>
                      {on && <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-full" style={{ background: n.color }} />}
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-md [&>svg]:size-4" style={{ color: on ? n.color : undefined }}>{n.icon}</span>
                      {!narrow && <span className="flex-1 truncate text-left">{n.label}</span>}
                      {n.page === "alerts" && alertCount > 0 && (
                        <span className={cn("rounded-full bg-critical px-1.5 text-[11px] font-semibold text-white", narrow && "absolute right-1 top-0.5")}>{alertCount}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
        <SideFooter narrow={narrow} onToggle={() => setPrefs((p) => ({ ...p, nav: narrow ? "wide" : "narrow" }))} />
      </aside>

      <div className={cn("flex min-w-0 flex-1 flex-col", !dark && "bg-[radial-gradient(1200px_500px_at_70%_-10%,#dbeafe_0%,transparent_60%)]")}>
        <TopBar item={cur} />
        {/* 모바일 메뉴 */}
        <div className="no-print flex gap-1 overflow-x-auto border-b bg-card px-3 py-2 md:hidden">
          {ALL.map((n) => (
            <button key={n.page} onClick={() => go(n.page)} className={cn("flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium [&>svg]:size-3.5", page === n.page ? "bg-accent text-primary" : "text-muted-foreground")}>{n.icon}{n.label}</button>
          ))}
        </div>
        <main className={cn("w-full flex-1", WIDE.includes(page) ? "p-3" : "mx-auto max-w-[1500px] space-y-4 p-4 md:p-6")}>
          {page === "overview" && <Dashboard />}
          {page === "a" && <ViewA />}
          {page === "c" && <ViewC />}
          {page === "usage" && <Usage />}
          {page === "load" && <LoadCurve />}
          {page === "peak" && <Peak />}
          {page === "compare" && <Compare />}
          {page === "quality" && <Quality />}
          {page === "baseload" && <Baseload />}
          {page === "alerts" && <Alerts />}
          {page === "data" && <DataPage />}
          {page === "meters" && <MetersPage />}
          {page === "settings" && <Settings />}
        </main>
      </div>
    </div>
  );
}

function TopBar({ item }: { item: NavItem }) {
  const { meters, sel, setSel, refresh, refreshing, lastRefresh, cfg, page, prefs, setPrefs, theme, setTheme } = useFems();
  const now = useCurrentFav();
  const fav = (prefs.favs ?? []).find(now.same);
  const toggleFav = () => setPrefs((p) => {
    const list = p.favs ?? [];
    if (fav) return { ...p, favs: list.filter((f) => f.id !== fav.id) };
    const f: Fav = { id: "f" + Date.now().toString(36), page: now.page, label: now.label };
    if (now.sel) f.sel = now.sel;
    if (now.board) f.board = now.board;
    return { ...p, favs: [...list, f] };
  });
  return (
    <header className="no-print sticky top-0 z-20 flex h-[52px] shrink-0 items-center gap-3 border-b bg-card/90 px-4 backdrop-blur">
      <span className="flex size-7 items-center justify-center rounded-md [&>svg]:size-4" style={{ background: item.color + "26", color: item.color }}>{item.icon}</span>
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-1 text-[15px] font-semibold leading-tight tracking-tight">
          {item.label}
          <button onClick={toggleFav} title={fav ? "즐겨찾기에서 빼기" : "지금 화면(대상 포함)을 즐겨찾기에 넣기"}
            className={cn("flex size-6 items-center justify-center rounded-md hover:bg-muted", fav ? "text-amber-400" : "text-muted-foreground")}>
            <Star className={cn("size-4", fav && "fill-current")} />
          </button>
        </h1>
        <p className="truncate text-[11px] text-muted-foreground">{item.desc}</p>
      </div>
      {cfg.demo && <span className="rounded border border-warning/60 bg-warning/15 px-2 py-0.5 text-xs font-bold text-text-warning">예시 데이터 (가짜 계량기)</span>}
      {usesSel(page) && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">대상
          <select value={sel} onChange={(e) => setSel(e.target.value)} className="h-8 max-w-60 rounded-md border bg-card px-2 text-[13px] text-foreground">
            {selectOptions(meters).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      )}
      <Clock />
      <span className="hidden text-xs text-muted-foreground 2xl:inline" title={new Date(lastRefresh).toLocaleString("ko-KR")}>갱신 {fmtAgo(lastRefresh)}</span>
      <button onClick={() => refresh()} disabled={refreshing} className="flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs hover:bg-muted disabled:opacity-50" title="새로고침 (1분마다 자동)">
        <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />새로고침
      </button>
      <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className="flex h-8 items-center gap-1 rounded-md border px-2 text-xs hover:bg-muted" title={theme === "dark" ? "라이트 모드로 바꾸기" : "다크 모드로 바꾸기"}>
        {theme === "dark" ? <><Sun className="size-4 text-amber-300" />라이트</> : <><Moon className="size-4 text-indigo-500" />다크</>}
      </button>
      <UserMenu />
    </header>
  );
}

function UserMenu() {
  const { user, go, logout, auth } = useFems();
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs hover:bg-muted" title="내 설정·로그아웃">
        <span className={cn("flex size-5 items-center justify-center rounded-full text-white", user.role === "admin" ? "bg-violet-500" : "bg-sky-500")}><UserRound className="size-3.5" /></span>
        <span className="max-w-24 truncate font-medium">{user.name}</span>
        <span className="text-muted-foreground">{ROLE_LABEL[user.role]}</span>
        {user.defaultPw && <span className="size-2 rounded-full bg-warning" title="처음 비밀번호 사용 중" />}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-9 z-40 w-60 rounded-lg border bg-card p-1 text-[13px] shadow-xl">
            <div className="px-2.5 py-2 text-xs text-muted-foreground">
              <div className="font-medium text-foreground">{user.name} <span className="text-muted-foreground">({user.id})</span></div>
              {ROLE_LABEL[user.role]} · {auth.kind === "server" ? "사이트 로그인" : "이 PC 화면 (보호 기능 아님)"}
              {user.defaultPw && <div className="mt-1 font-medium text-text-warning">처음 받은 비밀번호 사용 중 — 바꾸세요</div>}
            </div>
            <button onClick={() => { setOpen(false); go("settings"); }} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-muted"><UserRound className="size-4" />내 설정 · 비밀번호</button>
            <button onClick={() => logout()} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-text-critical hover:bg-muted"><LogOut className="size-4" />로그아웃</button>
          </div>
        </>
      )}
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const k = new Date(now + 9 * 3600_000);
  const d = todayKst();
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    <span className="whitespace-nowrap rounded-md bg-muted/70 px-2 py-1 text-[13px] font-semibold tabular-nums">
      {d.replace(/-/g, ".")} ({DOW_KO[dow(d)]}) <span className="text-sky-600 dark:text-sky-300">{p(k.getUTCHours())}:{p(k.getUTCMinutes())}:{p(k.getUTCSeconds())}</span>
    </span>
  );
}

const BUILD = (() => {
  const k = new Date(new Date(__BUILD_TIME__).getTime() + 9 * 3600_000);
  return `${k.getUTCMonth() + 1}/${k.getUTCDate()} ${String(k.getUTCHours()).padStart(2, "0")}:${String(k.getUTCMinutes()).padStart(2, "0")}`;
})();

function SideFooter({ narrow, onToggle }: { narrow: boolean; onToggle: () => void }) {
  const { traffic, store, prefsSaving } = useFems();
  const host = (() => { try { return new URL(store.db.base).host; } catch { return ""; } })();
  return (
    <div className="border-t p-2 text-[11px] leading-relaxed text-muted-foreground">
      {!narrow && (
        <div className="space-y-0.5 px-1.5 pb-1.5">
          <div className="truncate" title={host}>DB: {host}</div>
          <div>다운로드 {(traffic.bytes / 1024 / 1024).toFixed(2)} MB · 요청 {traffic.requests}회</div>
          <div title="이 화면 파일을 만든 시각 (한국시간)">화면 빌드 {BUILD}</div>
          {prefsSaving === "error" && <div className="text-text-critical">내 화면 설정 저장 실패 (다음에 바꿀 때 다시 시도)</div>}
          {store.writeFailed && <div className="text-text-critical">일별 요약 저장 실패 (읽기 전용으로 동작)</div>}
        </div>
      )}
      <button onClick={onToggle} className="flex w-full items-center justify-center gap-1 rounded-md py-1 hover:bg-white/5" title={narrow ? "메뉴 펼치기" : "메뉴 접기"}>
        {narrow ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" />메뉴 접기</>}
      </button>
    </div>
  );
}

/** 대상 선택: 전체 + (분류가 있으면) 대분류 › 중분류 › 소분류 묶음 + 계량기 (들여쓰기) */
function selectOptions(meters: Meter[]): { value: string; label: string }[] {
  const opts = [{ value: "all", label: `공장 전체 (${meters.length}대)` }];
  if (!hasGroups(meters)) return opts.concat(meters.map((m) => ({ value: m.id, label: m.name })));
  const walk = (nodes: GroupNode[], depth: number) => {
    for (const n of nodes) {
      opts.push({ value: n.key, label: `${"\u3000".repeat(depth)}${n.meter ? "· " : "▸ "}${n.label}${n.meter ? "" : ` (${n.ids.length}대)`}` });
      walk(n.children, depth + 1);
    }
  };
  walk(buildTree(meters), 0);
  return opts;
}
