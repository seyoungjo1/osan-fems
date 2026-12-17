// 개요: 공장 전체를 한눈에 — KPI(누르면 큰 그래프 지표 전환 — Plausible) + 분류별(대›중›소) 사용 현황
//       + 시간별 대분류 사용량 + 계량기 상태표(Tremor Tracker) + 알림 미리보기
// 한전 파워플래너의 "금일 실시간 사용량"·최대수요 알림, LS ELECTRIC FEMS의 설비별 실시간 모니터링 구성을 참고
import { useMemo, useState } from "react";
import { Activity, Bell, CalendarClock, Gauge, Plug, TrendingUp } from "lucide-react";
import { useFems } from "../state";
import { useOverview } from "../overview-data";
import { Badge, Card, CardBody, CardHeader, Empty, ErrorBox, Kpi, Legend, LevelIcon, Spinner, StatusBadge, Table, Tracker, cn, fmt, pct } from "../components/ui";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { coverage, demandOf, hourlyOf, loadFactor, mergeByDate, mergeSummaries } from "../lib/energy";
import { forecastKwh, kwhUntil, typicalProfile } from "../lib/analysis";
import { SLOTS, addDays, fmtAgo, fmtTimeKst, nowMinuteKst, slotLabel, slotStart } from "../lib/kst";
import type { DaySummary } from "../lib/types";
import { STATUS, meterColor } from "../lib/palette";
import { type GroupNode, buildTree, flatten, hasGroups, pathOf, topGroups } from "../lib/groups";

type Metric = "demand" | "kwh" | "month";

export default function Overview() {
  const { meters, sel, ids, colorOf, nameOf, go, setSel } = useFems();
  const ov = useOverview();
  const [metric, setMetric] = useState<Metric>("demand");

  const v = useMemo(() => {
    if (!ov.data) return null;
    const { today, hist, total } = ov.data;
    const byDate: Record<string, DaySummary> = sel === "all" ? total : ids.length === 1 ? hist[ids[0]] ?? {} : mergeByDate(hist, ids);
    const t = byDate[today];
    const y = byDate[addDays(today, -1)];
    const lastWeek = byDate[addDays(today, -7)];
    const prof = typicalProfile(byDate, today);
    const nowMin = nowMinuteKst();
    const ySame = kwhUntil(y, nowMin);
    const tSame = kwhUntil(t, nowMin);
    const month = today.slice(0, 7);
    let mPk: { kw: number; date: string; i: number } | null = null;
    for (const [d, s] of Object.entries(byDate)) {
      if (!d.startsWith(month) || s.pk === undefined) continue;
      if (!mPk || s.pk > mPk.kw) mPk = { kw: s.pk, date: d, i: s.pki! };
    }
    const curKw = meters.filter((m) => ids.includes(m.id))
      .filter((m) => m.status === "online" || m.status === "delayed")
      .reduce((a, m) => a + (m.latest?.p ?? 0) / 1000, 0);
    return { today, t, y, lastWeek, prof, ySame, tSame, mPk, byDate, curKw, forecast: forecastKwh(t, prof) };
  }, [ov.data, sel, meters, ids]);

  if (ov.error) return <ErrorBox error={ov.error} />;
  if (!v) return <Spinner label="오늘 기록과 최근 5주 요약을 불러오는 중… (처음 한 번은 지난 기록으로 일별 요약을 만드느라 오래 걸립니다)" />;
  if (!meters.length) return <Empty>Firebase에 계량기 기록이 아직 없습니다. Shelly 스크립트가 처음 전송하면 여기에 나타납니다.</Empty>;

  const onlineN = meters.filter((m) => m.status === "online").length;
  const diffPct = v.tSame !== null && v.ySame ? ((v.tSame - v.ySame) / v.ySame) * 100 : null;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi icon={<Plug className="size-3.5" />} label="현재 전력" value={fmt(v.curKw, 1)} unit="kW"
          sub={<span>{onlineN}/{meters.length}대 정상 수신</span>} />
        <Kpi icon={<Activity className="size-3.5" />} label="오늘 사용량" value={fmt(v.t?.kwh, 1)} unit="kWh" active={metric === "kwh"} onClick={() => setMetric("kwh")}
          delta={diffPct !== null ? { text: `어제 같은 시각 대비 ${diffPct >= 0 ? "+" : ""}${fmt(diffPct, 1)}%`, good: diffPct <= 0 } : undefined} />
        <Kpi icon={<TrendingUp className="size-3.5" />} label="오늘 예상 사용량" value={fmt(v.forecast, 0)} unit="kWh"
          sub={v.prof.days >= 2 ? <span>지금까지 + 최근 4주 {v.prof.days}일 평균</span> : <span>비교할 지난 기록 부족</span>} />
        <Kpi icon={<Gauge className="size-3.5" />} label="오늘 최대수요 (15분)" value={fmt(v.t?.pk, 1)} unit="kW" active={metric === "demand"} onClick={() => setMetric("demand")}
          sub={v.t?.pki !== undefined ? <span>{slotLabel(v.t.pki)} · 부하율 {pct(loadFactor(v.t), 0)}</span> : null} />
        <Kpi icon={<CalendarClock className="size-3.5" />} label="이번 달 최대수요" value={fmt(v.mPk?.kw, 1)} unit="kW" active={metric === "month"} onClick={() => setMetric("month")}
          sub={v.mPk ? <span>{v.mPk.date.slice(5).replace("-", "/")} {slotStart(v.mPk.i)}</span> : null} />
      </div>

      <Card>
        <CardHeader
          title={metric === "demand" ? "오늘 15분 수요전력" : metric === "kwh" ? "시간별 사용량 — 오늘 vs 어제" : "이번 달 일별 최대수요"}
          desc={ids.length > 1
            ? `${nameOf(sel)} 합계 (${ids.length}대)` + (metric === "demand" && v.t && v.t.n > 0 && v.t.pk === undefined ? " — 오늘 기록이 있는 계량기가 모두 15분을 채운 구간이 아직 없습니다. 계량기를 하나씩 골라 보세요." : "")
            : nameOf(sel)}
          action={metric === "demand" ? <Legend items={[{ name: "오늘", color: colorFor(sel, colorOf) }, { name: "최근 4주 같은 요일 종류 평균", color: "#8a8a8a", dashed: true }, { name: "그 범위(최소~최대)", color: "#8a8a8a55" }]} />
            : metric === "kwh" ? <Legend items={[{ name: "오늘", color: colorFor(sel, colorOf) }, { name: "어제", color: "#9c9c9c" }]} /> : null} />
        <CardBody>
          <EChart height={300} option={metric === "demand" ? demandOpt(v.t, v.prof, colorFor(sel, colorOf)) : metric === "kwh" ? hourlyOpt(v.t, v.y, colorFor(sel, colorOf)) : monthOpt(v.byDate, v.today, colorFor(sel, colorOf))} />
        </CardBody>
      </Card>

      <HierarchyCard />

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="계량기 현황" desc="막대 = 오늘 15분 구간별 기록 상태 (초록: 15분 모두, 노랑: 일부 누락, 빨강: 없음)" />
          <CardBody className="px-0">
            <Table>
              <thead><tr><th>계량기 (설치 위치)</th><th>상태</th><th className="text-right!">현재 kW</th><th className="text-right!">오늘 kWh</th><th className="text-right!">오늘 최대수요</th><th className="min-w-64">오늘 기록</th></tr></thead>
              <tbody>
                {meters.map((m) => {
                  const s = ov.data!.todayById[m.id];
                  return (
                    <tr key={m.id} className="cursor-pointer" onClick={() => { setSel(m.id); }}>
                      <td>
                        <div className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: colorOf(m.id) }} /><span className="font-medium">{m.name}</span></div>
                        <div className="pl-4.5 text-[11px] text-muted-foreground">{m.id}{m.latest?.up ? ` · 수신 ${fmtAgo(m.latest.up)}` : ""}</div>
                      </td>
                      <td><StatusBadge status={m.status} /></td>
                      <td className="text-right tabular-nums">{m.status === "offline" ? "–" : fmt((m.latest?.p ?? NaN) / 1000, 1)}</td>
                      <td className="text-right tabular-nums">{fmt(s?.kwh, 1)}</td>
                      <td className="text-right tabular-nums">{fmt(s?.pk, 1)}<span className="ml-1 text-[11px] text-muted-foreground">{s?.pki !== undefined ? slotStart(s.pki) : ""}</span></td>
                      <td><CoverageTracker s={s} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </CardBody>
        </Card>

        <Card>
          <CardHeader icon={<Bell className="size-4" />} title="알림" desc="통신·데이터·전력 이상" action={<button onClick={() => go("alerts")} className="text-xs text-primary hover:underline">전체 보기</button>} />
          <CardBody>
            {ov.data!.alerts.length === 0 ? <Empty>지금 알림이 없습니다</Empty> : (
              <ul className="space-y-2">
                {ov.data!.alerts.slice(0, 6).map((a, i) => (
                  <li key={i} className="flex gap-2.5 rounded-lg border px-3 py-2">
                    <LevelIcon level={a.level} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">{a.title}<Badge tone="outline">{a.kind}</Badge></div>
                      <div className="truncate text-xs text-muted-foreground">{a.meterName}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">
        모든 사용량은 Shelly 1분 기록의 <code>e</code>(Wh)를 그 1분 사용량으로 보고 계산합니다 (README 미검증 2번 — 데이터 관리 화면에서 자동 판정 결과 확인).
        마지막 1분 기록: {meters.map((m) => m.latest?.ts).filter(Boolean).length ? fmtTimeKst(Math.max(...meters.map((m) => m.latest?.ts ?? 0))) : "–"}
      </p>
    </>
  );
}

function colorFor(sel: string, colorOf: (id: string) => string) {
  return colorOf(sel); // "all" = 기본 파랑
}

export function CoverageTracker({ s }: { s: DaySummary | undefined }) {
  const now = nowMinuteKst();
  const c = s ? coverage(s) : new Array(SLOTS).fill(0);
  const data = c.map((n, i) => {
    const future = i * 15 > now;
    const color = future ? "var(--muted)" : n === 15 ? STATUS.good : n > 0 ? STATUS.warning : (i + 1) * 15 > now - 10 ? "var(--muted)" : STATUS.critical;
    return { color, tooltip: `${slotLabel(i)} · ${future ? "아직" : `${n}/15분 기록`}${s && n ? ` · ${fmt((s.d[i] ?? 0) * 4, 1)}kW` : ""}` };
  });
  return <Tracker data={data} />;
}

function slotAxis() {
  return Array.from({ length: SLOTS }, (_, i) => slotStart(i));
}

function demandOpt(t: DaySummary | undefined, prof: ReturnType<typeof typicalProfile>, color: string): Option {
  const { base, ax } = chartTheme();
  const dem = t ? demandOf(t, false) : [];
  const cov = t ? coverage(t) : [];
  const lo = prof.lo, hi = prof.hi;
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      formatter: (ps: { dataIndex: number }[]) => {
        const i = ps[0].dataIndex;
        const d = dem[i];
        return `<b>${slotLabel(i)}</b><br/>오늘 ${d == null ? "–" : fmt(d, 1) + " kW"}${cov[i] !== undefined && cov[i] < 15 && cov[i] > 0 ? ` (${cov[i]}/15분, 진행 중 또는 누락)` : ""}<br/>평소 평균 ${fmt(prof.avg[i], 1)} kW<br/>평소 범위 ${fmt(lo[i], 1)}~${fmt(hi[i], 1)} kW`;
      },
    },
    xAxis: { type: "category", data: slotAxis(), ...ax, axisLabel: { ...ax.axisLabel, interval: 7 } },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [
      // 평소 범위 띠: lo 를 바닥으로 hi-lo 를 쌓음
      { type: "line", data: lo, stack: "band", symbol: "none", lineStyle: { opacity: 0 }, silent: true },
      { type: "line", data: hi.map((h, i) => (h === null || lo[i] === null ? null : h - lo[i]!)), stack: "band", symbol: "none", lineStyle: { opacity: 0 }, areaStyle: { color: "#8a8a8a", opacity: 0.16 }, silent: true },
      { type: "line", data: prof.avg, symbol: "none", lineStyle: { color: "#8a8a8a", width: 1.5, type: "dashed" }, silent: true },
      {
        type: "bar", barCategoryGap: "18%",
        data: dem.map((d, i) => ({ value: d, itemStyle: { color, opacity: cov[i] === 15 ? 1 : 0.45, borderRadius: [3, 3, 0, 0] } })),
        markPoint: t?.pki !== undefined ? { symbol: "pin", symbolSize: 38, data: [{ coord: [t.pki, (t.pk ?? 0)], value: fmt(t.pk, 0) }], label: { fontSize: 10, color: "#fff" }, itemStyle: { color } } : undefined,
      },
    ],
  };
}

function hourlyOpt(t: DaySummary | undefined, y: DaySummary | undefined, color: string): Option {
  const { base, ax } = chartTheme();
  const th = t ? hourlyOf(t) : [], yh = y ? hourlyOf(y) : [];
  return {
    ...base,
    tooltip: { ...base.tooltip, valueFormatter: (x: number) => (x == null ? "–" : fmt(x, 1) + " kWh") },
    xAxis: { type: "category", data: Array.from({ length: 24 }, (_, h) => h + "시"), ...ax },
    yAxis: { type: "value", name: "kWh", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [
      { name: "어제", type: "bar", data: yh, itemStyle: { color: "#9c9c9c", borderRadius: [3, 3, 0, 0] }, barGap: "8%" },
      { name: "오늘", type: "bar", data: th, itemStyle: { color, borderRadius: [3, 3, 0, 0] } },
    ],
  };
}

function monthOpt(byDate: Record<string, DaySummary>, today: string, color: string): Option {
  const { base, ax } = chartTheme();
  const month = today.slice(0, 7);
  const days: string[] = [];
  for (let d = month + "-01"; d.startsWith(month) && d <= today; d = addDays(d, 1)) days.push(d);
  const vals = days.map((d) => byDate[d]?.pk ?? null);
  const max = Math.max(0, ...vals.map((x) => x ?? 0));
  return {
    ...base,
    tooltip: {
      ...base.tooltip, formatter: (ps: { dataIndex: number }[]) => {
        const d = days[ps[0].dataIndex], s = byDate[d];
        return `<b>${d}</b><br/>최대수요 ${fmt(s?.pk, 1)} kW${s?.pki !== undefined ? ` (${slotLabel(s.pki)})` : ""}<br/>사용량 ${fmt(s?.kwh, 1)} kWh`;
      },
    },
    xAxis: { type: "category", data: days.map((d) => Number(d.slice(8)) + "일"), ...ax },
    yAxis: { type: "value", name: "kW", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: [{ type: "bar", data: vals.map((x) => ({ value: x, itemStyle: { color, opacity: x === max ? 1 : 0.55, borderRadius: [3, 3, 0, 0] } })), barMaxWidth: 26 }],
  };
}

/** 분류별 사용 현황: 대분류 › 중분류 › 소분류 › 계량기 나무 + 오늘 시간별 대분류 사용량 */
function HierarchyCard() {
  const { meters, setSel, sel, dark } = useFems();
  const ov = useOverview();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const data = useMemo(() => {
    if (!ov.data) return null;
    const { today, hist } = ov.data;
    const month = today.slice(0, 7);
    const tree = buildTree(meters);
    const flat = flatten(tree);
    const tops = topGroups(meters);
    const sumOf = (ids: string[]) => {
      let kwh = 0, mkwh = 0, kw = 0, on = 0;
      for (const id of ids) {
        kwh += hist[id]?.[today]?.kwh ?? 0;
        for (const [d, x] of Object.entries(hist[id] ?? {})) if (d.startsWith(month)) mkwh += x.kwh;
        const m = meters.find((x) => x.id === id);
        if (m && (m.status === "online" || m.status === "delayed")) { kw += (m.latest?.p ?? 0) / 1000; on++; }
      }
      const pk = mergeSummaries(ids.map((id) => hist[id]?.[today]).filter((x): x is DaySummary => !!x))?.pk;
      return { kwh, mkwh, kw, on, pk };
    };
    const rows = flat.map((n) => ({ n, ...sumOf(n.ids) }));
    const total = sumOf(meters.map((m) => m.id)).kwh;
    // 오늘 시간별 사용량: 대분류별(분류가 하나뿐이면 계량기별)로 쌓음
    const byTop = tops.length > 1;
    const stacks = (byTop ? tops.map((g) => ({ name: g, ids: meters.filter((m) => pathOf(m)[0] === g).map((m) => m.id) })) : meters.map((m) => ({ name: m.name, ids: [m.id] })))
      .map((x, i) => ({ ...x, color: meterColor(i, dark), h: Array.from({ length: 24 }, (_, h) => x.ids.reduce((a, id) => { const t = hist[id]?.[today]; return a + (t ? (hourlyOf(t)[h] ?? 0) : 0); }, 0)) }));
    return { rows, total, stacks, byTop, grouped: hasGroups(meters) };
  }, [ov.data, meters, dark]);
  if (!data) return null;
  const isOpen = (k: string, level: number) => open[k] ?? level < 1;
  const visible = data.rows.filter(({ n }) => {
    // 조상이 모두 펼쳐져 있어야 보임
    const anc = data.rows.filter((r) => r.n.level < n.level && r.n.children.length && contains(r.n, n.key));
    return anc.every((r) => isOpen(r.n.key, r.n.level));
  });
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Card className="xl:col-span-3">
        <CardHeader title="분류별 사용 현황" desc={data.grouped ? "대분류 › 중분류 › 소분류 › 계량기. 이름을 누르면 그 묶음을 선택, ▸ 를 누르면 펼침" : "설비 매핑 화면에서 대분류·중분류·소분류를 적으면 여기서 묶어 보여 줍니다"} />
        <CardBody className="px-0">
          <Table>
            <thead><tr><th>분류 · 계량기</th><th className="text-right!">현재 kW</th><th className="text-right!">오늘 kWh</th><th className="min-w-40">오늘 비중</th><th className="text-right!">오늘 최대수요</th><th className="text-right!">이번 달 kWh</th></tr></thead>
            <tbody>
              {visible.map(({ n, kwh, mkwh, kw, on, pk }) => {
                const share = data.total > 0 ? (kwh / data.total) * 100 : 0;
                const leaf = n.level === 3;
                return (
                  <tr key={n.key} className={cn(sel === n.key && "bg-accent/60")}>
                    <td>
                      <div className="flex items-center gap-1" style={{ paddingLeft: `${(leaf ? Math.min(n.level, depthOf(n, data.rows)) : n.level) * 16}px` }}>
                        {!leaf ? (
                          <button className="w-4 text-muted-foreground" onClick={() => setOpen((o) => ({ ...o, [n.key]: !isOpen(n.key, n.level) }))}>{isOpen(n.key, n.level) ? "▾" : "▸"}</button>
                        ) : <span className="size-2.5 shrink-0 rounded-sm" style={{ background: n.meter!.color }} />}
                        <button onClick={() => setSel(n.key)} className={cn("truncate text-left hover:underline", !leaf && "font-semibold", n.level === 0 && "text-[15px]")}>{n.label}</button>
                        {!leaf && <span className="text-[11px] text-muted-foreground">{on}/{n.ids.length}대</span>}
                        {leaf && n.meter!.status !== "online" && <StatusBadge status={n.meter!.status} />}
                      </div>
                    </td>
                    <td className="text-right tabular-nums">{fmt(kw, 1)}</td>
                    <td className="text-right tabular-nums">{fmt(kwh, 1)}</td>
                    <td><div className="flex items-center gap-2"><div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${share}%`, opacity: leaf ? 0.55 : 1 }} /></div><span className="w-11 text-right text-xs tabular-nums text-muted-foreground">{fmt(share, 1)}%</span></div></td>
                    <td className="text-right tabular-nums">{fmt(pk, 1)}</td>
                    <td className="text-right tabular-nums">{fmt(mkwh, 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </CardBody>
      </Card>
      <Card className="xl:col-span-2">
        <CardHeader title={data.byTop ? "오늘 시간별 사용량 — 대분류별" : "오늘 시간별 사용량 — 계량기별"} desc="시간마다 쌓은 막대 (kWh)" action={<Legend items={data.stacks.map((x) => ({ name: x.name, color: x.color }))} />} />
        <CardBody><EChart height={300} option={stackOpt(data.stacks)} /></CardBody>
      </Card>
    </div>
  );
}

function contains(n: GroupNode, key: string): boolean {
  return n.children.some((c) => c.key === key || contains(c, key));
}
/** 계량기 잎의 들여쓰기 = 부모 묶음 깊이 + 1 */
function depthOf(n: GroupNode, rows: { n: GroupNode }[]): number {
  let d = 0;
  for (const r of rows) if (r.n.level < 3 && contains(r.n, n.key)) d = Math.max(d, r.n.level + 1);
  return d;
}

function stackOpt(stacks: { name: string; color: string; h: number[] }[]): Option {
  const { base, ax, card } = chartTheme();
  return {
    ...base,
    tooltip: { ...base.tooltip, valueFormatter: (x: number) => (x == null ? "–" : fmt(x, 1) + " kWh") },
    xAxis: { type: "category", data: Array.from({ length: 24 }, (_, h) => h + "시"), ...ax, axisLabel: { ...ax.axisLabel, interval: 2 } },
    yAxis: { type: "value", name: "kWh", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: stacks.map((x, i) => ({
      name: x.name, type: "bar", stack: "t", data: x.h.map((v) => (v ? +v.toFixed(3) : null)), barCategoryGap: "25%",
      itemStyle: { color: x.color, borderColor: card, borderWidth: 1, borderRadius: i === stacks.length - 1 ? [3, 3, 0, 0] : 0 },
    })),
  };
}
