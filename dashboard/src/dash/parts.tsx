// 화면 공용 조각: 패널 틀, 최대수요 게이지, 시간별 비교, 계측 추이, 계량기 현황표, 알림 목록, 작은 추이선
import { type ReactNode, useMemo, useState } from "react";
import { useAsync, useFems } from "../state";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { CalendarDays, CalendarMinus, CalendarRange, History, Percent, Sun, Zap } from "lucide-react";
import { Badge, LevelIcon, Segmented, Spinner, StatusBadge, cn, fmt, pct } from "../components/ui";
import { loadFactor, projected } from "../lib/energy";
import { fmtAgo, kstHM, nowMinuteKst, slotLabel, slotStart, todayKst } from "../lib/kst";
import { phaseColors } from "../lib/palette";
import { pathOf } from "../lib/groups";
import type { Alert } from "../lib/analysis";
import type { DaySummary } from "../lib/types";
import type { Dash, MeterRow } from "./data";

/** 장식용 강조색 (상태색·계량기 색과 겹치지 않게): 패널 머리와 숫자 칸 아이콘에만 씀 */
export const ACCENT = {
  blue: "#3b8eea", sky: "#38bdf8", cyan: "#22d3ee", teal: "#2dd4bf", violet: "#a78bfa", indigo: "#818cf8", fuchsia: "#e879f9", rose: "#fb7185",
} as const;
export type Accent = keyof typeof ACCENT;

/** 패널 틀 (LS ITC·TEMS+ 처럼 제목 왼쪽 강조 막대 + 아이콘) */
export function Panel({ title, action, children, className, bodyClass, icon, accent = "blue" }: {
  title: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; icon?: ReactNode; accent?: Accent;
}) {
  const c = ACCENT[accent];
  return (
    <section className={cn("panel relative flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card", className)}>
      <span className="pointer-events-none absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, ${c}, transparent 70%)` }} />
      <header className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5" style={{ background: `linear-gradient(90deg, ${c}14, transparent 60%)` }}>
        <h3 className="flex items-center gap-2 text-[14px] font-semibold tracking-tight">
          {icon ? <span className="flex size-6 items-center justify-center rounded-md [&>svg]:size-3.5" style={{ background: c + "26", color: c }}>{icon}</span> : <span className="h-3.5 w-1 rounded-full" style={{ background: c }} />}
          {title}
        </h3>
        {action && <div className="flex flex-wrap items-center gap-1.5">{action}</div>}
      </header>
      <div className={cn("min-h-0 flex-1 p-3", bodyClass)}>{children}</div>
    </section>
  );
}

/** 탭이 있는 패널: 한 화면(1080p)에 다 넣으려고 같은 자리에서 바꿔 봄 */
export function TabPanel({ title, tabs, icon, accent, className, bodyClass }: {
  title: ReactNode; tabs: { key: string; label: string; body: ReactNode }[]; icon?: ReactNode; accent?: Accent; className?: string; bodyClass?: string;
}) {
  const [k, setK] = useState(tabs[0]?.key ?? "");
  const cur = tabs.find((t) => t.key === k) ?? tabs[0];
  return (
    <Panel title={title} icon={icon} accent={accent} className={className} bodyClass={bodyClass}
      action={<Segmented size="sm" value={cur?.key ?? ""} onChange={setK} options={tabs.map((t) => ({ value: t.key, label: t.label }))} />}>
      {cur?.body}
    </Panel>
  );
}

export function Stat({ label, value, unit, sub, warn, big, icon, accent }: {
  label: ReactNode; value: ReactNode; unit?: string; sub?: ReactNode; warn?: ReactNode; big?: boolean; icon?: ReactNode; accent?: Accent;
}) {
  const c = accent ? ACCENT[accent] : undefined;
  return (
    <div className="relative flex min-w-0 flex-col gap-0.5 overflow-hidden rounded-lg border border-white/5 px-3 py-2"
      style={{ background: c ? `linear-gradient(135deg, ${c}1f, ${c}08 55%, transparent)` : "color-mix(in srgb, var(--muted) 70%, transparent)" }}>
      {c && <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: c }} />}
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon && <span className="[&>svg]:size-3.5" style={{ color: c }}>{icon}</span>}{label}
      </span>
      <span className={cn("font-semibold leading-tight tracking-tight tabular-nums", big ? "text-[28px]" : "text-[21px]")}>
        {value}{unit && <span className="ml-1 text-xs font-medium text-muted-foreground">{unit}</span>}
      </span>
      {sub && <span className="text-[11px] text-muted-foreground">{sub}</span>}
      {warn && <span className="text-[11px] font-medium text-text-warning">{warn}</span>}
    </div>
  );
}

/** 세로 그라데이션 (막대·영역 채우기) */
export const vgrad = (top: string, bottom: string) => ({ type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: top }, { offset: 1, color: bottom }] });

/** 현재 전력 + 금일·전일·당월·전월·금년·부하율 (종합 대시보드·사용량 보기·설비 구성 현황 공용) */
export function EnergyTiles({ d, cols = 2 }: { d: Dash; cols?: 2 | 3 }) {
  const missNote = d.notOnline.length ? `미수신 ${d.notOnline.length}대(${d.notOnline.join(", ")}) 제외한 값` : null;
  return (
    <div className="space-y-2">
      <div className="relative flex items-end justify-between overflow-hidden rounded-lg border border-white/5 px-3 py-2.5"
        style={{ background: "linear-gradient(120deg, #1d4ed8cc, #0ea5e955 60%, #0e1a33)" }}>
        <div>
          <div className="flex items-center gap-1.5 text-xs text-sky-100/80"><Zap className="size-3.5" />현재 전력</div>
          <div className="text-[40px] font-bold leading-none tracking-tight text-white tabular-nums">{fmt(d.curKw, 1)}<span className="ml-1.5 text-base font-medium text-sky-100/70">kW</span></div>
        </div>
        <div className="text-right text-xs text-sky-100/80"><div>정상 수신</div><div className="text-lg font-semibold text-white">{d.online}<span className="text-sky-100/70">/{d.rows.length}대</span></div></div>
      </div>
      {missNote && <p className="text-xs font-medium text-text-warning">⚠ {missNote}</p>}
      <div className={cn("grid gap-2", cols === 3 ? "grid-cols-3" : "grid-cols-2")}>
        <Stat accent="blue" icon={<Sun />} label="금일" value={fmt(d.t?.kwh, 1)} unit="kWh" sub={<>어제 이 시각 대비 {deltaText(d.tSame, d.ySame) ?? "–"}</>} warn={d.notOnline.length ? `미수신 ${d.notOnline.length}대 있음` : undefined} />
        <Stat accent="violet" icon={<History />} label="전일" value={fmt(d.y?.kwh, 1)} unit="kWh" sub={d.y ? `최대 ${fmt(d.y.pk, 1)} kW` : "기록 없음"} />
        <Stat accent="teal" icon={<CalendarDays />} label="당월 누적" value={fmt(d.month, (d.month ?? 0) < 1000 ? 1 : 0)} unit="kWh" sub={<>전월 같은 기간 {deltaText(d.month, d.prevMonthSame) ?? "–"}</>} />
        <Stat accent="indigo" icon={<CalendarMinus />} label="전월" value={fmt(d.prevMonth, (d.prevMonth ?? 0) < 1000 ? 1 : 0)} unit="kWh" sub={d.prevMonth === null ? "기록 없음" : undefined} />
        <Stat accent="fuchsia" icon={<CalendarRange />} label="금년 누적" value={fmt(d.year, (d.year ?? 0) < 1000 ? 1 : 0)} unit="kWh" sub="기록 시작 이후" />
        <Stat accent="cyan" icon={<Percent />} label="오늘 부하율" value={pct(d.t ? loadFactor(d.t) : null, 0)} sub="평균 수요 ÷ 최대 수요" />
      </div>
    </div>
  );
}

export function deltaText(a: number | null | undefined, b: number | null | undefined) {
  if (a === null || a === undefined || !b) return null;
  const d = ((a - b) / b) * 100;
  return <span className={cn("whitespace-nowrap font-medium", d > 0 ? "text-text-critical" : "text-text-good")}>{d >= 0 ? "▲" : "▼"}{fmt(Math.abs(d), 1)}%</span>;
}

/** 최대수요 게이지: 오늘 최대(15분) ÷ 이번 달 최대. 계약전력 정보가 없어 이번 달 최대를 기준으로 씀 */
export function PeakGauge({ d, height = 190, compact }: { d: Dash; height?: number; compact?: boolean }) {
  const { fg, muted } = chartTheme();
  const today = d.t?.pk ?? null;
  const ref = d.monthPk?.kw ?? null;
  const ratio = today !== null && ref ? (today / ref) * 100 : null;
  const color = ratio === null ? "#8d9bb5" : ratio >= 100 ? "#f07071" : ratio >= 90 ? "#fbb315" : "#3b8eea";
  const bw = compact ? 12 : 16;
  const option: Option = {
    animation: false,
    series: [{
      type: "gauge", startAngle: 210, endAngle: -30, min: 0, max: 100, radius: "96%", center: ["50%", compact ? "58%" : "60%"],
      progress: { show: true, width: bw, roundCap: true, itemStyle: { color: { type: "linear", x: 0, y: 0, x2: 1, y2: 0, colorStops: [{ offset: 0, color: "#22d3ee" }, { offset: 1, color }] } } },
      axisLine: { roundCap: true, lineStyle: { width: bw, color: [[1, muted]] } },
      axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, pointer: { show: false }, anchor: { show: false }, title: { show: false },
      detail: { offsetCenter: [0, compact ? "2%" : "-4%"], fontSize: compact ? 24 : 30, fontWeight: 600, color: fg, formatter: () => (ratio === null ? "–" : `${fmt(ratio, 0)}%`) },
      data: [{ value: Math.min(100, ratio ?? 0) }],
    }],
  };
  const note = "계약전력 정보가 없어 이번 달 최대를 100%로 둠 (월초에는 100%에 가깝게 나옴)";
  // 좁은 자리용: 게이지 왼쪽, 숫자 오른쪽
  if (compact) return (
    <div className="flex h-full items-center gap-1" title={note}>
      <div className="w-[150px] shrink-0"><EChart option={option} height={height} /></div>
      <div className="grid min-w-0 flex-1 gap-2 text-xs leading-tight">
        <div><div className="text-muted-foreground">오늘 최대 (15분)</div><div className="tabular-nums"><b className="text-lg font-semibold">{fmt(today, 1)}</b> <span className="text-muted-foreground">kW</span></div><div className="text-muted-foreground tabular-nums">{d.t?.pki !== undefined ? slotLabel(d.t.pki) : "–"}</div></div>
        <div><div className="text-muted-foreground">이번 달 최대 = 100%</div><div className="tabular-nums"><b className="text-lg font-semibold">{fmt(ref, 1)}</b> <span className="text-muted-foreground">kW</span></div><div className="text-muted-foreground tabular-nums">{d.monthPk ? `${d.monthPk.date.slice(5).replace("-", "/")} ${slotStart(d.monthPk.i)}` : "–"}</div></div>
      </div>
    </div>
  );
  return (
    <div className="flex h-full flex-col">
      <EChart option={option} height={height} />
      <div className="-mt-6 grid grid-cols-2 gap-2 text-center text-xs">
        <div><div className="text-muted-foreground">오늘 최대 (15분)</div><div className="text-lg font-semibold tabular-nums">{fmt(today, 1)} <span className="text-xs text-muted-foreground">kW</span></div><div className="text-muted-foreground">{d.t?.pki !== undefined ? slotLabel(d.t.pki) : "–"}</div></div>
        <div><div className="text-muted-foreground">이번 달 최대</div><div className="text-lg font-semibold tabular-nums">{fmt(ref, 1)} <span className="text-xs text-muted-foreground">kW</span></div><div className="text-muted-foreground">{d.monthPk ? `${d.monthPk.date.slice(5).replace("-", "/")} ${slotStart(d.monthPk.i)}` : "–"}</div></div>
      </div>
      <p className="mt-1 text-center text-[11px] text-muted-foreground">{note}</p>
    </div>
  );
}

/** 시간별 사용량: 오늘(막대) vs 어제·지난주 같은 요일(선). 미수신 시간은 노란 띠 */
export function HourlyCompare({ d, height, mode = "bar" }: { d: Dash; height: number | string; mode?: "bar" | "line" }) {
  const { colorOf } = useFems();
  const option = useMemo<Option>(() => {
    const { base, ax, text } = chartTheme();
    const nowH = Math.floor(nowMinuteKst() / 60);
    const areas: unknown[] = [];
    for (let h = 0; h <= nowH && h < 24; h++) if (d.hourly.miss[h] > 0) {
      let j = h; while (j + 1 <= nowH && j + 1 < 24 && d.hourly.miss[j + 1] > 0) j++;
      areas.push([{ xAxis: h, name: `${Math.max(...d.hourly.miss.slice(h, j + 1))}대 미수신` }, { xAxis: j }]); h = j;
    }
    const hrs = Array.from({ length: 24 }, (_, h) => `${h}시`);
    return {
      ...base,
      grid: { left: 8, right: 12, top: 30, bottom: 6, containLabel: true },
      legend: { top: 0, right: 0, textStyle: { color: text, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
      tooltip: {
        ...base.tooltip,
        formatter: (ps: { seriesName: string; value: number | null; color: string; dataIndex: number }[]) => {
          const h = ps[0]?.dataIndex ?? 0;
          const out = [`<b>${h}시</b>`];
          for (const p of ps) out.push(`<span style="color:${typeof p.color === "string" ? p.color : "#4fb0ff"}">■</span> ${p.seriesName} ${p.value === null || p.value === undefined ? "–" : fmt(p.value, 1) + " kWh"}${p.seriesName === "오늘" && d.hourly.tScaled[h] ? " <span style='color:#7cc4ff'>(환산)</span>" : ""}`);
          if (d.hourly.tScaled[h]) out.push("<span style='opacity:.8'>오늘은 기록된 분만큼으로 1시간을 환산 (예: 30분 기록 ×2)</span>");
          return out.join("<br/>");
        },
      },
      xAxis: { type: "category", data: hrs, ...ax },
      yAxis: { type: "value", name: "kWh", nameTextStyle: { color: text, fontSize: 11, align: "right" }, ...ax, axisLine: { show: false } },
      series: [
        mode === "line"
          ? { type: "line", name: "오늘", data: d.hourly.t.map((x, h) => (h > nowH ? null : x)), symbol: "circle", symbolSize: 4, lineStyle: { width: 2.5, color: "#4fb0ff" }, itemStyle: { color: "#4fb0ff" }, areaStyle: { color: vgrad("rgba(79,176,255,0.35)", "rgba(79,176,255,0.02)") },
            markArea: areas.length ? { silent: true, itemStyle: { color: "rgba(251,179,21,0.13)" }, label: { color: "#fbb315", fontSize: 11, fontWeight: 600, position: "insideTop" }, data: areas } : undefined }
          : { type: "bar", name: "오늘", data: d.hourly.t.map((x, h) => (h > nowH ? null : d.hourly.tScaled[h] && x !== null ? { value: x, itemStyle: { color: "#4fb0ff", opacity: 0.5, borderColor: "#4fb0ff", borderType: "dashed", borderWidth: 1 } } : x)), itemStyle: { color: vgrad("#4fb0ff", "#1d5fd0"), borderRadius: [4, 4, 0, 0] }, barMaxWidth: 18,
          markArea: areas.length ? { silent: true, itemStyle: { color: "rgba(251,179,21,0.13)" }, label: { color: "#fbb315", fontSize: 11, fontWeight: 600, position: "insideTop" }, data: areas } : undefined },
        { type: "line", name: "어제", data: d.hourly.y, symbol: "none", smooth: 0.2, lineStyle: { width: 2, color: "#a78bfa" }, itemStyle: { color: "#a78bfa" } },
        { type: "line", name: "지난주 같은 요일", data: d.hourly.w, symbol: "none", smooth: 0.2, lineStyle: { width: 2, color: "#fb923c", type: "dashed" }, itemStyle: { color: "#fb923c" } },
      ],
    };
  }, [d, colorOf, mode]);
  return <EChart option={option} height={height} />;
}

type Measure = "kw" | "v" | "a";
/** 계측 추이 (TEMS+ 실시간 그래프): kW·전압·전류를 하나씩 골라 봄 (축 하나) — 최근 3시간, 1분 값 */
export function MeasureTrend({ ids, height }: { ids: string[]; height: number | string }) {
  const { store, version, nameOf, meters } = useFems();
  const [id, setId] = useState(ids[0]);
  const [mz, setMz] = useState<Measure>("kw");
  const cur = ids.includes(id) ? id : ids[0];
  const q = useAsync(() => (cur ? store.series(cur, todayKst()) : Promise.resolve(null)), [store, version, cur]);
  const option = useMemo<Option | null>(() => {
    const s = q.data;
    if (!s) return null;
    const { base, ax, text } = chartTheme();
    const end = Math.max(s.lastMinute, 0) + 1, start = Math.max(0, end - 180);
    const xs = Array.from({ length: end - start }, (_, k) => { const m = start + k; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; });
    const pc = phaseColors(true);
    const slice = (a: (number | null)[], f = (x: number) => x) => a.slice(start, end).map((x) => (x === null ? null : Math.round(f(x) * 100) / 100));
    const series = mz === "kw"
      ? [{ type: "line", name: "유효전력", data: slice(s.e, (x) => (x * 60) / 1000), symbol: "none", lineStyle: { width: 2, color: "#3b8eea" }, itemStyle: { color: "#3b8eea" }, areaStyle: { color: vgrad("rgba(56,189,248,0.35)", "rgba(56,189,248,0.02)") } }]
      : (mz === "v" ? [s.va, s.vb, s.vc] : [s.ia, s.ib, s.ic]).map((a, i) => ({ type: "line", name: "ABC"[i] + "상", data: slice(a), symbol: "none", lineStyle: { width: 1.6, color: pc[i] }, itemStyle: { color: pc[i] } }));
    return {
      ...base,
      grid: { left: 8, right: 12, top: 28, bottom: 6, containLabel: true },
      legend: { top: 0, right: 0, textStyle: { color: text, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
      tooltip: { ...base.tooltip },
      xAxis: { type: "category", data: xs, ...ax, axisLabel: { ...ax.axisLabel, interval: 29 } },
      yAxis: { type: "value", scale: mz === "v", name: mz === "kw" ? "kW" : mz === "v" ? "V" : "A", nameTextStyle: { color: text, fontSize: 11, align: "right" }, ...ax, axisLine: { show: false } },
      series,
    };
  }, [q.data, mz]);
  const m = meters.find((x) => x.id === cur);
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {ids.length > 1 && (
          <select value={cur} onChange={(e) => setId(e.target.value)} className="h-8 max-w-44 rounded-md border bg-card px-2 text-xs">
            {ids.map((x) => <option key={x} value={x}>{nameOf(x)}</option>)}
          </select>
        )}
        <Segmented size="sm" value={mz} onChange={setMz} options={[{ value: "kw", label: "전력 kW" }, { value: "v", label: "전압 V" }, { value: "a", label: "전류 A" }]} />
        {m && m.status !== "online" && <Badge tone="warning">마지막 수신 {m.latest?.ts ? kstHM(m.latest.ts).replace(/(\d\d)(\d\d)/, "$1:$2") : "–"}</Badge>}
      </div>
      {typeof height === "string"
        ? <div className="min-h-0 flex-1">{option ? <EChart option={option} height="100%" /> : <Spinner />}</div>
        : option ? <EChart option={option} height={height} /> : <Spinner />}
    </div>
  );
}

/** 계량기 현황표 (LS ITC "검침 현황", 동아TG 패널별 상태) */
export function MeterTable({ rows, compact }: { rows: MeterRow[]; compact?: boolean }) {
  const { colorOf, setSel } = useFems();
  return (
    <table className="w-full text-[13px]">
      <thead>
        <tr className="whitespace-nowrap border-b text-left text-[11px] text-muted-foreground">
          <th className="w-full py-1.5 pr-2 font-medium">계량기</th>
          <th className="py-1.5 pr-2 font-medium">상태</th>
          <th className="py-1.5 pr-2 text-right font-medium">현재 kW</th>
          <th className="py-1.5 pr-2 text-right font-medium">오늘 kWh</th>
          {!compact && <th className="py-1.5 text-right font-medium">마지막 수신</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.m.id} className="whitespace-nowrap border-b last:border-0 hover:bg-muted/40">
            <td className="max-w-0 py-1.5 pr-2">{/* 이름 칸이 남는 폭을 쓰고 길면 … 로 줄임 (머리글은 한 줄) */}
              <button onClick={() => setSel(r.m.id)} className="flex w-full min-w-0 items-center gap-2 text-left">
                <span className="size-2.5 shrink-0 rounded-sm" style={{ background: colorOf(r.m.id) }} />
                <span className="min-w-0" title={[r.m.name, ...pathOf(r.m)].join(" · ")}><span className="block truncate font-medium">{r.m.name}</span>
                  {!compact && <span className="block truncate text-[11px] text-muted-foreground">{pathOf(r.m).join(" › ")}</span>}</span>
              </button>
            </td>
            <td className="py-1.5 pr-2"><StatusBadge status={r.m.status} /></td>
            <td className="py-1.5 pr-2 text-right font-semibold tabular-nums">{r.kw === null ? <span className="text-muted-foreground">–</span> : fmt(r.kw, 1)}</td>
            <td className="py-1.5 pr-2 text-right tabular-nums">{fmt(r.todayKwh, 1)}</td>
            {!compact && <td className="py-1.5 text-right text-[12px] text-muted-foreground tabular-nums">{r.m.latest?.up ? fmtAgo(r.m.latest.up) : "–"}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AlertList({ alerts, max = 8 }: { alerts: Alert[]; max?: number }) {
  const { go } = useFems();
  const list = alerts.filter((a) => a.level !== "info").concat(alerts.filter((a) => a.level === "info")).slice(0, max);
  if (!list.length) return <p className="py-6 text-center text-sm text-muted-foreground">지금 알림이 없습니다.</p>;
  return (
    <ul className="space-y-1.5">
      {list.map((a, i) => (
        <li key={i}>
          <button onClick={() => go("alerts")} className="flex w-full items-start gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted/50">
            <LevelIcon level={a.level} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{a.title}</span>
              <span className="block truncate text-[11px] text-muted-foreground">{a.meterName} · {a.detail}</span>
            </span>
            <span className="shrink-0 rounded bg-muted px-1.5 text-[10px] text-muted-foreground">{a.kind}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 작은 추이선 (오늘 15분 수요). 기록 없는 구간은 끊김 */
export function Spark({ s, color, w = 160, h = 36 }: { s?: DaySummary; color: string; w?: number; h?: number }) {
  if (!s) return <svg width={w} height={h} />;
  const n = Math.min(96, Math.ceil((nowMinuteKst() + 1) / 15)); // 지금 진행 중인 15분까지
  // 15분 평균 전력(kW). 일부 분만 기록된 구간(5분씩 받으므로 지금 구간은 보통 5분·10분)은
  // 큰 그래프와 같이 15분으로 환산 (5분 ×3, 10분 ×1.5) — 안 하면 끝이 뚝 떨어져 보임. 환산한 부분은 점선
  const p = projected([s], 1);
  const v = p.v.slice(0, n).map((x) => (x === null ? null : x * 4));
  const max = Math.max(1e-6, ...v.map((x) => x ?? 0));
  const pt = (i: number) => `${((i / 95) * w).toFixed(1)} ${(h - 2 - (v[i]! / max) * (h - 4)).toFixed(1)}`;
  let solid = "", dash = "", end = -2, last = -1;
  v.forEach((x, i) => {
    if (x === null) return;
    last = i;
    if (i === 0 || v[i - 1] === null) return;
    if (p.scaled[i] || p.scaled[i - 1]) { dash += `M${pt(i - 1)}L${pt(i)}`; return; }
    solid += (end === i - 1 ? "" : `M${pt(i - 1)}`) + `L${pt(i)}`;
    end = i;
  });
  return (
    <svg width={w} height={h} className="overflow-visible">
      <title>오늘 15분 평균 전력 (kW) · 점선 = 일부 분만 기록된 구간을 15분으로 환산</title>
      <path d={solid} fill="none" stroke={color} strokeWidth={1.6} />
      <path d={dash} fill="none" stroke={color} strokeWidth={1.6} strokeDasharray="2.5 2" opacity={0.85} />
      {last >= 0 && <circle cx={((last / 95) * w).toFixed(1)} cy={(h - 2 - (v[last]! / max) * (h - 4)).toFixed(1)} r={1.8} fill={color} />}
    </svg>
  );
}
