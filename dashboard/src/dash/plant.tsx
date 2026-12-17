// 설비 구성 현황 조각: 계통도(공장 › 대분류 › 중·소분류 › 계량기), 실시간 부하(15분 수요), 월별 사용량, 오늘 사용 비중
// 참고: 동아TG FEMS 전체 현황(계통도 위 패널별 실시간 값), TEMS 지도형(공장별 현황), MyEMS 대형 화면
import { useMemo } from "react";
import { useFems } from "../state";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { cn, fmt } from "../components/ui";
import { type GroupNode, buildTree } from "../lib/groups";
import { fmtAgo, nowMinuteKst, slotLabel } from "../lib/kst";
import type { Meter } from "../lib/types";
import type { Dash } from "./data";
import { Spark, vgrad } from "./parts";

/** 계통도: 공장 → 대분류 → (중·소분류) → 계량기 */
export function Diagram({ d }: { d: Dash }) {
  const { meters, ids } = useFems();
  const tree = useMemo(() => buildTree(meters.filter((m) => ids.includes(m.id))), [meters, ids]);
  const row = (id: string) => d.rows.find((r) => r.m.id === id);
  const kwOf = (nids: string[]) => nids.reduce((a, id) => a + (row(id)?.kw ?? 0), 0);
  const kwhOf = (nids: string[]) => nids.reduce((a, id) => a + (row(id)?.todayKwh ?? 0), 0);
  const offOf = (nids: string[]) => nids.filter((id) => row(id)?.kw === null).length;
  return (
    <div className="flex min-h-full min-w-fit flex-col items-center justify-center px-2 pb-2">
      <NodeBox label="공장 전체" kw={kwOf(ids)} kwh={kwhOf(ids)} off={offOf(ids)} n={ids.length} root />
      <div className="h-4 w-px bg-sky-400/70" />
      <div className="flex items-start">
        {tree.map((g, i) => (
          <div key={g.key} className="relative flex flex-col items-center px-2 pt-4">
            {i > 0 && <span className="absolute left-0 top-0 h-px w-1/2 bg-sky-400/70" />}
            {i < tree.length - 1 && <span className="absolute right-0 top-0 h-px w-1/2 bg-sky-400/70" />}
            <span className="absolute left-1/2 top-0 h-4 w-px bg-sky-400/70" />
            <Branch node={g} kwOf={kwOf} kwhOf={kwhOf} offOf={offOf} d={d} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Branch({ node, kwOf, kwhOf, offOf, d }: { node: GroupNode; kwOf: (x: string[]) => number; kwhOf: (x: string[]) => number; offOf: (x: string[]) => number; d: Dash }) {
  if (node.meter) return <MeterTile m={node.meter} d={d} />;
  return (
    <div className="flex flex-col items-center">
      <NodeBox label={node.label} kw={kwOf(node.ids)} kwh={kwhOf(node.ids)} off={offOf(node.ids)} n={node.ids.length} />
      <div className="h-3 w-px bg-sky-400/70" />
      <div className={cn("flex items-start gap-2 rounded-lg border border-dashed p-2", node.children.every((c) => c.meter) ? "flex-wrap justify-center" : "")}>
        {node.children.map((c) => c.meter
          ? <MeterTile key={c.key} m={c.meter} d={d} />
          : (
            <div key={c.key} className="flex flex-col items-center gap-1.5">
              <span className="text-[11px] font-semibold text-muted-foreground">{c.label} · {fmt(kwOf(c.ids), 1)} kW</span>
              <div className="flex flex-wrap justify-center gap-2">{flatMeters(c).map((m) => <MeterTile key={m.id} m={m} d={d} />)}</div>
            </div>
          ))}
      </div>
    </div>
  );
}

const flatMeters = (n: GroupNode): Meter[] => (n.meter ? [n.meter] : n.children.flatMap(flatMeters));

function NodeBox({ label, kw, kwh, off, n, root }: { label: string; kw: number; kwh: number; off: number; n: number; root?: boolean }) {
  return (
    <div className={cn("min-w-44 rounded-lg border px-3 py-2 text-center", root ? "border-sky-400/60 shadow-[0_0_24px_-6px] shadow-sky-500/50" : "border-indigo-400/30 bg-indigo-500/10")}
      style={root ? { background: "linear-gradient(135deg, #1d4ed8aa, #0ea5e944)" } : undefined}>
      <div className={cn("font-semibold", root ? "text-[15px]" : "text-[13px]")}>{label} <span className="text-[11px] font-normal text-muted-foreground">{n}대</span></div>
      <div className={cn("font-bold leading-tight tabular-nums", root ? "text-[26px]" : "text-[20px]")}>{off === n ? <span className="text-base text-text-warning">수신 끊김</span> : <>{fmt(kw, 1)}<span className="ml-1 text-xs font-medium text-muted-foreground">kW</span></>}</div>
      <div className="text-[11px] text-muted-foreground">오늘 {fmt(kwh, 1)} kWh</div>
      {off > 0 && <div className="text-[11px] font-medium text-text-warning">⚠ 미수신 {off}대 제외</div>}
    </div>
  );
}

function MeterTile({ m, d }: { m: Meter; d: Dash }) {
  const { colorOf, setSel } = useFems();
  const r = d.rows.find((x) => x.m.id === m.id);
  const st = m.status;
  return (
    <button onClick={() => setSel(m.id)} className="relative w-[188px] overflow-hidden rounded-lg border bg-card px-2.5 py-2 pl-3.5 text-left hover:border-primary" style={{ background: `linear-gradient(135deg, ${colorOf(m.id)}22, transparent 65%)` }}>
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: colorOf(m.id) }} />
      <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
        <span className={cn("size-2.5 shrink-0 rounded-full", st === "online" ? "bg-good shadow-[0_0_6px] shadow-good" : st === "delayed" ? "bg-warning" : "bg-critical")} />
        <span className="truncate">{m.name}</span>
      </div>
      <div className="mt-0.5 flex items-end justify-between">
        <span className="text-[22px] font-bold leading-tight tabular-nums">{r?.kw === null || r?.kw === undefined ? <span className="text-base text-text-warning">수신 끊김</span> : fmt(r.kw, 1)}{r?.kw !== null && r?.kw !== undefined && <span className="ml-1 text-[11px] font-medium text-muted-foreground">kW</span>}</span>
        <span className="text-[11px] text-muted-foreground tabular-nums">오늘 {fmt(r?.todayKwh, 1)} kWh</span>
      </div>
      {st !== "online" && <div className="text-[10.5px] text-text-warning">마지막 수신 {m.latest?.up ? fmtAgo(m.latest.up) : "–"}</div>}
      <Spark s={r?.today} color={colorOf(m.id)} w={164} h={30} />
    </button>
  );
}

/** 오늘 15분 수요: 오늘 vs 어제 (kW). 미수신 구간 노란 띠 */
export function DemandCompare({ d, height, mode = "area" }: { d: Dash; height: number | string; mode?: "area" | "line" }) {
  const { colorOf } = useFems();
  const option = useMemo<Option>(() => {
    const { base, ax, text } = chartTheme();
    const cur = Math.floor(nowMinuteKst() / 15);
    // 일부 분만 기록된 구간(지금 진행 중인 15분 포함)은 15분으로 환산 (5분 기록 ×3, 10분 ×1.5)
    const t = d.demand.t.map((x, i) => (i <= cur ? x : null));
    const y = d.demand.y;
    const areas: unknown[] = [];
    const miss = d.missSlots;
    for (let i = 0; i < 96; i++) if (miss[i] > 0) { let j = i; while (j + 1 < 96 && miss[j + 1] > 0) j++; areas.push([{ xAxis: i, name: `${Math.max(...miss.slice(i, j + 1))}대 미수신` }, { xAxis: j }]); i = j; }
    return {
      ...base,
      grid: { left: 8, right: 12, top: 30, bottom: 6, containLabel: true },
      legend: { top: 0, right: 0, textStyle: { color: text, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
      tooltip: {
        ...base.tooltip,
        formatter: (ps: { seriesName: string; value: number | null; color: string; dataIndex: number }[]) => {
          const i = ps[0]?.dataIndex ?? 0;
          const sc = (n: string) => (n === "오늘" ? d.demand.tScaled[i] : d.demand.yScaled[i]);
          return [`<b>${slotLabel(i)}</b>`, ...ps.map((p) => `<span style="color:${p.color}">■</span> ${p.seriesName} ${p.value === null || p.value === undefined ? "–" : fmt(p.value, 1) + " kW"}${p.value !== null && sc(p.seriesName) ? " <span style='color:#7cc4ff'>(일부 분 → 15분 환산)</span>" : ""}`)].join("<br/>");
        },
      },
      xAxis: { type: "category", data: Array.from({ length: 96 }, (_, i) => slotLabel(i).split("~")[0]), ...ax, axisLabel: { ...ax.axisLabel, interval: 15 } },
      yAxis: { type: "value", name: "kW", nameTextStyle: { color: text, fontSize: 11, align: "right" }, ...ax, axisLine: { show: false } },
      series: [
        { type: "line", name: "오늘", data: t, symbol: "none", lineStyle: { width: 2, color: "#38bdf8" }, itemStyle: { color: "#38bdf8" }, areaStyle: mode === "area" ? { color: vgrad("rgba(56,189,248,0.40)", "rgba(56,189,248,0.02)") } : undefined,
          markArea: areas.length ? { silent: true, itemStyle: { color: "rgba(251,179,21,0.13)" }, label: { color: "#fbb315", fontSize: 10, position: "insideTop" }, data: areas } : undefined },
        { type: "line", name: "어제", data: y, symbol: "none", lineStyle: { width: 1.5, color: "#a78bfa", type: "dashed" }, itemStyle: { color: "#a78bfa" } },
      ],
    };
  }, [d, colorOf, mode]);
  return <EChart option={option} height={height} />;
}

export function MonthBars({ d, height }: { d: Dash; height: number | string }) {
  const { colorOf } = useFems();
  const option = useMemo<Option>(() => {
    const { base, ax, text } = chartTheme();
    return {
      ...base,
      grid: { left: 8, right: 12, top: 22, bottom: 6, containLabel: true },
      tooltip: { ...base.tooltip, valueFormatter: (v: number | null) => (v === null || v === undefined ? "기록 없음" : fmt(v, 0) + " kWh") },
      xAxis: { type: "category", data: d.months.map((m) => Number(m.ym.slice(5)) + "월"), ...ax },
      yAxis: { type: "value", name: "kWh", nameTextStyle: { color: text, fontSize: 11, align: "right" }, ...ax, axisLine: { show: false } },
      series: [{ type: "bar", data: d.months.map((m) => m.kwh), itemStyle: { color: vgrad("#2dd4bf", "#1d5fd0"), borderRadius: [4, 4, 0, 0] }, barMaxWidth: 22 }],
    };
  }, [d, colorOf]);
  return <EChart option={option} height={height} />;
}

export function Share({ d }: { d: Dash }) {
  const { colorOf, setSel } = useFems();
  const rows = [...d.rows].sort((a, b) => (b.todayKwh ?? 0) - (a.todayKwh ?? 0));
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.m.id}>
          <button onClick={() => setSel(r.m.id)} className="w-full text-left">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="flex min-w-0 items-center gap-1.5"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: colorOf(r.m.id) }} /><span className="truncate">{r.m.name}</span></span>
              <span className="tabular-nums">{fmt(r.todayKwh, 1)} kWh · <b>{fmt(r.share, 0)}%</b></span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-muted"><div className="h-2 rounded-full" style={{ width: `${r.share}%`, background: colorOf(r.m.id) }} /></div>
          </button>
        </li>
      ))}
      {d.noToday.length > 0 && <li className="text-[11px] font-medium text-text-warning">⚠ 오늘 기록 없음: {d.noToday.join(", ")}</li>}
    </ul>
  );
}
