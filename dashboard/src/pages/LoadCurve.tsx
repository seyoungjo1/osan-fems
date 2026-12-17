// 부하 곡선: 1분 단위 전력(kW). 전체 = 계량기별 쌓기, 계량기 하나 = 상별 쌓기
// 비교 선(어제 / 지난주 같은 요일) — Home Assistant 에너지 대시보드 "Compare data", OED 비교 그래프 참고
// 드래그 확대·슬라이더 — Grafana 패널 확대 방식을 ECharts dataZoom으로 구현
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useAsync, useFems } from "../state";
import { Button, Card, CardBody, CardHeader, DateInput, Empty, ErrorBox, Legend, Note, Segmented, Spinner, fmt } from "../components/ui";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { type MinuteSeries, kwSeries, sumSeries } from "../lib/energy";
import { MINUTES, addDays, fmtDateKo, minuteLabel, todayKst } from "../lib/kst";
import { phaseColors } from "../lib/palette";
import { downloadCsv } from "../lib/csv";

type Cmp = "none" | "yesterday" | "week";

export default function LoadCurve() {
  const { store, meters, sel, date, setDate, colorOf, nameOf, version, dark } = useFems();
  const [cmp, setCmp] = useState<Cmp>("yesterday");
  const { ids } = useFems();
  const multi = ids.length > 1;
  const cmpDate = cmp === "yesterday" ? addDays(date, -1) : cmp === "week" ? addDays(date, -7) : null;
  const today = todayKst();

  const st = useAsync(async () => {
    const cur = await Promise.all(ids.map((id) => store.series(id, date)));
    const prev = cmpDate ? await Promise.all(ids.map((id) => store.series(id, cmpDate))) : null;
    return { cur, prev };
  }, [store, ids.join(","), date, cmpDate, date === today ? version : 0]);

  const option = useMemo(() => (st.data ? buildOpt(st.data.cur, st.data.prev, ids, sel, colorOf, nameOf, cmpDate) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [st.data, dark, sel]);

  const stats = useMemo(() => {
    if (!st.data) return null;
    const tot = kwSeries(sumSeries(st.data.cur.map((s) => s.e)));
    const vals = tot.filter((x): x is number => x !== null);
    if (!vals.length) return null;
    const max = Math.max(...vals), maxI = tot.indexOf(max);
    return { max, maxI, min: Math.min(...vals), avg: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length };
  }, [st.data]);

  const legend = multi
    ? meters.map((m) => ({ name: m.name, color: colorOf(m.id) }))
    : ["A상", "B상", "C상"].map((n, i) => ({ name: n, color: phaseColors(dark)[i] }));
  if (cmpDate) legend.push({ name: `${cmp === "yesterday" ? "어제" : "지난주 같은 요일"} (${cmpDate.slice(5)}) 합계`, color: "#8a8a8a", dashed: true } as never);

  return (
    <Card>
      <CardHeader title={`1분 전력 — ${fmtDateKo(date)}`} desc={multi ? "계량기별로 쌓은 합계 (kW = 1분 사용량 Wh × 60 ÷ 1000)" : `${nameOf(sel)} — 상별로 쌓음`}
        action={<>
          <Button size="sm" variant="ghost" onClick={() => setDate(addDays(date, -1))} title="전날"><ChevronLeft className="size-4" /></Button>
          <DateInput value={date} onChange={setDate} max={today} />
          <Button size="sm" variant="ghost" onClick={() => setDate(addDays(date, 1))} disabled={date >= today} title="다음날"><ChevronRight className="size-4" /></Button>
          <Segmented size="sm" value={cmp} onChange={setCmp} options={[{ value: "none", label: "비교 없음" }, { value: "yesterday", label: "전날" }, { value: "week", label: "지난주" }]} />
          <Button size="sm" disabled={!st.data} onClick={() => st.data && exportMinutes(st.data.cur, ids, nameOf, date)}><Download className="size-3.5" />CSV</Button>
        </>} />
      <CardBody className="space-y-3">
        <Legend items={legend} />
        {st.error ? <ErrorBox error={st.error} /> : !st.data ? <Spinner /> : stats === null ? <Empty>이 날짜에는 1분 기록이 없습니다</Empty> : <EChart height={380} option={option!} />}
        {stats && (
          <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <Stat label="1분 최대" value={`${fmt(stats.max, 1)} kW`} sub={minuteLabel(stats.maxI)} />
            <Stat label="1분 최소" value={`${fmt(stats.min, 1)} kW`} />
            <Stat label="평균" value={`${fmt(stats.avg, 1)} kW`} />
            <Stat label="기록" value={`${stats.n.toLocaleString()} / ${MINUTES.toLocaleString()}분`} sub={stats.n < MINUTES && date < today ? "빈 구간은 선이 끊겨 보입니다" : undefined} />
          </div>
        )}
        <Note>그래프를 드래그하거나 아래 막대로 범위를 좁혀 볼 수 있습니다. 기록이 없는 분은 0으로 채우지 않고 비워 둡니다.</Note>
      </CardBody>
    </Card>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="rounded-lg bg-muted/60 px-3 py-2"><div className="text-xs text-muted-foreground">{label}</div><div className="font-semibold tabular-nums">{value}</div>{sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}</div>;
}

function buildOpt(cur: MinuteSeries[], prev: MinuteSeries[] | null, ids: string[], _sel: string, colorOf: (id: string) => string, nameOf: (id: string) => string, cmpDate: string | null): Option {
  const { base, ax } = chartTheme();
  const x = Array.from({ length: MINUTES }, (_, i) => minuteLabel(i));
  const series: object[] = [];
  const pc = phaseColors();
  const multi = ids.length > 1;
  if (multi) {
    cur.forEach((s, k) => series.push({
      name: nameOf(ids[k]), type: "line", stack: "t", symbol: "none", connectNulls: false, data: kwSeries(s.e),
      lineStyle: { width: 1, color: colorOf(ids[k]) }, areaStyle: { color: colorOf(ids[k]), opacity: 0.55 }, itemStyle: { color: colorOf(ids[k]) },
    }));
  } else {
    const s = cur[0];
    (["ea", "eb", "ec"] as const).forEach((k, i) => series.push({
      name: ["A상", "B상", "C상"][i], type: "line", stack: "t", symbol: "none", data: kwSeries(s[k]),
      lineStyle: { width: 1, color: pc[i] }, areaStyle: { color: pc[i], opacity: 0.55 }, itemStyle: { color: pc[i] },
    }));
  }
  if (prev && cmpDate) {
    series.push({ name: `${cmpDate} 합계`, type: "line", symbol: "none", data: kwSeries(sumSeries(prev.map((s) => s.e))), lineStyle: { width: 1.5, color: "#8a8a8a", type: "dashed" }, itemStyle: { color: "#8a8a8a" }, z: 5 });
  }
  return {
    ...base,
    grid: { ...base.grid, bottom: 52 },
    tooltip: { ...base.tooltip, valueFormatter: (v: number) => (v == null ? "–" : fmt(v, 1) + " kW") },
    xAxis: { type: "category", data: x, boundaryGap: false, ...ax, axisLabel: { ...ax.axisLabel, interval: 119 } },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    dataZoom: [{ type: "inside", zoomOnMouseWheel: "ctrl" }, { type: "slider", height: 22, bottom: 8, borderColor: "transparent", textStyle: { color: ax.axisLabel.color } }],
    series,
  };
}

function exportMinutes(cur: MinuteSeries[], ids: string[], nameOf: (id: string) => string, date: string) {
  const head = ["날짜", "시각"];
  ids.forEach((id) => head.push(`${nameOf(id)} kW`, `${nameOf(id)} Wh`, `${nameOf(id)} VARh`, `${nameOf(id)} Va`, `${nameOf(id)} Vb`, `${nameOf(id)} Vc`, `${nameOf(id)} Ia`, `${nameOf(id)} Ib`, `${nameOf(id)} Ic`));
  const rows: (string | number | null)[][] = [];
  for (let i = 0; i < MINUTES; i++) {
    if (cur.every((s) => s.e[i] === null)) continue;
    const r: (string | number | null)[] = [date, minuteLabel(i)];
    cur.forEach((s) => r.push(s.e[i] === null ? null : +(s.e[i]! * 0.06).toFixed(3), s.e[i], s.q[i], s.va[i], s.vb[i], s.vc[i], s.ia[i], s.ib[i], s.ic[i]));
    rows.push(r);
  }
  downloadCsv(`fems_1분_${date}.csv`, head, rows);
}
