// 사용자·화면 설정: 내 계정(비밀번호), 화면(테마·시작 화면·메뉴), 즐겨찾기 정리, 종합 대시보드 화면 정리, 사용자 관리(관리자)
// 화면 설정은 사용자마다 따로 저장 (setPrefs → 잠시 뒤 자동 저장)
import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import {
  ArrowDown, ArrowUp, Check, CircleAlert, CircleCheck, ExternalLink, KeyRound, LayoutGrid, Loader2, LogOut, Moon, Palette, RotateCcw, ShieldCheck, Star, Sun, Trash2,
  TriangleAlert, UserPlus, UserRound, Users,
} from "lucide-react";
import { type Page, PAGES, useAsync, useFems } from "../state";
import { ALL, NAV } from "../nav";
import { Panel } from "../dash/parts";
import { boardsOf, currentBoard } from "../dash/board/model";
import { Badge, Button, Note, Segmented, Select, Spinner, Table, cn } from "../components/ui";
import { kstDate } from "../lib/kst";
import { AuthError, PW_MIN, ROLE_LABEL, USER_ID_RE, type Board, type Fav, type Role, type User, type UserRow } from "../lib/prefs";

const NET_MSG = "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하세요.";
const errMsg = (e: unknown) => (e instanceof AuthError && e.message ? e.message : NET_MSG);
const inputCls = "h-9 w-full min-w-0 rounded-lg border bg-card px-2.5 text-sm placeholder:text-muted-foreground/60 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60";
const ROLE_OPTS: { value: Role; label: string }[] = [{ value: "user", label: ROLE_LABEL.user }, { value: "admin", label: ROLE_LABEL.admin }];
const isPage = (p: string): p is Page => (PAGES as string[]).includes(p);

export default function Settings() {
  const { user } = useFems();
  return (
    <div className="grid w-full items-start gap-4 xl:grid-cols-2">
      <AccountPanel />
      <ScreenPanel />
      <FavPanel />
      <BoardPanel />
      {user.role === "admin" && <UserAdmin me={user} />}
    </div>
  );
}

/* ───────── 공용 조각 ───────── */

function Msg({ ok, children }: { ok?: boolean; children: ReactNode }) {
  return (
    <div role={ok ? "status" : "alert"}
      className={cn("flex items-start gap-1.5 rounded-lg border px-3 py-2 text-[13px]", ok ? "border-good/30 bg-good/8 text-text-good" : "border-critical/30 bg-critical/8 text-text-critical")}>
      {ok ? <CircleCheck className="mt-px size-4 shrink-0" /> : <CircleAlert className="mt-px size-4 shrink-0" />}
      <span>{children}</span>
    </div>
  );
}

function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex min-w-0 flex-col gap-1", className)}>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** 누르는 대로 바로 저장하지 않고, 칸을 벗어나거나 Enter 를 누르면 저장 (Esc 는 되돌림, 비우면 되돌림) */
function DraftInput({ value, onCommit, placeholder, className, maxLength = 40, label }: {
  value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; maxLength?: number; label: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => { setV(value); }, [value]);
  const commit = () => {
    const t = v.trim();
    if (!t) { setV(value); return; }
    if (t !== value) onCommit(t); else if (t !== v) setV(t);
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
    if (e.key === "Escape") { setV(value); setTimeout(() => (e.target as HTMLInputElement).blur(), 0); }
  };
  return (
    <input value={v} maxLength={maxLength} placeholder={placeholder} aria-label={label} title="고친 뒤 Enter 또는 칸 밖을 누르면 저장"
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={key}
      className={cn("h-8 min-w-0 rounded-md border border-transparent bg-transparent px-2 text-sm font-medium hover:border-border focus:border-border focus:bg-card focus-visible:outline-2 focus-visible:outline-ring", className)} />
  );
}

function IconBtn({ onClick, disabled, title, children, danger }: { onClick: () => void; disabled?: boolean; title: string; children: ReactNode; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-label={title}
      className={cn("flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30 [&>svg]:size-4",
        danger && "hover:bg-critical/10 hover:text-text-critical")}>
      {children}
    </button>
  );
}

/** 화면 설정 저장 상태 (idle 은 always 일 때만 보임) */
function SaveState({ always }: { always?: boolean }) {
  const { prefsSaving, setPrefs } = useFems();
  if (prefsSaving === "saving") return <Badge><Loader2 className="size-3 animate-spin" />저장 중…</Badge>;
  if (prefsSaving === "error") {
    return (
      <button type="button" onClick={() => setPrefs((p) => ({ ...p }))} title="다시 저장"
        className="inline-flex items-center gap-1 rounded-md bg-critical/12 px-1.5 py-0.5 text-xs font-medium text-text-critical hover:bg-critical/20">
        <RotateCcw className="size-3" />저장 실패 — 다시 시도
      </button>
    );
  }
  return always ? <Badge tone="good"><Check className="size-3" />자동 저장됨</Badge> : null;
}

/* ───────── a) 내 계정 ───────── */

function AccountPanel() {
  const { user, auth, logout, markPasswordChanged, prefsSaving } = useFems();
  const [cur, setCur] = useState("");
  const [pw1, setPw1] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [out, setOut] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setMsg(null);
    if (!cur) return setMsg({ ok: false, text: "현재 비밀번호를 넣으세요." });
    if (pw1.length < PW_MIN) return setMsg({ ok: false, text: `새 비밀번호는 ${PW_MIN}자 이상으로 하세요.` });
    if (pw1 !== pw2) return setMsg({ ok: false, text: "새 비밀번호 확인이 맞지 않습니다." });
    if (pw1 === cur) return setMsg({ ok: false, text: "현재 비밀번호와 다른 비밀번호로 하세요." });
    setBusy(true);
    try {
      await auth.changePassword(cur, pw1);
      setCur(""); setPw1(""); setPw2("");
      markPasswordChanged();
      setMsg({ ok: true, text: "비밀번호를 바꿨습니다. 다음 로그인부터 새 비밀번호를 쓰세요." });
    } catch (x) {
      setMsg({ ok: false, text: errMsg(x) });
    } finally { setBusy(false); }
  }

  const mismatch = pw2.length > 0 && pw1 !== pw2;
  return (
    <Panel title="내 계정" icon={<UserRound />} accent="blue" bodyClass="space-y-4 p-4"
      action={<Button size="sm" disabled={out || prefsSaving === "saving"} title={prefsSaving === "saving" ? "설정 저장 중…" : undefined} onClick={() => { setOut(true); logout().catch(() => setOut(false)); }}>
        {out ? <Loader2 className="size-3.5 animate-spin" /> : <LogOut className="size-3.5" />}로그아웃
      </Button>}>
      <div className="flex items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full text-lg font-bold text-white"
          style={{ background: "linear-gradient(135deg, #38bdf8, #2563eb)" }}>{(user.name || user.id).slice(0, 1).toUpperCase()}</span>
        <dl className="grid min-w-0 flex-1 grid-cols-3 gap-3 text-sm">
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">아이디</dt><dd className="truncate font-mono font-medium">{user.id}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">이름</dt><dd className="truncate font-medium">{user.name || "–"}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">권한</dt><dd>
            <Badge tone={user.role === "admin" ? "info" : "default"}>{user.role === "admin" && <ShieldCheck className="size-3" />}{ROLE_LABEL[user.role]}</Badge>
          </dd></div>
        </dl>
      </div>

      {user.defaultPw && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/12 px-3 py-2.5 text-sm font-medium text-text-warning">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>처음 받은 비밀번호를 그대로 쓰고 있습니다. 아래에서 새 비밀번호로 바꾸세요.</span>
        </div>
      )}

      <form onSubmit={submit} noValidate className="space-y-3 rounded-lg border bg-muted/40 p-3">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold"><KeyRound className="size-4 text-muted-foreground" />비밀번호 바꾸기</div>
        <input type="text" name="username" autoComplete="username" value={user.id} readOnly hidden />
        <div className="grid grid-cols-3 gap-2.5">
          <Field label="현재 비밀번호">
            <input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} disabled={busy} className={inputCls} />
          </Field>
          <Field label="새 비밀번호" hint={`${PW_MIN}자 이상`}>
            <input type="password" autoComplete="new-password" value={pw1} onChange={(e) => setPw1(e.target.value)} disabled={busy} className={inputCls} />
          </Field>
          <Field label="새 비밀번호 확인" hint={mismatch ? <span className="text-text-critical">새 비밀번호와 다릅니다</span> : undefined}>
            <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} disabled={busy}
              className={cn(inputCls, mismatch && "border-critical/60")} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" size="sm" disabled={busy || !cur || !pw1 || !pw2}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <KeyRound className="size-3.5" />}{busy ? "바꾸는 중…" : "비밀번호 바꾸기"}
          </Button>
          {msg && <div className="min-w-0 flex-1"><Msg ok={msg.ok}>{msg.text}</Msg></div>}
        </div>
      </form>
      {auth.kind === "local" && <Note>이 PC에서 연 화면입니다. 로그인은 사람별 화면 설정용이며 접속을 막는 기능은 아닙니다.</Note>}
    </Panel>
  );
}

/* ───────── b) 화면 ───────── */

function ScreenPanel() {
  const { theme, setTheme, prefs, setPrefs } = useFems();
  const home = prefs.home && ALL.some((n) => n.page === prefs.home) ? prefs.home : "a"; // 안 골랐으면 종합 대시보드
  const homeOpts = NAV.flatMap((g) => g.items.map((n) => ({ value: n.page as string, label: n.label, group: g.group })));
  const row = "flex items-center justify-between gap-4 border-b py-3 first:pt-0 last:border-0 last:pb-0";
  return (
    <Panel title="화면" icon={<Palette />} accent="violet" bodyClass="p-4" action={<SaveState always />}>
      <div className={row}>
        <div><div className="text-sm font-medium">테마</div><div className="text-xs text-muted-foreground">어두운 남색 / 밝은 바탕</div></div>
        <Segmented value={theme} onChange={setTheme} options={[
          { value: "dark", label: <span className="inline-flex items-center gap-1"><Moon className="size-3.5" />다크</span> },
          { value: "light", label: <span className="inline-flex items-center gap-1"><Sun className="size-3.5" />라이트</span> },
        ]} />
      </div>
      <div className={row}>
        <div><div className="text-sm font-medium">시작 화면</div><div className="text-xs text-muted-foreground">로그인하거나 주소 없이 열 때 처음 보이는 화면</div></div>
        <Select value={home} options={homeOpts} onChange={(v) => setPrefs((p) => (p.home === v ? p : { ...p, home: v }))} />
      </div>
      <div className={row}>
        <div><div className="text-sm font-medium">왼쪽 메뉴 너비</div><div className="text-xs text-muted-foreground">왼쪽 메뉴를 이름까지 펼칠지, 아이콘만 보일지</div></div>
        <Segmented value={prefs.nav ?? "wide"} onChange={(v) => setPrefs((p) => (p.nav === v ? p : { ...p, nav: v }))} options={[
          { value: "wide", label: "펼침" },
          { value: "narrow", label: "접힘" },
        ]} />
      </div>
      <div className="mt-3"><Note>이 설정은 사용자마다 따로 저장되며, 바꾸면 자동으로 저장됩니다. 다른 PC에서 같은 아이디로 로그인해도 그대로 보입니다.</Note></div>
    </Panel>
  );
}

/* ───────── c) 즐겨찾기 ───────── */

function FavPanel() {
  const { prefs, setPrefs, go, nameOf, meters } = useFems();
  const favs = prefs.favs ?? [];
  const boards = boardsOf(prefs, meters.length); // 종합 대시보드와 같은 목록 (안 바꿨으면 "기본 화면")
  const upd = (fn: (f: Fav[]) => Fav[]) => setPrefs((p) => ({ ...p, favs: fn(p.favs ?? []) }));
  const move = (i: number, d: -1 | 1) => upd((f) => {
    const j = i + d;
    if (j < 0 || j >= f.length) return f;
    const n = [...f];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });
  const open = (f: Fav) => {
    if (!isPage(f.page)) return;
    setPrefs((p) => {
      let n = p;
      if (f.sel && p.sel !== f.sel) n = { ...n, sel: f.sel };
      if (f.board && p.board !== f.board && boardsOf(p, meters.length).some((b) => b.id === f.board)) n = { ...n, board: f.board };
      return n;
    });
    go(f.page);
  };

  return (
    <Panel title={<>즐겨찾기 <span className="text-xs font-normal text-muted-foreground">{favs.length ? `${favs.length}개` : ""}</span></>}
      icon={<Star />} accent="rose" bodyClass="max-h-[340px] overflow-y-auto p-0">
      {favs.length === 0 ? (
        <div className="p-4">
          <div className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            <Star className="size-5 opacity-60" />
            위쪽 막대의 ☆ 를 누르면 지금 보는 화면(대상 포함)이 즐겨찾기에 들어갑니다.
          </div>
        </div>
      ) : (
        <ul className="divide-y">
          {favs.map((f, i) => {
            const item = ALL.find((n) => n.page === f.page);
            const board = f.board ? boards.find((b) => b.id === f.board) : undefined;
            const color = item?.color ?? "#94a3b8";
            return (
              <li key={f.id} className="flex items-center gap-2 px-3 py-2 hover:bg-muted/40">
                <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4" style={{ background: color + "26", color }}>{item?.icon ?? <Star />}</span>
                <div className="min-w-0 flex-1">
                  <DraftInput value={f.label} label="즐겨찾기 이름" className="w-full"
                    onCommit={(v) => upd((fs) => fs.map((x) => (x.id === f.id ? { ...x, label: v } : x)))} />
                  <div className="flex flex-wrap gap-x-2 px-2 text-[11px] text-muted-foreground">
                    <span>{item?.label ?? "없는 화면"}</span>
                    {f.sel && <span>· 대상 {nameOf(f.sel)}</span>}
                    {f.board && <span>· 칸 배치 {board ? board.name : <span className="text-text-warning">지워진 화면</span>}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconBtn title="위로" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></IconBtn>
                  <IconBtn title="아래로" disabled={i === favs.length - 1} onClick={() => move(i, 1)}><ArrowDown /></IconBtn>
                  <Button size="sm" disabled={!item} onClick={() => open(f)} className="ml-1"><ExternalLink className="size-3.5" />열기</Button>
                  <IconBtn title="삭제" danger onClick={() => upd((fs) => fs.filter((x) => x.id !== f.id))}><Trash2 /></IconBtn>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {favs.length > 0 && <div className="border-t px-4 py-2.5"><Note>이름은 고친 뒤 Enter 또는 칸 밖을 누르면 저장됩니다. 순서는 왼쪽 메뉴 맨 위 즐겨찾기 순서와 같습니다.</Note></div>}
    </Panel>
  );
}

/* ───────── d) 종합 대시보드 화면 ───────── */

function BoardPanel() {
  const { prefs, setPrefs, go, meters } = useFems();
  const boards = (prefs.boards ?? []).filter((b) => b.tiles.length); // 칸이 없는 화면은 종합 대시보드에도 안 나옴
  const cur = currentBoard(prefs, meters.length).id;
  const [confirm, setConfirm] = useState<string | null>(null);
  const rename = (id: string, name: string) => setPrefs((p) => ({ ...p, boards: (p.boards ?? []).map((b) => (b.id === id ? { ...b, name } : b)) }));
  const remove = (id: string) => {
    setPrefs((p) => {
      const n = { ...p, boards: (p.boards ?? []).filter((b) => b.id !== id) };
      if (n.board === id) delete n.board;
      // 이 화면을 가리키던 즐겨찾기는 그대로 둠 → 즐겨찾기 목록에 "지워진 화면"으로 보이고 사용자가 정리
      return n;
    });
    setConfirm(null);
  };
  const open = (b: Board) => {
    setPrefs((p) => (p.board === b.id ? p : { ...p, board: b.id }));
    go("a");
  };

  return (
    <Panel title={<>종합 대시보드 화면 <span className="text-xs font-normal text-muted-foreground">{boards.length ? `${boards.length}개` : ""}</span></>}
      icon={<LayoutGrid />} accent="sky" bodyClass="max-h-[340px] overflow-y-auto p-0">
      {boards.length === 0 ? (
        <div className="p-4">
          <div className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            <LayoutGrid className="size-5 opacity-60" />
            아직 바꾼 화면이 없습니다 (기본 화면 사용 중).
          </div>
        </div>
      ) : (
        <ul className="divide-y">
          {boards.map((b) => {
            const on = cur === b.id;
            return (
              <li key={b.id} className={cn("flex items-center gap-2 px-3 py-2", on ? "bg-primary/6" : "hover:bg-muted/40")}>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4" style={{ background: "#3b8eea26", color: "#3b8eea" }}><LayoutGrid /></span>
                <div className="min-w-0 flex-1">
                  <DraftInput value={b.name} label="화면 이름" className="w-full" onCommit={(v) => rename(b.id, v)} />
                  <div className="flex items-center gap-2 px-2 text-[11px] text-muted-foreground">
                    <span>칸 {b.tiles.length}개</span>
                    {on && <Badge tone="info" className="px-1 py-0 text-[10.5px]">지금 화면</Badge>}
                  </div>
                </div>
                {confirm === b.id ? (
                  <div className="flex shrink-0 items-center gap-1.5 rounded-lg border border-critical/30 bg-critical/8 py-1 pr-1 pl-2.5">
                    <span className="text-[13px] font-medium text-text-critical">이 화면을 지울까요?{(prefs.favs ?? []).some((f) => f.board === b.id) ? " (즐겨찾기는 남음)" : ""}</span>
                    <Button size="sm" variant="danger" onClick={() => remove(b.id)}>삭제</Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>취소</Button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button size="sm" onClick={() => open(b)}><ExternalLink className="size-3.5" />열기</Button>
                    <IconBtn title="삭제" danger onClick={() => setConfirm(b.id)}><Trash2 /></IconBtn>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="border-t px-4 py-2.5"><Note>칸 배치·크기는 종합 대시보드 화면에서 끌어서 바꿉니다.</Note></div>
    </Panel>
  );
}

/* ───────── e) 사용자 관리 (관리자) ───────── */

function UserAdmin({ me }: { me: User }) {
  const { auth } = useFems();
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const q = useAsync(() => auth.listUsers(), [auth, tick]);
  const rows = [...(q.data ?? [])].sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.id.localeCompare(b.id));

  return (
    <Panel className="xl:col-span-2" title={<>사용자 관리 <span className="text-xs font-normal text-muted-foreground">{q.data ? `${q.data.length}명` : ""}</span></>}
      icon={<Users />} accent="teal" bodyClass="p-0"
      action={<Button size="sm" variant="ghost" onClick={reload} disabled={q.loading}>
        {q.loading ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}새로고침
      </Button>}>
      <div className="grid xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 xl:border-r">
          {q.error != null && <div className="p-3"><Msg>{errMsg(q.error)}</Msg></div>}
          {!q.data && q.loading ? <Spinner /> : q.data && (
            <Table>
              <thead>
                <tr><th>아이디</th><th>이름</th><th>권한</th><th>만든 날</th><th className="w-[1%]">관리</th></tr>
              </thead>
              <tbody>
                {rows.map((u) => <UserLine key={u.id} u={u} self={u.id === me.id} onSaved={reload} />)}
              </tbody>
            </Table>
          )}
          {q.data && q.data.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">사용자가 없습니다.</p>}
        </div>
        <AddUser existing={q.data?.map((u) => u.id) ?? []} onAdded={reload} />
      </div>
      <div className="space-y-1 border-t px-4 py-2.5">
        <Note>사용자 관리는 관리자만 볼 수 있습니다. 자기 계정은 여기서 지우거나 권한을 바꿀 수 없습니다 (자기 비밀번호는 위 내 계정에서 바꾸세요).</Note>
        {auth.kind === "local" && <Note><span className="font-medium text-text-warning">이 PC에서 연 화면에서는 로그인이 접속을 막지 않습니다.</span> 사용자는 사람별 화면 설정을 나누는 용도이며, 보호가 필요하면 Cloudflare 사이트로 여세요.</Note>}
      </div>
    </Panel>
  );
}

type Mode = null | "role" | "pw" | "del";

function UserLine({ u, self, onSaved }: { u: UserRow; self: boolean; onSaved: () => void }) {
  const { auth } = useFems();
  const [mode, setMode] = useState<Mode>(null);
  const [role, setRole] = useState<Role>(u.role);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const start = (m: Mode) => { setMode(m); setMsg(null); setRole(u.role); setPw(""); };
  async function run(fn: () => Promise<void>, ok: string) {
    setBusy(true); setMsg(null);
    try {
      await fn();
      setMode(null); setPw("");
      setMsg({ ok: true, text: ok });
      onSaved();
    } catch (x) {
      setMsg({ ok: false, text: errMsg(x) });
    } finally { setBusy(false); }
  }
  const saveRole = () => (role === u.role ? setMode(null) : run(() => auth.saveUser({ id: u.id, name: u.name, role }, false), `${role === "admin" ? "관리자로" : "일반 사용자로"} 권한을 바꿨습니다.`));
  const savePw = () => {
    if (pw.length < PW_MIN) return setMsg({ ok: false, text: `${PW_MIN}자 이상으로 하세요.` });
    run(() => auth.saveUser({ id: u.id, name: u.name, role: u.role, pw }, false), "비밀번호를 바꿨습니다. 본인에게 알려 주세요.");
  };
  const del = () => run(() => auth.deleteUser(u.id), "삭제했습니다.");
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { e.preventDefault(); savePw(); }
    if (e.key === "Escape") setMode(null);
  };

  return (
    <tr className={cn(mode && "bg-muted/50")}>
      <td className="font-mono text-[13px] font-medium whitespace-nowrap">{u.id}{self && <Badge tone="outline" className="ml-1.5 font-sans">나</Badge>}</td>
      <td className="max-w-48 truncate">{u.name}</td>
      <td><Badge tone={u.role === "admin" ? "info" : "default"}>{u.role === "admin" && <ShieldCheck className="size-3" />}{ROLE_LABEL[u.role]}</Badge></td>
      <td className="text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">{u.at ? kstDate(Math.floor(u.at / 1000)) : "–"}</td>
      <td className="whitespace-nowrap">
        {mode === null && (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" disabled={self || busy} title={self ? "자기 권한은 바꿀 수 없습니다" : undefined} onClick={() => start("role")}>권한 바꾸기</Button>
            <Button size="sm" variant="ghost" disabled={self || busy} title={self ? "자기 비밀번호는 위 '내 계정'에서 바꾸세요" : undefined} onClick={() => start("pw")}>비밀번호 초기화</Button>
            <Button size="sm" variant="ghost" disabled={self || busy} title={self ? "자기 자신은 지울 수 없습니다" : undefined} onClick={() => start("del")}
              className={cn(!self && "text-text-critical hover:bg-critical/10")}><Trash2 className="size-3.5" />삭제</Button>
          </div>
        )}
        {mode === "role" && (
          <div className="flex items-center gap-1.5">
            <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={busy} aria-label="권한"
              className="h-8 rounded-md border bg-card px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring">
              {ROLE_OPTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <Button size="sm" variant="primary" disabled={busy} onClick={saveRole}>{busy && <Loader2 className="size-3.5 animate-spin" />}저장</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode(null)}>취소</Button>
          </div>
        )}
        {mode === "pw" && (
          <div className="flex items-center gap-1.5">
            <input autoFocus type="text" autoComplete="off" spellCheck={false} value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={onKey} disabled={busy}
              placeholder={`새 비밀번호 (${PW_MIN}자 이상)`} aria-label="새 비밀번호" className={cn(inputCls, "h-8 w-44")} />
            <Button size="sm" variant="primary" disabled={busy || !pw} onClick={savePw}>{busy && <Loader2 className="size-3.5 animate-spin" />}바꾸기</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode(null)}>취소</Button>
          </div>
        )}
        {mode === "del" && (
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-medium text-text-critical">{u.name || u.id} 사용자를 삭제할까요?</span>
            <Button size="sm" variant="danger" disabled={busy} onClick={del}>{busy && <Loader2 className="size-3.5 animate-spin" />}삭제</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode(null)}>취소</Button>
          </div>
        )}
        {msg && <div className={cn("mt-1 max-w-[420px] text-xs whitespace-normal", msg.ok ? "text-text-good" : "text-text-critical")}>{msg.text}</div>}
      </td>
    </tr>
  );
}

function AddUser({ existing, onAdded }: { existing: string[]; onAdded: () => void }) {
  const { auth } = useFems();
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("user");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const idBad = id.length > 0 && !USER_ID_RE.test(id);
  const dup = existing.includes(id);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setMsg(null);
    if (!USER_ID_RE.test(id)) return setMsg({ ok: false, text: "아이디는 영문 소문자·숫자 2~20자로 하세요 (첫 글자는 영문·숫자, 그 뒤 _ - 가능)." });
    if (dup) return setMsg({ ok: false, text: "이미 있는 아이디입니다." });
    if (!name.trim()) return setMsg({ ok: false, text: "이름을 넣으세요." });
    if (pw.length < PW_MIN) return setMsg({ ok: false, text: `처음 비밀번호는 ${PW_MIN}자 이상으로 하세요.` });
    setBusy(true);
    try {
      await auth.saveUser({ id, name: name.trim(), role, pw }, true);
      setMsg({ ok: true, text: `${name.trim()}(${id}) 사용자를 추가했습니다. 처음 비밀번호를 본인에게 알려 주세요.` });
      setId(""); setName(""); setRole("user"); setPw("");
      onAdded();
    } catch (x) {
      setMsg({ ok: false, text: errMsg(x) });
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-3 border-t p-4 xl:border-t-0">
      <div className="flex items-center gap-1.5 text-[13px] font-semibold"><UserPlus className="size-4 text-muted-foreground" />사용자 추가</div>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="아이디" hint={idBad ? <span className="text-text-critical">영문 소문자·숫자 2~20자</span> : dup ? <span className="text-text-critical">이미 있는 아이디</span> : "영문 소문자·숫자·_ - 2~20자 (첫 글자는 영문·숫자)"}>
          <input value={id} onChange={(e) => setId(e.target.value.toLowerCase().replace(/\s/g, ""))} maxLength={20} disabled={busy}
            autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="예: kim01" className={cn(inputCls, (idBad || dup) && "border-critical/60")} />
        </Field>
        <Field label="이름">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} disabled={busy} autoComplete="off" placeholder="예: 김철수" className={inputCls} />
        </Field>
        <Field label="권한">
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={busy}
            className="h-9 rounded-lg border bg-card px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-ring">
            {ROLE_OPTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Field label="처음 비밀번호" hint={`${PW_MIN}자 이상 · 첫 로그인 뒤 본인이 바꿈`}>
          <input type="text" value={pw} onChange={(e) => setPw(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false} className={inputCls} />
        </Field>
      </div>
      <Button type="submit" variant="primary" size="sm" disabled={busy || !id || !name.trim() || !pw}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <UserPlus className="size-3.5" />}{busy ? "추가 중…" : "추가"}
      </Button>
      {msg && <Msg ok={msg.ok}>{msg.text}</Msg>}
    </form>
  );
}
