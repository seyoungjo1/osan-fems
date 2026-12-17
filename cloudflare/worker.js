// Cloudflare Worker: 대시보드(HTML 한 파일)를 보여 주고, 로그인·사용자 관리(/api/...)와 Firebase 요청 전달(/fems/_/...)을 맡음
//
// - 비밀 문자열은 Worker 비밀값(FEMS_SECRET)으로만 저장 → 브라우저·HTML에는 드러나지 않음
// - HTML("/")은 로그인 없이 내려감 (HTML 안에는 비밀이 없음). 데이터(/fems/_/...)와 /api 는 로그인 쿠키(fems_s)가 있어야 함
// - 사용자: FIREBASE_URL/fems/{FEMS_SECRET}/_users/{아이디} = { name, role, pw, at, prefs, fail?, failAt? } — Worker만 읽고 씀
//   비밀번호 기록 형식은 dashboard/src/lib/prefs.ts · hmac.ts 와 같음. 처음(_users 가 비어 있을 때)은 admin / 1234(관리자)·test / 1234(일반)
// - 브라우저는 /fems/_/<경로>.json 으로 요청 → Worker가 경로·쿼리를 검사해 FIREBASE_URL/fems/{FEMS_SECRET}/<경로>.json 로 전달
//   읽기: _users 는 막음. 맨 위(전체)는 shallow=true(키 목록)일 때만
//   쓰기: _daily · _monthly · _meta/clock · _meta/clockobs 는 로그인한 누구나, _meta/meters(설비 매핑)는 관리자만.
//         나머지(1분 원본 log 등)는 막음 → 로그인한 사람도 원본 기록은 지우거나 바꿀 수 없음
// - 다른 사이트에서 보낸 쓰기 요청(CSRF): Origin 검사 + /api 는 JSON Content-Type 요구 + 쿠키 SameSite=Lax
// - 무료 요금제(요청당 CPU 10ms)에 맞춰 계산은 WebCrypto HMAC 몇 번뿐
//
// __HTML__ 자리는 deploy.mjs 가 dashboard/dist-html 결과로 채움
const HTML = __HTML__;

// dashboard/src/lib/prefs.ts 와 같은 값 (여기서는 TS 파일을 불러올 수 없어 따로 적음)
const USER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,19}$/;
const PW_MIN = 4;
const DEFAULT_ADMIN = { id: "admin", pw: "1234", name: "관리자" };
const DEFAULT_USER = { id: "test", pw: "1234", name: "일반 사용자" };
const PREFS_MAX_BYTES = 60_000;

const COOKIE = "fems_s";
const SESSION_SEC = 14 * 86400; // 14일 (GET /api/me 때마다 연장)
const LOCK_FAILS = 5; // 연속 5번 틀리면
const LOCK_MS = 5 * 60_000; // 5분 동안 로그인 거부
const FAIL_DELAY_MS = 400; // 틀렸을 때 기다리는 시간 (CPU를 쓰지 않음)
const ROLE_TTL_MS = 30_000; // 데이터 요청 때 사용자(권한) 확인 결과를 잠깐 기억
const PW_MAX = 200;
const NAME_MAX = 40;

// Firebase 경로 한 칸에 쓸 수 있는 글자, 전달할 쿼리
const SEG_RE = /^[A-Za-z0-9_:-]+$/; // Firebase 키에는 . 을 쓸 수 없으므로 . 은 받지 않음
// 쿼리는 이름과 값 모두 대시보드가 쓰는 모양만 받음.
// (Firebase 는 색인 없는 orderBy 오류 문장에 비밀 문자열이 든 전체 경로를 넣어 돌려주므로, 엉뚱한 값은 보내지 않고 오류 본문도 넘기지 않음)
const QUERY_RULES = {
  shallow: /^true$/,
  orderBy: /^"\$key"$/,
  startAt: /^"[A-Za-z0-9_:-]{0,40}"$/,
  endAt: /^"[A-Za-z0-9_:-]{0,40}"$/,
  equalTo: /^"[A-Za-z0-9_:-]{0,40}"$/,
  limitToFirst: /^\d{1,4}$/,
  limitToLast: /^\d{1,4}$/,
  print: /^(silent|pretty)$/,
};
const QUERY_KEYS = Object.keys(QUERY_RULES);

const MSG = {
  login: "로그인이 필요합니다",
  bad: "아이디 또는 비밀번호가 맞지 않습니다",
  locked: "비밀번호를 5번 틀려 5분 동안 로그인할 수 없습니다",
  admin: "관리자만 할 수 있습니다",
  origin: "다른 사이트에서 보낸 요청은 받을 수 없습니다",
  ctype: "요청 형식(JSON)이 맞지 않습니다",
  body: "요청 내용이 맞지 않습니다",
  big: "보낸 내용이 너무 큽니다",
  path: "주소에 쓸 수 없는 글자가 있습니다",
  query: "주소의 조건(쿼리)이 맞지 않습니다",
  users: "사용자 정보는 이 경로로 읽거나 쓸 수 없습니다",
  root: "전체 목록은 키만(shallow=true) 볼 수 있습니다",
  meters: "설비 매핑은 관리자만 바꿀 수 있습니다",
  upstream: "저장소(Firebase)에 연결할 수 없습니다",
  server: "서버 오류가 났습니다. 잠시 뒤 다시 해 보세요",
  notFound: "없는 주소입니다",
};

const JSON_HDR = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const HTML_HDR = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-cache",
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "same-origin",
};

class HttpError extends Error {
  constructor(status, msg, headers) {
    super(msg);
    this.status = status;
    this.headers = headers;
  }
}

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url);
      const p = url.pathname;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const origin = req.headers.get("Origin");
        if (origin !== null && origin !== url.origin) throw new HttpError(403, MSG.origin);
      }
      if (p === "/" || p === "/index.html") {
        if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
        return new Response(req.method === "HEAD" ? null : HTML, { headers: HTML_HDR });
      }
      if (p.startsWith("/api/")) return await api(req, env, url);
      if (p === "/fems/_.json" || p.startsWith("/fems/_/")) return await proxy(req, env, url);
      return new Response("Not found", { status: 404 });
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message }, e.headers);
      // 주소(비밀 문자열 포함)가 섞일 수 있어 오류 내용은 남기지 않음
      console.error("worker error", e && e.name);
      return json(500, { error: MSG.server });
    }
  },
};

// ---------------- 응답 ----------------

function json(status, obj, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...JSON_HDR, ...headers } });
}

function noContent(headers) {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", ...headers } });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- 암호 (WebCrypto) ----------------

const enc = new TextEncoder();
let keyCache = null;

function hmacKey(secret) {
  if (!keyCache || keyCache.secret !== secret) {
    keyCache = { secret, key: crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]) };
  }
  return keyCache.key;
}

/** base64url(HMAC-SHA256(key = FEMS_SECRET, msg)) */
async function hmac(env, msg) {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env.FEMS_SECRET), enc.encode(msg));
  return b64url(new Uint8Array(sig));
}

function b64url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s) {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("b64");
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** 비밀번호 기록: "h1$" + salt + "$" + base64url(HMAC(FEMS_SECRET, salt + ":" + 비밀번호)) */
async function makePw(env, pw) {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  const salt = b64url(b);
  return "h1$" + salt + "$" + (await hmac(env, salt + ":" + pw));
}

async function checkPw(env, rec, pw) {
  if (typeof rec !== "string") return false;
  const parts = rec.split("$");
  if (parts.length !== 3 || parts[0] !== "h1" || !parts[1] || !parts[2]) return false;
  return safeEqual(await hmac(env, parts[1] + ":" + pw), parts[2]);
}

// ---------------- 로그인 쿠키 ----------------
// fems_s = base64url(JSON {u, r, exp}) + "." + base64url(HMAC(FEMS_SECRET, "sess:" + 앞부분))

async function makeCookie(env, u, r) {
  const payload = b64url(enc.encode(JSON.stringify({ u, r, exp: Date.now() + SESSION_SEC * 1000 })));
  const v = payload + "." + (await hmac(env, "sess:" + payload));
  return `${COOKIE}=${v}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_SEC}`;
}

const CLEAR_COOKIE = `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

/** 서명·만료가 맞는 쿠키면 {u, r, exp}, 아니면 null (사용자가 아직 있는지는 따로 확인) */
async function readCookie(req, env) {
  let v = null;
  for (const part of (req.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) { v = part.slice(i + 1).trim(); break; }
  }
  if (!v || v.length > 1024) return null;
  const dot = v.indexOf(".");
  if (dot <= 0) return null;
  const payload = v.slice(0, dot);
  if (!safeEqual(await hmac(env, "sess:" + payload), v.slice(dot + 1))) return null;
  let s;
  try { s = JSON.parse(new TextDecoder().decode(b64urlDecode(payload))); } catch { return null; }
  if (!s || typeof s.u !== "string" || !USER_ID_RE.test(s.u) || typeof s.exp !== "number" || !(s.exp > Date.now())) return null;
  return s;
}

// ---------------- 사용자 저장소 (Firebase _users) ----------------

function usersUrl(env, path, q) {
  return env.FIREBASE_URL.replace(/\/+$/, "") + "/fems/" + encodeURIComponent(env.FEMS_SECRET) + "/_users" + path + ".json" + q;
}

/** path 는 "" 또는 "/아이디[/항목]" (아이디는 USER_ID_RE 로 확인한 값만) */
async function fb(env, method, path, body, q) {
  let r;
  try {
    r = await fetch(usersUrl(env, path, q ?? (method === "GET" ? "" : "?print=silent")), {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new HttpError(502, MSG.upstream);
  }
  const text = await r.text();
  if (!r.ok) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status})`);
  if (method !== "GET" || !text) return null;
  try { return JSON.parse(text); } catch { throw new HttpError(502, MSG.upstream); }
}

const isRole = (r) => r === "admin" || r === "user";
/** 비밀번호와 권한이 있는 기록만 사용자로 봄 */
const validRec = (r) => !!r && typeof r === "object" && typeof r.pw === "string" && isRole(r.role);

async function getUser(env, id) {
  if (typeof id !== "string" || !USER_ID_RE.test(id)) return null;
  const rec = await fb(env, "GET", "/" + id);
  return validRec(rec) ? rec : null;
}

async function usersEmpty(env) {
  const k = await fb(env, "GET", "", undefined, "?shallow=true"); // 오류면 HttpError(502) → 처음 로그인도 안 됨
  return k === null || (typeof k === "object" && Object.keys(k).length === 0);
}

function adminCount(all) {
  return Object.values(all || {}).filter((r) => validRec(r) && r.role === "admin").length;
}

// 데이터 요청마다 사용자 기록 전체를 읽지 않도록 권한만 잠깐 기억 (지운·바꾼 사용자는 최대 ROLE_TTL_MS 뒤 반영)
const roleCache = new Map();

async function liveRole(env, id, fresh) {
  const c = roleCache.get(id);
  if (!fresh && c && Date.now() - c.t < ROLE_TTL_MS) return c.role;
  const r = await fb(env, "GET", "/" + id + "/role");
  const role = isRole(r) ? r : null;
  if (roleCache.size > 1000) roleCache.clear();
  roleCache.set(id, { role, t: Date.now() });
  return role;
}

/** 쿠키가 맞고 사용자가 아직 있으면 {id, role} (권한은 쿠키가 아니라 저장된 값) */
async function sessionOf(req, env, fresh) {
  const s = await readCookie(req, env);
  if (!s) return null;
  const role = await liveRole(env, s.u, fresh);
  return role ? { id: s.u, role } : null;
}

async function requireUser(req, env) {
  const s = await readCookie(req, env);
  const rec = s ? await getUser(env, s.u) : null;
  if (!rec) throw new HttpError(401, MSG.login);
  roleCache.set(s.u, { role: rec.role, t: Date.now() });
  return { id: s.u, rec };
}

async function requireAdmin(req, env) {
  const s = await sessionOf(req, env, true);
  if (!s) throw new HttpError(401, MSG.login);
  if (s.role !== "admin") throw new HttpError(403, MSG.admin);
  return s;
}

async function userOut(env, id, rec) {
  return { id, name: typeof rec.name === "string" && rec.name ? rec.name : id, role: rec.role, defaultPw: await checkPw(env, rec.pw, id === DEFAULT_USER.id ? DEFAULT_USER.pw : DEFAULT_ADMIN.pw) };
}

const prefsOut = (p) => (p && typeof p === "object" && !Array.isArray(p) ? p : { v: 1 });

async function readJson(req, max) {
  const len = Number(req.headers.get("Content-Length"));
  if (len > max) throw new HttpError(413, MSG.big);
  const text = await req.text();
  if (text.length > max || enc.encode(text).length > max) throw new HttpError(413, MSG.big);
  try { return JSON.parse(text); } catch { throw new HttpError(400, MSG.body); }
}

const str = (v) => (typeof v === "string" ? v : "");

// ---------------- /api ----------------

async function api(req, env, url) {
  const path = url.pathname.slice(4);
  const m = req.method;
  if ((m === "POST" || m === "PUT") && !/^application\/json\s*(;|$)/i.test(req.headers.get("Content-Type") || "")) {
    throw new HttpError(415, MSG.ctype);
  }
  if (path === "/login" && m === "POST") return login(req, env);
  if (path === "/logout" && m === "POST") return noContent({ "Set-Cookie": CLEAR_COOKIE });
  if (path === "/me" && m === "GET") return me(req, env);
  if (path === "/prefs" && m === "PUT") return savePrefs(req, env);
  if (path === "/password" && m === "POST") return changePassword(req, env);
  if (path === "/users" && m === "GET") return listUsers(req, env);
  const um = path.match(/^\/users\/([^/]+)$/);
  if (um && m === "PUT") return saveUser(req, env, um[1]);
  if (um && m === "DELETE") return deleteUser(req, env, um[1]);
  throw new HttpError(404, MSG.notFound);
}

async function login(req, env) {
  const b = await readJson(req, 4096);
  const id = str(b?.id).trim().toLowerCase();
  const pw = str(b?.pw);
  const fail = async (status, msg) => {
    await sleep(FAIL_DELAY_MS);
    throw new HttpError(status, msg);
  };
  if (!USER_ID_RE.test(id) || !pw || pw.length > PW_MAX) return fail(401, MSG.bad);

  let rec = await getUser(env, id);
  const now = Date.now();
  if (!rec) {
    // 처음: _users 가 완전히 비어 있을 때만, admin / 1234 나 test / 1234 로 들어오면 두 기록(관리자·일반)을 함께 만듦
    const first = [DEFAULT_ADMIN, DEFAULT_USER].find((d) => d.id === id && d.pw === pw);
    if (first && (await usersEmpty(env))) {
      const recs = {
        [DEFAULT_ADMIN.id]: { name: DEFAULT_ADMIN.name, role: "admin", pw: await makePw(env, DEFAULT_ADMIN.pw), at: now },
        [DEFAULT_USER.id]: { name: DEFAULT_USER.name, role: "user", pw: await makePw(env, DEFAULT_USER.pw), at: now },
      };
      await fb(env, "PATCH", "", recs);
      rec = recs[id];
    } else {
      return fail(401, MSG.bad);
    }
  } else {
    const fails = Number(rec.fail) || 0;
    const failAt = Number(rec.failAt) || 0;
    if (fails >= LOCK_FAILS && now - failAt < LOCK_MS) return fail(429, MSG.locked);
    if (!(await checkPw(env, rec.pw, pw))) {
      const next = fails >= LOCK_FAILS ? 1 : fails + 1; // 잠금이 풀린 뒤에는 다시 1부터
      await fb(env, "PATCH", "/" + id, { fail: next, failAt: now });
      return fail(next >= LOCK_FAILS ? 429 : 401, next >= LOCK_FAILS ? MSG.locked : MSG.bad);
    }
    if (rec.fail != null || rec.failAt != null) await fb(env, "PATCH", "/" + id, { fail: null, failAt: null });
  }
  roleCache.set(id, { role: rec.role, t: now });
  return json(200, { user: await userOut(env, id, rec), prefs: prefsOut(rec.prefs) }, { "Set-Cookie": await makeCookie(env, id, rec.role) });
}

async function me(req, env) {
  let u;
  try {
    u = await requireUser(req, env);
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) throw new HttpError(401, MSG.login, { "Set-Cookie": CLEAR_COOKIE });
    throw e;
  }
  return json(200, { user: await userOut(env, u.id, u.rec), prefs: prefsOut(u.rec.prefs) }, { "Set-Cookie": await makeCookie(env, u.id, u.rec.role) });
}

async function savePrefs(req, env) {
  // 캐시 말고 저장소에서 바로 확인: 다른 곳에서 지운 사용자의 prefs 만 있는 기록을 만들지 않도록
  const s = await sessionOf(req, env, true);
  if (!s) throw new HttpError(401, MSG.login);
  const p = await readJson(req, PREFS_MAX_BYTES);
  if (!p || typeof p !== "object" || Array.isArray(p)) throw new HttpError(400, "화면 설정 형식이 맞지 않습니다");
  await fb(env, "PUT", "/" + s.id + "/prefs", p);
  return noContent();
}

async function changePassword(req, env) {
  const { id, rec } = await requireUser(req, env);
  const b = await readJson(req, 4096);
  const oldPw = str(b?.old);
  const newPw = str(b?.new);
  if (newPw.length < PW_MIN || newPw.length > PW_MAX) throw new HttpError(400, `새 비밀번호는 ${PW_MIN}자 이상이어야 합니다`);
  if (!(await checkPw(env, rec.pw, oldPw))) {
    await sleep(FAIL_DELAY_MS);
    // 400: 화면이 401(로그인 풀림)과 헷갈리지 않도록
    throw new HttpError(400, "지금 비밀번호가 맞지 않습니다");
  }
  await fb(env, "PATCH", "/" + id, { pw: await makePw(env, newPw), fail: null, failAt: null });
  return noContent();
}

async function listUsers(req, env) {
  await requireAdmin(req, env);
  const all = await fb(env, "GET", "");
  const rows = Object.entries(all && typeof all === "object" ? all : {})
    .filter(([id, r]) => USER_ID_RE.test(id) && validRec(r))
    .map(([id, r]) => ({ id, name: typeof r.name === "string" && r.name ? r.name : id, role: r.role, at: typeof r.at === "number" ? r.at : undefined }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return json(200, rows);
}

async function saveUser(req, env, id) {
  await requireAdmin(req, env);
  if (!USER_ID_RE.test(id)) throw new HttpError(400, "아이디는 영문 소문자·숫자로 2~20자입니다 (_ - 사용 가능, 첫 글자는 영문·숫자)");
  const b = await readJson(req, 4096);
  const name = str(b?.name).trim();
  const role = b?.role;
  const pw = str(b?.pw);
  const isNew = b?.isNew === true;
  if (!name || name.length > NAME_MAX) throw new HttpError(400, `이름을 입력하세요 (${NAME_MAX}자 이내)`);
  if (!isRole(role)) throw new HttpError(400, "권한 값이 맞지 않습니다");
  if (pw && (pw.length < PW_MIN || pw.length > PW_MAX)) throw new HttpError(400, `비밀번호는 ${PW_MIN}자 이상이어야 합니다`);
  const cur = await getUser(env, id);
  if (isNew) {
    if (cur) throw new HttpError(409, "이미 있는 아이디입니다");
    if (!pw) throw new HttpError(400, `비밀번호를 입력하세요 (${PW_MIN}자 이상)`);
    await fb(env, "PUT", "/" + id, { name, role, pw: await makePw(env, pw), at: Date.now() });
  } else {
    if (!cur) throw new HttpError(404, "없는 사용자입니다");
    if (cur.role === "admin" && role !== "admin" && adminCount(await fb(env, "GET", "")) <= 1) {
      throw new HttpError(400, "관리자가 한 명은 있어야 합니다 (마지막 관리자의 권한은 바꿀 수 없습니다)");
    }
    const patch = { name, role };
    if (pw) Object.assign(patch, { pw: await makePw(env, pw), fail: null, failAt: null });
    await fb(env, "PATCH", "/" + id, patch);
  }
  roleCache.delete(id);
  return noContent();
}

async function deleteUser(req, env, id) {
  const s = await requireAdmin(req, env);
  if (id === s.id) throw new HttpError(400, "자기 자신은 지울 수 없습니다");
  if (!USER_ID_RE.test(id)) throw new HttpError(404, "없는 사용자입니다");
  const cur = await fb(env, "GET", "/" + id + "/role");
  if (cur === null) throw new HttpError(404, "없는 사용자입니다");
  if (cur === "admin" && adminCount(await fb(env, "GET", "")) <= 1) throw new HttpError(400, "마지막 관리자는 지울 수 없습니다");
  await fb(env, "DELETE", "/" + id);
  roleCache.delete(id);
  return noContent();
}

// ---------------- Firebase 전달 (/fems/_/...) ----------------

const badSeg = (g) => !SEG_RE.test(g);

function canWrite(segs, role) {
  const [a, b] = segs;
  if (a === "_daily" || a === "_monthly") return true; // 일별·월별 요약 (대시보드가 계산해 저장)
  if (a === "_meta" && (b === "clock" || b === "clockobs")) return true; // 계량기 시계 보정
  if (a === "_meta" && b === "meters") return role === "admin"; // 설비 매핑
  return false;
}

async function proxy(req, env, url) {
  const s = await sessionOf(req, env);
  if (!s) throw new HttpError(401, MSG.login);

  // 경로: 이미 . / .. 가 정리된 주소에서 % 가 있으면 거절하고, 칸마다 허용 글자만
  const raw = url.pathname;
  if (raw.includes("%")) throw new HttpError(400, MSG.path);
  if (!raw.endsWith(".json")) throw new HttpError(404, MSG.notFound);
  const rest = raw.slice("/fems/_".length, -".json".length);
  if (rest !== "" && !rest.startsWith("/")) throw new HttpError(404, MSG.notFound);
  const segs = rest === "" ? [] : rest.slice(1).split("/");
  if (segs.some(badSeg)) throw new HttpError(400, MSG.path);
  if (segs[0] === "_users") throw new HttpError(403, MSG.users);

  // 쿼리: 정한 이름만 다시 만듦 (x-http-method-override·auth·format 등은 버림)
  const q = [];
  for (const k of QUERY_KEYS) {
    const v = url.searchParams.get(k);
    if (v === null) continue;
    if (!QUERY_RULES[k].test(v)) throw new HttpError(400, MSG.query);
    q.push(k + "=" + encodeURIComponent(v));
  }

  const method = req.method === "POST" ? (req.headers.get("X-HTTP-Method-Override") || "POST").trim().toUpperCase() : req.method;
  const where = "/" + segs.join("/");
  let body;
  if (method === "GET") {
    if (!segs.length && !(url.searchParams.get("shallow") === "true" && q.every((x) => x.startsWith("shallow=") || x.startsWith("print=")))) {
      throw new HttpError(403, MSG.root);
    }
  } else if (method === "PUT" || method === "PATCH" || method === "DELETE") {
    if (!canWrite(segs, s.role)) {
      if (segs[0] === "_meta" && segs[1] === "meters") throw new HttpError(403, MSG.meters);
      throw new HttpError(403, "이 사이트에서는 " + method + " " + where + " 를 할 수 없습니다 (원본 보호)");
    }
    if (method !== "DELETE") {
      body = await req.text();
      if (method === "PATCH") {
        // 여러 경로 한꺼번에 쓰기({"a/b": 값})도 아래 칸 이름을 같은 규칙으로 확인
        let o;
        try { o = JSON.parse(body); } catch { throw new HttpError(400, MSG.body); }
        if (!o || typeof o !== "object" || Array.isArray(o)) throw new HttpError(400, MSG.body);
        if (Object.keys(o).some((k) => k.split("/").some(badSeg))) throw new HttpError(400, MSG.path);
      }
    }
  } else {
    throw new HttpError(403, "이 사이트에서는 " + method + " " + where + " 를 할 수 없습니다 (원본 보호)");
  }

  const target = env.FIREBASE_URL.replace(/\/+$/, "") + "/fems/" + encodeURIComponent(env.FEMS_SECRET) + (segs.length ? where : "") + ".json" + (q.length ? "?" + q.join("&") : "");
  let r;
  try {
    r = await fetch(target, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body });
  } catch {
    throw new HttpError(502, MSG.upstream);
  }
  if (r.status === 401) {
    // Firebase 가 비밀 문자열을 거절함 → 브라우저가 "로그인 풀림"으로 오해하지 않도록 502
    await r.body?.cancel();
    throw new HttpError(502, "저장소(Firebase)가 요청을 거절했습니다 (Worker 비밀값 FEMS_SECRET 확인)");
  }
  if (!r.ok) {
    // Firebase 오류 본문은 넘기지 않음 (오류 문장에 비밀 문자열이 든 경로가 들어 있을 수 있음)
    await r.body?.cancel();
    throw new HttpError(r.status >= 500 ? 502 : r.status, `저장소(Firebase)가 요청을 처리하지 못했습니다 (HTTP ${r.status})`);
  }
  return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: JSON_HDR });
}
