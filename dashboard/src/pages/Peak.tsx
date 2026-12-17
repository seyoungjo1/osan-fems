// 최대수요: 15분 평균 수요전력의 월간 분석
// 15분 = 한전 고압 자동검침·최대수요 산정 단위 (README 3장). 요금 계산은 하지 않음.
// 일×시간 히트맵 — Grafana heatmap / OED 3D(일×시간) / phasewatch 시간대 프로파일 참고
// 부하 지속 곡선, 피크 순간 계량기별 기여도 — 국내 FEMS 피크 관리 화면 구성 참고
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAsync, useFems } from "../state";
import { Badge, Button, Card, CardBody, CardHeader, DateInput, Empty, ErrorBox, Kpi, Note, Spinner, Table, fmt, pct } from "../components/ui";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { demandOf, mergeSummaries } from "../lib/energy";
import { durationCurve } from "../lib/analysis";
import { DOW_KO, SLOTS, addMonths, dateRange, dow, isWeekend, monthFirst, monthLast, slotLabel, slotStart, todayKst } from "../lib/kst";
import type { DaySummary } from "../lib/types";
import { SEQ_BLUE } from "../lib/palette";

export default function Peak() {
  const { store, meters, sel, nameOf, colorOf, version, dark } = useFems();
  const today = todayKst();
  const [ym, setYm] = useState(today.slice(0, 7));
  const ids = sel === "all" ? meters.map((m) => m.id) : [sel];

  const st = useAsync(async () => {
    const from = monthFirst(addMonths(ym, -1)), to = monthLast(ym) < today ? monthLast(ym) : today;
    const per = await store.allSummaries(from, to, ids);
    const byDate: Record<string, DaySummary> = {};
    for (const d of dateRange(from, to)) {
      const t = mergeSummaries(ids.map((id) => per[id]?.[d]).filter((x): x is DaySummary => !!x));
      if (t) byDate[d] = t;
    }
    return { per, byDate };
  }, [store, ids.join(","), ym, ym === today.slice(0, 7) ? version : 0]);

  const v = useMemo(() => {
    if (!st.data) return null;
    const { byDate, per } = st.data;
    const days = dateRange(monthFirst(ym), monthLast(ym) < today ? monthLast(ym) : today);
    const cur = days.map((d) => byDate[d]).filter(Boolean);
    const prevDays = dateRange(monthFirst(addMonths(ym, -1)), monthLast(addMonths(ym, -1)));
    const peakOf = (ds: string[]) => {
      let best: { kw: number; d: string; i: number } | null = null;
      for (const d of ds) { const s = byDate[d]; if (s?.pk !== undefined && (!best || s.pk > best.kw)) best = { kw: s.pk, d, i: s.pki! }; }
      return best;
    };
    const pk = peakOf(days), ppk = peakOf(prevDays);
    const kwh = cur.reduce((a, s) => a + s.kwh, 0), mins = cur.reduce((a, s) => a + s.n, 0);
    const avgKw = mins ? kwh / (mins / 60) : null;
    const dailyPk = cur.map((s) => s.pk).filter((x): x is number => x !== undefined);
    // 상위 15분 구간 10개 (구간마다 계량기별 기여)
    const slots: { d: string; i: number; kw: number }[] = [];
    for (const d of days) {
      const s = byDate[d];
      if (s) demandOf(s).forEach((kw, i) => kw !== null && slots.push({ d, i, kw }));
    }
    slots.sort((a, b) => b.kw - a.kw);
    const top = slots.slice(0, 10).map((x) => ({ ...x, parts: ids.map((id) => ({ id, kw: (per[id]?.[x.d]?.d?.[x.i] ?? 0) * 4 })) }));
    return { days, pk, ppk, avgKw, lf: pk && avgKw ? (avgKw / pk.kw) * 100 : null, avgDailyPk: dailyPk.length ? dailyPk.reduce((a, b) => a + b, 0) / dailyPk.length : null, top, cur, coveredDays: cur.length };
  }, [st.data, ym, today, ids.join(",")]);

  const opts = useMemo(() => (v && st.data ? { daily: dailyOpt(v.days, st.data.byDate, colorOf(sel)), heat: heatOpt(v.days, st.data.byDate), dur: durOpt(durationCurve(v.cur), colorOf(sel)) } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [v, dark]);

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="ghost" onClick={() => setYm(addMonths(ym, -1))} title="전월"><ChevronLeft className="size-4" /></Button>
      <DateInput type="month" value={ym} onChange={setYm} max={today.slice(0, 7)} />
      <Button size="sm" variant="ghost" onClick={() => setYm(addMonths(ym, 1))} disabled={ym >= today.slice(0, 7)} title="다음 달"><ChevronRight className="size-4" /></Button>
      <span className="text-sm text-muted-foreground">{sel === "all" ? "전체 합계" : nameOf(sel)}{v ? ` · 기록 있는 날 ${v.coveredDays}/${v.days.length}일 기준` : ""}</span>
    </div>
  );

  if (st.error) return <>{header}<ErrorBox error={st.error} /></>;
  if (!v || !opts) return <>{header}<Spinner label="월간 요약을 불러오는 중…" /></>;
  if (!v.cur.length) return <>{header}<Empty>이 달에는 기록이 없습니다</Empty></>;
  const chg = v.pk && v.ppk ? ((v.pk.kw - v.ppk.kw) / v.ppk.kw) * 100 : null;

  return (
    <>
      {header}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="월 최대수요 (15분)" value={fmt(v.pk?.kw, 1)} unit="kW" sub={v.pk ? <span>{v.pk.d.slice(5).replace("-", "/")} ({DOW_KO[dow(v.pk.d)]}) {slotLabel(v.pk.i)}</span> : null} />
        <Kpi label="전월 최대수요" value={fmt(v.ppk?.kw, 1)} unit="kW" delta={chg !== null ? { text: `이번 달 ${chg >= 0 ? "+" : ""}${fmt(chg, 1)}%`, good: chg <= 0 } : undefined} sub={v.ppk ? <span>{v.ppk.d.slice(5).replace("-", "/")} {slotStart(v.ppk.i)}</span> : <span>기록 없음</span>} />
        <Kpi label="일 최대수요 평균" value={fmt(v.avgDailyPk, 1)} unit="kW" sub={<span>하루 최대치들의 평균</span>} />
        <Kpi label="월 부하율" value={pct(v.lf, 1)} sub={<span>평균 {fmt(v.avgKw, 1)}kW ÷ 최대 {fmt(v.pk?.kw, 1)}kW</span>} />
      </div>

      <Card>
        <CardHeader title="일별 최대수요" desc="막대 = 그날 15분 최대 수요전력, 선 = 그날 평균 전력. 가장 높은 날 진하게 · 주말은 연하게" />
        <CardBody><EChart height={260} option={opts.daily} /></CardBody>
      </Card>

      <Card>
        <CardHeader title="15분 수요 히트맵" desc="가로 = 시각(15분), 세로 = 날짜. 진할수록 수요가 큼 · 빈칸은 기록 없음" />
        <CardBody><EChart height={Math.max(260, v.days.length * 16 + 70)} option={opts.heat} /></CardBody>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="부하 지속 곡선" desc="이 달 15분 수요를 큰 순서로 늘어놓은 것. 왼쪽 끝이 뾰족할수록 짧은 피크를 줄일 여지가 큼" />
          <CardBody><EChart height={280} option={opts.dur} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="상위 15분 구간 10개" desc={sel === "all" ? "그 구간의 계량기별 수요 (피크를 만든 설비 찾기)" : "이 계량기의 가장 높은 구간"} />
          <CardBody className="px-0">
            <Table>
              <thead><tr><th>#</th><th>일시</th><th className="text-right!">수요</th>{sel === "all" && <th>계량기별</th>}</tr></thead>
              <tbody>
                {v.top.map((t, k) => (
                  <tr key={k}>
                    <td className="text-muted-foreground">{k + 1}</td>
                    <td className="whitespace-nowrap">{t.d.slice(5).replace("-", "/")} ({DOW_KO[dow(t.d)]}) {slotLabel(t.i)} {isWeekend(t.d) && <Badge tone="outline">주말</Badge>}</td>
                    <td className="text-right font-medium tabular-nums">{fmt(t.kw, 1)} kW</td>
                    {sel === "all" && (
                      <td className="min-w-48">
                        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted" title={t.parts.map((p) => `${nameOf(p.id)} ${fmt(p.kw, 1)}kW`).join("\n")}>
                          {t.parts.map((p) => <div key={p.id} style={{ width: `${(p.kw / t.kw) * 100}%`, background: colorOf(p.id) }} className="h-full border-r-2 border-card last:border-0" />)}
                        </div>
                        <div className="mt-1 truncate text-[11px] text-muted-foreground">{[...t.parts].sort((a, b) => b.kw - a.kw).slice(0, 2).map((p) => `${nameOf(p.id)} ${fmt(p.kw, 0)}kW`).join(" · ")}</div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      </div>
      <Note>15분 수요전력 = 15분 동안의 사용량(kWh) × 4. 15분이 모두 기록된 구간만 최대수요 후보로 씁니다 (기록이 빠진 구간은 실제보다 작게 계산되므로).</Note>
    </>
  );
}

function dailyOpt(days: string[], byDate: Record<string, DaySummary>, color: string): Option {
  const { base, ax } = chartTheme();
  const pk = days.map((d) => byDate[d]?.pk ?? null);
  const max = Math.max(0, ...pk.map((x) => x ?? 0));
  return {
    ...base,
    tooltip: {
      ...base.tooltip, formatter: (ps: { dataIndex: number }[]) => {
        const d = days[ps[0].dataIndex], s = byDate[d];
        if (!s) return `<b>${d}</b><br/>기록 없음`;
        return `<b>${d} (${DOW_KO[dow(d)]})</b><br/>최대수요 ${fmt(s.pk, 1)} kW${s.pki !== undefined ? ` · ${slotLabel(s.pki)}` : ""}<br/>평균 ${fmt(s.kwh / (s.n / 60), 1)} kW · 사용량 ${fmt(s.kwh, 0)} kWh<br/>기록 ${s.n}/1440분`;
      },
    },
    xAxis: { type: "category", data: days.map((d) => `${Number(d.slice(8))}`), ...ax, axisLabel: { ...ax.axisLabel, formatter: (x: string, i: number) => (isWeekend(days[i]) ? `{w|${x}}` : x), rich: { w: { color: "#e24d4d" } } } },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [
      { type: "bar", barMaxWidth: 22, data: days.map((d, i) => ({ value: pk[i], itemStyle: { color, opacity: pk[i] === max ? 1 : isWeekend(d) ? 0.3 : 0.6, borderRadius: [3, 3, 0, 0] } })) },
      { type: "line", symbol: "circle", symbolSize: 5, data: days.map((d) => { const s = byDate[d]; return s && s.n ? +(s.kwh / (s.n / 60)).toFixed(2) : null; }), lineStyle: { color: "#8a8a8a", width: 1.5 }, itemStyle: { color: "#8a8a8a" } },
    ],
  };
}

function heatOpt(days: string[], byDate: Record<string, DaySummary>): Option {
  const { base, ax } = chartTheme();
  const data: [number, number, number][] = [];
  let max = 0;
  days.forEach((d, y) => {
    const s = byDate[d];
    if (!s) return;
    demandOf(s).forEach((kw, x) => { if (kw !== null) { data.push([x, y, +kw.toFixed(2)]); max = Math.max(max, kw); } });
  });
  return {
    ...base,
    grid: { ...base.grid, bottom: 40 },
    tooltip: { ...base.tooltip, trigger: "item", formatter: (p: { value: [number, number, number] }) => `<b>${days[p.value[1]]} (${DOW_KO[dow(days[p.value[1]])]})</b><br/>${slotLabel(p.value[0])}<br/>${fmt(p.value[2], 1)} kW` },
    xAxis: { type: "category", data: Array.from({ length: SLOTS }, (_, i) => slotStart(i)), ...ax, splitLine: { show: false }, axisLabel: { ...ax.axisLabel, interval: 7 } },
    yAxis: { type: "category", data: days.map((d) => `${d.slice(5).replace("-", "/")} ${DOW_KO[dow(d)]}`), inverse: true, ...ax, splitLine: { show: false } },
    visualMap: { min: 0, max: Math.max(1, Math.ceil(max)), calculable: false, orient: "horizontal", left: "center", bottom: 0, itemHeight: 220, itemWidth: 10, text: [`${Math.ceil(max)} kW`, "0"], textStyle: { color: ax.axisLabel.color, fontSize: 11 }, inRange: { color: SEQ_BLUE } },
    series: [{ type: "heatmap", data, itemStyle: { borderColor: "transparent", borderWidth: 0.5 }, emphasis: { itemStyle: { borderColor: "#000", borderWidth: 1 } } }],
  };
}

function durOpt(vals: number[], color: string): Option {
  const { base, ax } = chartTheme();
  const n = vals.length;
  return {
    ...base,
    tooltip: { ...base.tooltip, formatter: (ps: { dataIndex: number; value: number }[]) => `상위 ${fmt(((ps[0].dataIndex + 1) / n) * 100, 1)}% 시간<br/>(${fmt((ps[0].dataIndex + 1) / 4, 1)}시간)<br/><b>${fmt(ps[0].value, 1)} kW 이상</b>` },
    xAxis: { type: "category", data: vals.map((_, i) => i), ...ax, axisLabel: { ...ax.axisLabel, interval: Math.max(1, Math.floor(n / 5)), formatter: (i: string) => `${Math.round((Number(i) / n) * 100)}%` }, name: "시간 비율", nameLocation: "middle", nameGap: 28, nameTextStyle: { color: ax.axisLabel.color } },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [{ type: "line", data: vals, symbol: "none", lineStyle: { color, width: 2 }, areaStyle: { color, opacity: 0.12 } }],
  };
}
