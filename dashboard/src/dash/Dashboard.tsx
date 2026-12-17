// 종합 대시보드 (기본 첫 화면) — 사용량 보기의 숫자·게이지와 설비 구성 현황의 계통도를 한 화면에
// 참고: LS ITC FEMS 종합대시보드(게이지·금년/당월/전월·당일 vs 전일·검침 현황·알람 이력),
//       TEMS+ 실시간 전력 사용현황(최대수요 관리·시간별 비교·실시간 그래프),
//       동아TG FEMS 전체 현황(계통도 위 패널별 실시간 값·실시간 부하·월간), TEMS 지도형·MyEMS 대형 화면(가운데 큰 그림 + 양옆 추이)
import { Activity, BarChart3, Bell, Gauge, LineChart, Network, PieChart, Waves } from "lucide-react";
import { useFems } from "../state";
import { ErrorBox, Spinner } from "../components/ui";
import { useDash } from "./data";
import { AlertList, EnergyTiles, HourlyCompare, MeasureTrend, MeterTable, Panel, PeakGauge, TabPanel } from "./parts";
import { DemandCompare, Diagram, MonthBars, Share } from "./plant";
import { UsagePanel } from "./UsageChart";

export const LOADING = "오늘 기록과 최근 5주 요약을 불러오는 중… (처음 한 번은 지난 기록으로 일별 요약을 만드느라 오래 걸립니다)";

export default function Dashboard() {
  const { ids } = useFems();
  const q = useDash(ids);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner label={LOADING} />;
  const d = q.data;
  return (
    // 한 화면 (1920×1080 크롬 창에 스크롤 없이). 시간별·월별·검침 현황은 탭으로 같은 자리에서 바꿔 봄
    <div className="grid h-[calc(100vh-76px)] min-h-[700px] grid-cols-[320px_minmax(0,1fr)_380px] gap-3">
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="에너지 현황" icon={<Activity />} accent="sky" className="shrink-0"><EnergyTiles d={d} /></Panel>
        <Panel title="최대수요 관리 (15분)" icon={<Gauge />} accent="cyan" className="shrink-0"><PeakGauge d={d} height={128} compact /></Panel>
        <Panel title="오늘 사용 비중" icon={<PieChart />} accent="fuchsia" className="min-h-0 flex-1" bodyClass="overflow-auto"><Share d={d} /></Panel>
      </div>

      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="계통 현황 — 지금 전력" icon={<Network />} accent="indigo" className="h-[49%] shrink-0" bodyClass="overflow-auto"><Diagram d={d} /></Panel>
        <Panel title="전력 사용량" icon={<BarChart3 />} accent="blue" className="min-h-0 flex-1"><UsagePanel ids={ids} height="100%" /></Panel>
      </div>

      <div className="flex min-h-0 flex-col gap-3">
        <TabPanel title="부하·사용량 추이" icon={<LineChart />} accent="sky" className="min-h-0 flex-[1.15]" tabs={[
          { key: "demand", label: "15분 수요", body: <DemandCompare d={d} height="100%" /> },
          { key: "hourly", label: "시간별", body: <HourlyCompare d={d} height="100%" /> },
          { key: "month", label: "월별", body: <MonthBars d={d} height="100%" /> },
        ]} />
        <Panel title="계측 추이 (최근 3시간)" icon={<Waves />} accent="teal" className="min-h-0 flex-1"><MeasureTrend ids={ids} height="100%" /></Panel>
        <TabPanel title="알림 · 검침" icon={<Bell />} accent="rose" className="min-h-0 flex-1" bodyClass="overflow-auto" tabs={[
          { key: "alerts", label: `알림 ${d.alerts.filter((a) => a.level !== "info").length || ""}`.trim(), body: <AlertList alerts={d.alerts} /> },
          { key: "meters", label: "검침 현황", body: <MeterTable rows={d.rows} compact /> },
        ]} />
      </div>
    </div>
  );
}
