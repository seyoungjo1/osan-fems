// 데이터 관리: 기록 현황·Spark 용량 추정·CSV 내보내기·원본 백업과 정리·요약 재계산·e 해석 진단
// OpenEMS(날짜별 엑셀 내려받기), nowon-energy-dashboard(수집 상태 표시), README 8장(1GB 한도) 반영
import { useState } from "react";
import { Archive, Download, RefreshCcw, Trash2 } from "lucide-react";
import { useAsync, useFems } from "../state";
import { Badge, Button, Card, CardBody, CardHeader, DateInput, ErrorBox, Note, Segmented, Spinner, StatusBadge, Table, fmt } from "../components/ui";
import { DAILY } from "../lib/store";
import { DOW_KO, addDays, addMonths, dateRange, dow, fmtTimeKst, slotStart, todayKst } from "../lib/kst";
import { download, downloadCsv } from "../lib/csv";
import { demandOf } from "../lib/energy";
import { snapsOf } from "../lib/store";
import type { DaySummary } from "../lib/types";

const BYTES_PER_MIN = 210; // README 8장: 1분 기록 1건 약 200바이트
const SPARK_BYTES = 1024 ** 3;
const KEEP_MONTHS = 3; // 이보다 오래된 달만 정리 대상으로 보여 줌

export default function DataPage() {
  const { store, meters, version } = useFems();
  const today = todayKst();
  const st = useAsync(async () => {
    return Promise.all(meters.map(async (m) => {
      const [dates, sums] = await Promise.all([store.datesOf(m.id), store.db.keys(`${DAILY}/${m.id}`)]);
      const last = sums.length ? await store.db.get<DaySummary>(`${DAILY}/${m.id}/${sums[sums.length - 1]}`) : null;
      return { m, dates, sums, mode: last?.mode ?? null };
    }));
  }, [store, meters.length, version]);

  return (
    <>
      <Card>
        <CardHeader title="계량기 기록 현황" desc="log = Shelly가 보낸 1분 원본, 요약 = 대시보드가 원본으로 계산해 _daily 에 저장한 일별 요약" />
        <CardBody className="px-0">
          {st.error ? <div className="px-5"><ErrorBox error={st.error} /></div> : !st.data ? <Spinner /> : (
            <Table>
              <thead><tr><th>계량기</th><th>상태</th><th>원본 기록 기간</th><th className="text-right!">원본 일수</th><th className="text-right!">추정 용량</th><th className="text-right!">요약 일수</th><th>e 해석</th><th>마지막 1분 기록</th></tr></thead>
              <tbody>
                {st.data.map(({ m, dates, sums, mode }) => (
                  <tr key={m.id}>
                    <td><div className="font-medium">{m.name}</div><div className="text-[11px] text-muted-foreground">{m.id}</div></td>
                    <td><StatusBadge status={m.status} /></td>
                    <td className="whitespace-nowrap">{dates.length ? `${dates[0]} ~ ${dates[dates.length - 1]}` : "–"}</td>
                    <td className="text-right tabular-nums">{dates.length}</td>
                    <td className="text-right tabular-nums">{fmt((dates.length * 1440 * BYTES_PER_MIN) / 1024 / 1024, 1)} MB</td>
                    <td className="text-right tabular-nums">{sums.length}</td>
                    <td>{mode === null ? "–" : mode === "i" ? <Badge tone="good">1분 사용량</Badge> : <Badge tone="warning">누적값 → 차분</Badge>}</td>
                    <td className="whitespace-nowrap text-xs">{m.latest?.ts ? fmtTimeKst(m.latest.ts) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
        {st.data && <CardBody><Usage bytes={st.data.reduce((a, x) => a + x.dates.length * 1440 * BYTES_PER_MIN + x.sums.length * 1200, 0)} /></CardBody>}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <ExportCard />
        <RecomputeCard />
      </div>

      {st.data && <CleanupCard data={st.data.map((x) => ({ id: x.m.id, name: x.m.name, dates: x.dates, sums: new Set(x.sums) }))} today={today} />}

      <CounterCard />

      <Card>
        <CardHeader title="e 해석 자동 판정 (README 미검증 2번)" />
        <CardBody className="space-y-2 text-sm">
          <p>Shelly 공식 문서에는 1분 기록의 <code>a_total_act_energy</code>가 그 1분 사용량인지 누적값인지 나와 있지 않습니다. 대시보드는 하루 기록마다 자동으로 판정합니다.</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li><b className="text-foreground">1분 사용량</b>: 부하에 따라 값이 오르내림 → 그대로 더함.</li>
            <li><b className="text-foreground">누적값</b>: 연속 기록의 95% 넘게 계속 증가 → 앞 분과의 차이를 1분 사용량으로 씀.</li>
            <li>실기기 확인: 위 <b className="text-foreground">누적 계량값 대조</b>에서 비율이 1에 가까우면 판정과 1분 기록이 모두 맞는 것입니다.</li>
          </ul>
        </CardBody>
      </Card>
    </>
  );
}

function Usage({ bytes }: { bytes: number }) {
  const p = Math.min(100, (bytes / SPARK_BYTES) * 100);
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between text-sm"><span>Spark(무료) 저장 한도 1GB 대비 추정 사용량</span><span className="font-medium tabular-nums">{fmt(bytes / 1024 / 1024, 1)} MB ({fmt(p, 1)}%)</span></div>
      <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full" style={{ width: `${Math.max(0.5, p)}%`, background: p > 80 ? "var(--critical)" : p > 60 ? "var(--warning)" : "var(--good)" }} /></div>
      <Note>추정값입니다(1분 기록 1건 약 {BYTES_PER_MIN}바이트). 정확한 값은 Firebase 콘솔 → Realtime Database → 사용량 탭에서 확인하세요. 한도를 넘으면 그달 남은 기간 동안 DB가 멈춥니다(README 8장).</Note>
    </div>
  );
}

function ExportCard() {
  const { store, meters, nameOf } = useFems();
  const today = todayKst();
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [res, setRes] = useState<"day" | "slot">("day");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const all = await store.allSummaries(from, to);
      const days = dateRange(from, to);
      if (res === "day") {
        const head = ["날짜", "요일", "계량기", "계량기ID", "사용량_kWh", "최대수요_kW", "최대수요_시각", "기저부하_kW", "무효전력량_kvarh", "역률", "전류불평형_%", "A상_kWh", "B상_kWh", "C상_kWh", "기록_분"];
        const rows = days.flatMap((d) => meters.map((m) => { const s = all[m.id]?.[d]; return s ? [d, DOW_KO[dow(d)], nameOf(m.id), m.id, s.kwh, s.pk, s.pki !== undefined ? slotStart(s.pki) : "", s.bl, s.kvarh, s.pf, s.ub, s.ph?.[0], s.ph?.[1], s.ph?.[2], s.n] : null; }).filter(Boolean)) as (string | number | undefined)[][];
        downloadCsv(`fems_일별_${from}_${to}.csv`, head, rows);
      } else {
        const head = ["날짜", "시각", ...meters.flatMap((m) => [`${nameOf(m.id)} kWh`, `${nameOf(m.id)} 수요kW`])];
        const rows: (string | number | null)[][] = [];
        for (const d of days) {
          const per = meters.map((m) => all[m.id]?.[d]);
          if (per.every((s) => !s)) continue;
          const dem = per.map((s) => (s ? demandOf(s) : null));
          for (let i = 0; i < 96; i++) rows.push([d, slotStart(i), ...per.flatMap((s, k) => [s ? s.d[i] : null, dem[k]?.[i] ?? null])]);
        }
        downloadCsv(`fems_15분_${from}_${to}.csv`, head, rows);
      }
    } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader title="CSV 내보내기" desc="엑셀에서 바로 열립니다 (보고서·원단위 계산용). 1분 원본은 부하 곡선 화면의 CSV 버튼" />
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <DateInput value={from} onChange={setFrom} max={to} /><span className="text-muted-foreground">~</span><DateInput value={to} onChange={setTo} max={today} />
          <Segmented size="sm" value={res} onChange={setRes} options={[{ value: "day", label: "일별" }, { value: "slot", label: "15분" }]} />
          <Button variant="primary" onClick={run} disabled={busy}><Download className="size-4" />{busy ? "만드는 중…" : "내려받기"}</Button>
        </div>
        <Note>15분 수요kW 칸은 15분이 모두 기록된 구간만 채웁니다.</Note>
      </CardBody>
    </Card>
  );
}

function RecomputeCard() {
  const { store, meters, refresh } = useFems();
  const [date, setDate] = useState(addDays(todayKst(), -1));
  const [msg, setMsg] = useState<string | null>(null);
  const run = async () => {
    setMsg("계산 중…");
    try {
      for (const m of meters) await store.recompute(m.id, date);
      setMsg(`${date} 요약을 다시 계산해 저장했습니다${store.writeFailed ? " (저장 실패: " + store.lastError + ")" : ""}`);
      refresh();
    } catch (e) { setMsg("실패: " + (e as Error).message); }
  };
  return (
    <Card>
      <CardHeader title="일별 요약 다시 계산" desc="원본 기록이 늦게 채워졌거나 계산 방식이 바뀌었을 때. 지난 3일 안의 미완성 요약은 1시간마다 자동으로 다시 계산됩니다" />
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <DateInput value={date} onChange={setDate} max={addDays(todayKst(), -1)} />
          <Button onClick={run}><RefreshCcw className="size-4" />모든 계량기 다시 계산</Button>
        </div>
        {msg && <p className="text-sm text-muted-foreground">{msg}</p>}
      </CardBody>
    </Card>
  );
}

function CleanupCard({ data, today }: { data: { id: string; name: string; dates: string[]; sums: Set<string> }[]; today: string }) {
  const { store, refresh } = useFems();
  const [backed, setBacked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const limit = addMonths(today.slice(0, 7), -KEEP_MONTHS);
  const months = [...new Set(data.flatMap((x) => x.dates.map((d) => d.slice(0, 7))))].filter((m) => m < limit).sort();

  const backup = async (ym: string) => {
    setBusy(ym);
    try {
      const out: Record<string, unknown> = {};
      for (const x of data) out[x.id] = { name: x.name, log: await store.backupMonth(x.id, ym) };
      download(`fems_원본백업_${ym}.json`, JSON.stringify({ month: ym, exportedAt: new Date().toISOString(), meters: out }), "application/json");
      setBacked((s) => new Set(s).add(ym));
      setMsg(`${ym} 원본을 내려받았습니다. 파일을 안전한 곳(회사 공유 드라이브 등)에 보관한 뒤 삭제하세요.`);
    } catch (e) { setMsg("백업 실패: " + (e as Error).message); } finally { setBusy(null); }
  };

  const remove = async (ym: string) => {
    const days = data.flatMap((x) => x.dates.filter((d) => d.startsWith(ym)).map((d) => ({ id: x.id, d, ok: x.sums.has(d) })));
    const noSum = days.filter((x) => !x.ok);
    if (noSum.length) { setMsg(`요약이 없는 날이 ${noSum.length}일 있어 삭제하지 않았습니다. 해당 달을 최대수요 화면에서 한 번 열어 요약을 만든 뒤 다시 시도하세요.`); return; }
    if (window.prompt(`${ym} 의 1분 원본 ${days.length}일치를 Firebase에서 지웁니다. 일별 요약(_daily)은 남습니다.\n되돌릴 수 없습니다. 계속하려면 ${ym} 을 입력하세요.`) !== ym) return;
    setBusy(ym);
    try {
      for (const x of days) await store.deleteLogDay(x.id, x.d);
      setMsg(`${ym} 원본 ${days.length}일치를 정리했습니다.`);
      refresh();
    } catch (e) { setMsg("삭제 실패: " + (e as Error).message); } finally { setBusy(null); }
  };

  return (
    <Card>
      <CardHeader icon={<Archive className="size-4" />} title="오래된 원본 백업·정리" desc={`무료 저장 한도 1GB를 넘지 않도록 ${KEEP_MONTHS}개월보다 오래된 1분 원본을 내려받은 뒤 지웁니다. 일별 요약은 남아 최대수요·비교 화면은 계속 동작합니다`} />
      <CardBody className="space-y-3">
        {months.length === 0 ? <p className="text-sm text-muted-foreground">정리할 달이 없습니다 ({limit} 이전 원본 없음).</p> : (
          <Table>
            <thead><tr><th>달</th><th className="text-right!">원본 일수</th><th></th></tr></thead>
            <tbody>
              {months.map((ym) => (
                <tr key={ym}>
                  <td>{ym}</td>
                  <td className="text-right tabular-nums">{data.reduce((a, x) => a + x.dates.filter((d) => d.startsWith(ym)).length, 0)}</td>
                  <td className="text-right">
                    <div className="inline-flex gap-2">
                      <Button size="sm" onClick={() => backup(ym)} disabled={busy !== null}><Download className="size-3.5" />JSON 백업</Button>
                      <Button size="sm" variant="danger" onClick={() => remove(ym)} disabled={busy !== null || !backed.has(ym)} title={backed.has(ym) ? "" : "먼저 백업을 내려받으세요"}><Trash2 className="size-3.5" />원본 삭제</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {msg && <p className="text-sm text-muted-foreground">{msg}</p>}
      </CardBody>
    </Card>
  );
}

/** latest.e_total(기기 누적 계량값) 증가 vs 1분 기록 e 합계 */
function CounterCard() {
  const { store, meters, version } = useFems();
  const st = useAsync(async () => Promise.all(meters.map(async (m) => ({ m, c: await store.counterCheck(m.id).catch(() => null), n: snapsOf(m.id).length }))), [store, meters.length, version]);
  return (
    <Card>
      <CardHeader title="누적 계량값 대조 (계측 점검)" desc="계량기 누적값(latest.e_total)이 늘어난 만큼과 그 사이 1분 기록 e의 합이 같은지 봅니다. 정상이면 비율 ≈ 1.00" />
      <CardBody className="px-0">
        {st.loading && !st.data ? <div className="px-5"><Spinner /></div> : st.error ? <div className="px-5"><ErrorBox error={st.error} /></div> : (
          <Table>
            <thead><tr><th>계량기</th><th>비교 구간</th><th className="text-right">1분 기록 합</th><th className="text-right">누적값 증가</th><th className="text-right">비율</th><th>판정</th></tr></thead>
            <tbody>
              {st.data?.map(({ m, c, n }) => (
                <tr key={m.id}>
                  <td className="font-medium">{m.name}</td>
                  {c ? (
                    <>
                      <td className="whitespace-nowrap text-muted-foreground">{fmtTimeKst(c.from + 60)} ~ {fmtTimeKst(c.to + 60).slice(11)} ({c.minutes}분{c.got < c.minutes ? `, 기록 ${c.got}분` : ""})</td>
                      <td className="text-right tabular-nums">{fmt(c.sumE / 1000, 3)} kWh</td>
                      <td className="text-right tabular-nums">{fmt(c.dTotal / 1000, 3)} kWh</td>
                      <td className="text-right font-medium tabular-nums">{c.ratio === null ? "–" : c.ratio.toFixed(2)}</td>
                      <td>{c.ratio === null || c.got < c.minutes * 0.9 ? <Badge>판단 보류</Badge> : Math.abs(c.ratio - 1) <= 0.1 ? <Badge tone="good">일치</Badge> : <Badge tone="warning">불일치</Badge>}</td>
                    </>
                  ) : (
                    <td colSpan={5} className="text-muted-foreground">아직 비교할 값이 없습니다 (이 브라우저가 본 latest {n}개 · 같은 날 10분 이상 간격의 값 2개 필요). 화면을 열어 두면 5분마다 쌓입니다.</td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className="px-5 pt-3"><Note>latest는 5분마다 덮어써져 DB에 이력이 남지 않으므로, 이 브라우저가 본 값만 씁니다(localStorage). 비율이 1에서 크게 벗어나면 1분 기록 값(e) 쪽을 의심하세요 — 누적값은 Shelly 화면의 총 사용량과 같은 값입니다.</Note></div>
      </CardBody>
    </Card>
  );
}
