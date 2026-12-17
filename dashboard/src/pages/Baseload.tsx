// 기저부하: 설비가 쉬어도 꺼지지 않는 부하
// Sense "Always On"(24~48시간 최저점을 기저로 봄), emoncms 전력 구간별 히스토그램,
// 평일/주말 평균 하루 패턴(phasewatch 시간대 프로파일) 참고
import { useMemo, useState } from "react";
import { useAsync, useFems } from "../state";
import { Card, CardBody, CardHeader, Empty, ErrorBox, Kpi, Legend, Note, Segmented, Spinner, fmt, pct } from "../components/ui";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { demandOf, mergeSummaries } from "../lib/energy";
import { demandHistogram } from "../lib/analysis";
import { DOW_KO, SLOTS, addDays, dateRange, dow, isWeekend, slotLabel, slotStart, todayKst } from "../lib/kst";
import type { DaySummary } from "../lib/types";

type R = "14" | "30" | "60";

export default function Baseload() {
  const { store, sel, nameOf, colorOf, dark } = useFems();
  const today = todayKst();
  const [r, setR] = useState<R>("30");
  const { ids } = useFems();
  const multi = ids.length > 1;
  const from = addDays(today, -Number(r)), to = addDays(today, -1); // 오늘은 하루가 덜 차서 제외

  const st = useAsync(async () => {
    const per = await store.allSummaries(from, to, ids);
    const byDate: Record<string, DaySummary> = {};
    for (const d of dateRange(from, to)) {
      const t = mergeSummaries(ids.map((id) => per[id]?.[d]).filter((x): x is DaySummary => !!x));
      if (t) byDate[d] = t;
    }
    return byDate;
  }, [store, ids.join(","), r, today]);

  const v = useMemo(() => {
    if (!st.data) return null;
    const days = dateRange(from, to);
    const list = days.map((d) => st.data![d]).filter((s): s is DaySummary => !!s && s.n >= 1200);
    if (!list.length) return null;
    const bls = list.map((s) => s.bl).filter((x): x is number => x !== undefined).sort((a, b) => a - b);
    const bl = bls.length ? bls[Math.floor(bls.length / 2)] : null;
    const avgKwh = list.reduce((a, s) => a + s.kwh, 0) / list.length;
    // 평일/주말 평균 패턴
    const prof = (wk: boolean) => {
      const sum = new Array(SLOTS).fill(0), n = new Array(SLOTS).fill(0);
      for (const d of days) { const s = st.data![d]; if (!s || isWeekend(d) !== wk) continue; demandOf(s).forEach((x, i) => { if (x !== null) { sum[i] += x; n[i]++; } }); }
      return sum.map((x, i) => (n[i] ? +(x / n[i]).toFixed(2) : null));
    };
    const wd = prof(false), we = prof(true);
    const avgOf = (a: (number | null)[], s: number, e: number) => { const xs = a.slice(s, e).filter((x): x is number => x !== null); return xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : null; };
    const kwhWd = avgOfDays(days, st.data, false), kwhWe = avgOfDays(days, st.data, true);
    return { days, list, bl, share: bl !== null && avgKwh ? ((bl * 24) / avgKwh) * 100 : null, night: avgOf(wd, 0, 24), dayKw: avgOf(wd, 36, 68), wd, we, kwhWd, kwhWe, hist: demandHistogram(list) };
  }, [st.data, from, to]);

  const opts = useMemo(() => (v && st.data ? { trend: trendOpt(v.days, st.data, colorOf(sel)), hist: histOpt(v.hist, colorOf(sel)), prof: profOpt(v.wd, v.we, colorOf(sel)) } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [v, dark, sel]);

  const head = (
    <div className="flex flex-wrap items-center gap-3">
      <Segmented value={r} onChange={setR} options={[{ value: "14", label: "최근 14일" }, { value: "30", label: "최근 30일" }, { value: "60", label: "최근 60일" }]} />
      <span className="text-sm text-muted-foreground">{multi ? `${nameOf(sel)} 합계 (${ids.length}대)` : nameOf(sel)} · {from} ~ {to}{v ? ` · 하루 기록이 거의 다 찬 ${v.list.length}일 기준` : ""}</span>
    </div>
  );
  if (st.error) return <>{head}<ErrorBox error={st.error} /></>;
  if (!st.data) return <>{head}<Spinner /></>;
  if (!v || !opts) return <>{head}<Empty>기간 안에 하루 기록이 충분한 날이 없습니다 (하루 1200분 이상 기록된 날만 씁니다)</Empty></>;

  return (
    <>
      {head}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="기저부하" value={fmt(v.bl, 1)} unit="kW" sub={<span>하루 15분 수요 최솟값의 중앙값</span>} />
        <Kpi label="기저부하 비중" value={pct(v.share, 0)} sub={<span>기저부하×24h ÷ 하루 평균 사용량</span>} />
        <Kpi label="평일 야간(0~6시) 평균" value={fmt(v.night, 1)} unit="kW" sub={<span>주간(9~17시) 평균 {fmt(v.dayKw, 1)}kW</span>} />
        <Kpi label="주말 하루 평균" value={fmt(v.kwhWe, 0)} unit="kWh" sub={<span>평일 {fmt(v.kwhWd, 0)}kWh · 주말 비율 {v.kwhWd ? pct(((v.kwhWe ?? 0) / v.kwhWd) * 100, 0) : "–"}</span>} />
      </div>
      <Card>
        <CardHeader title="일별 기저부하·평균·최대" desc="세 선이 모두 kW. 기저부하가 서서히 오르면 꺼지지 않은 설비가 늘어난 것"
          action={<Legend items={[{ name: "최대수요", color: "#9c9c9c" }, { name: "평균", color: colorOf(sel) }, { name: "기저부하", color: "#f47230" }]} />} />
        <CardBody><EChart height={260} option={opts.trend} /></CardBody>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="평일·주말 평균 하루 패턴" desc="15분 수요 평균. 주말·야간 선이 높으면 정지하지 않은 설비 확인" action={<Legend items={[{ name: "평일", color: colorOf(sel) }, { name: "주말", color: "#f47230", dashed: true }]} />} />
          <CardBody><EChart height={260} option={opts.prof} /></CardBody>
        </Card>
        <Card>
          <CardHeader title="15분 수요 분포" desc="막대 = 그 수요 구간에 머문 시간(h). 낮은 구간에 시간이 몰려 있으면 기저부하 비중이 큼" />
          <CardBody><EChart height={260} option={opts.hist} /></CardBody>
        </Card>
      </div>
      <Note>오늘은 하루가 끝나지 않아 제외합니다. 하루 1200분(20시간) 넘게 기록된 날만 계산에 씁니다.</Note>
    </>
  );
}

function avgOfDays(days: string[], by: Record<string, DaySummary>, weekend: boolean) {
  const xs = days.filter((d) => isWeekend(d) === weekend && by[d] && by[d].n >= 1200).map((d) => by[d].kwh);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function trendOpt(days: string[], by: Record<string, DaySummary>, color: string): Option {
  const { base, ax } = chartTheme();
  const ok = (d: string) => by[d] && by[d].n >= 1200;
  return {
    ...base,
    tooltip: { ...base.tooltip, valueFormatter: (v: number) => (v == null ? "–" : fmt(v, 1) + " kW") },
    xAxis: { type: "category", data: days.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))} ${DOW_KO[dow(d)]}`), ...ax },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [
      { name: "최대수요", type: "line", symbol: "none", data: days.map((d) => (ok(d) ? by[d].pk ?? null : null)), lineStyle: { color: "#9c9c9c", width: 1.5 }, itemStyle: { color: "#9c9c9c" } },
      { name: "평균", type: "line", symbol: "none", data: days.map((d) => (ok(d) ? +(by[d].kwh / (by[d].n / 60)).toFixed(2) : null)), lineStyle: { color, width: 2 }, itemStyle: { color } },
      { name: "기저부하", type: "line", symbol: "circle", symbolSize: 5, data: days.map((d) => (ok(d) ? by[d].bl ?? null : null)), lineStyle: { color: "#f47230", width: 2 }, itemStyle: { color: "#f47230" } },
    ],
  };
}

function profOpt(wd: (number | null)[], we: (number | null)[], color: string): Option {
  const { base, ax } = chartTheme();
  return {
    ...base,
    tooltip: { ...base.tooltip, formatter: (ps: { dataIndex: number; seriesName: string; value: number }[]) => `${slotLabel(ps[0].dataIndex)}<br/>` + ps.map((p) => `${p.seriesName} ${fmt(p.value, 1)} kW`).join("<br/>") },
    xAxis: { type: "category", data: Array.from({ length: SLOTS }, (_, i) => slotStart(i)), boundaryGap: false, ...ax, axisLabel: { ...ax.axisLabel, interval: 11 } },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [
      { name: "평일", type: "line", symbol: "none", data: wd, lineStyle: { color, width: 2 }, areaStyle: { color, opacity: 0.08 }, itemStyle: { color } },
      { name: "주말", type: "line", symbol: "none", data: we, lineStyle: { color: "#f47230", width: 2, type: "dashed" }, itemStyle: { color: "#f47230" } },
    ],
  };
}

function histOpt(h: { from: number; to: number; hours: number; kwh: number }[], color: string): Option {
  const { base, ax } = chartTheme();
  return {
    ...base,
    tooltip: { ...base.tooltip, axisPointer: { type: "shadow" }, formatter: (ps: { dataIndex: number }[]) => { const b = h[ps[0].dataIndex]; return `<b>${fmt(b.from, 0)}~${fmt(b.to, 0)} kW</b><br/>${fmt(b.hours, 1)}시간 · ${fmt(b.kwh, 0)} kWh`; } },
    xAxis: { type: "category", data: h.map((b) => `${fmt(b.from, 0)}~`), name: "kW", nameTextStyle: { color: ax.axisLabel.color }, ...ax },
    yAxis: { type: "value", name: "시간(h)", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [{ type: "bar", data: h.map((b) => +b.hours.toFixed(2)), itemStyle: { color, borderRadius: [3, 3, 0, 0] }, barCategoryGap: "12%" }],
  };
}
