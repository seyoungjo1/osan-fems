// 사용량 보기 — 처음 만든 시안 A 그대로: 왼쪽 에너지 현황·최대수요, 가운데 전력 사용량 그래프·시간별 비교(고정),
// 오른쪽 검침·계측·알림. 가운데를 사용자별로 바꾸는 화면은 종합 대시보드
// 참고: LS ITC FEMS 종합대시보드(게이지·금년/당월/전월 사용량·당일 vs 전일·검침 현황·알람 이력),
//       TEMS+ 실시간 전력 사용현황(최대수요 관리 현황·시간별 사용량 비교·실시간 그래프)
import { Activity, BarChart3, Bell, Gauge, Table2, Waves } from "lucide-react";
import { useFems } from "../state";
import { ErrorBox, Spinner } from "../components/ui";
import { LOADING, useDash } from "./data";
import { AlertList, EnergyTiles, HourlyCompare, MeasureTrend, MeterTable, Panel, PeakGauge } from "./parts";
import { UsagePanel } from "./UsageChart";

export default function ViewUsage() {
  const { ids } = useFems();
  const q = useDash(ids);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner label={LOADING} />;
  const d = q.data;
  return (
    <div className="grid h-[calc(100vh-76px)] min-h-[700px] grid-cols-[300px_minmax(0,1fr)_350px] gap-3">
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="에너지 현황" icon={<Activity />} accent="sky" className="shrink-0"><EnergyTiles d={d} /></Panel>
        <Panel title="최대수요 관리 (15분)" icon={<Gauge />} accent="cyan" className="min-h-0 flex-1"><PeakGauge d={d} height={190} /></Panel>
      </div>
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="전력 사용량" icon={<BarChart3 />} accent="blue" className="min-h-0 flex-[1.35]"><UsagePanel ids={ids} height="100%" /></Panel>
        <Panel title="시간별 사용량 — 오늘 · 어제 · 지난주 같은 요일" icon={<BarChart3 />} accent="violet" className="min-h-0 flex-1"><HourlyCompare d={d} height="100%" /></Panel>
      </div>
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="검침 현황" icon={<Table2 />} accent="indigo" className="max-h-[300px] shrink-0" bodyClass="overflow-auto"><MeterTable rows={d.rows} /></Panel>
        <Panel title="계측 추이 (최근 3시간)" icon={<Waves />} accent="teal" className="min-h-[220px] flex-1"><MeasureTrend ids={ids} height="100%" /></Panel>
        <Panel title="알림" icon={<Bell />} accent="rose" className="min-h-0 flex-1" bodyClass="overflow-auto"><AlertList alerts={d.alerts} /></Panel>
      </div>
    </div>
  );
}
