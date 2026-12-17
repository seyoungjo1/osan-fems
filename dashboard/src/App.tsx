// 화면 틀: 왼쪽 메뉴 + 위쪽 막대 (shadcn/ui 대시보드 예제의 사이드바 구성)
import { type ReactNode } from "react";
import {
  Activity, BarChart3, Bell, Cable, Database, Gauge, LayoutDashboard, Moon, MoonStar, RefreshCw, Sun, Waves, Zap,
} from "lucide-react";
import { type Page, useFems } from "./state";
import { Badge, Button, cn, Select } from "./components/ui";
import { fmtAgo } from "./lib/kst";
import { buildTree, flatten, hasGroups, pathOf } from "./lib/groups";
import type { Meter } from "./lib/types";
import { useOverview } from "./overview-data";
import Overview from "./pages/Overview";
import LoadCurve from "./pages/LoadCurve";
import Peak from "./pages/Peak";
import Compare from "./pages/Compare";
import Quality from "./pages/Quality";
import Baseload from "./pages/Baseload";
import Alerts from "./pages/Alerts";
import DataPage from "./pages/DataPage";
import MetersPage from "./pages/Meters";

const NAV: { page: Page; label: string; icon: ReactNode; desc: string }[] = [
  { page: "overview", label: "개요", icon: <LayoutDashboard className="size-4" />, desc: "지금 상태와 오늘 사용량" },
  { page: "load", label: "부하 곡선", icon: <Activity className="size-4" />, desc: "1분 단위 전력과 지난날 비교" },
  { page: "peak", label: "최대수요", icon: <Gauge className="size-4" />, desc: "15분 평균 수요전력의 월간 분석" },
  { page: "compare", label: "계량기 비교", icon: <BarChart3 className="size-4" />, desc: "기간별 사용량 순위와 이전 기간 대비" },
  { page: "quality", label: "전력 품질", icon: <Waves className="size-4" />, desc: "상별 전압·전류, 불평형, 역률" },
  { page: "baseload", label: "기저부하", icon: <MoonStar className="size-4" />, desc: "꺼지지 않는 부하와 수요 분포" },
  { page: "alerts", label: "알림", icon: <Bell className="size-4" />, desc: "통신·데이터·전력 이상" },
  { page: "meters", label: "설비 매핑", icon: <Cable className="size-4" />, desc: "계량기 ID ↔ 설치 위치·측정 설비 대응표 (Firebase _meta 에 저장)" },
  { page: "data", label: "데이터 관리", icon: <Database className="size-4" />, desc: "용량, 내보내기, 백업·정리" },
];

export default function App() {
  const { page, go, cfg } = useFems();
  const cur = NAV.find((n) => n.page === page)!;
  const ov = useOverview();
  const alertCount = ov.data?.alerts.filter((a) => a.level !== "info").length ?? 0;

  return (
    <div className="flex min-h-full">
      <aside className="no-print sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r bg-card md:flex">
        <div className="flex h-14 items-center gap-2 border-b px-4">
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground"><Zap className="size-4" /></span>
          <div className="leading-tight">
            <div className="text-sm font-semibold">{cfg.title ?? "오산공장 FEMS"}</div>
            <div className="text-[11px] text-muted-foreground">공장 에너지 관리</div>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 p-2">
          {NAV.map((n) => (
            <button key={n.page} onClick={() => go(n.page)}
              className={cn("flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] font-medium transition-colors",
                page === n.page ? "bg-accent text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
              {n.icon}<span className="flex-1 text-left">{n.label}</span>
              {n.page === "alerts" && alertCount > 0 && <span className="rounded-full bg-critical px-1.5 text-[11px] font-semibold text-white">{alertCount}</span>}
            </button>
          ))}
        </nav>
        <SideFooter />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar title={cur.label} desc={cur.desc} />
        {/* 모바일 메뉴 */}
        <div className="no-print flex gap-1 overflow-x-auto border-b bg-card px-3 py-2 md:hidden">
          {NAV.map((n) => (
            <button key={n.page} onClick={() => go(n.page)} className={cn("flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium", page === n.page ? "bg-accent text-primary" : "text-muted-foreground")}>{n.icon}{n.label}</button>
          ))}
        </div>
        <main className="mx-auto w-full max-w-[1400px] flex-1 space-y-4 p-4 md:p-6">
          {page === "overview" && <Overview />}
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

function TopBar({ title, desc }: { title: string; desc: string }) {
  const { meters, sel, setSel, refresh, refreshing, lastRefresh, dark, toggleDark, cfg, page } = useFems();
  const meterPick = !["data", "alerts", "compare", "meters"].includes(page);
  return (
    <header className="no-print sticky top-0 z-20 flex min-h-14 flex-wrap items-center gap-3 border-b bg-card/85 px-4 py-2 backdrop-blur md:px-6">
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-2 text-base font-semibold tracking-tight">
          {title}
          {cfg.demo && <Badge tone="warning">데모 데이터</Badge>}
        </h1>
        <p className="truncate text-xs text-muted-foreground">{desc}</p>
      </div>
      {meterPick && (
        <Select value={sel} onChange={setSel} label="계량기"
          options={selectOptions(meters)} />
      )}
      <span className="hidden text-xs text-muted-foreground lg:inline" title={new Date(lastRefresh).toLocaleString("ko-KR")}>갱신 {fmtAgo(lastRefresh)}</span>
      <Button size="sm" onClick={() => refresh()} disabled={refreshing} title="새로고침 (1분마다 자동)">
        <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />새로고침
      </Button>
      <Button size="sm" variant="ghost" onClick={toggleDark} title="화면 밝기">{dark ? <Sun className="size-4" /> : <Moon className="size-4" />}</Button>
    </header>
  );
}

function SideFooter() {
  const { traffic, store } = useFems();
  const host = (() => { try { return new URL(store.db.base).host; } catch { return ""; } })();
  return (
    <div className="space-y-1 border-t p-3 text-[11px] leading-relaxed text-muted-foreground">
      <div className="truncate" title={host}>DB: {host}</div>
      <div>이번 접속 다운로드 {(traffic.bytes / 1024 / 1024).toFixed(2)} MB · 요청 {traffic.requests}회</div>
      {store.writeFailed && <div className="text-text-critical">일별 요약 저장 실패 (읽기 전용으로 동작)</div>}
    </div>
  );
}

/** 계량기 선택 목록: 전체 + (분류가 있으면) 대분류›중분류›소분류 묶음 + 계량기 */
function selectOptions(meters: Meter[]) {
  const opts: { value: string; label: string; group?: string }[] = [{ value: "all", label: `전체 (${meters.length}대 합계)` }];
  if (!hasGroups(meters)) return opts.concat(meters.map((m) => ({ value: m.id, label: m.name })));
  const flat = flatten(buildTree(meters));
  for (const n of flat) if (n.level < 3) opts.push({ value: n.key, label: `${"\u3000".repeat(n.level)}${n.label} (${n.ids.length}대)`, group: "묶음 합계" });
  for (const n of flat) if (n.level === 3) opts.push({ value: n.key, label: n.label, group: "계량기 · " + pathOf(n.meter!)[0] });
  return opts;
}
