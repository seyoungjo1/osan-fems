// 설비 구성 현황 — 가운데 계통도(공장 › 대분류 › 중·소분류 › 계량기)에 지금 전력, 양옆에 추이
// 참고: 동아TG FEMS 전체 현황(단선 계통도 위 패널별 실시간 값, 왼쪽 실시간 부하·시간별 사용량, 오른쪽 금일·월간),
//       TEMS 지도형(가운데 공장 배치 + 공장별 순위·부하별 막대), MyEMS 대형 화면(가운데 큰 그림 + 양옆 KPI·추이)
// 계량기가 적으면 가운데가 비어 보임
import { Activity, BarChart3, Bell, CalendarRange, LineChart, Network, PieChart } from "lucide-react";
import { useFems } from "../state";
import { ErrorBox, Spinner } from "../components/ui";
import { useDash } from "./data";
import { AlertList, EnergyTiles, Panel } from "./parts";
import { DemandCompare, Diagram, MonthBars, Share } from "./plant";
import { UsagePanel } from "./UsageChart";
import { LOADING } from "./Dashboard";

export default function ViewC() {
  const { ids } = useFems();
  const q = useDash(ids);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner label={LOADING} />;
  const d = q.data;
  return (
    <div className="grid h-[calc(100vh-76px)] min-h-[700px] grid-cols-[330px_minmax(0,1fr)_380px] gap-3">
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="에너지 현황" icon={<Activity />} accent="sky" className="shrink-0"><EnergyTiles d={d} /></Panel>
        <Panel title="실시간 부하 (오늘 15분 수요)" icon={<LineChart />} accent="sky" className="min-h-0 flex-1"><DemandCompare d={d} height="100%" /></Panel>
      </div>
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="계통 현황 — 지금 전력" icon={<Network />} accent="indigo" className="flex-1" bodyClass="overflow-auto"><Diagram d={d} /></Panel>
        <Panel title="전력 사용량" icon={<BarChart3 />} accent="blue" className="h-[42%] shrink-0"><UsagePanel ids={ids} height="100%" compact /></Panel>
      </div>
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="오늘 사용 비중" icon={<PieChart />} accent="fuchsia" className="max-h-[260px] shrink-0" bodyClass="overflow-auto"><Share d={d} /></Panel>
        <Panel title="월별 사용량" icon={<CalendarRange />} accent="teal" className="h-[240px] shrink-0"><MonthBars d={d} height="100%" /></Panel>
        <Panel title="알림" icon={<Bell />} accent="rose" className="min-h-0 flex-1" bodyClass="overflow-auto"><AlertList alerts={d.alerts} max={10} /></Panel>
      </div>
    </div>
  );
}
