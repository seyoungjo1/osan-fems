// Cloudflare Worker 시험 (node 22, 추가 설치 없음):  node cloudflare/test-worker.mjs
//
// 모의 Firebase(tools/mock-firebase.mjs, 비밀 문자열 DEMO, 2일치)를 빈 포트에 띄우고,
// worker.js 의 __HTML__ 자리를 시험용 문자열로 바꾼 임시 파일을 불러 fetch(Request, env) 를 직접 호출해 확인한다.
// 확인: 로그인·처음(admin/1234 + test/1234)·잠금(동시 40번 포함)·실패 응답 시간·쿠키 위조/만료/세션 버전·
//       사용자 관리 규칙(마지막 관리자 동시 변경)·사용자별 설정·/fems/_/... 전달의 경로·쿼리·쓰기 제한
//       (_users 는 어떤 모양으로도 못 읽음, 쓰기는 store.ts 가 쓰는 경로·깊이만, 요약은 summarize() 가 만들 수 있는 값만)·본문 크기 한도·모의 Firebase ETag
//       저장소가 멀 때(왕복 시간 흉내)·동시 요청에서 실패 응답 시간, 처음 로그인 동시 두 번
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
const BAD = "아이디 또는 비밀번호가 맞지 않습니다. 5번 틀리면 5분 동안 잠깁니다";
const LOCKED = "비밀번호를 5번 틀려 5분 동안 잠겼습니다. 5분 뒤 다시 로그인하세요";
const RACE = "다른 관리자가 동시에 바꿨습니다. 다시 시도하세요";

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
/** Worker 가 이 조건의 Firebase 요청을 보내기 직전에 한 번 실행 (다른 관리자의 동시 변경 흉내) */
let beforeNext = null;
/** 이 조건의 Firebase 요청 하나에 가짜 응답 */
let fakeIf = null;
/** Worker → Firebase 왕복 시간(ms) 흉내: 보내기 전 절반 + 받은 뒤 절반 */
let latency = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.fetch = async (input, init) => {
  const u = typeof input === "string" ? input : input.url;
  const method = (init && init.method) || (typeof input === "string" ? "GET" : input.method);
  upstream.push({ url: u, method, body: init && typeof init.body === "string" ? init.body : undefined });
  if (fakeNext && u.includes("/fems/")) { const f = fakeNext; fakeNext = null; return f(); }
  if (fakeIf && fakeIf.match(u, method)) { const f = fakeIf; fakeIf = null; return f.res(init); }
  if (beforeNext && beforeNext.match(u, method)) { const b = beforeNext; beforeNext = null; await b.run(); }
  if (!latency || !u.startsWith(FB)) return realFetch(input, init);
  const lat = latency;
  await sleep(lat / 2);
  const res = await realFetch(input, init);
  const body = await res.arrayBuffer();
  await sleep(lat / 2);
  return new Response(res.status === 204 ? null : body, { status: res.status, headers: res.headers });
};

// 비밀번호 확인 횟수: Worker 의 HMAC 중 쿠키 서명("sess:...")이 아닌 것 (로그인 실패 경로에서는 비밀번호 확인뿐)
let pwChecks = 0;
const realSign = crypto.subtle.sign;
crypto.subtle.sign = function (alg, key, data) {
  if (!new TextDecoder().decode(data).startsWith("sess:")) pwChecks++;
  return realSign.call(crypto.subtle, alg, key, data);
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
async function rawPut(p, body) {
  await realFetch(`${FB}/fems/${SECRET}/${p}.json?print=silent`, { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}
/** 시계 시험용 계량기 (모의 서버가 다시 만들지 않는 노드). 원본 첫 날짜 2021-05-01 */
const CM = "testclock-01";
/** 계량기 시계가 off 초 늦은 latest (detectOffset = off): 수신 up = 지금, 마지막 기록 ts = 지금 - off - 120초 */
function latestOff(off) {
  const now = Math.floor(Date.now() / 1000);
  return { ts: now - off - 120, up: now * 1000, name: "시계 시험" };
}
/** 저장된 비밀번호 기록의 salt = 쿠키의 세션 버전 v */
const saltOf = async (id) => String((await raw(`_users/${id}/pw`)) || "").split("$")[1];
const fullUsersGets = () => upstream.filter((u) => u.method === "GET" && u.url === `${FB}/fems/${SECRET}/_users.json`).length;

/** 길이(Content-Length)를 모르는 본문: size 바이트 조각을 n 개까지 꺼내 줌. 몇 개를 꺼냈는지 셈 */
function chunked(n, size = 4096) {
  const st = { pulls: 0 };
  st.body = new ReadableStream({
    pull(c) {
      st.pulls++;
      if (st.pulls > n) return c.close();
      c.enqueue(new TextEncoder().encode(st.pulls === 1 ? "{\"pad\":\"" + "x".repeat(size - 8) : "x".repeat(size)));
    },
  });
  return st;
}

/**
 * energy.ts summarize() 와 같은 모양의 일별 요약 (값이 서로 맞음: kwh = d 합, 상별 합 = kwh, 최대수요 = 꽉 찬 구간 d × 4)
 * slot: 15분 구간 사용량(kWh), fin: 확정 여부
 */
function daySum(slot = 0.128, fin = true) {
  const d = Array(96).fill(slot);
  const kwh = Math.round(slot * 96 * 1000) / 1000;
  const p = Math.round((kwh / 3) * 1000) / 1000;
  return { v: 2, n: 1440, kwh, kvarh: 1.234, d, m: "f".repeat(96), pk: Math.round(slot * 4 * 1000) / 1000, pki: 0, bl: Math.round(slot * 4 * 1000) / 1000, ph: [p, p, Math.round((kwh - 2 * p) * 1000) / 1000], vmin: [219.1, 219.2, 219.3], vavg: [221, 221, 221], vmax: [229, 229, 229], iavg: [1.2, 1.2, 1.2], imax: [3.4, 3.4, 3.4], ub: 2.1, pf: 0.91, mode: "i", fin, at: Date.now() };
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
    if (opts.stream) { body = opts.stream; if (!h.has("Content-Type")) h.set("Content-Type", "application/json"); }
    const t0 = Date.now();
    const res = await worker.fetch(new Request(ORIGIN + p, { method, headers: h, body, ...(opts.stream ? { duplex: "half" } : {}) }), opts.env || ENV);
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
  // 지난 요약 시험용: METER 원본 첫 날짜를 2021-01-01 로 (요약은 원본 첫날 하루 전부터 받음), 시계 시험용 계량기 CM
  await rawPut(`${METER}/log/2021-01-01/0000`, { ts: 1609426800, e: 0 });
  await rawPut(CM, { latest: latestOff(32400), log: { "2021-05-01": { "0000": { ts: 1619794800, e: 0 } } } });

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
  r = await anon.put(`/fems/_/_daily/${METER}/2021-01-01.json`, { v: 1 });
  check("로그인 없이 쓰기 → 401", r.status === 401, show(r));
  r = await anon.get("/api/me");
  check("로그인 없이 /api/me → 401", r.status === 401, show(r));
  r = await anon.get("/nothing");
  check("없는 주소 → 404", r.status === 404, show(r));

  // --- 처음 (사용자 없음) ---
  r = await anon.post("/api/login", { id: "admin", pw: "0000" });
  check("처음: 틀린 비밀번호 → 401", r.status === 401 && r.data?.error === BAD, show(r));
  check("틀렸을 때 약 900ms 뒤 응답", r.ms >= 880, `${r.ms}ms`);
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
  const t0 = new Client("test");
  r = await t0.post("/api/login", { id: "test", pw: "1234" });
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
    const leaked = upstream.filter((u) => u.url.includes("_users") && !/\/_users\/admin\/(role|pw)\.json$/.test(u.url));
    check(`_users 막힘: ${method} ${p}${headers ? " +override" : ""}`, (r.status === 403 || r.status === 400 || r.status === 404) && !r.text.includes("h1$") && !leaked.length, `${show(r)} upstream=${JSON.stringify(leaked.map((u) => u.url.replace(FB, "")))}`);
  }
  const after = await raw("_users/admin");
  check("_users 막기 뒤 admin 기록 그대로", after?.role === "admin" && after.pw === adminRec.pw);

  // --- 원본(log) 보호, 방법 바꾸기 ---
  upstream = [];
  r = await admin.get(`/fems/_/${METER}/log/${DATE}.json?orderBy=%22%24key%22&startAt=%222350%22&x-http-method-override=DELETE`);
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
  r = await admin.put(`/fems/_/_daily/${METER}/2021-01-01.json?print=silent`, daySum(0.01));
  check("PUT _daily → 성공", r.status === 204 || r.status === 200, show(r));
  r = await admin.put(`/fems/_/_monthly/${METER}/2021-01.json?print=silent`, { kwh: 0.96, fin: true, n: 1 });
  check("PUT _monthly (저장된 일별 요약과 같은 합) → 성공", (r.status === 204 || r.status === 200) && (await raw(`_monthly/${METER}/2021-01`))?.kwh === 0.96, show(r));
  r = await admin.put(`/fems/_/_meta/clock/${CM}.json?print=silent`, { 1700000000: 32400 });
  check("관리자 PUT _meta/clock/<계량기> → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/clock/${CM}/1700000000`)) === 32400, show(r));
  await rawDel(`_meta/clock/${CM}`);
  r = await admin.patch(`/fems/_/_meta/clockobs/${METER}.json?print=silent`, { last: 5 });
  check("PATCH _meta/clockobs → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/clockobs/${METER}/last`)) === 5, show(r));
  r = await admin.del(`/fems/_/_meta/clockobs/${METER}.json?print=silent`);
  check("DELETE _meta/clockobs → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/clockobs/${METER}`)) === null, show(r));
  r = await admin.post(`/fems/_/_daily/${METER}/2021-01-02.json?print=silent`, daySum(0.02), { headers: { "X-HTTP-Method-Override": "PUT" } });
  check("POST + override PUT (_daily) → 성공", (r.status === 204 || r.status === 200) && (await raw(`_daily/${METER}/2021-01-02`))?.kwh === 1.92, show(r));
  r = await admin.put(`/fems/_/_meta/meters/${METER}.json?print=silent`, { name: "시험 설비" });
  check("관리자 PUT _meta/meters → 성공", (r.status === 204 || r.status === 200) && (await raw(`_meta/meters/${METER}/name`)) === "시험 설비", show(r));
  r = await admin.put(`/fems/_/_daily/${METER}/2021-01-03.json`, daySum(), { origin: "https://evil.test" });
  check("CSRF: 다른 Origin 의 데이터 쓰기 → 403", r.status === 403 && (await raw(`_daily/${METER}/2021-01-03`)) === null, show(r));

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
  upstream = [];
  r = await admin.get("/api/users");
  check("사용자 목록 (pw·prefs 없음)", r.status === 200 && Array.isArray(r.data) && r.data.map((u) => u.id).join() === "admin,kim,test" && !r.text.includes("h1$") && !r.text.includes("prefs") && typeof r.data[1].at === "number", show(r));
  check("사용자 목록: _users 전체(prefs 포함)는 읽지 않음 (키 목록 + 작은 항목)", fullUsersGets() === 0 && upstream.some((u) => u.url.endsWith("/_users.json?shallow=true")) && upstream.some((u) => u.url.endsWith("/_users/kim/name.json")), JSON.stringify(upstream.map((u) => u.url.replace(FB, ""))));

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
  r = await kim.put(`/fems/_/_daily/${METER}/2021-02-01.json?print=silent`, daySum(0.02));
  check("일반 사용자: PUT _daily → 성공", r.status === 204 || r.status === 200, show(r));
  r = await kim.put(`/fems/_/_monthly/${METER}/2021-02.json?print=silent`, { kwh: 1.92, fin: true, n: 1 });
  check("일반 사용자: PUT _monthly → 성공", r.status === 204 || r.status === 200, show(r));

  // --- 쓰기 경로 (store.ts 가 실제로 쓰는 경로·깊이·방법만). 공개된 test 계정(t0)으로 ---
  const SUM = daySum(); // kwh 12.288
  const W = (c, m, p, body) => c.req(m, `/fems/_/${p}.json?print=silent`, { body });
  const ok = (x) => x.status === 204 || x.status === 200;
  const appWrites = [
    // [방법, 경로, 본문, 출처, 쓴 뒤 저장소에서 읽은 값이 맞는지]
    ["PUT", `_daily/${METER}/2021-03-01`, SUM, "store.ts:342 일별 요약", async () => (await raw(`_daily/${METER}/2021-03-01`))?.kwh === 12.288],
    ["PUT", `_monthly/${METER}/2021-03`, { kwh: 12.288, fin: true, n: 1 }, "store.ts:383 월 사용량", async () => (await raw(`_monthly/${METER}/2021-03`))?.n === 1],
    ["PUT", `_meta/clockobs/${METER}`, { off: 32400, since: 1700000000000, last: 1700000300000 }, "store.ts:149 시계 차이 관찰", async () => (await raw(`_meta/clockobs/${METER}`))?.off === 32400],
    ["PATCH", `_meta/clockobs/${METER}`, { last: 1700000600000 }, "store.ts:155 관찰 갱신", async () => (await raw(`_meta/clockobs/${METER}/last`)) === 1700000600000],
    ["DELETE", `_meta/clockobs/${METER}`, undefined, "store.ts:144·182·200·212 관찰 지움", async () => (await raw(`_meta/clockobs/${METER}`)) === null],
    // _meta/clock (store.ts:179·199·209)·요약 전체 지우기(store.ts:225·226)는 아래 "시계 보정·요약 지우기" 에서 (실제 시계 차이·관리자 규칙)
  ];
  for (const [m, p, body, src, verify] of appWrites) {
    r = await W(t0, m, p, body);
    check(`앱 쓰기 허용 (test 계정): ${m} ${p} — ${src}`, ok(r) && (await verify()), show(r));
  }
  r = await W(admin, "PUT", `_meta/meters/${METER}`, { name: "시험 설비", g1: "1공장", order: 1 });
  check("앱 쓰기 허용 (관리자): PUT _meta/meters/<계량기> — store.ts:101 설비 매핑", ok(r) && (await raw(`_meta/meters/${METER}/g1`)) === "1공장", show(r));
  r = await W(admin, "DELETE", `_meta/meters/${METER}-x`);
  check("앱 쓰기 허용 (관리자): DELETE _meta/meters/<계량기> — store.ts:102", ok(r), show(r));
  r = await W(t0, "PUT", `_meta/meters/${METER}`, { name: "바꿈" });
  check("일반(test) 계정: PUT _meta/meters/<계량기> → 403", r.status === 403 && r.data?.error === "설비 매핑은 관리자만 바꿀 수 있습니다", show(r));
  r = await W(t0, "DELETE", `_meta/meters/${METER}`);
  check("일반(test) 계정: DELETE _meta/meters/<계량기> → 403", r.status === 403 && (await raw(`_meta/meters/${METER}/name`)) === "시험 설비", show(r));

  // 거절: 더 얕은·더 깊은 경로, 앱이 쓰지 않는 방법, 형식이 다른 칸
  await W(t0, "PUT", `_daily/${METER}/2021-03-01`, SUM);
  await rawPut(`_meta/clock/${METER}/0`, 0);
  const snap = JSON.stringify([await raw("_daily"), await raw("_monthly"), await raw("_meta"), await logKeys()]);
  const keepMeterSums = [await raw(`_daily/${METER}`), await raw(`_monthly/${METER}`)]; // 아래 관리자 계량기째 지우기 뒤 되돌림
  const rejected = [
    [t0, "DELETE", "_daily"], [t0, "PUT", "_daily", { x: SUM }], [admin, "DELETE", "_daily"],
    [t0, "PUT", `_daily/${METER}`, { "2021-03-02": SUM }], [t0, "PATCH", `_daily/${METER}`, { "2021-03-02": SUM }],
    [t0, "DELETE", `_daily/${METER}/2021-03-01`], [t0, "PATCH", `_daily/${METER}/2021-03-01`, { kwh: 1 }],
    [t0, "PUT", `_daily/${METER}/2021-03-01/kwh`, 1], [t0, "PUT", `_daily/${METER}/2021-3-1`, SUM], [t0, "PUT", `_daily/${METER}/2021-03`, SUM],
    [t0, "PUT", `_daily/_users/2021-03-01`, SUM], [t0, "DELETE", `_daily/${METER}/2021-03-01/d`],
    [t0, "PUT", `_daily/${METER}/2021-02-31`, SUM], [t0, "PUT", `_daily/${METER}/2021-13-01`, SUM], [t0, "PUT", `_monthly/${METER}/2021-13`, { kwh: 1, fin: true, n: 1 }],
    [t0, "DELETE", "_monthly"], [t0, "PUT", `_monthly/${METER}`, { "2021-03": { kwh: 1 } }], [t0, "PUT", `_monthly/${METER}/2021-03/kwh`, 1],
    [t0, "PUT", `_monthly/${METER}/2021-03-01`, { kwh: 1 }], [t0, "DELETE", `_monthly/${METER}/2021-03`],
    [t0, "PUT", "_meta/clock", {}], [t0, "PUT", "_meta/clock", { [METER]: { 0: 0 } }], [t0, "DELETE", "_meta/clock"], [admin, "PUT", "_meta/clock", {}],
    [t0, "PATCH", `_meta/clock/${METER}`, { 1: 0 }], [t0, "PUT", `_meta/clock/${METER}/1700000000/x`, 1], [t0, "PUT", `_meta/clock/${METER}/abc`, 1],
    [t0, "DELETE", `_meta/clock/${METER}/0`], [t0, "PATCH", `_meta/clock/${METER}/0`, { a: 1 }],
    [t0, "DELETE", "_meta/clockobs"], [t0, "PUT", "_meta/clockobs", {}], [t0, "PUT", `_meta/clockobs/${METER}/last`, 1], [t0, "PATCH", "_meta/clockobs", { [METER]: null }],
    [t0, "DELETE", "_meta"], [admin, "DELETE", "_meta"], [admin, "PUT", "_meta/meters", {}], [admin, "DELETE", "_meta/meters"], [admin, "PATCH", `_meta/meters/${METER}`, { name: "x" }],
    [admin, "PUT", `_meta/meters/${METER}/name`, "x"], [admin, "PUT", "_meta/other/x", 1],
    [t0, "DELETE", `${METER}/log/${DATE}`], [admin, "DELETE", `${METER}/log/${DATE}`], [t0, "DELETE", METER], [t0, "PUT", `${METER}/latest`, { ts: 1 }],
  ];
  for (const [c, m, p, body] of rejected) {
    upstream = [];
    r = await W(c, m, p, body);
    check(`쓰기 거절 (${c.name}): ${m} ${p} → 403`, r.status === 403 && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  const badBodies = [
    // 기기 시간대 지정(보정 이력 전체)은 관리자만 → 관리자로 본문 검사
    [admin, "PUT", `_meta/clock/${METER}`, {}], [admin, "PUT", `_meta/clock/${METER}`, null], [admin, "PUT", `_meta/clock/${METER}`, { abc: 1 }], [admin, "PUT", `_meta/clock/${METER}`, { 1: { x: 1 } }],
    [t0, "PUT", `_meta/clock/${METER}/1`, null], [t0, "PUT", `_meta/clock/${METER}/1`, { x: 1 }],
    [t0, "PUT", `_daily/${METER}/2021-03-01`, {}], [t0, "PUT", `_daily/${METER}/2021-03-01`, null], [t0, "PUT", `_daily/${METER}/2021-03-01`, [1, 2]], [t0, "PUT", `_daily/${METER}/2021-03-01`, 5],
    [t0, "PUT", `_daily/${METER}/2021-03-01`, "{not json"], [t0, "PUT", `_monthly/${METER}/2021-03`, {}],
    [t0, "PATCH", `_meta/clockobs/${METER}`, { "a/b": 1 }], [t0, "PATCH", `_meta/clockobs/${METER}`, {}], [t0, "PUT", `_meta/clockobs/${METER}`, {}],
  ];
  // 요약 위조·엉뚱한 값 (형식·합·한도가 summarize() 결과와 맞지 않음)
  const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const plus = (days) => new Date(Date.now() + 9 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);
  const big = daySum(0.128);
  const forged = [
    ["kwh 987654 + d×1000 (검토에서 재현한 위조)", { ...big, kwh: 987654.321, d: big.d.map((x) => x * 1000) }],
    ["kwh 만 부풀림 (d 합과 다름)", { ...big, kwh: 987654.321 }],
    ["15분 구간 91kWh (1분 6kWh × 15분 초과)", daySum(91)],
    ["기록 없는 구간(m=0)에 사용량", { ...big, m: "0" + "f".repeat(95) }],
    ["모르는 항목", { ...big, note: "x" }],
    ["d 95개", { ...big, d: big.d.slice(1) }],
    ["d 에 음수", { ...big, d: [-0.128, ...big.d.slice(1)], kwh: Math.round((big.kwh - 0.256) * 1000) / 1000 }],
    ["m 16진수 아님", { ...big, m: "g".repeat(96) }],
    ["n 1441", { ...big, n: 1441 }],
    ["m 합 > n", { ...big, n: 100 }],
    ["상별 값 크기 한도(100만 kWh) 넘음", { ...big, ph: [1e7, 1, 1] }],
    ["최대수요 pk 부풀림", { ...big, pk: 9999 }],
    ["최대수요 구간이 덜 찬 구간", { ...big, m: "e" + "f".repeat(95), d: [0.1, ...big.d.slice(1)], kwh: Math.round((0.1 + 0.128 * 95) * 1000) / 1000, pki: 0 }],
    ["역률 1 초과", { ...big, pf: 1.5 }],
    ["mode 엉뚱함", { ...big, mode: "x" }],
    ["fin 문자열", { ...big, fin: "true" }],
    ["계산 시각 앞날 (다시 계산 막기)", { ...big, fin: false, at: Date.now() + 30 * 86400e3 }],
    ["v 0", { ...big, v: 0 }],
  ];
  for (const [name, body] of forged) {
    upstream = [];
    r = await W(t0, "PUT", `_daily/${METER}/2021-04-01`, body);
    check(`요약 위조 거절: ${name} → 400`, r.status === 400 && !upstream.some((u) => u.method !== "GET") && (await raw(`_daily/${METER}/2021-04-01`)) === null, show(r));
  }
  r = await W(t0, "PUT", `_daily/${METER}/${today}`, daySum(0.128, true));
  check("오늘 날짜의 확정(fin) 요약 → 400 (확정은 어제까지만)", r.status === 400 && (await raw(`_daily/${METER}/${today}`)) === null, show(r));
  r = await W(t0, "PUT", `_daily/${METER}/${plus(5)}`, daySum(0.128, false));
  check("앞날(5일 뒤) 요약 → 400 (미리 심어 두기 막음)", r.status === 400 && (await raw(`_daily/${METER}/${plus(5)}`)) === null, show(r));
  r = await W(t0, "PUT", `_daily/${METER}/${today}`, daySum(0.128, false));
  check("오늘 날짜의 미확정 요약 → 성공 (데이터 관리 다시 계산)", ok(r), show(r));
  await rawDel(`_daily/${METER}/${today}`);
  r = await W(t0, "PUT", `_daily/${METER}/2021-04-02`, daySum(90));
  check("한도 끝(15분 90kWh, 하루 8640kWh) 요약 → 성공", ok(r) && (await raw(`_daily/${METER}/2021-04-02`))?.kwh === 8640, show(r));
  const zero = { ...daySum(0), pf: undefined };
  r = await W(t0, "PUT", `_daily/${METER}/2021-04-03`, zero);
  check("사용량 0 인 요약 → 성공", ok(r), show(r));
  const half = daySum(0.128);
  half.m = "f".repeat(48) + "0".repeat(48); half.d = [...half.d.slice(0, 48), ...Array(48).fill(0)]; half.n = 720; half.kwh = 6.144; half.ph = [2.048, 2.048, 2.048]; half.fin = false;
  r = await W(t0, "PUT", `_daily/${METER}/2021-04-04`, half);
  check("반나절 기록(뒤 48구간 비어 있음) 요약 → 성공", ok(r), show(r));
  // 월 사용량: 지난달까지, 저장된 그 달 일별 요약(모두 확정)과 개수·합이 같아야 함
  r = await W(t0, "PUT", `_monthly/${METER}/2026-11`, { kwh: 5e6, fin: true, n: 30 });
  check("월 위조 {kwh: 5e6, n: 30} (검토에서 재현) → 400", r.status === 400 && (await raw(`_monthly/${METER}/2026-11`)) === null, show(r));
  const monthBad = [
    ["합이 다름", "2021-03", { kwh: 99, fin: true, n: 1 }],
    ["개수가 다름", "2021-03", { kwh: 12.288, fin: true, n: 2 }],
    ["fin false", "2021-03", { kwh: 12.288, fin: false, n: 1 }],
    ["모르는 항목", "2021-03", { kwh: 12.288, fin: true, n: 1, x: 1 }],
    ["미확정 일별 요약이 있는 달", "2021-04", { kwh: Math.round((8640 + 0 + 6.144) * 1000) / 1000, fin: true, n: 3 }],
    ["일별 요약이 없는 달", "2021-05", { kwh: 0, fin: true, n: 1 }],
    ["이번 달", today.slice(0, 7), { kwh: 0, fin: true, n: 1 }],
  ];
  for (const [name, ym, body] of monthBad) {
    upstream = [];
    r = await W(t0, "PUT", `_monthly/${METER}/${ym}`, body);
    check(`월 사용량 거절: ${name} → 400`, r.status === 400 && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  // 같은 키를 두 번 쓴 본문: Worker 는 검사한 값(JSON.parse 결과)을 다시 만들어 보냄 → 위조 값(앞의 kwh)은 Firebase 로 가지 않음
  upstream = [];
  r = await t0.req("PUT", `/fems/_/_daily/${METER}/2021-04-05.json?print=silent`, { body: '{"kwh":987654.321,' + JSON.stringify(daySum(0.05)).slice(1) });
  const sent = upstream.find((u) => u.method === "PUT" && u.url.includes("/_daily/"));
  check("같은 키 두 번(앞은 위조 kwh): 검사한 값만 보냄", ok(r) && sent && !sent.body.includes("987654") && JSON.parse(sent.body).kwh === 4.8 && (await raw(`_daily/${METER}/2021-04-05`))?.kwh === 4.8, `${show(r)} ${sent?.body?.slice(0, 60)}`);
  await rawDel(`_daily/${METER}/2021-04-05`);
  // 월 사용량은 저장된 일별 요약에 묶임: 위조한 일별로 월 값을 맞춘 뒤 일별을 되돌리면 월 값도 지워짐
  const honest6 = daySum(0.1);
  r = await W(t0, "PUT", `_daily/${METER}/2021-06-01`, honest6);
  r = await W(t0, "PUT", `_daily/${METER}/2021-06-01`, daySum(80));
  r = await W(t0, "PUT", `_monthly/${METER}/2021-06`, { kwh: 7680, fin: true, n: 1 });
  check("위조한 일별(형식·합 맞음)과 같은 월 값은 받음 (남은 위험)", ok(r) && (await raw(`_monthly/${METER}/2021-06`))?.kwh === 7680, show(r));
  r = await W(t0, "PUT", `_daily/${METER}/2021-06-01`, honest6);
  check("그 뒤 일별을 되돌리면 그 달 월 값은 지워짐", ok(r) && (await raw(`_monthly/${METER}/2021-06`)) === null, show(r));
  r = await W(t0, "PUT", `_monthly/${METER}/2021-06`, { kwh: 9.6, fin: true, n: 1 });
  check("되돌린 일별과 같은 월 값 → 성공", ok(r) && (await raw(`_monthly/${METER}/2021-06`))?.kwh === 9.6, show(r));
  // 월 값 검사와 저장 사이에 일별이 바뀜 → 저장 뒤 다시 읽어 맞지 않으면 지우고 409
  beforeNext = { match: (u, m) => m === "PUT" && u.includes(`/_monthly/${METER}/2021-06.json`), run: () => rawPatch(`_daily/${METER}/2021-06-01`, { kwh: 9.7 }) };
  r = await W(t0, "PUT", `_monthly/${METER}/2021-06`, { kwh: 9.6, fin: true, n: 1 });
  check("월 값 검사 뒤 일별이 바뀜 → 409, 월 값 지움", r.status === 409 && !beforeNext && (await raw(`_monthly/${METER}/2021-06`)) === null, show(r));
  r = await W(t0, "PUT", `_monthly/${METER}/2021-06`, { kwh: 9.6, fin: true, n: 1 });
  r = await W(admin, "DELETE", `_daily/${METER}`);
  check("(관리자) 일별 요약을 계량기째 지우면 그 계량기 월 값도 지워짐", ok(r) && (await raw(`_monthly/${METER}`)) === null && (await raw(`_daily/${METER}`)) === null, show(r));
  if (keepMeterSums[0]) await rawPut(`_daily/${METER}`, keepMeterSums[0]);
  if (keepMeterSums[1]) await rawPut(`_monthly/${METER}`, keepMeterSums[1]);
  check("거절한 월 사용량은 저장 안 됨", (await raw(`_monthly/${METER}/2021-03`)) === null && (await raw(`_monthly/${METER}/2021-04`)) === null && (await raw(`_monthly/${METER}/2021-05`)) === null && (await raw(`_monthly/${METER}/2026-11`)) === null);
  await rawDel(`_daily/${METER}/2021-04-02`); await rawDel(`_daily/${METER}/2021-04-03`); await rawDel(`_daily/${METER}/2021-04-04`);
  for (const [c, m, p, body] of badBodies) {
    upstream = [];
    r = await c.req(m, `/fems/_/${p}.json?print=silent`, { body: typeof body === "string" ? body : JSON.stringify(body) });
    check(`쓰기 본문 거절 (${c.name}): ${m} ${p} ${typeof body === "string" ? body : JSON.stringify(body)} → 400`, r.status === 400 && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  const snapAfter = JSON.stringify([await raw("_daily"), await raw("_monthly"), await raw("_meta"), await logKeys()]);
  check("거절한 쓰기 뒤 _daily·_monthly·_meta·원본 그대로", snapAfter === snap, snapAfter === snap ? "" : JSON.stringify(JSON.parse(snap).map((x, i) => { const y = JSON.parse(snapAfter)[i]; const f = (a, b, k = "") => JSON.stringify(a) === JSON.stringify(b) ? [] : a && b && typeof a === "object" && typeof b === "object" ? [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((q) => f(a[q], b[q], k + "/" + q)) : [k + ": " + JSON.stringify(a)?.slice(0, 80) + " → " + JSON.stringify(b)?.slice(0, 80)]; return f(x, y); })));

  // 본문 크기 한도 (데이터 쓰기 16KB, Content-Length 없이 보내도 넘는 순간 멈춤)
  r = await W(t0, "PUT", `_daily/${METER}/2021-03-05`, { ...SUM, note: "x".repeat(20_000) });
  check("데이터 쓰기 본문 20KB → 413, 저장 안 함", r.status === 413 && (await raw(`_daily/${METER}/2021-03-05`)) === null, show(r));
  // 13KB 본문 = 요약 + 공백 (JSON 으로는 같은 요약)
  r = await t0.req("PUT", `/fems/_/_daily/${METER}/2021-03-05.json?print=silent`, { body: "{" + " ".repeat(12_000) + JSON.stringify(SUM).slice(1) });
  check("요약 쓰기 본문 13KB → 성공 (가장 큰 요약 약 1.5KB 의 여유)", ok(r) && (await raw(`_daily/${METER}/2021-03-05`))?.kwh === 12.288, show(r));
  await rawDel(`_daily/${METER}/2021-03-05`);
  // _meta 쓰기는 2KB 까지 (검토 재현: 없는 계량기 id 마다 16KB 씩 _meta 를 늘림)
  const obs = { off: 32400, since: 1700000000000, last: 1700000300000 };
  r = await t0.req("PUT", `/fems/_/_meta/clockobs/${METER}.json?print=silent`, { body: "{" + " ".repeat(1900) + JSON.stringify(obs).slice(1) });
  check("_meta 쓰기 본문 2KB 안 → 성공", ok(r) && (await raw(`_meta/clockobs/${METER}/off`)) === 32400, show(r));
  r = await t0.req("PUT", `/fems/_/_meta/clockobs/${METER}.json?print=silent`, { body: "{" + " ".repeat(2100) + JSON.stringify(obs).slice(1) });
  check("_meta 쓰기 본문 2KB 넘음 → 413", r.status === 413, show(r));
  r = await W(t0, "PUT", `_meta/clockobs/${METER}`, { ...obs, note: "x".repeat(16_000) });
  check("_meta 쓰기 본문 16KB → 413", r.status === 413, show(r));
  await rawDel(`_meta/clockobs/${METER}`);
  let st = chunked(1250); // 5MB
  r = await t0.req("PUT", `/fems/_/_daily/${METER}/2021-03-06.json`, { stream: st.body });
  check("데이터 쓰기 5MB (길이 모름) → 413, 앞부분만 읽고 멈춤", r.status === 413 && st.pulls < 20 && (await raw(`_daily/${METER}/2021-03-06`)) === null, `${show(r)} pulls=${st.pulls}`);
  st = chunked(250);
  r = await anon.req("POST", "/api/login", { stream: st.body });
  check("/api/login 본문 1MB (길이 모름) → 413, 앞부분만 읽음", r.status === 413 && st.pulls < 10, `${show(r)} pulls=${st.pulls}`);
  st = chunked(250);
  r = await t0.req("PUT", "/api/prefs", { stream: st.body });
  check("/api/prefs 본문 1MB (길이 모름) → 413, 앞부분만 읽음", r.status === 413 && st.pulls < 30, `${show(r)} pulls=${st.pulls}`);
  st = chunked(2, 100);
  r = await t0.req("PUT", `/fems/_/_daily/${METER}/2021-03-07.json`, { stream: st.body });
  check("길이 모르는 작은 본문도 끝까지 읽어 검사 (JSON 아님 → 400)", r.status === 400, show(r));

  // --- 시계 보정·요약 지우기 (검토 H1): 공개된 test 계정으로 계량기 요약을 지울 수 없음 ---
  // 계량기 요약 전체 지우기(store.ts:225·226 invalidate)는 관리자만 전달, 다른 사람은 보내지 않고 204.
  // 요약 지우기는 Worker 가 시계 보정을 받을 때 직접 함. 자동 보정(store.ts:209 addClock)은 Worker 가 읽은 latest 의 실제 시계 차이와 맞을 때만
  const CLOCK_ADMIN = "기기 시간대 지정·보정 해제는 관리자만 할 수 있습니다";
  await rawPut(`${CM}/latest`, latestOff(32400)); // 이 계량기 시계는 실제로 9시간 늦음
  r = await W(t0, "PUT", `_daily/${CM}/2021-05-05`, SUM);
  const r2 = await W(t0, "PUT", `_monthly/${CM}/2021-05`, { kwh: 12.288, fin: true, n: 1 });
  check("시계 시험 계량기: 원본이 없는 날(정리한 날)의 요약·월 값 저장", ok(r) && ok(r2) && (await raw(`_monthly/${CM}/2021-05`))?.n === 1, `${show(r)} ${show(r2)}`);
  await W(t0, "PUT", `_daily/${METER}/2021-05-05`, SUM);
  const keepDaily = JSON.stringify(await raw("_daily")), keepMonthly = JSON.stringify(await raw("_monthly"));
  for (const m of [METER, CM, "shellypro3em-a8032ab10002", "shellypro3em-a8032ab10003", "shellypro3em-a8032ab10004"]) {
    for (const tree of ["_daily", "_monthly"]) {
      upstream = [];
      r = await W(t0, "DELETE", `${tree}/${m}`);
      check(`test 계정 DELETE ${tree}/${m} → 204 이지만 저장소로 보내지 않음`, r.status === 204 && !upstream.some((u) => u.method !== "GET"), show(r));
    }
  }
  check("test 계정이 모든 계량기 요약을 지워도 _daily·_monthly 그대로 (원본 없는 날 요약도)", JSON.stringify(await raw("_daily")) === keepDaily && JSON.stringify(await raw("_monthly")) === keepMonthly && (await raw(`_daily/${CM}/2021-05-05`))?.kwh === 12.288);
  const forgedClock = [
    ["실제 차이(9시간)와 다른 값", `_meta/clock/${CM}/0`, 3600],
    ["1e300 (검토 재현)", `_meta/clock/${CM}/0`, 1e300],
    ["-9e9 (검토 재현)", `_meta/clock/${CM}/0`, -9e9],
    ["정시 단위 아님", `_meta/clock/${CM}/0`, 32400.5],
    ["시간대 이름 (자동 보정은 숫자만)", `_meta/clock/${CM}/0`, "Europe/London"],
    ["긴 글자", `_meta/clock/${CM}/0`, "x".repeat(64)],
    ["이력이 없는데 경계 키가 0 아님", `_meta/clock/${CM}/1700000000`, 32400],
  ];
  for (const [name, p, val] of forgedClock) {
    upstream = [];
    r = await W(t0, "PUT", p, val);
    check(`시계 보정 위조 거절: ${name} → 400, 쓰지도 지우지도 않음`, r.status === 400 && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  // latest 수신 지연이 정시 단위에서 30분 어긋남 → 시계 차이를 판단할 수 없음 → 어떤 보정도 거절
  await rawPut(`${CM}/latest`, latestOff(1800));
  for (const v of [3600, 32400]) {
    upstream = [];
    r = await W(t0, "PUT", `_meta/clock/${CM}/0`, v);
    check(`시계 보정 위조 거절: 시계 차이를 판단할 수 없는 latest(30분 어긋남)에 ${v} → 400`, r.status === 400 && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  await rawPut(`${CM}/latest`, latestOff(32400));
  r = await W(t0, "PUT", `_meta/clock/${CM}`, { 0: "Europe/London" });
  check("test 계정: 기기 시간대 지정 PUT _meta/clock/<계량기> (store.ts:179) → 403 관리자만", r.status === 403 && r.data?.error === CLOCK_ADMIN, show(r));
  r = await W(t0, "DELETE", `_meta/clock/${CM}`);
  check("test 계정: 보정 해제 DELETE _meta/clock/<계량기> (store.ts:199) → 403 관리자만", r.status === 403 && r.data?.error === CLOCK_ADMIN, show(r));
  check("거절 뒤 시계 이력 없음·요약 그대로", (await raw(`_meta/clock/${CM}`)) === null && JSON.stringify(await raw("_daily")) === keepDaily);
  // 실제로 9시간 늦은 계량기: 앱의 자동 보정·"한국시간으로 보정" = 처음이면 키 0 → 받고, Worker 가 그 계량기 요약만 지움
  upstream = [];
  r = await W(t0, "PUT", `_meta/clock/${CM}/0`, 32400);
  check("앱 쓰기 허용 (test 계정): PUT _meta/clock/<계량기>/0 = 실제 시계 차이 — store.ts:209 addClock (처음)", ok(r) && (await raw(`_meta/clock/${CM}/0`)) === 32400, show(r));
  check("시계 보정을 받으면 Worker 가 그 계량기 요약·월 값만 지움 (store.ts:225 invalidate 대신)", (await raw(`_daily/${CM}`)) === null && (await raw(`_monthly/${CM}`)) === null && (await raw(`_daily/${METER}/2021-05-05`))?.kwh === 12.288);
  r = await W(t0, "DELETE", `_daily/${CM}`);
  check("앱 쓰기 허용 (test 계정): 이어서 보내는 DELETE _daily/<계량기> — store.ts:225 → 204 (writeFailed 안 됨)", r.status === 204, show(r));
  r = await W(t0, "DELETE", `_monthly/${CM}`);
  check("앱 쓰기 허용 (test 계정): DELETE _monthly/<계량기> — store.ts:226 → 204", r.status === 204, show(r));
  // 같은 보정을 다시 (화면 두 개가 동시에 보정): 쓰지 않고 204, 요약도 지우지 않음 → 되풀이해서 요약을 지울 수 없음
  await W(t0, "PUT", `_daily/${CM}/2021-05-06`, SUM);
  upstream = [];
  const again = [await W(t0, "PUT", `_meta/clock/${CM}/0`, 32400), await W(t0, "PUT", `_meta/clock/${CM}/1700000000`, 32400)];
  check("같은 보정 다시 → 204, 쓰지도 지우지도 않음", again.every((x) => x.status === 204) && !upstream.some((u) => u.method !== "GET") && (await raw(`_daily/${CM}/2021-05-06`))?.kwh === 12.288, again.map(show).join(" "));
  // 계량기 시계가 다시 맞음(차이 0): 앱(nextEntry) 경계 = floor(ts + (0 - 32400) / 2)
  const lt0 = latestOff(0);
  await rawPut(`${CM}/latest`, lt0);
  const edge0 = Math.floor(lt0.ts + (0 - 32400) / 2);
  r = await W(t0, "PUT", `_meta/clock/${CM}/${edge0 - 4000}`, 0);
  check("보정 경계 키가 앱 계산과 10분 넘게 다름 → 400", r.status === 400 && (await raw(`_daily/${CM}/2021-05-06`))?.kwh === 12.288, show(r));
  r = await W(t0, "PUT", `_meta/clock/${CM}/${edge0 + 120}`, 0);
  check("앱 쓰기 허용 (test 계정): 시계가 다시 맞음 → PUT _meta/clock/<계량기>/<경계> = 0 — store.ts:209 addClock, 요약 지움", ok(r) && (await raw(`_meta/clock/${CM}/${edge0 + 120}`)) === 0 && (await raw(`_daily/${CM}`)) === null, show(r));
  // 더 큰 보정으로 바뀔 때는 경계가 latest 뒤 → 경계 전까지 같은 보정을 다시 보내도 (마지막 항목과 같으므로) 쓰지 않음
  await rawPut(`${CM}/latest`, latestOff(3600));
  const lt1 = latestOff(3600);
  r = await W(t0, "PUT", `_meta/clock/${CM}/${Math.floor(lt1.ts + 1800)}`, 3600);
  await W(t0, "PUT", `_daily/${CM}/2021-05-06`, SUM);
  upstream = [];
  const r3 = await W(t0, "PUT", `_meta/clock/${CM}/${Math.floor(lt1.ts + 1900)}`, 3600);
  check("보정 +1시간(경계가 latest 뒤) 받은 뒤 같은 보정 다시 → 204, 요약 안 지움", ok(r) && r3.status === 204 && !upstream.some((u) => u.method !== "GET") && (await raw(`_daily/${CM}/2021-05-06`))?.kwh === 12.288, `${show(r)} ${show(r3)}`);
  // 관리자: 기기 시간대 지정·보정 해제 → 받고 요약 지움. 관리자의 요약 전체 지우기는 전달
  r = await W(admin, "PUT", `_meta/clock/${CM}`, { 0: "Europe/London" });
  check("앱 쓰기 허용 (관리자): PUT _meta/clock/<계량기> — store.ts:179 setTimezone (이력 전체), 요약 지움", ok(r) && (await raw(`_meta/clock/${CM}/0`)) === "Europe/London" && (await raw(`_daily/${CM}`)) === null, show(r));
  r = await W(admin, "PUT", `_meta/clock/${CM}`, { 0: 32400, 1700000000: "Asia/Seoul" });
  check("앱 쓰기 허용 (관리자): PUT _meta/clock/<계량기> — store.ts:179 setTimezone (이력 있음)", ok(r) && (await raw(`_meta/clock/${CM}/1700000000`)) === "Asia/Seoul", show(r));
  await W(t0, "PUT", `_daily/${CM}/2021-05-07`, SUM);
  r = await W(admin, "DELETE", `_meta/clock/${CM}`);
  check("앱 쓰기 허용 (관리자): DELETE _meta/clock/<계량기> — store.ts:199 resetClock, 요약 지움", ok(r) && (await raw(`_meta/clock/${CM}`)) === null && (await raw(`_daily/${CM}`)) === null, show(r));
  await W(t0, "PUT", `_daily/${CM}/2021-05-07`, SUM);
  r = await W(admin, "DELETE", `_daily/${CM}`);
  check("앱 쓰기 허용 (관리자): DELETE _daily/<계량기> — store.ts:225 invalidate (관리자는 전달)", ok(r) && (await raw(`_daily/${CM}`)) === null, show(r));
  r = await W(admin, "DELETE", `_monthly/${CM}`);
  check("앱 쓰기 허용 (관리자): DELETE _monthly/<계량기> — store.ts:226", ok(r), show(r));
  const clockBad = [
    ["값 1e300", { 0: 1e300 }], ["값 -9e9", { 0: -9e9 }], ["모르는 시간대", { 0: "Mars/Base" }], ["정시 단위 아님", { 0: 1800 }],
    ["50항목 넘음", Object.fromEntries(Array.from({ length: 51 }, (_, i) => [String(i * 1000), 3600]))],
    ["키가 모레 뒤 (기기 시각)", { [String(Math.floor(Date.now() / 1000) + 5 * 86400)]: 3600 }],
  ];
  for (const [name, body] of clockBad) {
    upstream = [];
    r = await W(admin, "PUT", `_meta/clock/${CM}`, body);
    check(`관리자 시간대 지정도 모양 검사: ${name} → 400`, r.status === 400 && !upstream.some((u) => u.method !== "GET"), show(r));
  }

  // 기기 시계가 아예 틀린 계량기(400일 늦음 — 시계 초기화 등): 실제 latest 와 같은 자동 보정은 ±24시간 밖이어도 받음
  // (거절하면 store.ts addClock 오류로 refreshLatest 전체가 실패해, 그 계량기를 2시간 본 모든 화면의 새로 고침이 계속 멈춤)
  const FAR = 400 * 86400;
  await rawPut(`${CM}/latest`, latestOff(FAR));
  for (const [v, why] of [[FAR + 3600, "실제와 1시간 다름"], [-FAR, "부호 반대"], [FAR * 2, "두 배"]]) {
    upstream = [];
    r = await W(t0, "PUT", `_meta/clock/${CM}/0`, v);
    check(`먼 보정도 실제 latest 와 다르면 거절: ${why} → 400`, r.status === 400 && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  await W(t0, "PUT", `_daily/${CM}/2021-05-08`, SUM);
  r = await W(t0, "PUT", `_meta/clock/${CM}/0`, FAR);
  check("앱 쓰기 허용 (test 계정): 시계가 400일 늦은 계량기의 자동 보정 = 실제 차이 → 받고 요약 지움 (store.ts:209)", ok(r) && (await raw(`_meta/clock/${CM}/0`)) === FAR && (await raw(`_daily/${CM}`)) === null, show(r));
  const ltF = latestOff(FAR);
  r = await W(admin, "PUT", `_meta/clock/${CM}`, { 0: FAR, [String(ltF.ts + 1)]: "Asia/Seoul" });
  check("관리자 시간대 지정: 저장된 먼 보정 항목은 그대로 둘 수 있음 (store.ts:179)", ok(r) && (await raw(`_meta/clock/${CM}/0`)) === FAR, show(r));
  for (const [body, why] of [[{ 0: FAR - 3600 }, "값을 바꿈"], [{ 5: FAR }, "다른 키로 옮김"], [{ 0: FAR, 7: -FAR }, "새 먼 값 추가"]]) {
    r = await W(admin, "PUT", `_meta/clock/${CM}`, body);
    check(`관리자 시간대 지정: 저장되지 않은 ±24시간 밖 보정초(${why}) → 400`, r.status === 400 && (await raw(`_meta/clock/${CM}/0`)) === FAR, show(r));
  }
  // 기기 시계가 400일 앞섬(보정 -400일): 원본 날짜 키가 실제보다 늦음 → 원본 첫 날짜(2021-05-01)보다 이른 실제 날짜의 요약도 그만큼 받음
  const dayBefore = (n) => new Date(Date.UTC(2021, 4, 1) - n * 86400e3).toISOString().slice(0, 10);
  r = await W(t0, "PUT", `_daily/${CM}/${dayBefore(399)}`, SUM);
  check("보정이 -24시간 안이면 원본 첫 날짜 399일 전 요약 → 400", r.status === 400, show(r));
  await rawPut(`_meta/clock/${CM}`, { 0: -FAR });
  r = await W(t0, "PUT", `_daily/${CM}/${dayBefore(399)}`, SUM);
  const r4 = await W(t0, "PUT", `_daily/${CM}/${dayBefore(402)}`, SUM);
  check("보정 -400일인 계량기: 원본 첫 날짜 399일 전 요약 → 받음, 402일 전 → 400", ok(r) && r4.status === 400 && (await raw(`_daily/${CM}/${dayBefore(399)}`))?.kwh === 12.288, `${show(r)} ${show(r4)}`);
  await rawDel(`_meta/clock/${CM}`); await rawDel(`_daily/${CM}`); await rawDel(`_monthly/${CM}`);
  await rawPut(`${CM}/latest`, latestOff(32400));

  // --- _meta·요약 늘리기 막기 (검토 H2): 원본이 있는 계량기만, 정해진 모양만 ---
  const metaKeep = JSON.stringify(await raw("_meta"));
  const dailyKeep = JSON.stringify(await raw("_daily"));
  const fan = [
    ["PUT", "_meta/clockobs/zz1", { off: 32400, since: 1700000000000, last: 1700000000000 }, 404, "없는 계량기 clockobs"],
    ["PATCH", "_meta/clockobs/zz2", { last: 1700000000000 }, 404, "없는 계량기 clockobs PATCH"],
    ["PUT", "_meta/clock/yy1/0", 32400, 404, "없는 계량기 clock"],
    ["PUT", "_daily/zz-fake/2021-01-01", SUM, 404, "없는 계량기 일별 요약"],
    ["PUT", "_monthly/zz-fake/2021-01", { kwh: 12.288, fin: true, n: 1 }, 404, "없는 계량기 월 사용량"],
    ["PUT", `_daily/${METER}/0001-01-01`, SUM, 400, "원본 첫날 한참 전 (0001-01-01)"],
    ["PUT", `_daily/${METER}/2020-12-30`, SUM, 400, "원본 첫날(2021-01-01) 이틀 전"],
    ["PATCH", `_meta/clockobs/${METER}`, { off: { ".sv": "timestamp" } }, 400, "PATCH 에 .sv 서버 값"],
    ["PATCH", `_meta/clockobs/${METER}`, { last: { ".sv": "timestamp" } }, 400, "PATCH last 에 .sv"],
    ["PATCH", `_meta/clockobs/${METER}`, { last: "not a number" }, 400, "PATCH last 글자"],
    ["PATCH", `_meta/clockobs/${METER}`, { last: 1700000000000, off: 3600 }, 400, "PATCH 에 last 말고 다른 키"],
    ["PUT", `_meta/clockobs/${METER}`, { off: 32400, since: 1700000000000, last: 1700000000000, x: { y: 1 } }, 400, "중첩 객체"],
    ["PUT", `_meta/clockobs/${METER}`, { off: 1e300, since: 1700000000000, last: 1700000000000 }, 400, "off 1e300"],
    ["PUT", `_meta/clockobs/${METER}`, { off: 1800, since: 1700000000000, last: 1700000000000 }, 400, "off 정시 단위 아님"],
    ["PUT", `_meta/clockobs/${METER}`, { off: 32400, since: 1700000300000, last: 1700000000000 }, 400, "since > last"],
    ["PUT", `_meta/clockobs/${METER}`, { off: 32400, since: 1700000000000, last: Date.now() + 5 * 86400e3 }, 400, "last 앞날"],
  ];
  for (const [m, p, body, code, name] of fan) {
    upstream = [];
    r = await W(t0, m, p, body);
    check(`_meta·요약 쓰기 거절: ${name} → ${code}`, r.status === code && !upstream.some((u) => u.method !== "GET"), show(r));
  }
  for (const [p, body, name] of [[`_meta/meters/${METER}`, { name: { x: 1 } }, "중첩 객체"], [`_meta/meters/${METER}`, { name: { ".sv": "timestamp" } }, ".sv 서버 값"], [`_meta/meters/${METER}`, { note: "x".repeat(600) }, "500자 넘는 글자"]]) {
    r = await W(admin, "PUT", p, body);
    check(`관리자 설비 매핑도 모양 검사: ${name} → 400`, r.status === 400, show(r));
  }
  let fanOk = true;
  for (let i = 0; i < 30; i++) {
    const a1 = await W(t0, "PUT", `_meta/clockobs/zz${i}`, { off: 32400, since: 1700000000000, last: 1700000000000 });
    const a2 = await W(t0, "PUT", `_meta/clock/yy${i}`, { 0: 3600 });
    const a3 = await t0.req("PUT", `/fems/_/_meta/clockobs/zz${i}.json?print=silent`, { body: JSON.stringify({ off: 32400, since: 1, last: 2, pad: "x".repeat(16_000) }) });
    if (a1.status !== 404 || a2.status !== 403 || a3.status !== 413) fanOk = false;
  }
  check("검토 재현: 없는 계량기 id 30개 × (clockobs 404·clock 403·16KB 413) → _meta·_daily 그대로", fanOk && JSON.stringify(await raw("_meta")) === metaKeep && JSON.stringify(await raw("_daily")) === dailyKeep);

  // --- 큰 읽기 막기 (검토 M1): 대시보드가 실제로 읽는 경로·조건만 ---
  const appReads = [
    [".json?shallow=true", "store.ts:70 계량기 목록"],
    [`/${METER}/latest.json`, "store.ts:72·108 latest"],
    ["/_meta/meters.json", "store.ts:73 설비 매핑"],
    ["/_meta/clock.json", "store.ts:74 시계 보정"],
    ["/_meta/clockobs.json", "store.ts:75 시계 관찰"],
    [`/${METER}/log/${DATE}.json?orderBy=%22%24key%22&startAt=%222350%22`, "store.ts:250 오늘 원본 새 분만"],
    [`/${METER}/log/${DATE}.json?orderBy=%22%24key%22`, "store.ts:250 오늘 원본 처음"],
    [`/${METER}/log/${DATE}.json`, "store.ts:259 지난 날 원본"],
    [`/${METER}/log.json?shallow=true`, "store.ts:274 datesOf"],
    [`/_daily/${METER}.json?orderBy=%22%24key%22&startAt=%222021-01-01%22&endAt=%222022-01-31%22`, "store.ts:297 summaries (13개월)"],
    [`/_daily/${METER}.json?orderBy=%22%24key%22&startAt=%222016-01-01%22&endAt=%222026-12-31%22`, "store.ts:297 summaries (DataPage CSV 긴 기간)"],
    [`/_monthly/${METER}/2021-03.json`, "store.ts:378 monthKwh"],
    [`/${METER}/log.json?orderBy=%22%24key%22&startAt=%222021-02-01%22&endAt=%222021-02-31%22`, "store.ts:395 backupMonth"],
    [`/_daily/${METER}.json?shallow=true`, "DataPage.tsx:22 요약 날짜 목록"],
    [`/_daily/${METER}/2021-03-01.json`, "DataPage.tsx:23 마지막 요약"],
  ];
  for (const [p, src] of appReads) {
    r = await t0.get("/fems/_" + p);
    check(`앱 읽기 허용 (test 계정): ${p} — ${src}`, r.status === 200, show(r));
  }
  const bigReads = [
    `/${METER}.json`, `/${METER}.json?shallow=true`, `/${METER}/log.json`, `/${METER}/log.json?orderBy=%22%24key%22`,
    `/${METER}/log.json?orderBy=%22%24key%22&startAt=%220000%22&endAt=%229999%22`,
    `/${METER}/log.json?orderBy=%22%24key%22&startAt=%222021-01-01%22&endAt=%222021-03-01%22`,
    `/${METER}/log.json?orderBy=%22%24key%22&startAt=%222021-01-01%22`,
    `/${METER}/log/${DATE}.json?shallow=true`, `/${METER}/log/${DATE}.json?limitToFirst=5`, `/${METER}/log/${DATE}/0000.json`,
    `/${METER}/latest.json?shallow=true`, `/${METER}/latest/ts.json`, `/${METER}/other.json`,
    "/_daily.json", "/_daily.json?shallow=true", `/_daily/${METER}.json`, `/_daily/${METER}.json?orderBy=%22%24key%22&startAt=%222021-01-01%22`,
    `/_daily/${METER}.json?orderBy=%22%24key%22&startAt=%222021-02-01%22&endAt=%222021-01-01%22`, `/_daily/${METER}/2021-03-01/d.json`,
    "/_monthly.json", `/_monthly/${METER}.json`, "/_meta.json", `/_meta/clock/${METER}.json`, "/_meta/other.json",
  ];
  for (const p of bigReads) {
    upstream = [];
    r = await t0.get("/fems/_" + p);
    check(`큰 읽기 거절 (test 계정): GET ${p} → 403, 저장소로 보내지 않음`, r.status === 403 && !upstream.some((u) => !u.url.includes("/_users/")), show(r));
  }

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

  // --- 로그인·세션 확인 때 prefs(최대 60KB)는 내려받지 않음 ---
  await rawPatch("_users/kim", { prefs: { ...prefs, sel: "y".repeat(50_000) } });
  upstream = [];
  r = await kim.get(`/fems/_/${METER}/latest.json`);
  r = await t0.get(`/fems/_/${METER}/latest.json`);
  r = await new Client("q1").post("/api/login", { id: "kim", pw: "틀린비번" });
  r = await kim.post("/api/password", { old: "kimpw1", new: "12" });
  check("데이터 요청·틀린 로그인·비밀번호 검사에서 prefs·사용자 기록 전체를 읽지 않음", !upstream.some((u) => /\/_users(\/kim)?\.json|\/prefs\.json/.test(u.url)), JSON.stringify(upstream.filter((u) => u.url.includes("_users")).map((u) => u.url.replace(FB, ""))));
  upstream = [];
  r = await kim.get("/api/me");
  check("/api/me 에서는 prefs 를 읽음", r.status === 200 && r.data?.prefs?.sel?.length === 50_000 && upstream.some((u) => u.url.endsWith("/_users/kim/prefs.json")), show(r));
  await rawPatch("_users/kim", { prefs, lock: null });

  // --- 비밀번호 바꾸기 ---
  r = await kim.post("/api/password", { old: "wrong", new: "newpw1" });
  check("비밀번호 변경: 지금 비밀번호 틀림 → 400", r.status === 400 && (await raw("_users/kim/lock/n")) === 1, show(r));
  r = await kim.post("/api/password", { old: "kimpw1", new: "12345" });
  check("비밀번호 변경: 새 비밀번호 5자 → 400 (6자 이상)", r.status === 400 && /6자/.test(r.data?.error || ""), show(r));
  const kim2 = new Client("kim2");
  r = await kim2.post("/api/login", { id: "kim", pw: "kimpw1" });
  check("kim 다른 브라우저 로그인", r.status === 200, show(r));
  r = await kim2.get(`/fems/_/${METER}/latest.json`);
  const oldKimCookie = kim.cookie;
  r = await kim.post("/api/password", { old: "kimpw1", new: "새비번123" });
  check("비밀번호 변경 → 204 + 새 쿠키 (이 브라우저는 로그인 유지)", r.status === 204 && kim.cookie && kim.cookie !== oldKimCookie && /Max-Age=1209600/.test(r.setCookie || ""), show(r));
  check("비밀번호 변경 뒤 잠금 기록 지움", (await raw("_users/kim/lock")) === null);
  r = await kim.get("/api/me");
  check("바꾼 브라우저: /api/me → 200", r.status === 200 && r.data?.user?.id === "kim", show(r));
  r = await kim.get(`/fems/_/${METER}/latest.json`);
  check("바꾼 브라우저: 데이터 → 200", r.status === 200, show(r));
  r = await kim2.get(`/fems/_/${METER}/latest.json`);
  check("다른 브라우저의 옛 쿠키: 데이터 → 401 (바로 무효)", r.status === 401, show(r));
  r = await kim2.get("/api/me");
  check("다른 브라우저의 옛 쿠키: /api/me → 401", r.status === 401, show(r));
  r = await new Client("x").req("GET", "/api/me", { headers: { Cookie: "fems_s=" + oldKimCookie } });
  check("바꾸기 전 쿠키(같은 브라우저의 옛 값) → 401", r.status === 401, show(r));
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
  // 다른 인스턴스에서 바꾼 것처럼 (이 인스턴스는 모름): /api/me 는 저장소를 바로 확인
  const kim3 = new Client("kim3");
  await kim3.post("/api/login", { id: "kim", pw: "새비번123" });
  const kimPw = await raw("_users/kim/pw");
  await rawPatch("_users/kim", { pw: "h1$" + "A".repeat(22) + "$" + "B".repeat(43) });
  r = await kim3.get("/api/me");
  check("밖에서 비밀번호 기록이 바뀌면 /api/me → 401", r.status === 401, show(r));
  await rawPatch("_users/kim", { pw: kimPw });

  // --- 쿠키 위조·만료·세션 버전 ---
  const kimV = await saltOf("kim");
  const [kp] = kim.cookie.split(".");
  const kpObj = JSON.parse(Buffer.from(kp, "base64url").toString());
  check("쿠키 내용: u·r·v(세션 버전)·iat·exp", kpObj.u === "kim" && kpObj.v === kimV && typeof kpObj.iat === "number" && kpObj.exp - kpObj.iat >= 14 * 86400e3 && kpObj.exp - kpObj.iat < 14 * 86400e3 + 5000, JSON.stringify(kpObj));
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
  const now = Date.now();
  t1.cookie = forge({ u: "admin", r: "admin", v: await saltOf("admin"), iat: now, exp: now + 3600e3 }, "NOT-THE-SECRET");
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("다른 키로 서명한 쿠키 → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "kim", r: "user", v: kimV, iat: now - 60_000, exp: now - 1000 });
  r = await t1.get("/api/me");
  check("만료된 쿠키 /api/me → 401 (쿠키 지움)", r.status === 401 && /Max-Age=0/.test(r.setCookie || ""), show(r));
  t1.cookie = forge({ u: "kim", r: "user", v: kimV, iat: now - 60_000, exp: now - 1000 });
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("만료된 쿠키 데이터 → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "kim", r: "user", v: kimV, iat: now, exp: now + 60_000 });
  r = await t1.get("/api/me");
  check("(대조) 같은 방법으로 바르게 서명한 쿠키 → 200", r.status === 200 && r.data?.user?.id === "kim", show(r));
  t1.cookie = forge({ u: "kim", r: "user", exp: now + 60_000 });
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("세션 버전·iat 없는 옛 형식 쿠키 → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "kim", r: "user", v: (kimV[0] === "x" ? "y" : "x") + kimV.slice(1), iat: now, exp: now + 60_000 }); // 첫 글자가 이미 x 이면 같은 값이 되어 가끔 실패하던 것 고침
  r = await t1.get(`/fems/_/${METER}/latest.json`);
  check("세션 버전이 다른 쿠키 → 401", r.status === 401, show(r));
  t1.cookie = forge({ u: "kim", r: "user", v: kimV, iat: now - 31 * 86400e3, exp: now + 60_000 });
  r = await t1.get("/api/me");
  check("로그인 31일 지난 쿠키(만료 전이라도) → 401, 연장 안 함", r.status === 401 && /Max-Age=0/.test(r.setCookie || ""), show(r));
  t1.cookie = forge({ u: "kim", r: "user", v: kimV, iat: now - 29 * 86400e3, exp: now + 60_000 });
  r = await t1.get("/api/me");
  const ma = Number(/Max-Age=(\d+)/.exec(r.setCookie || "")?.[1]);
  check("로그인 29일 된 쿠키 /api/me → 연장은 30일까지만 (Max-Age ≤ 1일)", r.status === 200 && ma > 86000 && ma <= 86400, `${show(r)} Max-Age=${ma}`);
  const t1p = JSON.parse(Buffer.from(t1.cookie.split(".")[0], "base64url").toString());
  check("연장한 쿠키도 iat 그대로", t1p.iat === now - 29 * 86400e3, JSON.stringify(t1p));
  t1.cookie = forge({ u: "nobody", r: "admin", v: kimV, iat: now, exp: now + 60_000 });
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

  // 두 관리자가 동시에 서로 내리거나 지움: admin 의 쓰기 직전에 "kim 이 admin 을 내림"을 끼워 넣음 → 0명이 되면 되돌리고 409
  const adminsNow = async () => Object.values((await raw("_users")) || {}).filter((u) => u.role === "admin").length;
  beforeNext = { match: (u, m) => m === "PATCH" && u.includes("/_users/kim.json"), run: () => rawPatch("_users/admin", { role: "user" }) };
  r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false });
  check("동시에 서로 내려 관리자 0명 → 409 + kim 권한 되돌림", r.status === 409 && r.data?.error === RACE && (await raw("_users/kim/role")) === "admin" && (await adminsNow()) === 1 && !beforeNext, show(r));
  await rawPatch("_users/admin", { role: "admin" });
  const kimRec = await raw("_users/kim");
  beforeNext = { match: (u, m) => m === "DELETE" && u.includes("/_users/kim.json"), run: () => rawPatch("_users/admin", { role: "user" }) };
  r = await admin.del("/api/users/kim");
  check("동시에 지워 관리자 0명 → 409 + kim 기록 되돌림", r.status === 409 && r.data?.error === RACE && JSON.stringify(await raw("_users/kim")) === JSON.stringify(kimRec) && (await adminsNow()) === 1 && !beforeNext, show(r));
  await rawPatch("_users/admin", { role: "admin" });
  r = await kim.get("/api/me");
  check("되돌린 kim 의 세션은 그대로", r.status === 200 && r.data?.user?.role === "admin", show(r));

  r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false });
  check("kim 을 일반으로 → 204", r.status === 204, show(r));
  r = await kim.put(`/fems/_/_meta/meters/${METER}.json`, { name: "다시" });
  check("일반으로 내려간 kim: _meta/meters → 403 (바로 반영)", r.status === 403, show(r));
  r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false, pw: "rst99" });
  check("관리자가 kim 비밀번호 초기화 (5자) → 400", r.status === 400, show(r));
  r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false, pw: "reset999" });
  check("관리자가 kim 비밀번호 초기화 → 204", r.status === 204, show(r));
  r = await kim.get(`/fems/_/${METER}/latest.json`);
  check("초기화 뒤 kim 의 옛 쿠키: 데이터 → 401 (바로 무효)", r.status === 401, show(r));
  r = await kim.get("/api/me");
  check("초기화 뒤 kim 의 옛 쿠키: /api/me → 401", r.status === 401, show(r));
  r = await kim.post("/api/login", { id: "kim", pw: "reset999" });
  check("초기화한 비밀번호로 로그인 → 200", r.status === 200, show(r));
  const adminCookie = admin.cookie;
  r = await admin.put("/api/users/admin", { name: "관리자", role: "admin", isNew: false, pw: "adminpw10" });
  check("관리자가 자기 비밀번호 초기화 → 204 + 새 쿠키 (로그인 유지)", r.status === 204 && admin.cookie !== adminCookie && (await admin.get("/api/me")).status === 200, show(r));

  // --- 잠금 (5분 안에 5번) — 틀림·잠김은 같은 401·같은 문장 ---
  r = await admin.put("/api/users/park", { name: "박", role: "user", pw: "parkpw", isNew: true });
  check("잠금 시험용 사용자 park 만들기", r.status === 204, show(r));
  const parkV = await saltOf("park");
  const fails5 = [];
  for (let i = 0; i < 5; i++) fails5.push(await park.post("/api/login", { id: "park", pw: "wrong" + i }));
  check("5번 틀림: 모두 401, 같은 문장", fails5.every((x) => x.status === 401 && x.data?.error === BAD), fails5.map((x) => x.status).join());
  pwChecks = 0;
  r = await park.post("/api/login", { id: "park", pw: "parkpw" });
  check("잠긴 동안 맞는 비밀번호도 401 + 같은 문장, 비밀번호는 확인 안 함", r.status === 401 && r.data?.error === BAD && !park.cookie && pwChecks === 0, `${show(r)} checks=${pwChecks}`);
  const rec = await raw("_users/park");
  check("잠금 기록 lock = {n: 5, at}", rec?.lock?.n === 5 && typeof rec.lock.at === "number" && rec.fail === undefined, JSON.stringify(rec?.lock));
  await rawPatch("_users/park/lock", { at: Date.now() - 6 * 60_000 }); // 6분 지난 것으로
  r = await park.post("/api/login", { id: "park", pw: "parkpw" });
  check("5분 지나면 맞는 비밀번호로 로그인 → 200", r.status === 200, show(r));
  check("성공하면 잠금 기록 지움", (await raw("_users/park/lock")) === null);
  r = await park.post("/api/login", { id: "park", pw: "wrong" });
  check("성공 뒤 다시 틀리면 401 (처음부터 셈)", r.status === 401 && (await raw("_users/park/lock/n")) === 1, show(r));
  r = await park.post("/api/login", { id: "park", pw: "parkpw" });
  check("4번 남았을 때 맞는 비밀번호 → 200", r.status === 200 && (await raw("_users/park/lock")) === null, show(r));

  // 동시에 40번: 잠금 기록을 ETag 조건부로 올린 요청만 비밀번호를 확인 → 5번까지만
  r = await admin.put("/api/users/burst", { name: "동시", role: "user", pw: "burstpw1", isNew: true });
  pwChecks = 0;
  const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => new Client("b" + i).post("/api/login", { id: "burst", pw: "wrong" + i })));
  check("동시 40번 틀림: 모두 401, 같은 응답", burst.every((x) => x.status === 401 && x.text === burst[0].text && !x.setCookie), burst.map((x) => x.status).join());
  check("동시 40번 틀림: 비밀번호 확인은 5번 이하", pwChecks <= 5 && pwChecks >= 1, `${pwChecks}번`);
  check("동시 40번 뒤 lock.n = 5", (await raw("_users/burst/lock/n")) === 5, JSON.stringify(await raw("_users/burst/lock")));
  const checksAfterBurst = pwChecks;
  r = await new Client("b").post("/api/login", { id: "burst", pw: "burstpw1" });
  check("동시 40번 뒤 맞는 비밀번호도 잠김 (401, 확인 안 함)", r.status === 401 && r.data?.error === BAD && !r.setCookie && pwChecks === checksAfterBurst, `${show(r)} checks=${pwChecks}`);

  // 없는 아이디·있는 아이디의 틀린 비밀번호·잠긴 아이디: 같은 상태·같은 본문·같은 시간
  r = await admin.put("/api/users/timing", { name: "시간", role: "user", pw: "timingpw", isNew: true });
  const tA = await new Client("e1").post("/api/login", { id: "nobody9", pw: "whatever1" });
  const tB = await new Client("e2").post("/api/login", { id: "timing", pw: "whatever1" });
  const tC = await new Client("e3").post("/api/login", { id: "burst", pw: "whatever1" });
  const tD = await new Client("e4").post("/api/login", { id: "x", pw: "whatever1" });
  const tt = [tA, tB, tC, tD];
  check("실패 응답 같음 (없는 아이디·틀림·잠김·형식 틀린 아이디)", tt.every((x) => x.status === 401 && x.text === tA.text && x.data?.error === BAD), tt.map((x) => show(x)).join(" | "));
  const ms = tt.map((x) => x.ms);
  check("실패 응답 시간 같음 (모두 약 900ms)", ms.every((x) => x >= 880 && x < 1500) && Math.max(...ms) - Math.min(...ms) < 200, ms.join("/") + "ms");
  check("없는 아이디로 실패해도 아무것도 만들지 않음", (await raw("_users/nobody9")) === null);

  // 저장소가 멀 때(왕복 시간) + 동시에 10번: 있는 아이디는 잠금 쓰기가 부딪혀 다시 시도하지만, 응답 시간 안에서만 → 없는 아이디와 같은 시간
  r = await admin.put("/api/users/slow", { name: "느림", role: "user", pw: "slowpw11", isNew: true });
  const maxMs = (a) => Math.max(...a.map((x) => x.ms));
  for (const rtt of [80, 150, 190]) {
    await rawDel("_users/slow/lock");
    latency = rtt;
    pwChecks = 0;
    const ex = await Promise.all(Array.from({ length: 10 }, (_, i) => new Client("se" + i).post("/api/login", { id: "slow", pw: "wrong" + i })));
    const checksEx = pwChecks;
    const un = await Promise.all(Array.from({ length: 10 }, (_, i) => new Client("su" + i).post("/api/login", { id: `nouser${rtt}x${i}`, pw: "wrong" + i })));
    latency = 0;
    const same = [...ex, ...un].every((x) => x.status === 401 && x.text === ex[0].text);
    check(`왕복 ${rtt}ms·동시 10번: 있는 아이디 최대 ${maxMs(ex)}ms ≈ 없는 아이디 최대 ${maxMs(un)}ms (같은 401)`, same && Math.abs(maxMs(ex) - maxMs(un)) < 80 && maxMs(ex) < 1100, `${maxMs(ex)}/${maxMs(un)}ms same=${same}`);
    check(`왕복 ${rtt}ms·동시 10번: 비밀번호 확인 5번 이하 (${checksEx}번)`, checksEx >= 1 && checksEx <= 5, `${checksEx}번`);
  }
  // 아주 느린 저장소(왕복 400ms): 한 번씩 보내도 있는 아이디(읽기 + 잠금 읽기·쓰기)가 900ms 를 넘음 → 읽기 시간으로 응답 시간을 늘려 같게
  await rawDel("_users/slow/lock");
  latency = 400;
  const sEx = await new Client("s1").post("/api/login", { id: "slow", pw: "wrongpw" });
  const sUn = await new Client("s2").post("/api/login", { id: "nouser400", pw: "wrongpw" });
  latency = 0;
  check(`왕복 400ms 한 번씩: 있는 아이디 ${sEx.ms}ms ≈ 없는 아이디 ${sUn.ms}ms`, sEx.status === 401 && sUn.text === sEx.text && Math.abs(sEx.ms - sUn.ms) < 120 && sEx.ms > 1150, `${sEx.ms}/${sUn.ms}ms`);
  await rawDel("_users/slow/lock");
  latency = 150;
  r = await new Client("s3").post("/api/login", { id: "slow", pw: "slowpw11" });
  latency = 0;
  check("왕복 150ms: 맞는 비밀번호는 그대로 로그인", r.status === 200, show(r));

  // --- 비밀번호 변경도 같은 잠금 횟수 (5번 틀리면 잠금 + 쿠키 지움) ---
  r = await admin.put("/api/users/pwlock", { name: "변경잠금", role: "user", pw: "pwlock11", isNew: true });
  const pl = new Client("pl"), pl0 = new Client("pl0");
  await pl.post("/api/login", { id: "pwlock", pw: "pwlock11" });
  await pl0.post("/api/login", { id: "pwlock", pw: "pwlock11" });
  const pcs = [];
  for (let i = 0; i < 5; i++) pcs.push(await pl.post("/api/password", { old: "wrong" + i, new: "newpw123" }));
  check("비밀번호 변경: 지금 비밀번호 1~4번째 틀림 400, 5번째 429", pcs.map((x) => x.status).join() === "400,400,400,400,429", pcs.map((x) => x.status).join());
  check("5번째: 잠금 문장 + 쿠키 지움", pcs[4].data?.error === LOCKED && /Max-Age=0/.test(pcs[4].setCookie || "") && !pl.cookie, show(pcs[4]));
  pwChecks = 0;
  r = await pl0.post("/api/password", { old: "pwlock11", new: "newpw123" });
  check("잠긴 동안 다른 세션의 변경(맞는 비밀번호)도 429 + 쿠키 지움, 확인 안 함", r.status === 429 && !pl0.cookie && pwChecks === 0 && (await raw("_users/pwlock/lock/n")) === 5, `${show(r)} checks=${pwChecks}`);
  r = await new Client("pl2").post("/api/login", { id: "pwlock", pw: "pwlock11" });
  check("변경에서 5번 틀린 뒤 로그인도 잠김 (401)", r.status === 401 && r.data?.error === BAD, show(r));

  // --- 지우기 ---
  r = await admin.del("/api/users/nobody");
  check("없는 사용자 지우기 → 404", r.status === 404, show(r));
  r = await admin.del("/api/users/park");
  check("사용자 지우기 → 204", r.status === 204 && (await raw("_users/park")) === null, show(r));
  r = await park.get("/api/me");
  check("지운 사용자의 쿠키 /api/me → 401", r.status === 401, show(r));
  r = await new Client("p").req("GET", `/fems/_/${METER}/latest.json`, { headers: { Cookie: "fems_s=" + forge({ u: "park", r: "user", v: parkV, iat: Date.now(), exp: Date.now() + 60_000 }) } });
  check("지운 사용자의 쿠키 데이터 → 401", r.status === 401, show(r));

  // 다른 곳(다른 Worker 인스턴스·Firebase 콘솔)에서 지운 사용자: 이 인스턴스의 권한 캐시와 상관없이 설정 저장 거절
  const tmpU = new Client("tmp");
  r = await admin.put("/api/users/tmpuser", { name: "임시", role: "user", pw: "tmppw1", isNew: true });
  r = await tmpU.post("/api/login", { id: "tmpuser", pw: "tmppw1" });
  await rawDel("_users/tmpuser");
  r = await tmpU.put("/api/prefs", { v: 1, theme: "dark" });
  check("밖에서 지운 사용자의 설정 저장 → 401, 빈 기록 안 만듦", r.status === 401 && (await raw("_users/tmpuser")) === null, show(r));

  // 조건부 쓰기가 제대로 안 되면(412 인데 ETag 가 그대로) 모든 로그인이 "틀림"으로 보이지 않고 502
  fakeIf = { match: (u, m) => m === "PUT" && u.endsWith("/_users/timing/lock.json"), res: (init) => new Response("null", { status: 412, headers: { ETag: new Headers(init.headers).get("if-match") } }) };
  r = await new Client("e5").post("/api/login", { id: "timing", pw: "timingpw" });
  check("조건부 쓰기 고장(412 + 같은 ETag) → 502, 비밀번호는 확인 안 함", r.status === 502 && !fakeIf && !r.setCookie, show(r));

  // --- 사용자 목록: 14명까지는 작은 항목만, 더 많으면 하위 요청 한도(50) 때문에 _users 를 한 번에 읽음 — 결과는 같아야 함 ---
  for (const id of ["many1", "many2"]) await admin.put("/api/users/" + id, { name: id, role: "user", pw: "manypw1", isNew: true });
  upstream = [];
  r = await admin.get("/api/users");
  let ids = Object.keys((await raw("_users")) || {}).sort().join();
  check(`사용자 ${ids.split(",").length}명: 목록은 작은 항목만 (prefs 안 읽음), 하위 요청 50개 안`, r.status === 200 && r.data.map((u) => u.id).join() === ids && fullUsersGets() === 0 && upstream.length <= 48, `${show(r)} ${upstream.length}개`);
  for (let i = 3; i <= 9; i++) await admin.put("/api/users/many" + i, { name: "many" + i, role: "user", pw: "manypw1", isNew: true });
  upstream = [];
  r = await admin.get("/api/users");
  ids = Object.keys((await raw("_users")) || {}).sort().join();
  check("사용자가 많을 때: 목록 = 저장된 아이디 전체, pw·prefs 없음", r.status === 200 && r.data.map((u) => u.id).join() === ids && !r.text.includes("h1$") && !r.text.includes("prefs") && r.data.every((u) => u.name && u.role && typeof u.at === "number"), show(r));
  check("사용자가 많을 때: _users 를 한 번에 읽음 (하위 요청 수 제한)", fullUsersGets() === 1 && upstream.length < 10, `${upstream.length}개`);

  // --- 하위 요청 한도 (무료 요금제 요청당 50개): 관리자 수를 아이디별로 세는 가장 큰 경우(18명) + 비밀번호 초기화 + 내리기 경합 되돌림 ---
  {
    const FANOUT = 18;
    let all = Object.keys((await raw("_users")) || {});
    for (let i = 10; all.length < FANOUT; i++) {
      if (all.includes("many" + i)) continue;
      await admin.put("/api/users/many" + i, { name: "many" + i, role: "user", pw: "manypw1", isNew: true });
      all = Object.keys((await raw("_users")) || {});
    }
    for (const id of all.filter((x) => /^many\d+$/.test(x)).reverse()) {
      if (all.length <= FANOUT) break;
      await rawDel("_users/" + id);
      all = all.filter((x) => x !== id);
    }
    r = await admin.put("/api/users/kim", { name: "김철수", role: "admin", isNew: false });
    beforeNext = { match: (u, m) => m === "PATCH" && u.includes("/_users/kim.json"), run: () => rawPatch("_users/admin", { role: "user" }) };
    upstream = [];
    r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false, pw: "budget999" });
    check(`사용자 ${all.length}명 + 비밀번호 초기화 + 내리기 경합 → 409, 하위 요청 50개 안`, all.length === FANOUT && r.status === 409 && r.data?.error === RACE && !beforeNext && upstream.length <= 50 && (await raw("_users/kim/role")) === "admin", `${show(r)} ${upstream.length}개`);
    await rawPatch("_users/admin", { role: "admin" });
    // 관리자 지우기 = 관리자 수 확인(아이디별) + 되돌림용 백업 + 지운 뒤 다시 셈
    r = await admin.put("/api/users/many3", { name: "many3", role: "admin", isNew: false });
    upstream = [];
    r = await admin.del("/api/users/many3");
    check(`사용자 ${all.length}명: 관리자 지우기(관리자 수 확인·백업) 하위 요청 50개 안`, r.status === 204 && upstream.length <= 50 && (await raw("_users/many3")) === null, `${show(r)} ${upstream.length}개`);
    r = await admin.put("/api/users/kim", { name: "김철수", role: "user", isNew: false });
    check("시험 뒤 admin 관리자·kim 일반으로 되돌림", r.status === 204 && (await raw("_users/admin/role")) === "admin" && (await raw("_users/kim/role")) === "user");
  }

  // --- 빈 아이디·"."·".." (검토 L3): LocalAuth 와 같은 코드 — 로그인 없음 401, 일반 403, 관리자 저장 400·지우기 404 ---
  for (const p of ["/api/users/", "/api/users"]) {
    for (const [c, put, del] of [[new Client("anon2"), 401, 401], [t0, 403, 403], [admin, 400, 404]]) {
      const a = await c.put(p, { name: "x", role: "user", pw: "emptyid1", isNew: true });
      const b = await c.del(p);
      check(`${c.name}: PUT·DELETE ${p} → ${put}·${del}`, a.status === put && b.status === del, `${show(a)} ${show(b)}`);
    }
  }
  check("빈 아이디 쓰기 뒤 _users 에 빈 키·'_' 없음", !Object.keys((await raw("_users")) || {}).some((k) => k === "" || k === "_"));

  // --- 모의 Firebase ETag (실제 Firebase 조건부 쓰기와 같은 방식) ---
  const lockUrl = `${FB}/fems/${SECRET}/_users/burst/lock.json`;
  let g = await realFetch(lockUrl, { headers: { "X-Firebase-ETag": "true" } });
  const tag = g.headers.get("etag");
  await g.text();
  let pr = await realFetch(lockUrl, { method: "PUT", body: JSON.stringify({ n: 1, at: 1 }), headers: { "if-match": "wrong-etag" } });
  check("모의 Firebase: if-match 가 다르면 412 + 지금 값 + 지금 ETag", pr.status === 412 && pr.headers.get("etag") === tag && (await pr.json())?.n === 5, `${pr.status} ${pr.headers.get("etag")} ${tag}`);
  pr = await realFetch(lockUrl, { method: "PUT", body: JSON.stringify({ n: 1, at: 1 }), headers: { "if-match": tag } });
  check("모의 Firebase: if-match 가 같으면 씀", pr.status === 200 && (await raw("_users/burst/lock/n")) === 1, String(pr.status));
  g = await realFetch(`${FB}/fems/${SECRET}/_users/none-here/lock.json`, { headers: { "X-Firebase-ETag": "true" } });
  check("모의 Firebase: 없는 자리 ETag = null_etag", g.headers.get("etag") === "null_etag" && (await g.json()) === null, g.headers.get("etag"));
  pr = await realFetch(lockUrl, { method: "PUT", body: "1", headers: { "if-match": "null_etag" } });
  check("모의 Firebase: 있는 자리에 null_etag 로 쓰면 412", pr.status === 412, String(pr.status));

  // --- Firebase 오류 본문·엉뚱한 쿼리 값 (실제 Firebase 는 색인 없는 orderBy 오류에 비밀 문자열이 든 경로를 넣어 돌려줌) ---
  upstream = [];
  r = await admin.get(`/fems/_/_daily.json?orderBy=%22x%22`);
  check("쿼리 값 검사: orderBy=\"x\" → 400, Firebase 로 안 보냄", r.status === 400 && !upstream.some((u) => u.url.includes("/fems/")), show(r));
  for (const qs of ["shallow=false", "startAt=%22a%2Fb%22", "limitToLast=99999", "print=x", "equalTo=1"]) {
    r = await admin.get(`/fems/_/${METER}/log.json?${qs}`);
    check(`쿼리 값 검사: ${qs} → 400`, r.status === 400, show(r));
  }
  fakeNext = () => new Response(JSON.stringify({ error: `Index not defined, add ".indexOn": "x", for path "/fems/${SECRET}/_daily", to the rules` }), { status: 400 });
  r = await admin.get(`/fems/_/_daily/${METER}.json?orderBy=%22%24key%22&startAt=%222021-01-01%22&endAt=%222021-01-31%22`);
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

  // --- 처음 로그인이 동시에 두 번: _users 를 ETag 조건부 쓰기(if-match)로 한 번만 만듦 → 먼저 받은 쿠키도 끊기지 않음 ---
  const usersBackup = await raw("_users");
  const USERS_URL = `${FB}/fems/${SECRET}/_users.json`;
  const vOf = (c) => JSON.parse(Buffer.from(c.cookie.split(".")[0], "base64url").toString()).v;
  await rawDel("_users");
  const f1 = new Client("f1"), f2 = new Client("f2");
  let inner = null;
  // f1 이 _users 를 만들기 직전에 f2 의 처음 로그인이 끝까지 먼저 일어남
  beforeNext = { match: (u, m) => m === "PUT" && u.startsWith(USERS_URL), run: async () => { inner = await f2.post("/api/login", { id: "admin", pw: "1234" }); } };
  r = await f1.post("/api/login", { id: "admin", pw: "1234" });
  check("처음 로그인 동시 두 번: 둘 다 200", r.status === 200 && inner?.status === 200 && !beforeNext, `${show(r)} / ${inner && show(inner)}`);
  check("처음 로그인 동시 두 번: 같은 기록(세션 버전 같음), 두 쿠키 모두 /api/me 200", f1.cookie && f2.cookie && vOf(f1) === vOf(f2) && vOf(f1) === (await saltOf("admin")) && (await f1.get("/api/me")).status === 200 && (await f2.get("/api/me")).status === 200);
  check("처음 로그인 동시 두 번: 기본 계정 둘만, 잠금 기록 안 남음", Object.keys((await raw("_users")) || {}).sort().join() === "admin,test" && (await raw("_users/admin/lock")) === null);
  await rawDel("_users");
  const g1 = new Client("g1"), g2 = new Client("g2");
  const [ga, gb] = await Promise.all([g1.post("/api/login", { id: "admin", pw: "1234" }), g2.post("/api/login", { id: "test", pw: "1234" })]);
  const gm = [await g1.get("/api/me"), await g2.get("/api/me")];
  check("처음 로그인 동시(admin·test): 둘 다 200, 두 세션 모두 유지", ga.status === 200 && gb.status === 200 && gm[0].status === 200 && gm[0].data?.user?.role === "admin" && gm[1].status === 200 && gm[1].data?.user?.role === "user", `${show(ga)} ${show(gb)} ${show(gm[0])} ${show(gm[1])}`);
  // 빈 자리의 ETag 가 null_etag 가 아닌 저장소: 412 + 값 null + 다른 ETag → 그 ETag 로 한 번 더
  await rawDel("_users");
  fakeIf = {
    match: (u, m) => m === "PUT" && u.startsWith(USERS_URL),
    res: (init) => {
      fakeIf = { match: (u, m) => m === "PUT" && u.startsWith(USERS_URL), res: (init2) => (new Headers(init2.headers).get("if-match") === "empty-tag" ? realFetch(USERS_URL, { ...init2, headers: { "Content-Type": "application/json", "if-match": "null_etag" } }) : new Response("bad", { status: 500 })) };
      return new Response("null", { status: 412, headers: { ETag: "empty-tag" } });
    },
  };
  r = await new Client("h1").post("/api/login", { id: "admin", pw: "1234" });
  check("빈 자리 ETag 가 다른 저장소: 돌려준 ETag 로 다시 써서 처음 로그인 200", r.status === 200 && !fakeIf && Object.keys((await raw("_users")) || {}).sort().join() === "admin,test", show(r));
  await rawDel("_users");
  fakeIf = { match: (u, m) => m === "PUT" && u.startsWith(USERS_URL), res: (init) => new Response("null", { status: 412, headers: { ETag: new Headers(init.headers).get("if-match") } }) };
  r = await new Client("h2").post("/api/login", { id: "admin", pw: "1234" });
  check("처음 로그인: 조건부 쓰기 고장(412 + 같은 ETag) → 502, 만들지 않음", r.status === 502 && !fakeIf && (await raw("_users")) === null, show(r));
  await realFetch(`${USERS_URL}?print=silent`, { method: "PUT", body: JSON.stringify(usersBackup), headers: { "Content-Type": "application/json" } });
  check("시험 뒤 _users 되돌림", JSON.stringify(await raw("_users")) === JSON.stringify(usersBackup));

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
  crypto.subtle.sign = realSign;
}
process.exit(exitCode);
