// 사용량 조회 — 왼쪽 대상 나무(대›중›소›계량기), 가운데 큰 그래프 + 같은 범위의 나무 표, 오른쪽 3상 계측값
// 참고: 동아TG FEMS(현재·금일·평균 사용량 숫자, 금일/일별/월별 탭, 피크선, 시간별 표, 오른쪽 3상 전압 패널),
//       LS ITC 계소별 사용량 조회(사업장·검침대상·기간·주기 선택, 계소 나무 × 시간 표), Advantech iFactory(왼쪽 나무 메뉴)
import { type ReactNode, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, Download, FolderTree, Gauge, Layers, ListOrdered, Sigma, Sun, Table2, Waves, Zap } from "lucide-react";
import { useAsync, useFems } from "../state";
import { ErrorBox, Segmented, Spinner, cn, fmt } from "../components/ui";
import { type GroupNode, buildTree } from "../lib/groups";
import { STEP_SEC, regroup, type UsageData } from "../lib/usage";
import { todayKst } from "../lib/kst";
import { unbalance } from "../lib/energy";
import type { Meter } from "../lib/types";
import { Panel, Stat } from "./parts";
import { UsageChart, UsageControls, usageStats, useUsage, useUsageView } from "./UsageChart";

export default function Usage() {
  const { ids, meters, colorOf, nameOf, sel, store } = useFems();
  const [v, set] = useUsageView();
  const [stack, setStack] = useState(true);
  const q = useUsage(ids, v);
  const u = q.data;
  const st = u ? usageStats(u) : null;
  const curKw = meters.filter((m) => ids.includes(m.id) && m.status === "online").reduce((a, m) => a + (store.lastMinuteKw(m.id) ?? (m.latest?.p ?? 0) / 1000), 0); // 마지막 1분 평균
  const notOnline = meters.filter((m) => ids.includes(m.id) && m.status !== "online");
  const nB = u ? u.total.filter((x) => x !== null).length : 0;

  return (
    <div className="grid h-[calc(100vh-76px)] min-h-[700px] grid-cols-[240px_minmax(0,1fr)_300px] gap-3">
      <Panel title="검침 대상" icon={<FolderTree />} accent="sky" bodyClass="overflow-auto p-2"><TargetTree /></Panel>

      <div className="flex min-h-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2">
          <span className="mr-1 text-sm font-semibold">{nameOf(sel)}</span>
          <UsageControls v={v} set={set} />
          {ids.length > 1 && (
            <Segmented size="sm" value={stack ? "s" : "t"} onChange={(x) => setStack(x === "s")}
              options={[{ value: "t", label: <span className="inline-flex items-center gap-1"><Sigma className="size-3" />합계</span> }, { value: "s", label: <span className="inline-flex items-center gap-1"><Layers className="size-3" />계량기별</span> }]} />
          )}
          {u && <button onClick={() => downloadCsv(u, nameOf)} className="ml-auto flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs hover:bg-muted"><Download className="size-3.5" />CSV 저장</button>}
        </div>

        <div className="grid grid-cols-5 gap-2">
          <Stat big accent="sky" icon={<Zap />} label="현재 전력" value={fmt(curKw, 1)} unit="kW" warn={notOnline.length ? `미수신 ${notOnline.length}대 제외` : undefined} sub={notOnline.length ? undefined : "정상 수신 계량기 합"} />
          <Stat big accent="blue" icon={<Sun />} label="범위 합계" value={st ? fmt(st.sum, st.sum < 100 ? 2 : 0) : "–"} unit="kWh" sub={u ? `${u.labels[0]} ~ ${u.labels[u.labels.length - 1]}` : undefined} />
          <Stat big accent="teal" icon={<BarChart3 />} label="구간 평균" value={st && nB ? fmt(st.sum / nB, 3) : "–"} unit="kWh" sub={u && STEP_SEC[u.unit] && STEP_SEC[u.unit] <= 3600 && st && nB ? `평균 ${fmt(st.sum / nB / (STEP_SEC[u.unit] / 3600), 1)} kW` : `기록 있는 ${nB}개 구간`} />
          <Stat big accent="rose" icon={<Gauge />} label="최대 구간" value={st?.max != null ? fmt(st.max, 3) : "–"} unit="kWh" sub={st?.max != null ? `${st.maxLabel}${st.maxKw !== null ? ` · ${fmt(st.maxKw, 1)} kW` : ""}` : undefined} />
          <Stat big accent="violet" icon={<AlertTriangle />} label="미수신 구간" value={st ? st.missB : "–"} unit="개" warn={st?.missB ? st.missWho.join(", ") + " — 합계에서 빠짐" : undefined} sub={st && !st.missB ? "모든 계량기 기록 있음" : undefined} />
        </div>

        <Panel title="사용량 그래프" icon={<BarChart3 />} accent="blue" className="h-[430px] shrink-0">
          {q.error ? <ErrorBox error={q.error} /> : u ? <UsageChart u={u} height={360} stack={stack} colorOf={colorOf} nameOf={nameOf} peakLine /> : <Spinner />}
        </Panel>

        <Panel title="사용량 표 (대분류 › 중분류 › 소분류 › 계량기)" icon={<Table2 />} accent="indigo" className="flex-1" bodyClass="overflow-auto p-0">
          {u ? <TreeTable u={u} /> : <Spinner />}
        </Panel>
      </div>

      <div className="flex min-h-0 flex-col gap-3">
        <Panel title="3상 계측값 (마지막 1분)" icon={<Waves />} accent="teal" className="flex-1" bodyClass="overflow-auto"><PhasePanel ids={ids} /></Panel>
        <Panel title="범위 사용량 순위" icon={<ListOrdered />} accent="fuchsia" className="h-[300px] shrink-0" bodyClass="overflow-auto">
          {u ? <Ranking u={u} /> : <Spinner />}
        </Panel>
      </div>
    </div>
  );
}

/** 왼쪽 대상 나무 (누르면 그 대상의 합계) */
function TargetTree() {
  const { meters, sel, setSel, store } = useFems();
  const tree = useMemo(() => buildTree(meters), [meters]);
  const Item = ({ k, label, depth, n, m }: { k: string; label: string; depth: number; n?: number; m?: Meter }) => (
    <button onClick={() => setSel(k)} style={{ paddingLeft: 8 + depth * 14 }}
      className={cn("flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-[13px]", sel === k ? "bg-primary/20 font-semibold text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
      {m ? <span className={cn("size-2 shrink-0 rounded-full", m.status === "online" ? "bg-good" : m.status === "delayed" ? "bg-warning" : "bg-critical")} /> : <span className="text-[10px]">▾</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {n !== undefined && <span className="text-[11px] text-muted-foreground">{n}대</span>}
      {m && <span className="text-[11px] tabular-nums">{m.status === "online" ? fmt(store.lastMinuteKw(m.id) ?? (m.latest?.p ?? 0) / 1000, 1) + " kW" : "–"}</span>}
    </button>
  );
  const walk = (nodes: GroupNode[], depth: number): ReactNode[] => nodes.flatMap((x) => [
    <Item key={x.key} k={x.key} label={x.label} depth={depth} n={x.meter ? undefined : x.ids.length} m={x.meter} />,
    ...walk(x.children, depth + 1),
  ]);
  return <div className="space-y-0.5"><Item k="all" label="공장 전체" depth={0} n={meters.length} />{walk(tree, 1)}</div>;
}

/** 나무 표: 행 = 대분류·중분류·소분류·계량기, 열 = 그래프와 같은 구간 (많으면 묶음) */
function TreeTable({ u }: { u: UsageData }) {
  const { meters, colorOf } = useFems();
  const g = useMemo(() => regroup(u, u.unit === "1d" ? 31 : 24), [u]);
  const tree = useMemo(() => buildTree(meters.filter((m) => u.ids.includes(m.id))), [meters, u.ids]);
  const rowVals = (nids: string[]) => g.labels.map((_, j) => { let s = 0, any = false; for (const id of nids) { const x = g.byMeter[id]?.[j]; if (x !== null && x !== undefined) { s += x; any = true; } } return any ? s : null; });
  const rows: { key: string; label: string; depth: number; vals: (number | null)[]; meter?: Meter }[] = [];
  const walk = (nodes: GroupNode[], depth: number) => { for (const n of nodes) { rows.push({ key: n.key, label: n.label, depth, vals: rowVals(n.ids), meter: n.meter }); walk(n.children, depth + 1); } };
  walk(tree, 1);
  const digits = (x: number) => (x < 10 ? 2 : x < 1000 ? 1 : 0);
  const sum = (a: (number | null)[]) => a.reduce<number>((p, x) => p + (x ?? 0), 0);
  const unitName = { "1m": "1분", "5m": "5분", "15m": "15분", "1h": "1시간", "1d": "하루", "1M": "한 달" }[u.unit];
  return (
    <div>
      {g.factor > 1 && <p className="px-3 pt-2 text-[11px] text-muted-foreground">표는 {unitName} {g.factor}개씩 묶어 보여 줍니다 (그래프와 CSV는 {unitName} 단위). 단위: kWh</p>}
      <table className="w-full border-collapse text-[12px] tabular-nums">
        <thead className="sticky top-0 z-10 bg-card">
          <tr className="border-b text-muted-foreground">
            <th className="sticky left-0 z-10 min-w-48 bg-card px-3 py-1.5 text-left font-medium">구분</th>
            <th className="px-2 py-1.5 text-right font-semibold text-foreground">합계</th>
            {g.labels.map((l, j) => <th key={j} className={cn("min-w-12 px-1.5 py-1.5 text-right font-medium whitespace-nowrap", g.miss[j] > 0 && "text-text-warning")}>{l}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="border-b bg-muted/50 font-semibold">
            <td className="sticky left-0 bg-muted px-3 py-1.5">합계</td>
            <td className="px-2 py-1.5 text-right">{fmt(sum(g.total), 1)}</td>
            {g.total.map((x, j) => <td key={j} className={cn("px-1.5 py-1.5 text-right", g.miss[j] > 0 && "bg-warning/10 text-text-warning")} title={g.miss[j] ? `미수신 ${g.miss[j]}대 — 나머지 계량기 합` : undefined}>{x === null ? "–" : fmt(x, digits(x))}</td>)}
          </tr>
          {rows.map((r) => (
            <tr key={r.key} className="border-b hover:bg-muted/40">
              <td className="sticky left-0 bg-card px-3 py-1.5" style={{ paddingLeft: 12 + (r.depth - 1) * 14 }}>
                <span className="flex items-center gap-1.5">
                  {r.meter ? <span className="size-2 rounded-sm" style={{ background: colorOf(r.meter.id) }} /> : <span className="text-[10px] text-muted-foreground">▾</span>}
                  <span className={cn("truncate", !r.meter && "font-medium")}>{r.label}</span>
                </span>
              </td>
              <td className="px-2 py-1.5 text-right font-medium">{fmt(sum(r.vals), 1)}</td>
              {r.vals.map((x, j) => <td key={j} className={cn("px-1.5 py-1.5 text-right", x === null ? "text-muted-foreground" : "")}>{x === null ? (r.meter ? "·" : "–") : fmt(x, digits(x))}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 3상 전압·전류 (동아TG 오른쪽 패널): 계량기마다 마지막 1분 값 */
function PhasePanel({ ids }: { ids: string[] }) {
  const { store, version, nameOf, meters } = useFems();
  const q = useAsync(async () => Promise.all(ids.slice(0, 12).map(async (id) => ({ id, s: await store.series(id, todayKst()) }))), [store, version, ids.join(",")]);
  if (!q.data) return <Spinner />;
  return (
    <div className="space-y-3">
      {q.data.map(({ id, s }) => {
        const i = s.lastMinute;
        const m = meters.find((x) => x.id === id);
        const val = (a: (number | null)[]) => (i >= 0 ? a[i] : null);
        const va = [val(s.va), val(s.vb), val(s.vc)], ia = [val(s.ia), val(s.ib), val(s.ic)];
        const ub = ia.every((x) => x !== null) ? unbalance(ia[0]!, ia[1]!, ia[2]!) : null;
        const hm = i >= 0 ? `${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}` : "–";
        return (
          <div key={id} className="rounded-md bg-muted/60 p-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[13px]">
              <span className="truncate font-semibold">{nameOf(id)}</span>
              <span className={cn("text-[11px]", m?.status === "online" ? "text-muted-foreground" : "font-medium text-text-warning")}>{hm} 기준{m?.status !== "online" ? " (수신 끊김)" : ""}</span>
            </div>
            <table className="w-full text-[12px] tabular-nums">
              <thead><tr className="text-[11px] text-muted-foreground"><th className="text-left font-medium" /><th className="text-right font-medium">A상</th><th className="text-right font-medium">B상</th><th className="text-right font-medium">C상</th></tr></thead>
              <tbody>
                <tr><td className="text-muted-foreground">전압 V</td>{va.map((x, k) => <td key={k} className="text-right font-medium">{fmt(x, 1)}</td>)}</tr>
                <tr><td className="text-muted-foreground">전류 A</td>{ia.map((x, k) => <td key={k} className="text-right font-medium">{fmt(x, 1)}</td>)}</tr>
              </tbody>
            </table>
            <div className="mt-1 text-[11px] text-muted-foreground">전류 불평형 {ub === null ? "–" : fmt(ub, 1) + "%"}</div>
          </div>
        );
      })}
      {ids.length > 12 && <p className="text-xs text-muted-foreground">계량기가 많아 처음 12대만 보입니다. 왼쪽에서 묶음을 골라 보세요.</p>}
    </div>
  );
}

function Ranking({ u }: { u: UsageData }) {
  const { colorOf, nameOf, setSel } = useFems();
  const items = u.ids.map((id) => ({ id, v: u.byMeter[id].reduce<number>((a, x) => a + (x ?? 0), 0) })).sort((a, b) => b.v - a.v);
  const max = Math.max(1e-9, ...items.map((x) => x.v));
  const tot = items.reduce((a, x) => a + x.v, 0);
  return (
    <ul className="space-y-1.5">
      {items.map((x) => (
        <li key={x.id}>
          <button onClick={() => setSel(x.id)} className="w-full text-left">
            <div className="flex items-center justify-between text-[12px]"><span className="truncate">{nameOf(x.id)}</span><span className="tabular-nums">{fmt(x.v, 1)} kWh · {tot ? fmt((x.v / tot) * 100, 0) : 0}%</span></div>
            <div className="mt-0.5 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full" style={{ width: `${(x.v / max) * 100}%`, background: colorOf(x.id) }} /></div>
          </button>
        </li>
      ))}
    </ul>
  );
}

function downloadCsv(u: UsageData, nameOf: (id: string) => string) {
  const head = ["구간 시작", ...u.ids.map(nameOf), "합계(kWh)", "미수신 계량기"];
  const lines = [head, ...u.t.map((_, i) => [u.labels[i], ...u.ids.map((id) => u.byMeter[id][i] ?? ""), u.total[i] ?? "", u.missNames[i].join(" / ")])];
  const csv = "\ufeff" + lines.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `사용량_${u.unit}_${u.labels[0].replace(/[/: ]/g, "")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
