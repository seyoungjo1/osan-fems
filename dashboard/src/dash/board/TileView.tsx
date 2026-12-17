// 모듈 칸 하나: 제목 줄(끌어서 옮김) + 내용 + ⚙ 설정. 종류마다 데이터를 따로 불러옴 (같은 갱신 회차는 저장소 캐시를 같이 씀)
import { type ReactNode, useMemo, useState } from "react";
import { AlertTriangle, GripVertical, Settings2, Trash2, X } from "lucide-react";
import { useAsync, useFems } from "../../state";
import { EChart, chartTheme, type Option } from "../../components/EChart";
import { Segmented, Select, Spinner, ErrorBox, cn, fmt, pct } from "../../components/ui";
import { RANGES, UNITS, type Unit } from "../../lib/usage";
import { todayKst } from "../../lib/kst";
import { loadFactor } from "../../lib/energy";
import { buildTree, flatten, hasGroups, isGroupSel } from "../../lib/groups";
import { phaseColors } from "../../lib/palette";
import type { ChartType, Tile, TileKind } from "../../lib/prefs";
import { loadOverview } from "../../overview-data";
import { useDash, type Dash } from "../data";
import { ACCENT, HourlyCompare, MeasureTrend, Stat, deltaText } from "../parts";
import { DemandCompare } from "../plant";
import { UsageChart, UsageControls, usageStats, useUsage } from "../UsageChart";
import { KINDS, type Target, kindInfo, normTile, targetOptions } from "./model";

const GROUP_COLORS = ["#38bdf8", "#a78bfa", "#2dd4bf", "#fb7185", "#fbbf24", "#818cf8", "#a3e635", "#e879f9"];

interface Props {
  tile: Tile;
  target: Target;
  editing: boolean;
  setEditing: (on: boolean) => void;
  onChange: (t: Tile) => void;
  onRemove: () => void;
  onSwap: (otherIndex: number) => void;
  index: number;
  count: number;
}

export function TileView(p: Props) {
  const { tile, target } = p;
  if (!target.ids.length) {
    return (
      <Frame {...p} summary={null}>
        <div className="flex h-full items-center justify-center text-center text-xs text-muted-foreground">
          {target.rank ? `오늘 사용량 ${target.rank}위 설비가 없습니다 (계량기가 더 적음). ⚙ 에서 대상을 바꾸세요.` : "대상이 없습니다. ⚙ 에서 대상을 고르세요."}
        </div>
      </Frame>
    );
  }
  switch (tile.kind) {
    case "usage":
    case "power": return <UsageTile {...p} />;
    case "share": return <ShareTile {...p} />;
    case "measure": return <Frame {...p} summary={null}><MeasureTrend ids={target.ids} height="100%" /></Frame>;
    default: return <DashTile {...p} />;
  }
}

/** 칸 틀: 제목 줄 = 끌기 손잡이. 버튼·선택 상자는 no-drag (끌기 시작 안 함) */
function Frame({ tile, target, editing, setEditing, onChange, onRemove, onSwap, index, count, summary, controls, toolbar, children }: Props & { summary: ReactNode; controls?: ReactNode; toolbar?: ReactNode; children: ReactNode }) {
  const { colorOf } = useFems();
  const ki = kindInfo(tile.kind);
  const single = target.ids.length === 1 && !isGroupSel(target.sel) && target.sel !== "all";
  const color = single ? colorOf(target.ids[0]) : tile.target === "all" ? ACCENT.sky : ACCENT.violet;
  const unitText = ki.units && tile.unit ? ` · ${UNITS.find((u) => u.value === tile.unit)?.label} · ${RANGES[tile.unit].find((r) => r.key === tile.range)?.label ?? ""}` : "";
  return (
    <section className="relative flex h-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
      <span className="pointer-events-none absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, ${color}, transparent 70%)` }} />
      <header className="tile-drag flex h-9 shrink-0 cursor-grab items-center gap-1.5 border-b pl-1.5 pr-1.5 active:cursor-grabbing" style={{ background: `linear-gradient(90deg, ${color}1c, transparent 65%)` }}
        title="끌어서 옮기기 · 오른쪽 아래 모서리를 끌면 크기 조절">
        <GripVertical className="size-3.5 shrink-0 text-muted-foreground/50" />
        <span className="size-2.5 shrink-0 rounded-sm" style={{ background: color }} />
        <span className="min-w-0 truncate text-[13px] font-semibold tracking-tight">
          {target.rank && <span className="mr-1 rounded bg-amber-400/20 px-1 text-[11px] font-bold text-amber-600 dark:text-amber-300">{target.rank}위</span>}
          {target.label}
          <span className="ml-1 font-normal text-muted-foreground">· {ki.short}{tile.w >= 8 || (toolbar && tile.h >= 5) ? "" : unitText}</span>
        </span>
        <div className="no-drag ml-auto flex shrink-0 items-center gap-1.5 text-xs">
          {summary && <span className="whitespace-nowrap text-muted-foreground">{summary}</span>}
          {controls}
          <button onClick={() => setEditing(!editing)} title="이 칸 설정 (대상·보기·그래프·단위)"
            className={cn("flex size-7 items-center justify-center rounded-md hover:bg-muted", editing ? "bg-primary/15 text-primary" : "text-muted-foreground")}>
            <Settings2 className="size-4" />
          </button>
        </div>
      </header>
      {toolbar && <div className="no-drag shrink-0 border-b bg-muted/30 px-2 py-1.5 text-xs">{toolbar}</div>}
      <div className="relative min-h-0 flex-1 px-2 pb-1.5 pt-1">{children}</div>
      {editing && <Editor tile={tile} onChange={onChange} onClose={() => setEditing(false)} onRemove={onRemove} onSwap={onSwap} index={index} count={count} />}
    </section>
  );
}

/** 칸 설정 (칸 위에 겹쳐 보임). 바꾸면 바로 적용·저장 */
function Editor({ tile, onChange, onClose, onRemove, onSwap, index, count }: { tile: Tile; onChange: (t: Tile) => void; onClose: () => void; onRemove: () => void; onSwap: (i: number) => void; index: number; count: number }) {
  const { meters } = useFems();
  const ki = kindInfo(tile.kind);
  const set = (x: Partial<Tile>) => onChange(normTile({ ...tile, ...x }));
  const [sure, setSure] = useState(false);
  return (
    <div className="no-drag absolute inset-0 z-20 overflow-auto bg-card/97 p-3 backdrop-blur-sm">
      <div className="mb-2 flex items-center gap-2">
        <Settings2 className="size-4 text-primary" /><b className="text-[13px]">{index + 1}번 칸 설정</b>
        <span className="text-[11px] text-muted-foreground">바꾸면 바로 저장 (내 화면에만 적용)</span>
        <button onClick={onClose} className="ml-auto flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground">완료</button>
        <button onClick={onClose} className="flex size-7 items-center justify-center rounded-md hover:bg-muted" title="닫기"><X className="size-4" /></button>
      </div>
      <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-x-2 gap-y-2 text-[12.5px]">
        <span className="text-muted-foreground">대상</span>
        <Select value={tile.target} onChange={(v) => set({ target: v })} options={targetOptions(meters)} />
        <span className="text-muted-foreground">보기</span>
        <Select<TileKind> value={tile.kind} onChange={(k) => set({ kind: k, chart: undefined, unit: undefined, range: undefined })} options={KINDS.map((k) => ({ value: k.kind, label: k.label }))} />
        <span />
        <span className="-mt-1 text-[11px] text-muted-foreground">{ki.desc}</span>
        {ki.charts.length > 0 && <>
          <span className="text-muted-foreground">그래프</span>
          <div><Segmented<ChartType> size="sm" value={tile.chart ?? ki.charts[0].value} onChange={(c) => set({ chart: c })} options={ki.charts} /></div>
        </>}
        {ki.units && tile.unit && <>
          <span className="text-muted-foreground">단위</span>
          <div><Segmented<Unit> size="sm" value={tile.unit} onChange={(u) => set({ unit: u, range: undefined })} options={UNITS.filter((u) => ki.units!.includes(u.value))} /></div>
          <span className="text-muted-foreground">범위</span>
          <div><Segmented size="sm" value={tile.range ?? ""} onChange={(r) => set({ range: r })} options={RANGES[tile.unit].map((r) => ({ value: r.key, label: r.label }))} /></div>
        </>}
        <span className="text-muted-foreground">위치</span>
        <div className="flex flex-wrap items-center gap-1">
          {Array.from({ length: count }, (_, k) => (
            <button key={k} disabled={k === index} onClick={() => onSwap(k)} title={`${k + 1}번 칸과 자리·크기 바꾸기`}
              className={cn("size-7 rounded-md border text-xs", k === index ? "border-primary bg-primary/15 font-bold text-primary" : "hover:bg-muted")}>{k + 1}</button>
          ))}
          <span className="ml-1 text-[11px] text-muted-foreground">번호를 누르면 그 칸과 자리를 바꿈</span>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 border-t pt-2 text-xs">
        {sure
          ? <><span className="text-text-critical">이 칸을 지울까요?</span><button onClick={onRemove} className="rounded-md bg-critical px-2.5 py-1 font-medium text-white">지우기</button><button onClick={() => setSure(false)} className="rounded-md border px-2.5 py-1">취소</button></>
          : <button onClick={() => setSure(true)} className="flex items-center gap-1 rounded-md border px-2.5 py-1 text-muted-foreground hover:text-text-critical"><Trash2 className="size-3.5" />칸 지우기</button>}
      </div>
    </div>
  );
}

// ---------- 사용량·전력 ----------
function UsageTile(p: Props) {
  const { tile, target } = p;
  const { colorOf, nameOf } = useFems();
  const kw = tile.kind === "power";
  const ki = kindInfo(tile.kind);
  const unit = tile.unit ?? "15m";
  const [end, setEnd] = useState(todayKst());
  const v = { unit, range: tile.range ?? RANGES[unit][0].key, end };
  const q = useUsage(target.ids, v);
  const st = q.data ? usageStats(q.data) : null;
  const wide = tile.w >= 8;
  // 넓은 칸은 머리줄에, 사분면만 한 칸(가로 절반·세로 절반 이상)은 머리줄 아래 줄에 단위·범위·날짜 버튼
  const below = !wide && tile.w >= 5 && tile.h >= 5;
  const step = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600, "1d": 86400, "1M": 0 }[unit];
  const summary = st && (
    <>
      {kw
        ? <>최대 <b className="text-foreground tabular-nums">{st.max !== null && step ? fmt(st.max * (3600 / step), 1) : "–"}</b> kW</>
        : <>합계 <b className="text-foreground tabular-nums">{fmt(st.sum, st.sum < 10 ? 2 : st.sum < 1000 ? 1 : 0)}</b> kWh</>}
      {st.missB > 0 && <span title={`미수신 구간 ${st.missB}개: ${st.missWho.join(", ")}`} className="ml-1 inline-flex items-center text-text-warning"><AlertTriangle className="size-3.5" /></span>}
      {st.scaledB > 0 && <span title="옅은 막대 = 일부 분만 기록된 구간을 구간 길이로 환산 (15분에 5분 기록 ×3, 10분 ×1.5). 합계는 실측" className="ml-1 rounded bg-sky-400/15 px-1 text-[10.5px] text-sky-600 dark:text-sky-300">환산</span>}
    </>
  );
  const ctl = <UsageControls compact units={ki.units} v={v} set={(nv) => { if (nv.end !== end) setEnd(nv.end); if (nv.unit !== tile.unit || nv.range !== tile.range) p.onChange(normTile({ ...tile, unit: nv.unit, range: nv.range })); }} />;
  return (
    <Frame {...p} summary={summary} controls={wide ? ctl : null} toolbar={below ? ctl : null}>
      {q.error ? <ErrorBox error={q.error} /> : q.data
        ? <UsageChart u={q.data} height="100%" mode={tile.chart === "stack" && target.ids.length < 2 ? "bar" : (tile.chart as "bar" | "line" | "area" | "stack")} kw={kw} compact peakLine colorOf={colorOf} nameOf={nameOf} />
        : <Spinner />}
      {q.loading && q.data && <div className="absolute right-3 top-1 text-[10.5px] text-muted-foreground">불러오는 중…</div>}
    </Frame>
  );
}

// ---------- 시간별 비교·15분 수요·숫자 요약 (오늘·어제·이번 달 요약) ----------
function DashTile(p: Props) {
  const q = useDash(p.target.ids);
  const d = q.data;
  const kind = p.tile.kind;
  const summary = d && (kind === "kpi" ? null
    : kind === "demand" ? <>오늘 최대 <b className="text-foreground tabular-nums">{fmt(d.t?.pk, 1)}</b> kW</>
      : <>금일 <b className="text-foreground tabular-nums">{fmt(d.t?.kwh, 1)}</b> kWh {deltaText(d.tSame, d.ySame)}</>);
  return (
    <Frame {...p} summary={summary}>
      {q.error ? <ErrorBox error={q.error} /> : !d ? <Spinner />
        : kind === "compare" ? <HourlyCompare d={d} height="100%" mode={p.tile.chart === "line" ? "line" : "bar"} />
          : kind === "demand" ? <DemandCompare d={d} height="100%" mode={p.tile.chart === "line" ? "line" : "area"} />
            : <KpiBody d={d} />}
    </Frame>
  );
}

function KpiBody({ d }: { d: Dash }) {
  const lf = d.t ? loadFactor(d.t) : null;
  return (
    <div className="grid h-full content-center gap-2 overflow-auto [grid-template-columns:repeat(auto-fit,minmax(140px,1fr))]">
      <Stat accent="sky" label="지금 전력" value={fmt(d.curKw, 1)} unit="kW" sub={`정상 수신 ${d.online}/${d.rows.length}대`} />
      <Stat accent="blue" label="금일" value={fmt(d.t?.kwh, 1)} unit="kWh" sub={<>어제 이 시각 대비 {deltaText(d.tSame, d.ySame) ?? "–"}</>} />
      <Stat accent="teal" label="이번 달" value={fmt(d.month, (d.month ?? 0) < 1000 ? 1 : 0)} unit="kWh" sub={<>전월 같은 기간 {deltaText(d.month, d.prevMonthSame) ?? "–"}</>} />
      <Stat accent="rose" label="오늘 최대 (15분)" value={fmt(d.t?.pk, 1)} unit="kW" sub={d.monthPk ? `이번 달 최대 ${fmt(d.monthPk.kw, 1)} kW` : "이번 달 기록 없음"} />
      <Stat accent="cyan" label="오늘 부하율" value={pct(lf, 0)} sub="평균 수요 ÷ 최대 수요" />
      <Stat accent="violet" label="전일" value={fmt(d.y?.kwh, 1)} unit="kWh" sub={d.y ? `최대 ${fmt(d.y.pk, 1)} kW` : "기록 없음"} />
    </div>
  );
}

// ---------- 구성 비중 (오늘) ----------
interface ShareItem { key: string; name: string; value: number; color: string; missing?: boolean }

function ShareTile(p: Props) {
  const { tile, target } = p;
  const { store, version, meters, colorOf, dark } = useFems();
  const q = useAsync(() => loadOverview(store, version), [store, version, meters.length]);
  const items = useMemo<ShareItem[] | null>(() => {
    const ov = q.data;
    if (!ov) return null;
    const kwh = (id: string) => ov.hist[id]?.[ov.today]?.kwh ?? null;
    const sum = (ids: string[]) => ids.reduce((a, id) => a + (kwh(id) ?? 0), 0);
    const single = target.ids.length === 1 && !isGroupSel(target.sel) && target.sel !== "all";
    if (single) {
      const s = ov.hist[target.ids[0]]?.[ov.today];
      const pc = phaseColors(dark);
      return s ? (s.ph ?? [0, 0, 0]).map((v, k) => ({ key: "ph" + k, name: "ABC"[k] + "상", value: v, color: pc[k] })) : [];
    }
    let nodes;
    if (target.sel === "all") nodes = hasGroups(meters) ? buildTree(meters) : meters.map((m) => ({ key: m.id, label: m.name, ids: [m.id], meter: m, children: [], level: 3 }));
    else nodes = flatten(buildTree(meters)).find((n) => n.key === target.sel)?.children ?? [];
    return nodes.map((n, k) => ({
      key: n.key, name: n.label, value: sum(n.ids), missing: n.ids.every((id) => kwh(id) === null),
      color: n.meter ? colorOf(n.meter.id) : GROUP_COLORS[k % GROUP_COLORS.length],
    }));
  }, [q.data, target, meters, colorOf, dark]);
  const total = items?.reduce((a, x) => a + x.value, 0) ?? 0;
  const summary = items && <>오늘 <b className="text-foreground tabular-nums">{fmt(total, total < 100 ? 1 : 0)}</b> kWh</>;
  return (
    <Frame {...p} summary={summary}>
      {q.error ? <ErrorBox error={q.error} /> : !items ? <Spinner />
        : !items.length || total <= 0 ? <div className="flex h-full items-center justify-center text-xs text-muted-foreground">오늘 기록이 아직 없습니다</div>
          : tile.chart === "hbar" ? <ShareBars items={items} total={total} /> : <ShareDonut items={items} total={total} />}
    </Frame>
  );
}

function ShareBars({ items, total }: { items: ShareItem[]; total: number }) {
  const sorted = [...items].sort((a, b) => b.value - a.value);
  return (
    <ul className="flex h-full flex-col justify-center gap-1.5 overflow-auto py-1">
      {sorted.map((x) => {
        const sh = (x.value / total) * 100;
        return (
          <li key={x.key}>
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="flex min-w-0 items-center gap-1.5"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: x.color }} /><span className="truncate">{x.name}</span></span>
              <span className="whitespace-nowrap tabular-nums">{x.missing ? <span className="text-text-warning">기록 없음</span> : <>{fmt(x.value, 1)} kWh · <b>{fmt(sh, 0)}%</b></>}</span>
            </div>
            <div className="mt-0.5 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full" style={{ width: `${sh}%`, background: x.color }} /></div>
          </li>
        );
      })}
    </ul>
  );
}

function ShareDonut({ items, total }: { items: ShareItem[]; total: number }) {
  const option = useMemo<Option>(() => {
    const { base, card } = chartTheme();
    return {
      ...base,
      tooltip: { ...base.tooltip, trigger: "item", formatter: (x: { name: string; value: number; percent: number }) => `${x.name}<br/><b>${fmt(x.value, 1)}</b> kWh · ${fmt(x.percent, 1)}%` },
      series: [{
        type: "pie", radius: ["56%", "86%"], center: ["50%", "50%"], avoidLabelOverlap: true, label: { show: false },
        itemStyle: { borderColor: card, borderWidth: 2, borderRadius: 3 },
        data: items.map((x) => ({ name: x.name, value: Math.round(x.value * 1000) / 1000, itemStyle: { color: x.color } })),
      }],
    };
  }, [items]);
  return (
    <div className="flex h-full min-h-0 items-center gap-3">
      <div className="relative h-full min-w-0 flex-1">
        <EChart option={option} height="100%" />
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center leading-tight">
          <span className="text-[10.5px] text-muted-foreground">오늘</span>
          <span className="text-[15px] font-semibold tabular-nums">{fmt(total, total < 100 ? 1 : 0)}</span>
          <span className="text-[10.5px] text-muted-foreground">kWh</span>
        </div>
      </div>
      <ul className="max-h-full w-[46%] shrink-0 space-y-1 overflow-auto text-[12px]">
        {[...items].sort((a, b) => b.value - a.value).map((x) => (
          <li key={x.key} className="flex items-center gap-1.5">
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: x.color }} />
            <span className="min-w-0 flex-1 truncate">{x.name}</span>
            <span className="whitespace-nowrap tabular-nums text-muted-foreground">{x.missing ? "기록 없음" : `${fmt((x.value / total) * 100, 0)}%`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
