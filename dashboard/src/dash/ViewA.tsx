// 종합 대시보드 (기본 첫 화면) — 왼쪽(에너지 현황·최대수요)·오른쪽(검침·계측·알림)은 고정,
// 가운데는 사용자가 끌어서 옮기고 크기를 바꾸는 모듈 칸 (기본: 전체 1/4 + 6칸)
// 참고: LS ITC FEMS 종합대시보드, TEMS+ 실시간 전력 사용현황, Grafana·Kibana 대시보드 편집 방식
import { Activity, Bell, Gauge, Table2, Waves } from "lucide-react";
import { useFems } from "../state";
import { ErrorBox, Spinner } from "../components/ui";
import { useDash } from "./data";
import { AlertList, EnergyTiles, MeasureTrend, MeterTable, Panel, PeakGauge } from "./parts";
import Board from "./board/Board";
import { LOADING } from "./Dashboard";

export default function ViewA() {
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
      <Board />
      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="검침 현황" icon={<Table2 />} accent="indigo" className="max-h-[300px] shrink-0" bodyClass="overflow-auto"><MeterTable rows={d.rows} /></Panel>
        <Panel title="계측 추이 (최근 3시간)" icon={<Waves />} accent="teal" className="min-h-[220px] flex-1"><MeasureTrend ids={ids} height="100%" /></Panel>
        <Panel title="알림" icon={<Bell />} accent="rose" className="min-h-0 flex-1" bodyClass="overflow-auto"><AlertList alerts={d.alerts} /></Panel>
      </div>
    </div>
  );
}
