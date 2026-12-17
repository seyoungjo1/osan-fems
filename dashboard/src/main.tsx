import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
// 웹 글꼴: 한 파일(HTML) 빌드에서는 넣지 않고 PC 글꼴(맑은 고딕 등)을 씀
if (import.meta.env.MODE !== "single") import("pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css");
import App from "./App";
import { FemsProvider, applyTheme } from "./state";
import { Db, FirebaseError, loadConfig } from "./lib/firebase";
import { FemsStore } from "./lib/store";
import { makeAuth } from "./lib/auth";
import type { AuthApi, Session } from "./lib/prefs";
import type { AppConfig } from "./lib/types";
import Login from "./pages/Login";
import { LOGO } from "./brand";
import { Loader2, Zap } from "lucide-react";

// 순서: 설정 읽기 → 로그인 확인(안 됐으면 로그인 화면) → 계량기 목록 → 화면
// Cloudflare 사이트는 로그인 전에는 Firebase 전달이 막혀 있으므로 반드시 로그인 뒤에 계량기를 읽음
function Boot() {
  const [st, setSt] = useState<{ cfg?: AppConfig; auth?: AuthApi; needLogin?: boolean; session?: Session; store?: FemsStore; error?: string; hint?: string }>({});

  const start = async (cfg: AppConfig, auth: AuthApi, session: Session) => {
    if (session.prefs.theme) applyTheme(session.prefs.theme);
    const store = new FemsStore(new Db(cfg));
    try {
      await store.loadMeters();
      setSt({ cfg, auth, session, store });
    } catch (e) {
      const fe = e as FirebaseError;
      if (cfg.server && fe.status === 401) return setSt({ cfg, auth, needLogin: true });
      if (fe.status === 401 || fe.status === 403) return setSt({ error: "Firebase가 읽기를 거부했습니다 (" + fe.message + ")", hint: "rules" });
      if (fe.status === 404) return setSt({ error: "Realtime Database 주소를 찾을 수 없습니다 (" + fe.message + ")", hint: "url" });
      setSt({ error: "Firebase에 연결하지 못했습니다: " + (e as Error).message, hint: "network" });
    }
  };

  useEffect(() => {
    (async () => {
      let cfg: AppConfig;
      try {
        cfg = await loadConfig();
      } catch (e) {
        return setSt({ error: (e as Error).message, hint: "config" });
      }
      document.title = cfg.title ?? document.title;
      const auth = makeAuth(cfg, new Db(cfg));
      let session: Session | null;
      try {
        session = await auth.me();
      } catch (e) {
        return setSt({ error: "로그인 정보를 확인하지 못했습니다: " + (e as Error).message, hint: "network" });
      }
      if (!session) return setSt({ cfg, auth, needLogin: true });
      await start(cfg, auth, session);
    })();
  }, []);

  if (st.cfg && st.store && st.auth && st.session) {
    return <FemsProvider cfg={st.cfg} store={st.store} auth={st.auth} session={st.session}><App /></FemsProvider>;
  }
  if (st.cfg && st.auth && st.needLogin) {
    const { cfg, auth } = st;
    return <Login auth={auth} title={cfg.title ?? "오산공장 FEMS"} logo={LOGO} onDone={(s) => { setSt({ cfg, auth }); start(cfg, auth, s); }} />;
  }
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-lg space-y-4 rounded-xl border bg-card p-6">
        <div className="flex items-center gap-2 font-semibold"><span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground"><Zap className="size-4" /></span>오산공장 FEMS</div>
        {!st.error ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Firebase에 연결하는 중…</div>
        ) : (
          <>
            <div className="rounded-lg border border-critical/30 bg-critical/8 px-4 py-3 text-sm text-text-critical">{st.error}</div>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {st.hint === "config" && <>
                <li><code>config.example.json</code>을 복사해 <code>config.json</code>을 만들고 <code>dbUrl</code>·<code>secret</code>을 채우세요.</li>
                <li>파일을 더블클릭해서 열면(file://) 설정 파일을 읽을 수 없습니다. README의 실행 방법대로 여세요.</li>
              </>}
              {st.hint === "rules" && <li>config.json의 <code>secret</code>이 Firebase 보안 규칙의 문자열과 같은지 확인하세요.</li>}
              {st.hint === "url" && <li>Firebase 콘솔 → Realtime Database 화면 위쪽의 주소를 config.json <code>dbUrl</code>에 넣으세요.</li>}
              {st.hint === "network" && <li>인터넷 연결과 <code>dbUrl</code>을 확인하세요. Realtime Database를 아직 만들지 않았다면 먼저 만들어야 합니다.</li>}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Boot /></StrictMode>);
