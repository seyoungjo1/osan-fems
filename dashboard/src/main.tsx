import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
// 웹 글꼴: 한 파일(HTML) 빌드에서는 넣지 않고 PC 글꼴(맑은 고딕 등)을 씀
if (import.meta.env.MODE !== "single") import("pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css");
import App from "./App";
import { FemsProvider } from "./state";
import { Db, FirebaseError, loadConfig } from "./lib/firebase";
import { FemsStore } from "./lib/store";
import type { AppConfig } from "./lib/types";
import { Loader2, Zap } from "lucide-react";

function Boot() {
  const [st, setSt] = useState<{ cfg?: AppConfig; store?: FemsStore; error?: string; hint?: string }>({});

  useEffect(() => {
    (async () => {
      let cfg: AppConfig;
      try {
        cfg = await loadConfig();
      } catch (e) {
        return setSt({ error: (e as Error).message, hint: "config" });
      }
      const store = new FemsStore(new Db(cfg));
      try {
        await store.loadMeters();
        document.title = cfg.title ?? document.title;
        setSt({ cfg, store });
      } catch (e) {
        const fe = e as FirebaseError;
        if (fe.status === 401 || fe.status === 403) return setSt({ error: "Firebase가 읽기를 거부했습니다 (" + fe.message + ")", hint: "rules" });
        if (fe.status === 404) return setSt({ error: "Realtime Database 주소를 찾을 수 없습니다 (" + fe.message + ")", hint: "url" });
        setSt({ error: "Firebase에 연결하지 못했습니다: " + (e as Error).message, hint: "network" });
      }
    })();
  }, []);

  if (st.cfg && st.store) {
    return <FemsProvider cfg={st.cfg} store={st.store}><App /></FemsProvider>;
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
