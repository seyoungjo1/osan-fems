// 전력 품질: 상별 전압·전류(1분), 15분 역률·전류 불평형, 월간 상별 사용량
// phasewatch(Shelly Pro 3EM 대시보드)의 전압 범위 밴드·상별 색·일별 상별 쌓은 막대,
// Schneider EcoStruxure PME의 불평형 추세, 한전 파워플래너의 유·무효전력/역률 조회를 참고
import { useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAsync, useFems } from "../state";
import { Button, Card, CardBody, CardHeader, DateInput, Empty, ErrorBox, Kpi, Legend, Note, Select, Spinner, fmt, pct } from "../components/ui";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { type MinuteSeries, powerFactor, unbalance } from "../lib/energy";
import { PF_REF, UB_REF, nominalVoltage, voltageBand } from "../lib/analysis";
import { MINUTES, SLOTS, addDays, dateRange, fmtDateKo, isWeekend, minuteLabel, monthFirst, slotLabel, slotStart, todayKst } from "../lib/kst";
import { phaseColors } from "../lib/palette";
import type { DaySummary } from "../lib/types";

const PH = ["A상", "B상", "C상"];

export default function Quality() {
  const { store, meters, sel, setSel, date, setDate, version, dark } = useFems();
  const today = todayKst();
  const id = sel === "all" ? meters[0]?.id : sel;

  const st = useAsync(async () => {
    if (!id) return null;
    const s = await store.series(id, date);
    const ym = date.slice(0, 7);
    const sums = await store.summaries(id, monthFirst(ym), date);
    return { s, sums };
  }, [store, id, date, date === today ? version : 0]);

  const v = useMemo(() => {
    const s = st.data?.s;
    if (!s || !s.n) return null;
    const vs = [s.va, s.vb, s.vc].flat().filter((x): x is number => x !== null && x > 0);
    const vavg = vs.reduce((a, b) => a + b, 0) / (vs.length || 1);
    const nom = nominalVoltage(vavg);
    const band = voltageBand(nom);
    const out = vs.filter((x) => x < band[0] || x > band[1]).length;
    // 15분 역률·불평형
    const pf: (number | null)[] = [], ub: (number | null)[] = [];
    for (let k = 0; k < SLOTS; k++) {
      let p = 0, q = 0, n = 0, us = 0, un = 0;
      for (let i = k * 15; i < k * 15 + 15; i++) {
        if (s.e[i] !== null) { p += s.e[i]!; q += s.q[i] ?? 0; n++; }
        const a = s.ia[i], b = s.ib[i], c = s.ic[i];
        if (a !== null && b !== null && c !== null && (a + b + c) / 3 >= 1) { us += unbalance(a, b, c); un++; }
      }
      const f = n ? powerFactor(p, q) : null;
      pf.push(f === null ? null : +(f * 100).toFixed(2));
      ub.push(un ? +(us / un).toFixed(2) : null);
    }
    let P = 0, Q = 0; for (let i = 0; i < MINUTES; i++) if (s.e[i] !== null) { P += s.e[i]!; Q += s.q[i] ?? 0; }
    const dayPf = powerFactor(P, Q);
    const ubv = ub.filter((x): x is number => x !== null);
    const iMax = [s.ia, s.ib, s.ic].map((a) => Math.max(0, ...a.filter((x): x is number => x !== null)));
    return { s, nom, band, out, total: vs.length, vmin: Math.min(...vs), vmax: Math.max(...vs), pf, ub, dayPf, ubAvg: ubv.length ? ubv.reduce((a, b) => a + b, 0) / ubv.length : null, ubMax: ubv.length ? Math.max(...ubv) : null, iMax };
  }, [st.data]);

  const opts = useMemo(() => {
    if (!v || !st.data) return null;
    const pc = phaseColors(dark);
    return {
      volt: lineOpt(v.s, ["va", "vb", "vc"], "V", pc, v.band),
      cur: lineOpt(v.s, ["ia", "ib", "ic"], "A", pc, null),
      pf: slotOpt(v.pf, "역률 %", PF_REF * 100, "#257de0", [60, 100]),
      ub: slotOpt(v.ub, "불평형 %", UB_REF, "#f47230", null),
      month: monthOpt(st.data.sums, date, pc),
    };
  }, [v, st.data, dark, date]);

  const head = (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={id ?? ""} onChange={setSel} label="계량기" options={meters.map((m) => ({ value: m.id, label: m.name }))} />
      <Button size="sm" variant="ghost" onClick={() => setDate(addDays(date, -1))}><ChevronLeft className="size-4" /></Button>
      <DateInput value={date} onChange={setDate} max={today} />
      <Button size="sm" variant="ghost" onClick={() => setDate(addDays(date, 1))} disabled={date >= today}><ChevronRight className="size-4" /></Button>
      <span className="text-sm text-muted-foreground">{fmtDateKo(date)}{sel === "all" ? " · 전력 품질은 계량기 하나씩 봅니다" : ""}</span>
    </div>
  );
  if (!id) return <Empty>계량기가 없습니다</Empty>;
  if (st.error) return <>{head}<ErrorBox error={st.error} /></>;
  if (!st.data) return <>{head}<Spinner /></>;
  if (!v || !opts) return <>{head}<Empty>이 날짜에는 1분 기록이 없습니다</Empty></>;
  const pc = phaseColors(dark);

  return (
    <>
      {head}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="전압 범위 (1분 평균)" value={`${fmt(v.vmin, 1)}~${fmt(v.vmax, 1)}`} unit="V" tone={v.out ? "warning" : undefined}
          sub={<span>기준 {v.nom}V ({v.band[0]}~{v.band[1]}V) · 벗어난 값 {v.out}건</span>} />
        <Kpi label="하루 역률" value={v.dayPf === null ? "–" : fmt(v.dayPf * 100, 1)} unit="%" tone={v.dayPf !== null && v.dayPf < PF_REF ? "warning" : undefined} sub={<span>지상 무효전력량 기준 · 참고 {PF_REF * 100}%</span>} />
        <Kpi label="전류 불평형 평균" value={pct(v.ubAvg, 1)} tone={v.ubAvg !== null && v.ubAvg > UB_REF ? "warning" : undefined} sub={<span>15분 최대 {pct(v.ubMax, 1)} · 참고 {UB_REF}%</span>} />
        <Kpi label="상별 최대 전류 (1분 평균)" value={v.iMax.map((x) => fmt(x, 0)).join(" / ")} unit="A" sub={<span>A / B / C상</span>} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="상별 전압" desc={`1분 평균. 회색 띠 = 허용 범위 ${v.band[0]}~${v.band[1]}V`} action={<Legend items={PH.map((n, i) => ({ name: n, color: pc[i] }))} />} />
          <CardBody><EChart height={260} option={opts.volt} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="상별 전류" desc="1분 평균" action={<Legend items={PH.map((n, i) => ({ name: n, color: pc[i] }))} />} />
          <CardBody><EChart height={260} option={opts.cur} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="15분 역률" desc={`P ÷ √(P² + Q²). 점선 = 참고 기준 ${PF_REF * 100}%`} />
          <CardBody><EChart height={220} option={opts.pf} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="15분 전류 불평형률" desc={`평균에서 가장 먼 상의 차이 ÷ 평균. 평균 전류 1A 미만 구간 제외 · 점선 = 참고 ${UB_REF}%`} />
          <CardBody><EChart height={220} option={opts.ub} /></CardBody>
        </Card>
      </div>
      <Card>
        <CardHeader title={`${date.slice(0, 7)} 일별 상별 사용량`} desc="상별 사용량 차이가 크면 단상 부하가 한 상에 몰린 것" action={<Legend items={PH.map((n, i) => ({ name: n, color: pc[i] }))} />} />
        <CardBody><EChart height={240} option={opts.month} /></CardBody>
      </Card>
      <Note>
        허용 전압: 표준전압 220V는 ±13V(전기사업법 시행규칙의 표준전압·허용오차), 그 밖의 전압은 ±6%를 참고값으로 씁니다. 공칭전압은 측정 평균에 가장 가까운 표준값으로 자동 판정합니다.
        역률 {PF_REF * 100}%·불평형 {UB_REF}%는 점검 참고값이며 요금·법정 기준으로 쓰지 않습니다.
      </Note>
    </>
  );
}

function lineOpt(s: MinuteSeries, keys: ("va" | "vb" | "vc" | "ia" | "ib" | "ic")[], unit: string, colors: string[], band: [number, number] | null): Option {
  const { base, ax } = chartTheme();
  const x = Array.from({ length: MINUTES }, (_, i) => minuteLabel(i));
  return {
    ...base,
    grid: { ...base.grid, bottom: 44 },
    tooltip: { ...base.tooltip, valueFormatter: (v: number) => (v == null ? "–" : fmt(v, 1) + " " + unit) },
    xAxis: { type: "category", data: x, boundaryGap: false, ...ax, axisLabel: { ...ax.axisLabel, interval: 179 } },
    yAxis: { type: "value", scale: true, name: unit, nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    dataZoom: [{ type: "inside", zoomOnMouseWheel: "ctrl" }, { type: "slider", height: 18, bottom: 6, borderColor: "transparent", textStyle: { color: ax.axisLabel.color } }],
    series: keys.map((k, i) => ({
      name: PH[i], type: "line", symbol: "none", data: s[k], lineStyle: { width: 1.2, color: colors[i] }, itemStyle: { color: colors[i] },
      markArea: i === 0 && band ? { silent: true, itemStyle: { color: "#8a8a8a", opacity: 0.1 }, data: [[{ yAxis: band[0] }, { yAxis: band[1] }]] } : undefined,
    })),
  };
}

function slotOpt(vals: (number | null)[], name: string, ref: number, color: string, range: [number, number] | null): Option {
  const { base, ax } = chartTheme();
  return {
    ...base,
    tooltip: { ...base.tooltip, formatter: (ps: { dataIndex: number; value: number }[]) => `${slotLabel(ps[0].dataIndex)}<br/><b>${name} ${fmt(ps[0].value, 1)}</b>` },
    xAxis: { type: "category", data: Array.from({ length: SLOTS }, (_, i) => slotStart(i)), ...ax, axisLabel: { ...ax.axisLabel, interval: 11 } },
    yAxis: { type: "value", ...(range ? { min: (v: { min: number }) => Math.min(range[0], Math.floor(v.min / 5) * 5), max: range[1] } : {}), ...ax },
    series: [{
      type: "line", data: vals, symbol: "circle", symbolSize: 4, connectNulls: false, lineStyle: { color, width: 2 }, itemStyle: { color },
      markLine: { silent: true, symbol: "none", lineStyle: { color: "#8a8a8a", type: "dashed" }, label: { color: ax.axisLabel.color, fontSize: 10, formatter: `참고 ${ref}%` }, data: [{ yAxis: ref }] },
    }],
  };
}

function monthOpt(sums: Record<string, DaySummary>, date: string, colors: string[]): Option {
  const { base, ax, card } = chartTheme();
  const days = dateRange(monthFirst(date.slice(0, 7)), date);
  return {
    ...base,
    tooltip: { ...base.tooltip, axisPointer: { type: "shadow" }, valueFormatter: (v: number) => (v == null ? "–" : fmt(v, 1) + " kWh") },
    xAxis: { type: "category", data: days.map((d) => `${Number(d.slice(8))}${isWeekend(d) ? "*" : ""}`), ...ax, name: "", axisLabel: { ...ax.axisLabel, formatter: (x: string, i: number) => `${x.replace("*", "")}${i === 0 ? "일" : ""}` } },
    yAxis: { type: "value", name: "kWh", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [0, 1, 2].map((p) => ({
      name: PH[p], type: "bar", stack: "ph", barMaxWidth: 22,
      data: days.map((d) => sums[d]?.ph?.[p] ?? null),
      itemStyle: { color: colors[p], borderColor: card, borderWidth: 1 },
      tooltip: { valueFormatter: (v: number) => fmt(v, 1) + " kWh" },
    })),
  };
}
