// 화면 틀: 왼쪽 남색 사이드바(모니터링·분석·관리) + 위쪽 막대(대상 선택·시각·새로고침)
// 국내 FEMS(LS ITC·동아TG·TEMS+)의 남색 종합 화면 + 왼쪽 메뉴 구성(Advantech iFactory·MyEMS)
import { type ReactNode, useEffect, useState } from "react";
import {
  Activity, BarChart3, Bell, Cable, ChevronsLeft, ChevronsRight, Database, Gauge, LayoutDashboard, LayoutGrid, MoonStar, Network, RefreshCw, Table2, Waves, Zap,
} from "lucide-react";
import { type Page, useFems } from "./state";
import { cn } from "./components/ui";
import { DOW_KO, dow, fmtAgo, todayKst } from "./lib/kst";
import { type GroupNode, buildTree, hasGroups } from "./lib/groups";
import type { Meter } from "./lib/types";
import { useOverview } from "./overview-data";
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

interface NavItem { page: Page; label: string; icon: ReactNode; desc: string; color: string }
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "모니터링", items: [
      { page: "overview", label: "종합 현황", icon: <LayoutDashboard />, color: "#38bdf8", desc: "지금 전력·계통 현황·사용량·최대수요를 한 화면에 (시안 A + C)" },
      { page: "a", label: "종합 대시보드 (A)", icon: <LayoutGrid />, color: "#3b8eea", desc: "시안 A — 게이지·사용량 현황·시간별 비교·검침 현황·알림 (LS ITC·TEMS+ 방식)" },
      { page: "c", label: "설비 현황 (C)", icon: <Network />, color: "#818cf8", desc: "시안 C — 계통도 위 계량기별 지금 전력 (동아TG 전체 현황 방식)" },
      { page: "usage", label: "사용량 조회", icon: <Table2 />, color: "#2dd4bf", desc: "단위·기간별 사용량 그래프와 대분류›중분류›소분류 표, CSV 저장" },
    ],
  },
  {
    group: "분석", items: [
      { page: "load", label: "부하 곡선", icon: <Activity />, color: "#22d3ee", desc: "1분 단위 전력과 지난날 비교" },
      { page: "peak", label: "최대수요", icon: <Gauge />, color: "#fb7185", desc: "15분 평균 수요전력의 월간 분석" },
      { page: "compare", label: "계량기 비교", icon: <BarChart3 />, color: "#a78bfa", desc: "기간별 사용량 순위와 이전 기간 대비" },
      { page: "quality", label: "전력 품질", icon: <Waves />, color: "#2dd4bf", desc: "상별 전압·전류, 불평형" },
      { page: "baseload", label: "기저부하", icon: <MoonStar />, color: "#818cf8", desc: "꺼지지 않는 부하와 수요 분포" },
    ],
  },
  {
    group: "관리", items: [
      { page: "alerts", label: "알림", icon: <Bell />, color: "#fb7185", desc: "통신·데이터·전력 이상" },
      { page: "meters", label: "설비 매핑", icon: <Cable />, color: "#38bdf8", desc: "계량기 ID ↔ 설치 위치·측정 설비 대응표, 기기 시간대 (Firebase _meta 에 저장)" },
      { page: "data", label: "데이터 관리", icon: <Database />, color: "#e879f9", desc: "용량, 내보내기, 백업·정리" },
    ],
  },
];
const ALL = NAV.flatMap((g) => g.items);
const WIDE: Page[] = ["overview", "a", "c", "usage"]; // 화면 가득 쓰는 대시보드

export default function App() {
  const { page, go, cfg } = useFems();
  const cur = ALL.find((n) => n.page === page) ?? ALL[0];
  const ov = useOverview();
  const alertCount = ov.data?.alerts.filter((a) => a.level !== "info").length ?? 0;
  const [narrow, setNarrow] = useState(() => localStorage.getItem("fems.nav") === "narrow");
  useEffect(() => { localStorage.setItem("fems.nav", narrow ? "narrow" : "wide"); }, [narrow]);

  return (
    <div className="flex min-h-full">
      <aside className={cn("no-print sticky top-0 hidden h-screen shrink-0 flex-col border-r md:flex", narrow ? "w-[64px]" : "w-[216px]")}
        style={{ background: "linear-gradient(180deg, #0b1630 0%, #081022 100%)" }}>
        <div className={cn("flex h-[52px] items-center gap-2 border-b px-3", narrow && "justify-center px-0")}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white shadow-[0_0_18px_-4px] shadow-sky-500/70" style={{ background: "linear-gradient(135deg, #38bdf8, #2563eb)" }}><Zap className="size-4" /></span>
          {!narrow && (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[15px] font-bold tracking-tight">{cfg.title ?? "오산공장 FEMS"}</div>
              <div className="text-[10px] text-muted-foreground">공장 에너지 관리 시스템</div>
            </div>
          )}
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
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
        <SideFooter narrow={narrow} onToggle={() => setNarrow(!narrow)} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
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
        </main>
      </div>
    </div>
  );
}

function TopBar({ item }: { item: NavItem }) {
  const { meters, sel, setSel, refresh, refreshing, lastRefresh, cfg, page } = useFems();
  const meterPick = !["data", "alerts", "compare", "meters"].includes(page);
  return (
    <header className="no-print sticky top-0 z-20 flex h-[52px] shrink-0 items-center gap-3 border-b bg-card/90 px-4 backdrop-blur">
      <span className="flex size-7 items-center justify-center rounded-md [&>svg]:size-4" style={{ background: item.color + "26", color: item.color }}>{item.icon}</span>
      <div className="min-w-0 flex-1">
        <h1 className="text-[15px] font-semibold leading-tight tracking-tight">{item.label}</h1>
        <p className="truncate text-[11px] text-muted-foreground">{item.desc}</p>
      </div>
      {cfg.demo && <span className="rounded border border-warning/60 bg-warning/15 px-2 py-0.5 text-xs font-bold text-text-warning">예시 데이터 (가짜 계량기)</span>}
      {meterPick && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">대상
          <select value={sel} onChange={(e) => setSel(e.target.value)} className="h-8 max-w-60 rounded-md border bg-card px-2 text-[13px] text-foreground">
            {selectOptions(meters).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      )}
      <Clock />
      <span className="hidden text-xs text-muted-foreground xl:inline" title={new Date(lastRefresh).toLocaleString("ko-KR")}>갱신 {fmtAgo(lastRefresh)}</span>
      <button onClick={() => refresh()} disabled={refreshing} className="flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs hover:bg-muted disabled:opacity-50" title="새로고침 (1분마다 자동)">
        <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />새로고침
      </button>
    </header>
  );
}

function Clock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const k = new Date(now + 9 * 3600_000);
  const d = todayKst();
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    <span className="rounded-md bg-muted/70 px-2 py-1 text-[13px] font-semibold tabular-nums">
      {d.replace(/-/g, ".")} ({DOW_KO[dow(d)]}) <span className="text-sky-300">{p(k.getUTCHours())}:{p(k.getUTCMinutes())}:{p(k.getUTCSeconds())}</span>
    </span>
  );
}

const BUILD = (() => {
  const k = new Date(new Date(__BUILD_TIME__).getTime() + 9 * 3600_000);
  return `${k.getUTCMonth() + 1}/${k.getUTCDate()} ${String(k.getUTCHours()).padStart(2, "0")}:${String(k.getUTCMinutes()).padStart(2, "0")}`;
})();

function SideFooter({ narrow, onToggle }: { narrow: boolean; onToggle: () => void }) {
  const { traffic, store } = useFems();
  const host = (() => { try { return new URL(store.db.base).host; } catch { return ""; } })();
  return (
    <div className="border-t p-2 text-[11px] leading-relaxed text-muted-foreground">
      {!narrow && (
        <div className="space-y-0.5 px-1.5 pb-1.5">
          <div className="truncate" title={host}>DB: {host}</div>
          <div>다운로드 {(traffic.bytes / 1024 / 1024).toFixed(2)} MB · 요청 {traffic.requests}회</div>
          <div title="이 화면 파일을 만든 시각 (한국시간)">화면 빌드 {BUILD}</div>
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
