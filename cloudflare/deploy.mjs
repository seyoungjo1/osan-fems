// Cloudflare Workers 배포: node cloudflare/deploy.mjs
//
// 필요: 환경변수 CLOUDFLARE_API_TOKEN (Workers 편집 권한), CLOUDFLARE_ACCOUNT_ID
//       dashboard/public/config.json (dbUrl, secret) — 비밀 문자열은 Worker 비밀값으로만 올라감
// 선택: WORKER_NAME (기본 osan-fems)
// 순서: cd dashboard && npm run html -- cloudflare  →  node ../cloudflare/deploy.mjs
// 로그인: 사이트에서 아이디·비밀번호로 로그인 (Worker가 Firebase _users 로 확인). 처음에는 admin / 1234(관리자)·test / 1234(일반) → 바로 비밀번호를 바꾸세요
// 시험: node cloudflare/test-worker.mjs (모의 Firebase로 로그인·권한·경로 막기 확인, 배포 전에 실행)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dash = path.join(here, "..", "dashboard");
const name = process.env.WORKER_NAME || "osan-fems";
const acct = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!acct || !token) { console.error("CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN 환경변수를 설정하세요"); process.exit(1); }

const cfg = JSON.parse(fs.readFileSync(path.join(dash, "public", "config.json"), "utf8"));
const htmlFile = path.join(dash, "dist-html", "osan-fems-cloudflare.html");
if (!fs.existsSync(htmlFile)) { console.error("먼저 dashboard 에서 npm run html -- cloudflare 를 실행하세요"); process.exit(1); }
const html = fs.readFileSync(htmlFile, "utf8");
if (html.includes(cfg.secret)) { console.error("HTML 안에 비밀 문자열이 들어 있습니다. config.cloudflare.json 을 쓰세요"); process.exit(1); }

const code = fs.readFileSync(path.join(here, "worker.js"), "utf8").replace("const HTML = __HTML__;", () => "const HTML = " + JSON.stringify(html) + ";");
fs.mkdirSync(path.join(here, "dist"), { recursive: true });
fs.writeFileSync(path.join(here, "dist", "worker.js"), code);

const bindings = [
  { type: "plain_text", name: "FIREBASE_URL", text: cfg.dbUrl },
  { type: "secret_text", name: "FEMS_SECRET", text: cfg.secret },
];

const api = (p, init) => fetch(`https://api.cloudflare.com/client/v4/accounts/${acct}${p}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init?.headers || {}) } }).then((r) => r.json());

const form = new FormData();
form.append("metadata", new Blob([JSON.stringify({ main_module: "worker.js", compatibility_date: "2025-01-01", bindings })], { type: "application/json" }));
form.append("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
const up = await api(`/workers/scripts/${name}`, { method: "PUT", body: form });
if (!up.success) { console.error("업로드 실패", JSON.stringify(up.errors)); process.exit(1); }
const sub = await api(`/workers/scripts/${name}/subdomain`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true, previews_enabled: false }) });
const acc = await api(`/workers/subdomain`);
console.log(`배포 완료 (${(code.length / 1024).toFixed(0)} KB)${sub.success ? "" : " — workers.dev 주소 켜기 실패: " + JSON.stringify(sub.errors)}`);
if (acc.result?.subdomain) console.log(`주소: https://${name}.${acc.result.subdomain}.workers.dev/`);
