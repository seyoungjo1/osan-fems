// Cloudflare Worker 시험 (node 22, 추가 설치 없음):  node cloudflare/test-worker.mjs
//
// 모의 Firebase(tools/mock-firebase.mjs, 비밀 문자열 DEMO, 2일치)를 빈 포트에 띄우고,
// worker.js 의 __HTML__ 자리를 시험용 문자열로 바꾼 임시 파일을 불러 fetch(Request, env) 를 직접 호출해 확인한다.
// 확인: 로그인·처음(admin/1234 + test/1234)·잠금·쿠키 위조/만료·사용자 관리 규칙·사용자별 설정·
//       /fems/_/... 전달의 경로·쿼리·쓰기 제한(_users 는 어떤 모양으로도 못 읽음)
// 실패가 하나라도 있으면 종료 코드 1. 모의 서버와 임시 파일은 끝나면 지움.
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const SECRET = "DEMO";
const ORIGIN = "https://fems.test";
const TEST_HTML = "<!doctype html><title>FEMS test</title>";
const METER = "shellypro3em-a8032ab10001";
const BAD = "아이디 또는 비밀번호가 맞지 않습니다";
const LOCKED = "비밀번호를 5번 틀려 5분 동안 로그인할 수 없습니다";

// ---------------- 준비 ----------------

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function startMock(port) {
  const child = spawn(process.execPath, [path.join(ROOT, "tools", "mock-firebase.mjs")], {
    env: { ...process.env, PORT: String(port), DAYS: "2", SECRET, DATA: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("모의 Firebase 가 20초 안에 뜨지 않음")); }, 20_000);
    child.stdout.on("data", (c) => {
      out += c;
      if (out.includes(`localhost:${port}`)) { clearTimeout(timer); resolve(child); }
    });
    child.stderr.on("data", (c) => (out += c));
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`모의 Firebase 종료 (code ${code}): ${out.slice(0, 500)}`)); });
  });
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: ok ? "" : String(detail).slice(0, 160) });
}

const b64u = (s) => Buffer.from(s).toString("base64url");
const sign = (payload, key = SECRET) => createHmac("sha256", key).update("sess:" + payload).digest("base64url");
const forge = (obj, key) => { const p = b64u(JSON.stringify(obj)); return p + "." + sign(p, key); };

let worker, ENV, FB, mock, tmpFile;
const realFetch = globalThis.fetch;
/** Worker 가 Firebase 로 보낸 요청 (주소·방법) */
let upstream = [];
/** 다음 Firebase 응답 하나를 가짜로 (오류 본문이 새지 않는지 시험) */
let fakeNext = null;
globalThis.fetch = (input, init) => {
  const u = typeof input === "string" ? input : input.url;
  upstream.push({ url: u, method: (init && init.method) || (typeof input === "string" ? "GET" : input.method) });
  if (fakeNext && u.includes("/fems/")) { const f = fakeNext; fakeNext = null; return Promise.resolve(f()); }
  return realFetch(input, init);
};

/** 모의 서버를 직접 읽기 (Worker 를 거치지 않음) */
async function raw(p, q = "") {
  const r = await realFetch(`${FB}/fems/${SECRET}/${p}.json${q}`);
  return r.json();
}
async function rawDel(p) {
  await realFetch(`${FB}/fems/${SECRET}/${p}.json?print=silent`, { method: "DELETE" });
}
async function rawPatch(p, body) {
  await realFetch(`${FB}/fems/${SECRET}/${p}.json?print=silent`, { method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}

class Client {
  constructor(name) { this.name = name; this.jar = new Map(); }
  get cookie() { return this.jar.get("fems_s"); }
  set cookie(v) { if (v == null) this.jar.delete("fems_s"); else this.jar.set("fems_s", v); }
  async req(method, p, opts = {}) {
    const h = new Headers(opts.headers || {});
    if (this.jar.size) h.set("Cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (method !== "GET" && opts.origin !== null) h.set("Origin", opts.origin || ORIGIN);
    let body;
    if (opts.body !== undefined) {
      body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
      if (!h.has("Content-Type") && opts.ctype !== null) h.set("Content-Type", opts.ctype || "application/json");
    }
    const t0 = Date.now();
    const res = await worker.fetch(new Request(ORIGIN + p, { method, headers: h, body }), opts.env || ENV);
    const ms = Date.now() - t0;
    const sc = res.headers.get("set-cookie");
    if (sc) {
      const nv = sc.split(";")[0];
      const i = nv.indexOf("=");
      const k = nv.slice(0, i).trim(), v = nv.slice(i + 1).trim();
      if (!v || /max-age=0(;|$)/i.test(sc)) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, text, headers: res.headers, setCookie: sc, ms };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, body, o) { return this.req("POST", p, { ...o, body }); }
  put(p, body, o) { return this.req("PUT", p, { ...o, body }); }
  patch(p, body, o) { return this.req("PATCH", p, { ...o, body }); }
  del(p, o) { return this.req("DELETE", p, o); }
}

const show = (r) => `HTTP ${r.status} ${typeof r.data === "string" ? r.data : JSON.stringify(r.data)}`.slice(0, 160);

// ---------------- 시험 ----------------

async function run() {
  const anon = new Client("anon");
  const admin = new Client("admin");
  const kim = new Client("kim");
  const park = new Client("park");

  const dates = Object.keys((await raw(`${METER}/log`, "?shallow=true")) || {}).sort();
  const DATE = dates[0];
  check("모의 Firebase 에 1분 기록이 있음", DATE, JSON.stringify(dates));
  const logKeys = async () => Object.keys((await raw(`${METER}/log/${DATE}`, "?shallow=true")) || {}).length;
  const logN = await logKeys();

  // --- 로그인 없이 ---
  let r = await anon.get("/");
  check("HTML / 로그인 없이 200", r.status === 200 && r.text === TEST_HTML && /text\/html/.test(r.headers.get("content-type")), show(r));
  check("HTML Cache-Control no-cache", r.headers.get("cache-control") === "no-cache", r.headers.get("cache-control"));
  r = await anon.get("/index.html");
  check("HTML /index.html 로그인 없이 200", r.status === 200 && r.text === TEST_HTML, show(r));
  r = await anon.get(`/fems/_/${METER}/latest.json`);
  check("로그인 없이 데이터 요청 → 401", r.status === 401 && r.data?.error === "로그인이 필요합니다", show(r));
  r = await anon.get("/fems/_.json?shallow=true");
  check("로그인 없이 목록 요청 → 401", r.status === 401, show(r));
  r = await anon.put(`/fems/_/_daily/${METER}/2000-01-01.json`, { v: 1 });
  check("로그인 없이 쓰기 → 401", r.status === 401, show(r));
  r = await anon.get("/api/me");
  check("로그인 없이 /api/me → 401", r.status === 401, show(r));
  r = await anon.get("/nothing");
  check("없는 주소 → 404", r.status === 404, show(r));

  // --- 처음 (사용자 없음) ---
  r = await anon.post("/api/login", { id: "admin", pw: "0000" });
  check("처음: 틀린 비밀번호 → 401", r.status === 401 && r.data?.error === BAD, show(r));
  check("틀렸을 때 약 400ms 기다림", r.ms >= 350, `${r.ms}ms`);
  const badMsg = r.data?.error;
  r = await anon.post("/api/login", { id: "nobody", pw: "1234" });
  check("없는 아이디도 같은 401 메시지", r.status === 401 && r.data?.error === badMsg, show(r));
  r = await anon.post("/api/login", { id: "user1", pw: "1234" });
  check("처음: admin 아닌 아이디/1234 → 401", r.status === 401, show(r));
  check("처음: 실패한 로그인은 _users 를 만들지 않음", (await raw("_users")) === null, JSON.stringify(await raw("_users", "?shallow=true")));
  r = await anon.post("/api/login", { id: "admin", pw: "1234" }, { origin: "https://evil.test" });
  check("CSRF: 다른 Origin 의 로그인 → 403", r.status === 403, show(r));
  r = await anon.post("/api/login", JSON.stringify({ id: "admin", pw: "1234" }), { ctype: "text/plain" });
  check("CSRF: JSON 아닌 Content-Type → 415", r.status === 415, show(r));
  check("CSRF 거절 뒤에도 _users 없음", (await raw("_users")) === null);

  r = await admin.post("/api/login", { id: "admin", pw: "1234" });
  check("처음: admin/1234 → 200 + 쿠키", r.status === 200 && r.data?.user?.id === "admin" && r.data.user.role === "admin" && admin.cookie, show(r));
  check("처음: defaultPw = true, prefs 객체", r.data?.user?.defaultPw === true && r.data?.prefs && typeof r.data.prefs === "object", show(r));
  const sc = r.setCookie || "";
  check("쿠키 속성 HttpOnly·Secure·SameSite=Lax·Path=/·14일", /HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\//.test(sc) && /Max-Age=1209600/.test(sc), sc);
  const adminRec = await raw("_users/admin");
  const m = /^h1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(adminRec?.pw || "");
  check("저장된 admin 기록 형식 (name·role·at·pw)", m && adminRec.name === "관리자" && adminRec.role === "admin" && typeof adminRec.at === "number", JSON.stringify({ ...adminRec, pw: adminRec?.pw ? "(있음)" : "(없음)" }));
  check("pw 해시 = node:crypto HMAC(DEMO, salt:1234)", m && createHmac("sha256", SECRET).update(m[1] + ":1234").digest("base64url") === m[2]);
  r = await admin.post("/api/login", { id: "admin", pw: "1234" }, { origin: null });
  check("Origin 없는 요청(브라우저 아님)은 허용", r.status === 200, show(r));
  const testRec = await raw("_users/test");
  const mt = /^h1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(testRec?.pw || "");
  check("처음 로그인 때 test(일반 사용자)도 함께 만들어짐", mt && testRec.role === "user" && testRec.name === "일반 사용자" && createHmac("sha256", SECRET).update(mt[1] + ":1234").digest("base64url") === mt[2], JSON.stringify({ ...testRec, pw: testRec?.pw ? "(있음)" : "(없음)" }));
  r = await new Client("t0").post("/api/login", { id: "test", pw: "1234" });
  check("test/1234 → 200 일반 사용자, defaultPw", r.status === 200 && r.data?.user?.role === "user" && r.data.user.defaultPw === true, show(r));

  r = await admin.get("/api/me");
  check("/api/me → 200 + 쿠키 연장", r.status === 200 && r.data?.user?.id === "admin" && r.data.user.defaultPw === true && /Max-Age=1209600/.test(r.setCookie || ""), show(r));
  check("/api/me 응답에 pw 없음", !r.text.includes("h1$") && !("pw" in (r.data?.user || {})), r.text);

  // --- 데이터 전달 ---
  upstream = [];
  r = await admin.get(`/fems/_/${METER}/latest.json`);
  check("전달: 계량기 latest → 200", r.status === 200 && typeof r.data?.ts === "number", show(r));
  check("전달: Firebase 주소 = /fems/DEMO/<경로>.json", upstream.some((u) => u.url === `${FB}/fems/${SECRET}/${METER}/latest.json` && u.method === "GET"), JSON.stringify(upstream.map((u) => u.url.replace(FB, ""))));
  upstream = [];
  r = await admin.get(`/fems/_/${METER}/log/${DATE}.json?orderBy=%22%24key%22&startAt=%220000%22&endAt=%220002%22&auth=x&format=export&callback=f&foo=1`);
  const up1 = upstream.find((u) => u.url.includes("/log/"));
  check("전달: orderBy/startAt 쿼리 → 200", r.status === 200 && r.data && Object.keys(r.data).every((k) => k >= "0000" && k <= "0002"), show(r));
  check("전달: 쿼리는 허용 목록만 (auth·format·callback 버림)", up1 && !/auth=|format=|callback=|foo=/.test(up1.url) && /orderBy=/.test(up1.url) && /startAt=/.test(up1.url), up1?.url.replace(FB, ""));
  r = await admin.get("/fems/_.json?shallow=true");
  check("전달: 맨 위 shallow=true → 키만", r.status === 200 && r.data && Object.values(r.data).every((v) => v === true) && !r.text.includes("h1$"), show(r));

  // --- _users 막기 (관리자로 로그인한 상태에서도) ---
  const variants = [
    ["GET", "/fems/_/_users.json"],
    ["GET", "/fems/_/_users/admin.json"],
    ["GET", "/fems/_/_users/admin/pw.json"],
    ["GET", "/fems/_/%5Fusers.json"],
    ["GET", "/fems/_/%5fusers/admin.json"],
    ["GET", "/fems/_/_daily/../_users.json"],
    ["GET", "/fems/_/_daily/%2e%2e/_users.json"],
    ["GET", "/fems/_/_daily/.%2E/_users.json"],
    ["GET", "/fems/_/_daily/..%2f_users.json"],
    ["GET", "/fems/_/_daily%2F..%2F_users.json"],
    ["GET", "/fems/_/%252e%252e/_users.json"],
    ["GET", "/fems/_/_daily\\..\\_users.json"],
    ["GET", "/fems/_//_users.json"],
    ["GET", "/fems/_/.json"],
    ["GET", "/fems/_/_users;x=1.json"],
    ["GET", "/fems/_/.settings/rules.json"],
    ["GET", "/fems/_.json"],
    ["GET", "/fems/_.json?shallow=false"],
    ["GET", "/fems/_.json?format=export"],
    ["GET", "/fems/_.json?shallow=true&orderBy=%22%24key%22"],
    ["GET", "/fems/_.json?orderBy=%22%24key%22&startAt=%22_users%22"],
    ["PUT", "/fems/_/_users/admin/role.json", "user"],
    ["PATCH", "/fems/_.json", { "_users/admin/role": "user" }],
    ["PATCH", "/fems/_/_daily.json", { "../_users/admin/role": "user" }],
    ["DELETE", "/fems/_/_users.json"],
    ["POST", "/fems/_/_users.json", { admin: null }, { "X-HTTP-Method-Override": "PUT" }],
    ["POST", "/fems/_/_users/admin.json", "x"],
  ];
  for (const [method, p, body, headers] of variants) {
    upstream = [];
    r = await admin.req(method, p, { body, headers });
    const leaked = upstream.filter((u) => u.url.includes("_users") && !/\/_users\/admin\/role\.json$/.test(u.url));
    check(`_users 막힘: ${method} ${p}${headers ? " +override" : ""}`, (r.status === 403 || r.status === 400 || r.status === 404) && !r.text.includes("h1$") && !leaked.length, `${show(r)} upstream=${JSON.stringify(leaked.map((u) => u.url.replace(FB, "")))}`);
  }
  const after = await raw("_users/admin");
  check("_users 막기 뒤 admin 기록 그대로", after?.role === "admin" && after.pw === adminRec.pw);

  // --- 원본(log) 보호, 방법 바꾸기 ---
  upstream = [];
  r = await admin.get(`/fems/_/${METER}/log/${DATE}.json?shallow=true&x-http-method-override=DELETE`);
  const up2 = upstream.find((u) => u.url.includes("/log/"));
  check("쿼리 x-http-method-override=DELETE 는 버리고 GET 으로 전달", r.status === 200 && up2 && up2.method === "GET" && !/override/i.test(up2.url), `${show(r)} ${JSON.stringify(up2)}`);
  r = await admin.post(`/fems/_/${METER}/log/${DATE}.json`, undefined, { headers: { "X-HTTP-Method-Override": "DELETE" } });
  check("POST + X-HTTP-Method-Override: DELETE (log) → 403", r.status === 403 && /원본 보호/.test(r.data?.error || ""), show(r));
  r = await admin.del(`/fems/_/${METER}/log/${DATE}.json`);
  check("DELETE log → 403", r.status === 403, show(r));
  r = await admin.put(`/fems/_/${METER}/log/${DATE}/0000.json`, { e: 0 });
  check("PUT log 한 분 → 403", r.status === 403, show(r));
  r = await admin.del(`/fems/_/${METER}/latest.json`);
  check("DELETE latest → 403", r.status === 403, show(r));
  r = await admin.post(`/fems/_/_daily/${METER}.json`, { x: 1 });
  check("POST(push) _daily → 403", r.status === 403, show(r));
  r = await admin.put("/fems/_/_meta.json", {});
  check("PUT _meta 전체 → 403", r.status === 403, show(r));
  r = await admin.put("/fems/_/_meta/other.json", 1);
  check("PUT _meta/other → 403", r.status === 403, show(r));
  r = await admin.req("HEAD", `/fems/_/${METER}/latest.json`);
  check("HEAD 전달 → 403", r.status === 403, show(r));
  check("원본 1분 기록 그대로", (await logKeys()) === logN && logN > 0, `${logN}`);

  // --- 허용된 쓰기 ---
  r = await admin.put(`/fems/_/_daily/${METER}/2000-01-01.json?print=silent`, { v: 1, n: 1, kwh: 1 });
  check("PUT _daily → 성공", r.status === 204 || r.status === 200, show(r));
  r = await admin.put(`/fems/_/_monthly/${METER}/2000-01.json?print=silent`, { kwh: 1, fin: true, n: 1 });
  check("PUT _monthly → 성공", (r.status === 204 || r.status === 200) && (await raw(`_monthly/${METER}/2000-01`))?.kwh === 1, show(r));
  r = await admin.put(`/fems/_/_meta/clock/${METER}/1700000000.json?print=silent`, 32400);
  check("PUT _meta/clock → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/clock/${METER}/1700000000`)) === 32400, show(r));
  r = await admin.patch(`/fems/_/_meta/clockobs/${METER}.json?print=silent`, { last: 5 });
  check("PATCH _meta/clockobs → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/clockobs/${METER}/last`)) === 5, show(r));
  r = await admin.del(`/fems/_/_meta/clockobs/${METER}.json?print=silent`);
  check("DELETE _meta/clockobs → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/clockobs/${METER}`)) === null, show(r));
  r = await admin.post(`/fems/_/_daily/${METER}/2000-01-02.json?print=silent`, { v: 1 }, { headers: { "X-HTTP-Method-Override": "PUT" } });
  check("POST + override PUT (_daily) → 성공", (r.status === 204 || r.status === 200) && (await raw(`_daily/${METER}/2000-01-02`))?.v === 1, show(r));
  r = await admin.put(`/fems/_/_meta/meters/${METER}.json?print=silent`, { name: "시험 설비" });
  check("관리자 PUT _meta/meters → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/meters/${METER}/name`)) === "시험 설비", show(r));
  r = await admin.put(`/fems/_/_daily/${METER}/2000-01-03.json`, { v: 1 }, { origin: "https://evil.test" });
  check("CSRF: 다른 Origin 의 데이터 쓰기 → 403", r.status === 403 && (await raw(`_daily/${METER}/2000-01-03`)) === null, show(r));

  // --- 사용자 관리 ---
  r = await admin.put("/api/users/kim", { name: "김철수", role: "user", pw: "kimpw1", isNew: true });
  check("관리자: 사용자 만들기 → 204", r.status === 204, show(r));
  r = await admin.put("/api/users/kim", { name: "김", role: "user", pw: "kimpw2", isNew: true });
  check("같은 아이디 새로 만들기 → 409", r.status === 409, show(r));
  r = await admin.put("/api/users/ghost", { name: "유령", role: "user", isNew: false });
  check("없는 사용자 수정 → 404", r.status === 404 && (await raw("_users/ghost")) === null, show(r));
  r = await admin.put("/api/users/Kim!", { name: "x", role: "user", pw: "abcd", isNew: true });
  check("잘못된 아이디 → 400", r.status === 400, show(r));
  r = await admin.put("/api/users/lee", { name: "이", role: "user", pw: "12", isNew: true });
  check("짧은 비밀번호 → 400", r.status === 400 && (await raw("_users/lee")) === null, show(r));
  r = await admin.put("/api/users/lee", { name: "이", role: "boss", pw: "1234", isNew: true });
  check("잘못된 권한 → 400", r.status === 400, show(r));
  r = await admin.put("/api/users/lee", { name: "이", role: "user", isNew: true });
  check("새 사용자 비밀번호 없음 → 400", r.status === 400, show(r));
  r = await admin.get("/api/users");
  check("사용자 목록 (pw·prefs 없음)", r.status === 200 && Array.isArray(r.data) && r.data.map((u) => u.id).join() === "admin,kim,test" && !r.text.includes("h1$") && !r.text.includes("prefs") && typeof r.data[1].at === "number", show(r));

  r = await kim.post("/api/login", { id: "KIM ", pw: "kimpw1" });
  check("일반 사용자 로그인 (대문자·공백 정리)", r.status === 200 && r.data?.user?.role === "user" && r.data.user.defaultPw === false && r.data.user.name === "김철수", show(r));
  r = await kim.get("/api/users");
  check("일반 사용자: 사용자 목록 → 403", r.status === 403, show(r));
  r = await kim.put("/api/users/kim", { name: "김", role: "admin", isNew: false });
  check("일반 사용자: 자기 권한 올리기 → 403", r.status === 403 && (await raw("_users/kim/role")) === "user", show(r));
  r = await kim.del("/api/users/admin");
  check("일반 사용자: 사용자 지우기 → 403", r.status === 403 && (await raw("_users/admin/role")) === "admin", show(r));
  r = await kim.get(`/fems/_/${METER}/latest.json`);
  check("일반 사용자: 데이터 읽기 → 200", r.status === 200 && typeof r.data?.ts === "number", show(r));
  r = await kim.put(`/fems/_/_meta/meters/${METER}.json`, { name: "바꿈" });
  check("일반 사용자: PUT _meta/meters → 403", r.status === 403 && (await raw(`_meta/meters/${METER}/name`)) === "시험 설비", show(r));
  r = await kim.patch(`/fems/_/_meta/meters/${METER}.json`, { name: "바꿈" });
  check("일반 사용자: PATCH _meta/meters → 403", r.status === 403, show(r));
  r = await kim.put(`/fems/_/_monthly/${METER}/2000-02.json?print=silent`, { kwh: 2, fin: true, n: 1 });
  check("일반 사용자: PUT _monthly → 성공", r.status === 204 || r.status === 200, show(r));
  r = await kim.put(`/fems/_/_daily/${METER}/2000-02-01.json?print=silent`, { v: 1 });
  check("일반 사용자: PUT _daily → 성공", r.status === 204 || r.status === 200, show(r));

  // --- 사용자별 화면 설정 ---
  const prefs = {
    v: 1, theme: "light", home: "overview", nav: "narrow", sel: "all",
    favs: [{ id: "f1", page: "usage", sel: "all", label: "전체 사용량" }],
    boards: [{ id: "b1", name: "내 화면", tiles: [{ i: "t1", target: "all", kind: "usage", chart: "bar", unit: "1h", x: 0, y: 0, w: 6, h: 4 }] }],
    board: "b1",
  };
  r = await kim.put("/api/prefs", prefs);
  check("설정 저장 → 204", r.status === 204, show(r));
  r = await kim.get("/api/me");
  check("설정 다시 읽기 (같은 값)", r.status === 200 && JSON.stringify(r.data?.prefs) === JSON.stringify(prefs), show(r));
  r = await admin.put("/api/users/kim", { name: "김철수2", role: "user", isNew: false });
  r = await kim.get("/api/me");
  check("관리자가 이름을 바꿔도 설정 유지", r.status === 200 && r.data?.user?.name === "김철수2" && JSON.stringify(r.data?.prefs) === JSON.stringify(prefs), show(r));
  r = await kim.put("/api/prefs", { v: 1, sel: "x".repeat(61_000) });
  check("설정이 60KB 넘음 → 413", r.status === 413, show(r));
  r = await kim.put("/api/prefs", [1, 2]);
  check("설정이 배열 → 400", r.status === 400, show(r));
  r = await kim.put("/api/prefs", "\"문자\"");
  check("설정이 문자열 → 400", r.status === 400, show(r));
  r = await kim.put("/api/prefs", JSON.stringify(prefs), { ctype: "text/plain" });
  check("설정 저장 JSON 아님 → 415", r.status === 415, show(r));
  r = await anon.put("/api/prefs", prefs);
  check("로그인 없이 설정 저장 → 401", r.status === 401, show(r));

  // --- 비밀번호 바꾸기 ---
  r = await kim.post("/api/password", { old: "wrong", new: "newpw1" });
  check("비밀번호 변경: 지금 비밀번호 틀림 → 400", r.status === 400, show(r));
  r = await kim.post("/api/password", { old: "kimpw1", new: "12" });
  check("비밀번호 변경: 새 비밀번호 짧음 → 400", r.status === 400, show(r));
  r = await kim.post("/api/password", { old: "kimpw1", new: "새비번123" });
  check("비밀번호 변경 → 204", r.status === 204, show(r));
  r = await new Client("x").post("/api/login", { id: "kim", pw: "kimpw1" });
  check("바꾼 뒤 옛 비밀번호 → 401", r.status === 401, show(r));
  r = await kim.post("/api/login", { id: "kim", pw: "새비번123" });
  check("바꾼 뒤 새 비밀번호(한글) → 200", r.status === 200, show(r));
  r = await admin.post("/api/password", { old: "1234", new: "adminpw9" });
  check("관리자 비밀번호 변경 → 204", r.status === 204, show(r));
  r = await admin.get("/api/me");
  check("변경 뒤 defaultPw = false", r.status === 200 && r.data?.user?.defaultPw === false, show(r));
  r = await new Client("x").post("/api/login", { id: "admin", pw: "1234" });
  check("사용자가 있으면 admin/1234 다시 안 됨", r.status === 401, show(r));

  // --- 쿠키 위조·만료 ---
  const [kp] = kim.cookie.split(".");
  const kpObj = JSON.parse(Buffer.from(kp, "base64url").toString());
  const t1 = new Client("t1");
  t1.cookie = b64u(JSON.stringify({ ...kpObj, r: "admin" })) + "." + kim.cookie.split(".")[1];
  r = await t1.get("/api/me");
  check("위조 쿠키(내용 바꿈) /api/me → 401", r.status === 401, show(r));
  t1.cookie = b64u(JSON.stringify({ ...kpObj, r: "admin" })) + "." + kim.cookie.split(".")[1];
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("위조 쿠키(내용 바꿈) 데이터 → 401", r.status === 401, show(r));
  t1.cookie = kim.cookie.slice(0, -2) + (kim.cookie.endsWith("AA") ? "BB" : "AA");
  r = await t1.get("/api/me");
  check("위조 쿠키(서명 바꿈) → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "admin", r: "admin", exp: Date.now() + 3600e3 }, "NOT-THE-SECRET");
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("다른 키로 서명한 쿠키 → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "kim", r: "user", exp: Date.now() - 1000 });
  r = await t1.get("/api/me");
  check("만료된 쿠키 /api/me → 401 (쿠키 지움)", r.status === 401 && /Max-Age=0/.test(r.setCookie || ""), show(r));
  t1.cookie = forge({ u: "kim", r: "user", exp: Date.now() - 1000 });
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("만료된 쿠키 데이터 → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "kim", r: "user", exp: Date.now() + 60_000 });
  r = await t1.get("/api/me");
  check("(대조) 같은 방법으로 바르게 서명한 쿠키 → 200", r.status === 200 && r.data?.user?.id === "kim", show(r));
  t1.cookie = forge({ u: "nobody", r: "admin", exp: Date.now() + 60_000 });
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("없는 사용자의 바른 쿠키 → 401", r.status === 401, show(r));

  // --- 관리자 보호 규칙 ---
  r = await admin.del("/api/users/admin");
  check("자기 자신 지우기 → 400", r.status === 400 && (await raw("_users/admin/role")) === "admin", show(r));
  r = await admin.put("/api/users/admin", { name: "관리자", role: "user", isNew: false });
  check("마지막 관리자 권한 내리기 → 400", r.status === 400 && (await raw("_users/admin/role")) === "admin", show(r));
  r = await admin.put("/api/users/kim", { name: "김철수", role: "admin", isNew: false });
  check("kim 을 관리자로 → 204", r.status === 204, show(r));
  r = await kim.put(`/fems/_/_meta/meters/${METER}.json?print=silent`, { name: "kim 수정" });
  check("관리자가 된 kim: _meta/meters 쓰기 → 성공 (권한은 저장된 값 기준)", r.status === 204 || r.status === 200, show(r));
  r = await kim.put("/api/users/admin", { name: "관리자", role: "user", isNew: false });
  check("관리자 둘일 때 다른 관리자 내리기 → 204", r.status === 204, show(r));
  r = await admin.get("/api/users");
  check("내려간 admin: 사용자 목록 → 403 (쿠키 권한이 아니라 저장된 권한)", r.status === 403, show(r));
  r = await kim.put("/api/users/kim", { name: "김철수", role: "user", isNew: false });
  check("마지막 관리자(kim) 자기 권한 내리기 → 400", r.status === 400, show(r));
  r = await kim.put("/api/users/admin", { name: "관리자", role: "admin", isNew: false });
  check("admin 을 다시 관리자로 → 204", r.status === 204, show(r));
  r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false, pw: "reset99" });
  check("kim 을 일반으로 + 비밀번호 초기화 → 204", r.status === 204, show(r));
  r = await kim.put(`/fems/_/_meta/meters/${METER}.json`, { name: "다시" });
  check("일반으로 내려간 kim: _meta/meters → 403 (바로 반영)", r.status === 403, show(r));
  r = await new Client("x").post("/api/login", { id: "kim", pw: "reset99" });
  check("초기화한 비밀번호로 로그인 → 200", r.status === 200, show(r));

  // --- 잠금 (5번 틀리면 5분) ---
  r = await admin.put("/api/users/park", { name: "박", role: "user", pw: "parkpw", isNew: true });
  check("잠금 시험용 사용자 park 만들기", r.status === 204, show(r));
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await park.post("/api/login", { id: "park", pw: "wrong" + i })).status);
  check("1~4번째 틀림 401, 5번째 429", codes.join() === "401,401,401,401,429", codes.join());
  r = await park.post("/api/login", { id: "park", pw: "parkpw" });
  check("잠긴 동안 맞는 비밀번호도 429 + 메시지", r.status === 429 && r.data?.error === LOCKED && !park.cookie, show(r));
  const rec = await raw("_users/park");
  check("잠금 기록 fail=5, failAt", rec?.fail === 5 && typeof rec.failAt === "number", JSON.stringify({ fail: rec?.fail, failAt: rec?.failAt }));
  await rawPatch("_users/park", { failAt: Date.now() - 6 * 60_000 }); // 6분 지난 것으로
  r = await park.post("/api/login", { id: "park", pw: "parkpw" });
  check("5분 지나면 맞는 비밀번호로 로그인 → 200", r.status === 200, show(r));
  const rec2 = await raw("_users/park");
  check("성공하면 실패 횟수 지움", rec2 && rec2.fail === undefined && rec2.failAt === undefined, JSON.stringify({ fail: rec2?.fail, failAt: rec2?.failAt }));
  r = await park.post("/api/login", { id: "park", pw: "wrong" });
  check("성공 뒤 다시 틀리면 401 (처음부터 셈)", r.status === 401 && (await raw("_users/park/fail")) === 1, show(r));

  // --- 지우기 ---
  r = await admin.del("/api/users/nobody");
  check("없는 사용자 지우기 → 404", r.status === 404, show(r));
  r = await admin.del("/api/users/park");
  check("사용자 지우기 → 204", r.status === 204 && (await raw("_users/park")) === null, show(r));
  r = await park.get("/api/me");
  check("지운 사용자의 쿠키 /api/me → 401", r.status === 401, show(r));
  r = await new Client("p").req("GET", `/fems/_/${METER}/latest.json`, { headers: { Cookie: "fems_s=" + forge({ u: "park", r: "user", exp: Date.now() + 60_000 }) } });
  check("지운 사용자의 쿠키 데이터 → 401", r.status === 401, show(r));

  // 다른 곳(다른 Worker 인스턴스·Firebase 콘솔)에서 지운 사용자: 이 인스턴스의 권한 캐시와 상관없이 설정 저장 거절
  const tmpU = new Client("tmp");
  r = await admin.put("/api/users/tmpuser", { name: "임시", role: "user", pw: "tmppw1", isNew: true });
  r = await tmpU.post("/api/login", { id: "tmpuser", pw: "tmppw1" });
  await rawDel("_users/tmpuser");
  r = await tmpU.put("/api/prefs", { v: 1, theme: "dark" });
  check("밖에서 지운 사용자의 설정 저장 → 401, 빈 기록 안 만듦", r.status === 401 && (await raw("_users/tmpuser")) === null, show(r));

  // --- Firebase 오류 본문·엉뚱한 쿼리 값 (실제 Firebase 는 색인 없는 orderBy 오류에 비밀 문자열이 든 경로를 넣어 돌려줌) ---
  upstream = [];
  r = await admin.get(`/fems/_/_daily.json?orderBy=%22x%22`);
  check("쿼리 값 검사: orderBy=\"x\" → 400, Firebase 로 안 보냄", r.status === 400 && !upstream.some((u) => u.url.includes("/fems/")), show(r));
  for (const qs of ["shallow=false", "startAt=%22a%2Fb%22", "limitToLast=99999", "print=x", "equalTo=1"]) {
    r = await admin.get(`/fems/_/${METER}/log.json?${qs}`);
    check(`쿼리 값 검사: ${qs} → 400`, r.status === 400, show(r));
  }
  fakeNext = () => new Response(JSON.stringify({ error: `Index not defined, add ".indexOn": "x", for path "/fems/${SECRET}/_daily", to the rules` }), { status: 400 });
  r = await admin.get(`/fems/_/_daily.json?orderBy=%22%24key%22`);
  check("Firebase 오류 본문(비밀 경로 포함)은 넘기지 않음", r.status === 400 && !r.text.includes(SECRET) && !r.text.includes("indexOn"), show(r));
  fakeNext = () => new Response(`{"error":"/fems/${SECRET} boom"}`, { status: 500 });
  r = await admin.get(`/fems/_/${METER}/latest.json`);
  check("Firebase 500 → 502, 본문 안 넘김", r.status === 502 && !r.text.includes(SECRET), show(r));
  r = await admin.get(`/fems/_/_users.json/admin.json`);
  check("점(.)이 든 경로 칸 → 400", r.status === 400, show(r));

  // --- 로그아웃 ---
  r = await kim.post("/api/logout", {});
  check("로그아웃 → 204 + 쿠키 지움", r.status === 204 && /Max-Age=0/.test(r.setCookie || "") && !kim.cookie, show(r));
  r = await kim.get("/api/me");
  check("로그아웃 뒤 /api/me → 401", r.status === 401, show(r));

  // --- Firebase 연결 실패 (주소가 응답에 드러나지 않음, 처음 로그인도 안 됨) ---
  const downEnv = { FIREBASE_URL: "http://127.0.0.1:1", FEMS_SECRET: SECRET };
  r = await new Client("d").post("/api/login", { id: "admin", pw: "1234" }, { env: downEnv });
  check("Firebase 연결 실패 → 502, 주소·비밀 안 보임", r.status === 502 && !r.text.includes("127.0.0.1") && !r.text.includes(SECRET), show(r));
}

// ---------------- 실행 ----------------

let exitCode = 1;
try {
  const port = await freePort();
  FB = `http://localhost:${port}`;
  mock = await startMock(port);
  ENV = { FIREBASE_URL: FB, FEMS_SECRET: SECRET };
  const src = fs.readFileSync(path.join(HERE, "worker.js"), "utf8");
  if (!src.includes("const HTML = __HTML__;")) throw new Error("worker.js 에 const HTML = __HTML__; 자리가 없음");
  tmpFile = path.join(os.tmpdir(), `fems-worker-test-${process.pid}-${Date.now()}.mjs`);
  fs.writeFileSync(tmpFile, src.replace("const HTML = __HTML__;", () => `const HTML = ${JSON.stringify(TEST_HTML)};`));
  worker = (await import(pathToFileURL(tmpFile).href)).default;
  const t0 = Date.now();
  await run();
  const w = Math.max(...results.map((x) => x.name.length));
  console.log("\n결과  시험");
  for (const x of results) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.name}${x.ok ? "" : "\n      → " + x.detail}`);
  const fail = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - fail}/${results.length} 통과, ${fail} 실패 (${((Date.now() - t0) / 1000).toFixed(1)}초)` + (w ? "" : ""));
  exitCode = fail ? 1 : 0;
} catch (e) {
  console.error("시험 중단:", e && e.stack ? e.stack : e);
  exitCode = 1;
} finally {
  if (mock) mock.kill();
  if (tmpFile) fs.rmSync(tmpFile, { force: true });
  globalThis.fetch = realFetch;
}
process.exit(exitCode);
