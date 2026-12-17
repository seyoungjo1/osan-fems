// 로그인 화면 — 앱 상태(FemsProvider)가 생기기 전에 그림 (useFems 쓰지 않음)
// 테마(html 의 dark/navy/light)는 부르는 쪽이 미리 붙여 둠 → 여기서는 색 토큰만 씀
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { CircleAlert, Eye, EyeOff, Info, Loader2, LockKeyhole, LogIn, UserRound, Zap } from "lucide-react";
import { cn } from "../components/ui";
import { AuthError, type AuthApi, type Session } from "../lib/prefs";

const NET_MSG = "서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.";

export default function Login({ auth, title, logo, onDone }: { auth: AuthApi; title: string; logo?: string; onDone: (s: Session) => void }) {
  const [id, setId] = useState("");
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [caps, setCaps] = useState(false);
  const idRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const uid = id.trim().toLowerCase();
    if (!uid) { setErr("아이디를 넣으세요."); idRef.current?.focus(); return; }
    if (!pw) { setErr("비밀번호를 넣으세요."); pwRef.current?.focus(); return; }
    setBusy(true);
    setErr(null);
    try {
      const s = await auth.login(uid, pw);
      onDone(s);
    } catch (x) {
      setErr(x instanceof AuthError && x.message ? x.message : NET_MSG);
      setPw("");
      setBusy(false);
      pwRef.current?.focus(); // 입력칸은 기다리는 동안 readOnly 라 포커스가 그대로 남아 있음
    }
  }

  const capsCheck = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.("CapsLock") ?? false);
  const field = "h-11 w-full rounded-lg border bg-background pl-10 text-[15px] placeholder:text-muted-foreground/60 transition-colors focus-visible:border-primary focus-visible:outline-2 focus-visible:outline-ring/40 read-only:opacity-60";

  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-8"
      style={{
        background: [
          "radial-gradient(900px 520px at 50% -8%, color-mix(in srgb, var(--primary) 22%, transparent), transparent 70%)",
          "radial-gradient(700px 480px at 100% 110%, color-mix(in srgb, #22d3ee 10%, transparent), transparent 70%)",
          "var(--background)",
        ].join(", "),
      }}>
      {/* 옅은 격자 무늬 */}
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-[0.35]"
        style={{
          backgroundImage: "linear-gradient(color-mix(in srgb, var(--border) 60%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--border) 60%, transparent) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
          maskImage: "radial-gradient(ellipse at center, black 20%, transparent 70%)",
          WebkitMaskImage: "radial-gradient(ellipse at center, black 20%, transparent 70%)",
        }} />

      <main className="relative w-full max-w-[400px]">
        <div className="mb-6 flex flex-col items-center text-center">
          {logo ? (
            <div className="mb-4 rounded-xl bg-white px-4 py-3 shadow-[0_6px_24px_-10px_rgba(0,0,0,0.45)]">
              <img src={logo} alt="" className="h-9 w-auto max-w-[240px] object-contain" />
            </div>
          ) : (
            <span className="mb-4 flex size-12 items-center justify-center rounded-xl text-white shadow-[0_0_28px_-6px] shadow-sky-500/70"
              style={{ background: "linear-gradient(135deg, #38bdf8, #2563eb)" }}>
              <Zap className="size-6" />
            </span>
          )}
          <h1 className="text-[22px] font-bold tracking-tight">{title}</h1>
          <p className="mt-0.5 text-[13px] text-muted-foreground">공장 에너지 관리 시스템</p>
        </div>

        <form onSubmit={submit} noValidate
          className="rounded-2xl border bg-card px-7 pt-6 pb-7 shadow-[0_24px_60px_-28px_rgba(0,0,0,0.55)]">
          <h2 className="mb-5 text-[15px] font-semibold">로그인</h2>

          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium text-muted-foreground">아이디</span>
            <span className="relative block">
              <UserRound className="pointer-events-none absolute top-1/2 left-3 size-4.5 -translate-y-1/2 text-muted-foreground" />
              <input ref={idRef} value={id} onChange={(e) => setId(e.target.value)} onKeyUp={capsCheck}
                name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus readOnly={busy}
                className={cn(field, "pr-3")} />
            </span>
          </label>

          <label className="mt-4 block">
            <span className="mb-1.5 block text-[13px] font-medium text-muted-foreground">비밀번호</span>
            <span className="relative block">
              <LockKeyhole className="pointer-events-none absolute top-1/2 left-3 size-4.5 -translate-y-1/2 text-muted-foreground" />
              <input ref={pwRef} type={show ? "text" : "password"} value={pw} onChange={(e) => setPw(e.target.value)} onKeyUp={capsCheck} onBlur={() => setCaps(false)}
                name="password" autoComplete="current-password" readOnly={busy}
                className={cn(field, "pr-11")} />
              <button type="button" onClick={() => setShow(!show)} tabIndex={-1} aria-label={show ? "비밀번호 가리기" : "비밀번호 보기"} title={show ? "비밀번호 가리기" : "비밀번호 보기"}
                className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </span>
            {caps && <span className="mt-1 block text-xs font-medium text-text-warning">Caps Lock 켜짐</span>}
          </label>

          {err && (
            <div role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-critical/30 bg-critical/8 px-3 py-2.5 text-[13px] text-text-critical">
              <CircleAlert className="mt-px size-4 shrink-0" />
              <span>{err}</span>
            </div>
          )}

          <button type="submit" disabled={busy}
            className="mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary text-[15px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <LogIn className="size-4" />}
            {busy ? "로그인 중…" : "로그인"}
          </button>

          {auth.kind === "local" && (
            <p className="mt-5 flex items-start gap-1.5 border-t pt-4 text-xs leading-relaxed text-muted-foreground">
              <Info className="mt-px size-3.5 shrink-0" />
              <span>이 PC에서 연 화면입니다. 로그인은 사람별 화면 설정용이며 접속을 막는 기능은 아닙니다.</span>
            </p>
          )}
        </form>
      </main>
    </div>
  );
}
