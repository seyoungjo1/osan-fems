// 계량기 비교: 기간 사용량 순위(Tremor BarList) · 일별 쌓은 막대(OED stacked bar) · 지표표
// 이전 기간 대비 — OED compare(같은 길이 이전 기간), LG BECON "절감 검증" 단계 참고
// 데이터 커버리지 "(n/N일) 기준" 표시 — nowon-energy-dashboard 참고
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { useAsync, useFems } from "../state";
import { BarList, Button, Card, CardBody, CardHeader, Empty, ErrorBox, Legend, Note, Segmented, Spinner, Table, fmt, pct } from "../components/ui";
import { EChart, chartTheme, type Option } from "../components/EChart";
import { type MeterStats, statsOf } from "../lib/analysis";
import { DOW_KO, addDays, addMonths, dateRange, diffDays, dow, isWeekend, monthFirst, monthLast, slotStart, todayKst } from "../lib/kst";
import type { DaySummary } from "../lib/types";
import { downloadCsv } from "../lib/csv";

type RangeKey = "7d" | "month" | "lastmonth" | "30d";

function ranges(k: RangeKey, today: string) {
  const ym = today.slice(0, 7);
  if (k === "7d") { const from = addDays(today, -6); return { from, to: today, pFrom: addDays(from, -7), pTo: addDays(today, -7), label: "최근 7일", pLabel: "그 전 7일" }; }
  if (k === "30d") { const from = addDays(today, -29); return { from, to: today, pFrom: addDays(from, -30), pTo: addDays(today, -30), label: "최근 30일", pLabel: "그 전 30일" }; }
  if (k === "month") {
    // 이번 달 1일~오늘 vs 지난달 1일~같은 날 (같은 길이 비교)
    const pm = addMonths(ym, -1);
    const len = diffDays(monthFirst(ym), today);
    const pTo = addDays(monthFirst(pm), len) > monthLast(pm) ? monthLast(pm) : addDays(monthFirst(pm), len);
    return { from: monthFirst(ym), to: today, pFrom: monthFirst(pm), pTo, label: "이번 달", pLabel: "지난달 같은 기간" };
  }
  const lm = addMonths(ym, -1), pm = addMonths(ym, -2);
  return { from: monthFirst(lm), to: monthLast(lm), pFrom: monthFirst(pm), pTo: monthLast(pm), label: "지난달", pLabel: "그 전달" };
}

export default function Compare() {
  const { store, meters, colorOf, nameOf, version, dark } = useFems();
  const today = todayKst();
  const [rk, setRk] = useState<RangeKey>("month");
  const r = ranges(rk, today);
  const ids = meters.map((m) => m.id);

  const st = useAsync(async () => {
    const all = await store.allSummaries(r.pFrom, r.to, ids);
    const cur: Record<string, MeterStats> = {}, prev: Record<string, MeterStats> = {};
    const pick = (o: Record<string, DaySummary>, a: string, b: string) => Object.fromEntries(Object.entries(o).filter(([d]) => d >= a && d <= b));
    for (const id of ids) { cur[id] = statsOf(pick(all[id] ?? {}, r.from, r.to)); prev[id] = statsOf(pick(all[id] ?? {}, r.pFrom, r.pTo)); }
    return { all, cur, prev };
  }, [store, ids.join(","), rk, r.to >= today ? version : 0]);

  const days = dateRange(r.from, r.to);
  const option = useMemo(() => (st.data ? stackOpt(days, ids, st.data.all, colorOf, nameOf) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [st.data, dark, rk]);

  const head = (
    <div className="flex flex-wrap items-center gap-3">
      <Segmented value={rk} onChange={setRk} options={[{ value: "7d", label: "최근 7일" }, { value: "month", label: "이번 달" }, { value: "lastmonth", label: "지난달" }, { value: "30d", label: "최근 30일" }]} />
      <span className="text-sm text-muted-foreground">{r.from} ~ {r.to} · 비교: {r.pLabel} ({r.pFrom} ~ {r.pTo})</span>
    </div>
  );
  if (st.error) return <>{head}<ErrorBox error={st.error} /></>;
  if (!st.data || !option) return <>{head}<Spinner label="기간 요약을 불러오는 중…" /></>;
  const { cur, prev } = st.data;
  const total = ids.reduce((a, id) => a + cur[id].kwh, 0);
  const ptotal = ids.reduce((a, id) => a + prev[id].kwh, 0);
  if (!total) return <>{head}<Empty>이 기간에는 기록이 없습니다</Empty></>;
  const sorted = [...ids].sort((a, b) => cur[b].kwh - cur[a].kwh);
  const chg = (a: number, b: number) => (b > 0 ? ((a - b) / b) * 100 : null);

  return (
    <>
      {head}
      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader title={`${r.label} 사용량 순위`} desc={`합계 ${fmt(total, 0)} kWh · ${r.pLabel} 대비 ${ptotal ? (chg(total, ptotal)! >= 0 ? "+" : "") + fmt(chg(total, ptotal), 1) + "%" : "비교 기록 없음"}`} />
          <CardBody>
            <BarList unit="kWh" items={sorted.map((id) => ({ key: id, name: nameOf(id), value: cur[id].kwh, color: colorOf(id), sub: pct((cur[id].kwh / total) * 100, 0) }))} />
          </CardBody>
        </Card>
        <Card className="xl:col-span-3">
          <CardHeader title="일별 사용량" desc="계량기별로 쌓음 · 날짜 아래 빨간 글씨는 주말" action={<Legend items={ids.map((id) => ({ name: nameOf(id), color: colorOf(id) }))} />} />
          <CardBody><EChart height={300} option={option} /></CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="계량기별 지표" desc={`${r.label} 기준. 괄호 안은 기록이 있는 날 수 / 기간 일수`}
          action={<Button size="sm" onClick={() => exportDaily(days, ids, st.data!.all, nameOf)}><Download className="size-3.5" />일별 CSV</Button>} />
        <CardBody className="px-0">
          <Table>
            <thead><tr>
              <th>계량기</th><th className="text-right!">사용량 kWh</th><th className="text-right!">점유율</th><th className="text-right!">{r.pLabel} 대비</th>
              <th className="text-right!">최대수요 kW</th><th className="text-right!">부하율</th><th className="text-right!">기저부하 kW</th>
              <th className="text-right!">야간 22~06시</th><th className="text-right!">주말 비율</th><th className="text-right!">역률</th><th className="text-right!">전류 불평형</th>
            </tr></thead>
            <tbody>
              {sorted.map((id) => {
                const s = cur[id], c = chg(s.kwh, prev[id].kwh);
                return (
                  <tr key={id}>
                    <td><div className="flex items-center gap-2"><span className="size-2.5 rounded-sm" style={{ background: colorOf(id) }} /><span className="font-medium">{nameOf(id)}</span><span className="text-[11px] text-muted-foreground">({s.days}/{days.length}일)</span></div></td>
                    <td className="text-right tabular-nums">{fmt(s.kwh, 1)}</td>
                    <td className="text-right tabular-nums">{pct((s.kwh / total) * 100, 1)}</td>
                    <td className={`text-right tabular-nums ${c === null ? "" : c > 0 ? "text-text-critical" : "text-text-good"}`}>{c === null ? "–" : (c >= 0 ? "+" : "") + fmt(c, 1) + "%"}</td>
                    <td className="text-right tabular-nums" title={s.pkDate ? `${s.pkDate} ${s.pki !== null ? slotStart(s.pki) : ""}` : ""}>{fmt(s.pk, 1)}</td>
                    <td className="text-right tabular-nums">{pct(s.lf, 0)}</td>
                    <td className="text-right tabular-nums">{fmt(s.bl, 1)}</td>
                    <td className="text-right tabular-nums">{pct(s.night, 0)}</td>
                    <td className="text-right tabular-nums">{pct(s.weekend, 0)}</td>
                    <td className="text-right tabular-nums">{s.pf === null ? "–" : fmt(s.pf * 100, 1) + "%"}</td>
                    <td className="text-right tabular-nums">{pct(s.ub, 1)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </CardBody>
      </Card>
      <Note>
        부하율 = 평균 전력 ÷ 최대수요. 기저부하 = 하루 15분 수요 최솟값의 중앙값(설비가 쉬어도 꺼지지 않는 부하).
        역률은 유효·지상 무효 전력량으로 계산합니다(Shelly 기록에 진상 무효전력량은 넣지 않음). 이전 기간 대비는 같은 길이의 기간끼리 비교합니다.
      </Note>
    </>
  );
}

function stackOpt(days: string[], ids: string[], all: Record<string, Record<string, DaySummary>>, colorOf: (id: string) => string, nameOf: (id: string) => string): Option {
  const { base, ax, card } = chartTheme();
  return {
    ...base,
    tooltip: { ...base.tooltip, axisPointer: { type: "shadow" }, valueFormatter: (v: number) => (v == null ? "–" : fmt(v, 1) + " kWh") },
    xAxis: { type: "category", data: days.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`), ...ax, axisLabel: { ...ax.axisLabel, formatter: (x: string, i: number) => (isWeekend(days[i]) ? `{w|${x}}` : x), rich: { w: { color: "#e24d4d" } } } },
    yAxis: { type: "value", name: "kWh", nameTextStyle: { color: ax.axisLabel.color, align: "right" }, ...ax },
    series: ids.map((id) => ({
      name: nameOf(id), type: "bar", stack: "k", barMaxWidth: 28,
      data: days.map((d) => all[id]?.[d]?.kwh ?? null),
      itemStyle: { color: colorOf(id), borderColor: card, borderWidth: 1 }, // 쌓인 칸 사이 틈
    })),
  };
}

function exportDaily(days: string[], ids: string[], all: Record<string, Record<string, DaySummary>>, nameOf: (id: string) => string) {
  const head = ["날짜", "요일", "계량기", "계량기ID", "사용량_kWh", "최대수요_kW", "최대수요_시각", "기저부하_kW", "무효전력량_kvarh", "역률", "전류불평형_%", "A상_kWh", "B상_kWh", "C상_kWh", "기록_분"];
  const rows: (string | number | null | undefined)[][] = [];
  for (const d of days) for (const id of ids) {
    const s = all[id]?.[d];
    if (!s) continue;
    rows.push([d, DOW_KO[dow(d)], nameOf(id), id, s.kwh, s.pk, s.pki !== undefined ? slotStart(s.pki) : "", s.bl, s.kvarh, s.pf, s.ub, s.ph?.[0], s.ph?.[1], s.ph?.[2], s.n]);
  }
  downloadCsv(`fems_일별_${days[0]}_${days[days.length - 1]}.csv`, head, rows);
}
