// 설비 매핑: 계량기 ID ↔ 설치 위치·측정 대상 설비 대응표
// 저장 위치: fems/{SECRET}/_meta/meters/{METER_ID} (Firebase — 모든 사용자가 같은 표를 봄)
import { useMemo, useState } from "react";
import { Download, Save } from "lucide-react";
import { useFems } from "../state";
import { Badge, Button, Card, CardBody, CardHeader, ErrorBox, Note, StatusBadge, Table, cn } from "../components/ui";
import { fmtTimeKst } from "../lib/kst";
import { DEVICE_TZ } from "../lib/clock";
import { downloadCsv } from "../lib/csv";
import type { MeterInfo } from "../lib/types";

const FIELDS: { k: keyof MeterInfo; label: string; ph: string; w: string }[] = [
  { k: "name", label: "표시 이름", ph: "예: 프레스 2호기", w: "w-36" },
  { k: "g1", label: "대분류", ph: "예: 1공장", w: "w-24" },
  { k: "g2", label: "중분류", ph: "예: 프레스 라인", w: "w-28" },
  { k: "g3", label: "소분류", ph: "예: 유압 설비", w: "w-28" },
  { k: "panel", label: "분전반·차단기", ph: "예: MCC-3 / 5번", w: "w-32" },
  { k: "note", label: "메모", ph: "설치일·교체 이력", w: "w-44" },
];

export default function MetersPage() {
  const { store, refresh, user } = useFems();
  const canEdit = user.role === "admin"; // 설비 매핑(_meta/meters)은 관리자만 저장 (사이트 서버도 같은 규칙)
  const all = store.all;
  const init = useMemo(() => Object.fromEntries(all.map((m) => [m.id, { ...(m.info ?? {}) }])) as Record<string, MeterInfo>, [all]);
  const [edit, setEdit] = useState<Record<string, MeterInfo>>(init);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const dirty = all.filter((m) => JSON.stringify(clean(edit[m.id])) !== JSON.stringify(clean(m.info)));
  const set = (id: string, k: keyof MeterInfo, v: string | number | boolean | undefined) =>
    setEdit((e) => ({ ...e, [id]: { ...e[id], [k]: v } }));

  async function save() {
    setSaving(true); setErr(null); setMsg(null);
    try {
      for (const m of dirty) await store.saveInfo(m.id, edit[m.id] ?? {});
      await refresh(true);
      setMsg(`${dirty.length}대 저장했습니다 (Firebase _meta/meters)`);
    } catch (e) { setErr(e); } finally { setSaving(false); }
  }

  function exportCsv() {
    downloadCsv("설비매핑.csv", ["계량기 ID", "Shelly 기기 이름", ...FIELDS.map((f) => f.label), "순서", "숨김", "마지막 1분 기록"],
      all.map((m) => [m.id, m.latest?.name ?? "", ...FIELDS.map((f) => String(edit[m.id]?.[f.k] ?? "")), edit[m.id]?.order ?? "", edit[m.id]?.hidden ? "숨김" : "", m.latest?.ts ? fmtTimeKst(m.latest.ts) : ""]));
  }

  return (
    <>
      <Card>
        <CardHeader title="계량기 ↔ 설비 대응표"
          desc="Firebase에 자동으로 생긴 계량기 ID마다 설치 위치와 측정 설비를 적어 두면, 모든 화면에서 이 이름으로 보이고 계량기 선택 목록이 공장·건물별로 묶입니다."
          action={<div className="flex gap-2">
            <Button size="sm" onClick={exportCsv}><Download className="size-3.5" />CSV</Button>
            <Button size="sm" variant="primary" onClick={save} disabled={!canEdit || saving || dirty.length === 0} title={canEdit ? undefined : "설비 매핑은 관리자만 바꿀 수 있습니다"}><Save className="size-3.5" />{saving ? "저장 중…" : dirty.length ? `저장 (${dirty.length})` : "저장"}</Button>
          </div>} />
        <CardBody className="px-0">
          {!canEdit && <div className="px-5 pb-3 text-sm text-muted-foreground">설비 매핑 저장은 관리자만 할 수 있습니다 (보기·CSV 내려받기는 가능).</div>}
          {err != null && <div className="px-5 pb-3"><ErrorBox error={err} /></div>}
          {msg && <div className="px-5 pb-3 text-sm text-text-good">{msg}</div>}
          <Table>
            <thead>
              <tr>
                <th>순서</th><th>계량기 ID · 상태</th>
                {FIELDS.map((f) => <th key={f.k}>{f.label}</th>)}
                <th>숨김</th><th>시계 (한국 시간)</th>
              </tr>
            </thead>
            <tbody>
              {all.map((m) => {
                const e = edit[m.id] ?? {};
                const changed = dirty.includes(m);
                return (
                  <tr key={m.id} className={cn(changed && "bg-accent/60", e.hidden && "opacity-60")}>
                    <td><input type="number" value={e.order ?? ""} onChange={(ev) => set(m.id, "order", ev.target.value === "" ? undefined : Number(ev.target.value))}
                      className="h-8 w-14 rounded-md border bg-card px-2 text-sm tabular-nums" placeholder="–" /></td>
                    <td className="whitespace-nowrap">
                      <div className="flex items-center gap-1.5"><span className="font-mono text-xs">{m.id}</span><StatusBadge status={m.status} /></div>
                      <div className="text-xs text-muted-foreground">
                        Shelly 이름: {m.latest?.name || "–"}{m.latest?.ts ? ` · 마지막 ${fmtTimeKst(m.latest.ts)}` : ""}
                      </div>
                    </td>
                    {FIELDS.map((f) => (
                      <td key={f.k}>
                        <input value={String(e[f.k] ?? "")} placeholder={f.ph} onChange={(ev) => set(m.id, f.k, ev.target.value)}
                          className={cn("h-8 rounded-md border bg-card px-2 text-sm placeholder:text-muted-foreground/50", f.w)} />
                      </td>
                    ))}
                    <td><input type="checkbox" checked={!!e.hidden} onChange={(ev) => set(m.id, "hidden", ev.target.checked)} className="size-4" /></td>
                    <td className="whitespace-nowrap"><ClockCell id={m.id} /></td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <div className="space-y-1 px-5 pt-3">
            <Note>저장 위치: <code>fems/(비밀 문자열)/_meta/meters/(계량기 ID)</code>. 계량기를 새로 달면 Shelly가 처음 전송하는 순간 이 표에 새 줄이 생깁니다.</Note>
            <Note>계량기를 교체하면 ID가 바뀝니다. 새 줄의 메모에 "옛 ID ○○ 교체"라고 적고, 옛 줄은 숨김에 체크하세요(기록은 지워지지 않음).</Note>
            <Note>표시 이름을 비워 두면 Shelly 웹 화면의 기기 이름(Settings &gt; Device name)을 씁니다. 대분류 › 중분류 › 소분류로 묶으면 개요·계량기 선택에서 묶음 합계를 볼 수 있습니다(위 단계가 비면 아래 단계는 무시).</Note>
            <Note>시계: 계량기의 시간대 설정을 알면 "기기 시간대"에서 고르세요(예: #7 유럽 → 영국·포르투갈). 그 계량기 기록을 그 시간대 차이만큼 한국 시간으로 옮겨 보여 주고, 유럽 서머타임도 자동 반영합니다. 고르지 않으면 대시보드를 열어 둔 동안 수신 시각과 기록 시각이 정시 단위로 2시간 넘게 어긋날 때 자동 보정하며, "한국시간으로 보정" 버튼으로 바로 보정할 수도 있습니다.</Note>
          </div>
        </CardBody>
      </Card>
    </>
  );
}

function clean(i: MeterInfo | undefined): MeterInfo {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(i ?? {})) if (v !== undefined && v !== "" && v !== false && v !== null) o[k] = typeof v === "string" ? v.trim() : v;
  return o as MeterInfo;
}

function ClockCell({ id }: { id: string }) {
  const { store, refresh } = useFems();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const st = store.clockState(id);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); await refresh(true); setMsg(ok); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <select className="h-7 rounded-md border border-border bg-background px-1.5 text-xs" disabled={busy} value={st.tz ?? ""}
          onChange={(e) => e.target.value && run(() => store.setTimezone(id, e.target.value), "기기 시간대를 저장했습니다")}>
          <option value="">기기 시간대: 자동 감지</option>
          {DEVICE_TZ.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </div>
      <div className="flex items-center gap-1.5">
        {st.off ? <Badge tone="warning">{st.off > 0 ? "+" : ""}{st.off / 3600}시간 보정 중</Badge>
          : !st.pending ? <Badge tone="good">정상</Badge> : null}
        {st.pending && (
          <Badge tone="critical">
            시계 바뀜: 지금 수신은 {st.pending.off ? `${st.pending.off > 0 ? "+" : ""}${st.pending.off / 3600}시간` : "보정 없이"} 맞음 · {Math.round((st.pending.last - st.pending.since) / 60000)}분째 (2시간 이어지면 자동 보정)
          </Badge>
        )}
        <Button size="sm" disabled={busy} onClick={() => run(() => store.correctClock(id), "보정했습니다")}>한국시간으로 보정</Button>
        {st.off ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => store.resetClock(id), "보정을 해제했습니다")}>해제</Button> : null}
      </div>
      {msg && <div className="max-w-72 whitespace-normal text-xs text-muted-foreground">{msg}</div>}
    </div>
  );
}
