// 시안 A · 종합 대시보드 — 한 화면(스크롤 없음)에 지금 상태·최대수요·사용량·추이·계량기·알림
// 참고: LS ITC FEMS 종합대시보드(게이지·금년/당월/전월 사용량·당일 vs 전일·검침 현황·알람 이력),
//       TEMS+ 실시간 전력 사용현황(최대수요 관리 현황·시간별 사용량 비교·실시간 그래프)
import { Activity, BarChart3, Bell, Gauge, Table2, Waves } from "lucide-react";
import { useFems } from "../state";
import { ErrorBox, Spinner } from "../components/ui";
import { useDash } from "./data";
import { AlertList, EnergyTiles, HourlyCompare, MeasureTrend, MeterTable, Panel, PeakGauge } from "./parts";
import { UsagePanel } from "./UsageChart";
import { LOADING } from "./Dashboard";

export default function ViewA() {
  const { ids } = useFems();
  const q = useDash(ids);
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner label={LOADING} />;
  const d = q.data;
  return (
    <div className="grid h-[calc(100vh-76px)] min-h-[940px] grid-cols-[340px_minmax(0,1fr)_420px] gap-3">
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="에너지 현황" icon={<Activity />} accent="sky" className="shrink-0"><EnergyTiles d={d} /></Panel>
        <Panel title="최대수요 관리 (15분)" icon={<Gauge />} accent="cyan" className="flex-1"><PeakGauge d={d} height={230} /></Panel>
      </div>
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="전력 사용량" icon={<BarChart3 />} accent="blue" className="flex-[1.35]"><UsagePanel ids={ids} height="100%" /></Panel>
        <Panel title="시간별 사용량 — 오늘 · 어제 · 지난주 같은 요일" icon={<BarChart3 />} accent="violet" className="flex-1"><HourlyCompare d={d} height="100%" /></Panel>
      </div>
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="검침 현황" icon={<Table2 />} accent="indigo" className="max-h-[330px] shrink-0" bodyClass="overflow-auto"><MeterTable rows={d.rows} /></Panel>
        <Panel title="계측 추이 (최근 3시간)" icon={<Waves />} accent="teal" className="h-[330px] shrink-0"><MeasureTrend ids={ids} height={240} /></Panel>
        <Panel title="알림" icon={<Bell />} accent="rose" className="flex-1" bodyClass="overflow-auto"><AlertList alerts={d.alerts} /></Panel>
      </div>
    </div>
  );
}
