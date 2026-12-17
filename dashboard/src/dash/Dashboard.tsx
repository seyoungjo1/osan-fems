// 종합 현황 — 시안 A(종합 대시보드)와 시안 C(설비 현황)를 합친 첫 화면
// 참고: LS ITC FEMS 종합대시보드(게이지·금년/당월/전월·당일 vs 전일·검침 현황·알람 이력),
//       TEMS+ 실시간 전력 사용현황(최대수요 관리·시간별 비교·실시간 그래프),
//       동아TG FEMS 전체 현황(계통도 위 패널별 실시간 값·실시간 부하·월간), TEMS 지도형·MyEMS 대형 화면(가운데 큰 그림 + 양옆 추이)
import { Activity, BarChart3, Bell, CalendarRange, Gauge, LineChart, Network, PieChart, Table2, Waves } from "lucide-react";
import { useFems } from "../state";
import { ErrorBox, Spinner } from "../components/ui";
import { useDash } from "./data";
import { AlertList, EnergyTiles, HourlyCompare, MeasureTrend, MeterTable, Panel, PeakGauge } from "./parts";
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
    <div className="space-y-3">
      {/* 첫 화면 (1920×1080에서 스크롤 없이) */}
      <div className="grid h-[calc(100vh-76px)] min-h-[940px] grid-cols-[330px_minmax(0,1fr)_380px] gap-3">
        <div className="flex min-h-0 flex-col gap-3">
          <Panel title="에너지 현황" icon={<Activity />} accent="sky" className="shrink-0"><EnergyTiles d={d} /></Panel>
          <Panel title="최대수요 관리 (15분)" icon={<Gauge />} accent="cyan" className="flex-1"><PeakGauge d={d} height={200} /></Panel>
          <Panel title="오늘 사용 비중" icon={<PieChart />} accent="fuchsia" className="max-h-[240px] shrink-0" bodyClass="overflow-auto"><Share d={d} /></Panel>
        </div>

        <div className="flex min-h-0 flex-col gap-3">
          <Panel title="계통 현황 — 지금 전력" icon={<Network />} accent="indigo" className="h-[440px] shrink-0" bodyClass="overflow-auto"><Diagram d={d} /></Panel>
          <Panel title="전력 사용량" icon={<BarChart3 />} accent="blue" className="flex-1"><UsagePanel ids={ids} height="100%" /></Panel>
        </div>

        <div className="flex min-h-0 flex-col gap-3">
          <Panel title="실시간 부하 (오늘 15분 수요)" icon={<LineChart />} accent="sky" className="h-[300px] shrink-0"><DemandCompare d={d} height={240} /></Panel>
          <Panel title="계측 추이 (최근 3시간)" icon={<Waves />} accent="teal" className="h-[320px] shrink-0"><MeasureTrend ids={ids} height={230} /></Panel>
          <Panel title="알림" icon={<Bell />} accent="rose" className="flex-1" bodyClass="overflow-auto"><AlertList alerts={d.alerts} /></Panel>
        </div>
      </div>

      {/* 아래로 내리면: 시간별 비교 · 월별 · 검침 현황 */}
      <div className="grid h-[340px] grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)] gap-3">
        <Panel title="시간별 사용량 — 오늘 · 어제 · 지난주 같은 요일" icon={<BarChart3 />} accent="violet"><HourlyCompare d={d} height={270} /></Panel>
        <Panel title="월별 사용량" icon={<CalendarRange />} accent="teal"><MonthBars d={d} height={270} /></Panel>
        <Panel title="검침 현황" icon={<Table2 />} accent="indigo" bodyClass="overflow-auto"><MeterTable rows={d.rows} /></Panel>
      </div>
    </div>
  );
}
