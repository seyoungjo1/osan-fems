// 공용 사용량 그래프
// - 단위: 1분 › 5분 › 15분 › 시간별 › 일별 › 월별 (기준 = 오늘)
// - X축 범위: 단위마다 미리 정한 범위 + 아래 슬라이더로 끌어서 확대 + ◀ ▶ 로 앞뒤 이동 + 날짜 직접 선택
// - 수신이 끊긴 구간은 노란 띠와 "n대 미수신" 표시 (끊긴 것을 사용량이 줄어든 것으로 보지 않게)
// emoncms MyElectric(3h·6h·D·W·M·Y 버튼과 ◀ ▶), 동아TG FEMS(금일·일별·월별 탭 + 피크선), LS ITC 계소별 사용량 조회(주기 선택)를 참고
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Layers, Sigma } from "lucide-react";
import { useAsync, useFems } from "../state";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { DateInput, Segmented, Spinner, ErrorBox, cn, fmt } from "../components/ui";
import { DEFAULT_RANGE, RANGES, STEP_SEC, UNITS, type Unit, type UsageData, loadUsage } from "../lib/usage";
import { addDays, addMonths, todayKst } from "../lib/kst";
import { vgrad } from "./parts";

export interface UsageView { unit: Unit; range: string; end: string }

export function useUsageView(init?: Partial<UsageView>) {
  const [v, setV] = useState<UsageView>({ unit: init?.unit ?? "1m", range: init?.range ?? DEFAULT_RANGE[init?.unit ?? "1m"], end: init?.end ?? todayKst() });
  return [v, setV] as const;
}

/** 단위·범위·기준일에 맞는 사용량 (새 데이터가 오면 다시 계산) */
export function useUsage(ids: string[], v: UsageView) {
  const { store, version, nameOf } = useFems();
  const r = RANGES[v.unit].find((x) => x.key === v.range) ?? RANGES[v.unit][0];
  return useAsync(() => loadUsage(store, ids, nameOf, v.unit, v.end, r), [store, version, ids.join(","), v.unit, v.range, v.end]);
}

export function UsageControls({ v, set, compact, units }: { v: UsageView; set: (v: UsageView) => void; compact?: boolean; units?: Unit[] }) {
  const today = todayKst();
  const r = RANGES[v.unit].find((x) => x.key === v.range) ?? RANGES[v.unit][0];
  const shift = (dir: -1 | 1) => {
    if (v.unit === "1M") { const ym = addMonths(v.end.slice(0, 7), dir * (r.months ?? 12)); const e = ym + v.end.slice(7); set({ ...v, end: e > today ? today : e }); return; }
    // "최근 n시간"에서 앞으로 가면 그날 하루 보기로 바꿈
    const days = r.days ?? 1;
    const e = addDays(v.end, dir * days);
    set({ ...v, end: e > today ? today : e, range: r.mins ? "1d" : v.range });
  };
  return (
    <div className={cn("flex flex-wrap items-center gap-2", compact && "gap-1.5")}>
      <Segmented size="sm" value={v.unit} onChange={(u) => set({ ...v, unit: u, range: DEFAULT_RANGE[u] })} options={units ? UNITS.filter((x) => units.includes(x.value)) : UNITS} />
      <Segmented size="sm" value={r.key} onChange={(k) => set({ ...v, range: k })} options={RANGES[v.unit].map((x) => ({ value: x.key, label: x.label }))} />
      <div className="flex items-center gap-1">
        <button onClick={() => shift(-1)} className="flex size-8 items-center justify-center rounded-lg border bg-card hover:bg-muted" title="이전"><ChevronLeft className="size-4" /></button>
        {v.unit === "1M"
          ? <DateInput type="month" value={v.end.slice(0, 7)} max={today.slice(0, 7)} onChange={(m) => set({ ...v, end: m === today.slice(0, 7) ? today : m + "-28" })} />
          : <DateInput value={v.end} max={today} onChange={(d) => set({ ...v, end: d, range: r.mins && d !== today ? "1d" : v.range })} />}
        <button onClick={() => shift(1)} disabled={v.end >= today} className="flex size-8 items-center justify-center rounded-lg border bg-card hover:bg-muted disabled:opacity-40" title="다음"><ChevronRight className="size-4" /></button>
        {v.end !== today && <button onClick={() => set({ ...v, end: today })} className="h-8 rounded-lg border bg-card px-2.5 text-xs font-medium hover:bg-muted">오늘</button>}
      </div>
    </div>
  );
}

const UNIT_NAME: Record<Unit, string> = { "1m": "1분", "5m": "5분", "15m": "15분", "1h": "1시간", "1d": "하루", "1M": "한 달" };

/** 범위 요약 (합계·최대 구간·미수신) */
export function usageStats(u: UsageData) {
  let sum = 0, max = -1, maxI = -1, missB = 0;
  const missWho = new Set<string>();
  u.total.forEach((x, i) => {
    if (x !== null) { sum += x; if (x > max && !u.scaled[i].length) { max = x; maxI = i; } }
    if (u.miss[i] > 0) { missB++; u.missNames[i].forEach((n) => missWho.add(n)); }
  });
  const step = STEP_SEC[u.unit];
  const scaledB = u.scaled.filter((x) => x.length > 0).length;
  return { sum, max: maxI >= 0 ? max : null, maxLabel: maxI >= 0 ? u.labels[maxI] : "", maxKw: maxI >= 0 && step && step <= 3600 ? max / (step / 3600) : null, missB, missWho: [...missWho], scaledB };
}

export type UsageMode = "bar" | "line" | "area" | "stack";

export function UsageChart({ u, height, stack, colorOf, nameOf, peakLine, mode, kw, compact }: {
  u: UsageData; height: number | string; stack?: boolean; colorOf: (id: string) => string; nameOf: (id: string) => string; peakLine?: boolean;
  mode?: UsageMode; // 그래프 형식 (없으면 stack 값으로 막대/계량기별 누적)
  kw?: boolean; // 사용량 대신 구간 평균 전력(kW)으로 (1분~1시간 단위)
  compact?: boolean; // 작은 칸: 아래 슬라이더 없이 휠로만 확대
}) {
  const m: UsageMode = mode ?? (stack ? "stack" : "bar");
  const option = useMemo<Option>(() => usageOption(u, m, colorOf, nameOf, !!peakLine, !!kw, !!compact), [u, m, colorOf, nameOf, peakLine, kw, compact]);
  return <EChart option={option} height={height} />;
}

const KST_MS = 9 * 3600_000;
/** 시간 축: 한국시간으로 보이게 9시간 더한 값을 UTC로 표시 (브라우저 시간대와 무관) */
const tx = (ts: number) => ts * 1000 + KST_MS;

function usageOption(u: UsageData, mode: UsageMode, colorOf: (id: string) => string, nameOf: (id: string) => string, peakLine: boolean, kwMode: boolean, compact: boolean): Option {
  const { base, ax, text } = chartTheme();
  const step = STEP_SEC[u.unit];
  const n = u.t.length;
  const primary = getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() || "#338ced";
  const warn = "#fbb315";
  const kw = kwMode && step > 0 && step <= 3600;
  const f = kw ? 3600 / step : 1; // kWh → kW
  const U = kw ? "kW" : "kWh";
  const cv = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * f * 1000) / 1000);
  const decal = { symbol: "rect", symbolSize: 1, dashArrayX: [1, 0], dashArrayY: [3, 3], rotation: -Math.PI / 4, color: "rgba(255,255,255,0.45)" };
  const flagged = (i: number) => u.miss[i] > 0 || u.part[i] > 0;
  const startOf = (i: number) => tx(u.t[i]);
  const endOf = (i: number) => (u.unit === "1M" ? (i + 1 < n ? tx(u.t[i + 1]) : tx(u.endTs)) : tx(u.t[i] + step));
  const mid = (i: number) => (startOf(i) + endOf(i)) / 2;

  // 미수신 띠: 연속 구간마다
  const areas: unknown[] = [];
  for (let i = 0; i < n; i++) {
    if (u.miss[i] === 0) continue;
    let j = i;
    while (j + 1 < n && u.miss[j + 1] > 0) j++;
    const k = Math.max(...u.miss.slice(i, j + 1));
    const who = [...new Set(u.missNames.slice(i, j + 1).flat())];
    areas.push([{ xAxis: startOf(i), name: compact ? `${k}대 미수신` : who.length <= 2 ? who.join("·") + " 미수신" : `${k}대 미수신` }, { xAxis: endOf(j) }]);
    i = j;
  }
  const markArea = areas.length ? {
    silent: true,
    itemStyle: { color: "rgba(251,179,21,0.13)" },
    label: { show: true, position: "insideTop", color: warn, fontSize: compact ? 10 : 11, fontWeight: 600 },
    data: areas,
  } : undefined;

  const pt = (i: number, v: number | null) => [mid(i), cv(v), i];
  const series: unknown[] = [];
  const barCommon = { barCategoryGap: n > 200 ? "5%" : "25%", large: n > 1500 };
  const isScaled = (i: number) => u.scaled[i].length > 0;
  // 환산한 막대(일부 분만 기록 → 구간 길이로 환산)는 옅게 + 점선 테두리
  const scaledStyle = (color: string) => ({ color, opacity: 0.5, borderColor: color, borderType: "dashed", borderWidth: 1 });
  if (mode === "stack" && u.ids.length > 1) {
    u.ids.forEach((id, si) => {
      series.push({
        type: "bar", name: nameOf(id), stack: "s", ...barCommon, itemStyle: { color: colorOf(id) },
        data: u.estByMeter[id].map((x, i) => (x !== null && u.scaled[i].some((s) => s.id === id) ? { value: pt(i, x), itemStyle: scaledStyle(colorOf(id)) } : pt(i, x))),
        markArea: si === 0 ? markArea : undefined,
      });
    });
  } else if (mode === "line" || mode === "area") {
    series.push({
      type: "line", name: kw ? "전력" : "사용량", data: u.est.map((x, i) => pt(i, x)), symbol: "none", connectNulls: false, smooth: 0.15,
      lineStyle: { width: 2, color: "#4fb0ff" }, itemStyle: { color: "#4fb0ff" },
      areaStyle: mode === "area" ? { color: vgrad("rgba(79,176,255,0.45)", "rgba(79,176,255,0.03)") } : undefined,
      markArea,
    });
  } else {
    series.push({
      type: "bar", name: kw ? "전력" : "사용량", ...barCommon,
      data: u.est.map((x, i) => (x === null ? pt(i, x)
        : isScaled(i) ? { value: pt(i, x), itemStyle: { ...scaledStyle("#4fb0ff"), decal: flagged(i) ? decal : undefined } }
        : flagged(i) ? { value: pt(i, x), itemStyle: { color: primary, opacity: 0.55, decal } } : pt(i, x))),
      itemStyle: { color: vgrad("#4fb0ff", "#1d5fd0"), borderRadius: n > 120 ? 0 : [3, 3, 0, 0] },
      markArea,
    });
  }
  // 합계 (보이지 않는 선) — 툴팁과 최대 표시용. 최대는 환산하지 않은(다 기록된) 구간에서만
  const tot = u.total;
  let maxI = -1;
  tot.forEach((x, i) => { if (x !== null && !isScaled(i) && (maxI < 0 || x > tot[maxI]!)) maxI = i; });
  const kwOf = (x: number) => (!kw && step && step <= 3600 ? ` (${fmt(x / (step / 3600), 1)} kW)` : "");
  const maxV = maxI >= 0 ? cv(tot[maxI])! : 0;
  series.push({
    type: "line", name: "합계", data: u.est.map((x, i) => pt(i, x)), symbol: "none", lineStyle: { opacity: 0 }, silent: true, z: 5,
    markPoint: peakLine && maxI >= 0 && !compact ? {
      symbol: "pin", symbolSize: 34, itemStyle: { color: "#f07071" },
      label: { fontSize: 10, color: "#fff", formatter: () => "최대" },
      data: [{ coord: [mid(maxI), maxV] }],
    } : undefined,
    markLine: peakLine && maxI >= 0 ? {
      symbol: "none", silent: true, lineStyle: { color: "#f07071", type: "dashed", width: 1 },
      label: { color: "#f07071", fontSize: compact ? 10 : 11, position: "insideEndTop", formatter: () => compact ? `최대 ${fmt(maxV, maxV < 100 ? 2 : 0)} ${U}` : `최대 ${fmt(maxV, maxV < 100 ? 2 : 0)} ${U}${kwOf(tot[maxI]!)} · ${u.labels[maxI]}` },
      data: [{ yAxis: maxV }],
    } : undefined,
  });

  return {
    ...base,
    useUTC: true,
    grid: { left: 8, right: compact ? 10 : 18, top: compact ? 18 : 26, bottom: compact ? 4 : 44, containLabel: true },
    tooltip: {
      ...base.tooltip,
      axisPointer: { type: "line", lineStyle: { color: text, type: "dashed" } },
      formatter: (ps: { value: [number, number | null, number] }[]) => {
        const i = ps[0]?.value?.[2] ?? 0;
        const x = u.total[i];
        const lines = [`<b>${u.labels[i]}</b> <span style="opacity:.7">(${UNIT_NAME[u.unit]}${kw ? " 평균 전력" : ""})</span>`];
        if (u.future[i]) lines.push("아직 오지 않은 시간");
        else {
          const sc = u.scaled[i];
          const len = step / 60;
          if (sc.length) {
            lines.push(`<span style="color:#7cc4ff">환산 <b>${fmt(cv(u.est[i]), 3)}</b> ${U}</span> · 실측 ${fmt(cv(x), 3)} ${U}`);
            lines.push(`<span style="opacity:.8">일부 분만 기록 → ${len}분으로 환산: ${sc.map((s) => `${nameOf(s.id)} ${s.n}분×${String(Math.round((len / s.n) * 100) / 100)}`).join(", ")}</span>`);
          } else lines.push(`${kw ? "평균" : "합계"} <b>${fmt(cv(x), 3)}</b> ${U}` + (!kw && x !== null && step && step <= 3600 ? ` · 평균 ${fmt(x / (step / 3600), 1)} kW` : ""));
          if (u.ids.length > 1) for (const id of u.ids) lines.push(`<span style="color:${colorOf(id)}">■</span> ${nameOf(id)} ${u.byMeter[id][i] === null ? "<span style='color:#fbb315'>기록 없음</span>" : fmt(cv(u.byMeter[id][i]), 3) + " " + U}`);
          if (u.miss[i]) lines.push(`<span style="color:#fbb315">⚠ 미수신 ${u.miss[i]}대: ${u.missNames[i].join(", ")} — 합계에 빠짐</span>`);
          if (u.part[i]) lines.push(`<span style="color:#fbb315">⚠ 일부 분 누락: ${u.partNames[i].join(", ")}</span>`);
        }
        return lines.join("<br/>");
      },
    },
    xAxis: {
      type: "time", min: tx(u.startTs), max: tx(u.endTs), ...ax,
      splitLine: { show: false },
      axisLabel: {
        ...ax.axisLabel, hideOverlap: true, fontSize: compact ? 10 : 11,
        formatter: { year: "{yyyy}년", month: "{yyyy}.{MM}", day: "{M}/{d}", hour: "{HH}:{mm}", minute: "{HH}:{mm}", second: "{HH}:{mm}", millisecond: "{HH}:{mm}", none: "{M}/{d} {HH}:{mm}" },
      },
    },
    yAxis: { type: "value", name: U, nameTextStyle: { color: text, fontSize: compact ? 10 : 11, align: "right" }, ...ax, axisLabel: { ...ax.axisLabel, fontSize: compact ? 10 : 11 }, axisLine: { show: false } },
    dataZoom: compact
      ? [{ type: "inside", start: 0, end: 100, filterMode: "weakFilter" }]
      : [
        { type: "inside", start: 0, end: 100, filterMode: "weakFilter" },
        { type: "slider", height: 16, bottom: 6, start: 0, end: 100, filterMode: "weakFilter", borderColor: "transparent", textStyle: { color: text, fontSize: 10 }, brushSelect: false, labelFormatter: "" },
      ],
    series,
  };
}

/** 그래프 + 조작 + 요약 한 덩어리 (여러 화면에서 그대로 씀) */
export function UsagePanel({ ids, height, defaultStack = false, title, peakLine = true, compact }: {
  ids: string[]; height: number | string; defaultStack?: boolean; title?: string; peakLine?: boolean; compact?: boolean;
}) {
  const { colorOf, nameOf } = useFems();
  const [v, set] = useUsageView();
  const [stack, setStack] = useState(defaultStack);
  const q = useUsage(ids, v);
  const st = q.data ? usageStats(q.data) : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {title && <h3 className="text-[15px] font-semibold tracking-tight">{title}</h3>}
        <div className="flex flex-wrap items-center gap-2">
          <UsageControls v={v} set={set} compact={compact} />
          {ids.length > 1 && (
            <Segmented size="sm" value={stack ? "s" : "t"} onChange={(x) => setStack(x === "s")}
              options={[{ value: "t", label: <span className="inline-flex items-center gap-1"><Sigma className="size-3" />합계</span> }, { value: "s", label: <span className="inline-flex items-center gap-1"><Layers className="size-3" />계량기별</span> }]} />
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {st && <>
          <span>범위 합계 <b className="text-foreground tabular-nums">{fmt(st.sum, st.sum < 10 ? 3 : 1)}</b> kWh</span>
          {st.max !== null && <span>최대 구간 <b className="text-foreground tabular-nums">{fmt(st.max, st.max < 10 ? 3 : 1)}</b> kWh ({st.maxLabel}{st.maxKw !== null ? ` · ${fmt(st.maxKw, 1)} kW` : ""})</span>}
          {st.missB > 0
            ? <span className="font-medium text-text-warning">⚠ 미수신 구간 {st.missB}개 ({st.missWho.join(", ")}) — 그 구간은 나머지 계량기 합</span>
            : <span>미수신 구간 없음</span>}
          <span className="ml-auto whitespace-nowrap">아래 막대·휠로 X축 범위 조절</span>
        </>}
      </div>
      <div className="relative mt-1 min-h-0 flex-1">
        {q.error ? <ErrorBox error={q.error} /> : q.data ? <UsageChart u={q.data} height={height} stack={stack} colorOf={colorOf} nameOf={nameOf} peakLine={peakLine} /> : <Spinner />}
        {q.loading && q.data && <div className="absolute right-2 top-1 text-[11px] text-muted-foreground">불러오는 중…</div>}
      </div>
    </div>
  );
}
