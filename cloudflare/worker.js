// Cloudflare Worker: 대시보드(HTML 한 파일)를 보여 주고, 로그인·사용자 관리(/api/...)와 Firebase 요청 전달(/fems/_/...)을 맡음
//
// - 비밀 문자열은 Worker 비밀값(FEMS_SECRET)으로만 저장 → 브라우저·HTML에는 드러나지 않음
// - HTML("/")은 로그인 없이 내려감 (HTML 안에는 비밀이 없음). 데이터(/fems/_/...)와 /api 는 로그인 쿠키(fems_s)가 있어야 함
// - 사용자: FIREBASE_URL/fems/{FEMS_SECRET}/_users/{아이디} = { name, role, pw, at, prefs, lock? } — Worker만 읽고 씀
//   비밀번호 기록 형식은 dashboard/src/lib/prefs.ts · hmac.ts 와 같음. 처음(_users 가 비어 있을 때)은 admin / 1234(관리자)·test / 1234(일반)
//   — 두 기록은 _users 가 없을 때만 되는 ETag 조건부 쓰기로 만듦 (동시에 두 번 와도 한 번만 → 먼저 받은 쿠키가 끊기지 않음)
//   lock = { n, at }: 비밀번호 확인 횟수. 확인하기 "전에" ETag 조건부 쓰기로 하나 올리므로, 동시에 여러 번 보내도 5분에 5번까지만 확인
//   실패한 로그인(없는 아이디·틀림·잠김)은 같은 401·같은 문장·같은 시간(900ms, 저장소가 느리면 더) 뒤에 응답
//   로그인·세션 확인 때는 pw·role·name 같은 작은 항목만 읽음 (prefs 는 로그인 성공 뒤와 /api/me 에서만)
//   비밀번호가 맞아도 다시 읽어 그사이 바뀌었으면(변경·초기화) 실패. 마지막 관리자 보호는 비밀번호 기록이 있는 관리자만 셈
// - 쿠키에 세션 버전 v(비밀번호 기록의 salt)와 로그인 시각 iat 를 넣음
//   → 비밀번호를 바꾸거나 관리자가 초기화하면 그 사용자의 다른 쿠키는 모두 무효. 로그인 30일 뒤에는 연장하지 않음
// - 브라우저는 /fems/_/<경로>.json 으로 요청 → Worker가 경로·쿼리를 검사해 FIREBASE_URL/fems/{FEMS_SECRET}/<경로>.json 로 전달
//   읽기: 대시보드가 실제로 읽는 경로·조건만(readOk). _users 는 막음. 맨 위(전체)는 shallow=true(키 목록)일 때만,
//         원본(log)은 하루 또는 한 달 범위만, 계량기 전체·원본 전체·_daily 전체 같은 큰 읽기는 막음 (월 10GB 다운로드 한도)
//   쓰기: 대시보드(dashboard/src/lib/store.ts)가 실제로 쓰는 경로·깊이·방법·모양만 허용(writeRule), 계량기 칸은 원본 기록이 있는 계량기만.
//         본문은 요약 16KB·_meta 2KB 까지. 일별·월 요약은 summarize() 가 만들 수 있는 값만 (isDaySummary·isMonthly),
//         일별 요약 날짜는 그 계량기 원본 첫날 하루 전부터. 나머지(1분 원본 log 등)는 막음 → 원본 기록은 지우거나 바꿀 수 없음.
//         관리자만: 설비 매핑(_meta/meters), 기기 시간대 지정·보정 해제(_meta/clock/<계량기> 전체), 계량기 요약 전체 지우기(_daily/<계량기>).
//         자동 보정·"한국시간으로 보정"(_meta/clock/<계량기>/<초>)은 Worker 가 읽은 latest 의 실제 시계 차이와 맞을 때만 받고,
//         받으면 Worker 가 그 계량기 요약을 지움(앱이 다시 계산). 관리자가 아닌 사람의 요약 전체 지우기는 보내지 않고 204.
//         월 사용량은 저장된 일별 요약과 맞을 때만 받고, 일별 요약을 쓰거나 지우면 그 달 월 사용량을 지움.
//         남은 위험: 로그인한 사람(공개된 test 계정 포함)은 지난날 요약을 형식·합이 맞는 다른 값(1분 6kWh 한도 안)으로 바꿀 수 있고,
//         확정된 요약은 저절로 다시 계산되지 않음 → 데이터 관리 "일별 요약 다시 계산"(그 날짜)으로 복구.
//         원본 기록이 없는 날(원본을 정리한 날)의 요약은 다시 계산으로도 안 바뀜 → 관리자가 시간대 지정·보정 해제(그 계량기 요약 전체를 지움)
//         또는 Firebase 콘솔에서 고침. 같은 크기 제한 안의 읽기(예: 하루 원본)를 아주 많이 되풀이하는 것은 막지 않음(요청 수 제한 없음).
//         완전히 막으려면 store.ts 가 요약 저장을 관리자 화면에서만 하도록 바꿔야 함 (이 파일만으로는 못 함)
// - 다른 사이트에서 보낸 쓰기 요청(CSRF): Origin 검사 + /api 는 JSON Content-Type 요구 + 쿠키 SameSite=Lax
// - 무료 요금제(요청당 CPU 10ms, 하위 요청 50개)에 맞춰 계산은 WebCrypto HMAC 몇 번뿐, Firebase 요청 수도 제한(FANOUT_LIST·FANOUT_COUNT)
//
// __HTML__ 자리는 deploy.mjs 가 dashboard/dist-html 결과로 채움
const HTML = __HTML__;

// dashboard/src/lib/prefs.ts 와 같은 값 (여기서는 TS 파일을 불러올 수 없어 따로 적음)
const USER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,19}$/;
const PW_MIN = 6;
const DEFAULT_ADMIN = { id: "admin", pw: "1234", name: "관리자" };
const DEFAULT_USER = { id: "test", pw: "1234", name: "일반 사용자" };
const PREFS_MAX_BYTES = 60_000;

const COOKIE = "fems_s";
const SESSION_SEC = 14 * 86400; // 14일 (GET /api/me 때마다 연장)
const SESSION_MAX_MS = 30 * 86400_000; // 로그인한 때부터 30일이 지나면 연장하지 않음 → 다시 로그인
const LOCK_FAILS = 5; // 5분 안에 5번 틀리면
const LOCK_MS = 5 * 60_000; // 5분 동안 로그인 거부
const LOCK_TRIES = 6; // 잠금 기록 조건부 쓰기가 부딪히면 다시 읽어 시도하는 횟수 (6번 모두 부딪혔다면 그사이 5번이 이미 찼다는 뜻)
const FAIL_PAD_MS = 900; // 실패한 로그인은 시작부터 이 시간이 지난 뒤 응답 (없는 아이디·틀림·잠김을 시간으로 구별하지 못하게)
const FAIL_PAD_MAX_MS = 4000; // 저장소가 느릴 때 늘리는 응답 시간의 끝
const FAIL_MARGIN_MS = 100; // 응답 시간 안에 잠금 기록 쓰기를 끝내려고 남기는 여유
const FAIL_DELAY_MS = 400; // 비밀번호 변경에서 지금 비밀번호가 틀렸을 때 기다리는 시간 (CPU를 쓰지 않음)
const ROLE_TTL_MS = 30_000; // 데이터 요청 때 사용자(권한·세션 버전) 확인 결과를 잠깐 기억
const PW_MAX = 200;
const NAME_MAX = 40;
const BODY_MAX = 16_384; // 일별·월 요약 쓰기 본문 한도 (가장 큰 일별 요약이 약 1.5KB)
const META_MAX = 2048; // 시계 보정·관찰(_meta/clock·clockobs) 본문 한도 (보정 이력 50항목이 약 1.5KB)
const METERS_MAX = 4096; // 설비 매핑(_meta/meters/<계량기>, 관리자만) 본문 한도
// 사용자별 작은 GET 을 한 번에 이 개수까지. 넘으면 _users 를 한 번에 읽음 (무료 요금제는 요청당 하위 요청 50개)
const FANOUT_LIST = 42; // 사용자 목록: 3항목 × 14명까지 (+ 세션 확인 2 + 키 목록 1)
// 관리자 수 세기: 키 목록 1 + 사용자별 role + 관리자별 pw 가 이 개수까지 (넘으면 _users 한 번) → 한 번 세기에 하위 요청 20개 이하.
// 관리자 내리기 + 비밀번호 초기화(가장 많음) = 세션 2 + 지금 값 3 + 세기 20 + 쓰기 1 + pw 다시 읽기 1 + 비밀번호 쓰기 1 + 세기 20 + 되돌리기 1 = 49
const FANOUT_COUNT = 18;

// Firebase 경로 한 칸에 쓸 수 있는 글자, 전달할 쿼리
const SEG_RE = /^[A-Za-z0-9_:-]+$/; // Firebase 키에는 . 을 쓸 수 없으므로 . 은 받지 않음
// 쓰기 경로의 칸: 계량기 id(_ 로 시작하지 않음)·날짜·달·시각(초)
const METER_RE = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,99}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const TS_RE = /^\d{1,12}$/;
// 읽기 범위: 원본(log)은 한 달 안(백업 backupMonth), 일별 요약은 시작·끝 날짜를 줄 때만
//  (요약 범위를 좁게 막으면 store.ts summaries() 가 읽기 실패를 무시하고 그 기간을 원본에서 다시 계산해 훨씬 많이 내려받으므로
//   기간 길이는 막지 않음. 대신 쓰기 때 날짜를 그 계량기 원본 기록 기간으로 묶어 요약 전체 크기가 기록 일수 × 1.5KB 를 넘지 않게 함)
const METER_TTL_MS = 10 * 60_000; // 계량기 원본 기록 첫 날짜를 기억하는 시간 (없는 계량기는 30초)
// 계량기 시계 보정 (dashboard/src/lib/clock.ts 와 같은 계산. 그쪽을 바꾸면 여기도)
const DEVICE_TZ = new Set(["Asia/Seoul", "Europe/London", "Europe/Berlin", "Europe/Athens", "UTC"]);
const OFF_MAX = 24 * 3600; // 보정초 한도: 정시 단위 ±24시간 (실제 시간대 차이는 한국 기준 -5 ~ +21시간)
// 기기 시계가 아예 틀린 계량기(초기화로 1970년 등)의 자동 보정 한도 약 126년. Worker 가 읽은 latest 의 실제 차이와 같을 때만 받음
//  (받지 않으면 store.ts addClock 오류가 refreshLatest 전체를 실패시켜 모든 사용자의 화면 새로 고침이 계속 멈춤)
const OFF_FAR = 4e9;
const CLOCK_TOL = 10 * 60; // clock.ts TOL
const CLOCK_MAX = 50; // 계량기 하나의 보정 이력 항목 수 한도
const CLOCK_KEY_TOL = 600; // 자동 보정 경계(기기 시각) 허용 차이: 앱이 읽은 latest 와 Worker 가 읽은 latest 가 5분 묶음 하나쯤 다를 수 있음
const SAME = "same"; // 검사 결과: 이미 같은 값 → 쓰지 않고 204
// 일별·월 요약 검사 (dashboard/src/lib/energy.ts summarize() · store.ts monthKwh() 가 만드는 모양. 그쪽을 바꾸면 여기도)
const SLOTS = 96; // 하루 15분 구간
const MINUTES = 1440;
const KWH_PER_MIN_MAX = 6; // energy.ts MAX_WH_PER_MIN (6000Wh): 이보다 큰 1분 사용량은 앱이 버림 → 15분 90kWh, 하루 8640kWh 가 끝
const DAY_KWH_MAX = MINUTES * KWH_PER_MIN_MAX;
const SUM_KEYS = new Set(["v", "n", "kwh", "kvarh", "d", "m", "pk", "pki", "bl", "ph", "vmin", "vavg", "vmax", "iavg", "imax", "ub", "pf", "mode", "fin", "at"]);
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
  // 없는 아이디·틀린 비밀번호·잠김 모두 같은 문장 (아이디가 있는지 알 수 없게)
  bad: "아이디 또는 비밀번호가 맞지 않습니다. 5번 틀리면 5분 동안 잠깁니다",
  locked: "비밀번호를 5번 틀려 5분 동안 잠겼습니다. 5분 뒤 다시 로그인하세요",
  oldPw: "지금 비밀번호가 맞지 않습니다",
  race: "다른 관리자가 동시에 바꿨습니다. 다시 시도하세요",
  admin: "관리자만 할 수 있습니다",
  origin: "다른 사이트에서 보낸 요청은 받을 수 없습니다",
  ctype: "요청 형식(JSON)이 맞지 않습니다",
  body: "요청 내용이 맞지 않습니다",
  big: "보낸 내용이 너무 큽니다",
  path: "주소에 쓸 수 없는 글자가 있습니다",
  query: "주소의 조건(쿼리)이 맞지 않습니다",
  users: "사용자 정보는 이 경로로 읽거나 쓸 수 없습니다",
  root: "전체 목록은 키만(shallow=true) 볼 수 있습니다",
  read: "이 사이트에서는 이 경로·조건으로 읽을 수 없습니다 (대시보드가 읽는 모양만)",
  meters: "설비 매핑은 관리자만 바꿀 수 있습니다",
  clock: "기기 시간대 지정·보정 해제는 관리자만 할 수 있습니다",
  noMeter: "없는 계량기입니다",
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

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ---------------- 암호 (WebCrypto) ----------------
// 비밀번호 기록은 FEMS_SECRET 을 키로 한 HMAC 한 번뿐. FEMS_SECRET 은 PC에서 여는 HTML 빌드에도 들어 있으므로,
// 그 파일과 _users 기록을 함께 가진 사람은 비밀번호를 빠르게 맞춰 볼 수 있음 (그래서 PW_MIN 6자 + 5분 5번 잠금).
// PBKDF2 같은 느린 해시는 Workers 무료 요금제의 요청당 CPU 10ms 를 넘기므로 쓰지 않음.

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

/** 세션 버전 = 비밀번호 기록의 salt (비밀번호를 새로 정할 때마다 바뀜). 형식이 틀리면 "" (어떤 쿠키와도 맞지 않음) */
function verOf(rec) {
  const parts = typeof rec === "string" ? rec.split("$") : [];
  return parts.length === 3 && parts[0] === "h1" ? parts[1] : "";
}

// ---------------- 로그인 쿠키 ----------------
// fems_s = base64url(JSON {u, r, v, iat, exp}) + "." + base64url(HMAC(FEMS_SECRET, "sess:" + 앞부분))
//   v: 세션 버전(verOf), iat: 비밀번호로 로그인한 시각, exp: 만료 (iat + 30일을 넘지 않음)

async function makeCookie(env, u, r, v, iat) {
  const now = Date.now();
  const exp = Math.min(now + SESSION_SEC * 1000, iat + SESSION_MAX_MS);
  const payload = b64url(enc.encode(JSON.stringify({ u, r, v, iat, exp })));
  const val = payload + "." + (await hmac(env, "sess:" + payload));
  return `${COOKIE}=${val}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.max(0, Math.floor((exp - now) / 1000))}`;
}

const CLEAR_COOKIE = `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

/** 서명·만료가 맞는 쿠키면 {u, r, v, iat, exp}, 아니면 null (사용자가 아직 있는지·버전이 맞는지는 따로 확인) */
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
  const now = Date.now();
  if (!s || typeof s.u !== "string" || !USER_ID_RE.test(s.u) || typeof s.exp !== "number" || !(s.exp > now)) return null;
  // 버전·로그인 시각이 없는 옛 쿠키, 30일 넘은 쿠키는 받지 않음
  if (typeof s.v !== "string" || !s.v || s.v.length > 64 || typeof s.iat !== "number" || !(s.iat <= now + 60_000) || !(now - s.iat <= SESSION_MAX_MS)) return null;
  return s;
}

// ---------------- 사용자 저장소 (Firebase _users) ----------------

function usersUrl(env, path, q) {
  return env.FIREBASE_URL.replace(/\/+$/, "") + "/fems/" + encodeURIComponent(env.FEMS_SECRET) + "/_users" + path + ".json" + q;
}

/** path 는 "" 또는 "/아이디[/항목]" (아이디는 USER_ID_RE 로 확인한 값만). 응답(Response)을 그대로 돌려줌 */
async function fbReq(env, method, path, body, headers, q) {
  try {
    return await fetch(usersUrl(env, path, q ?? (method === "GET" ? "" : "?print=silent")), {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new HttpError(502, MSG.upstream);
  }
}

async function fb(env, method, path, body, q) {
  const r = await fbReq(env, method, path, body, undefined, q);
  const text = await r.text();
  if (!r.ok) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status})`);
  if (method !== "GET" || !text) return null;
  try { return JSON.parse(text); } catch { throw new HttpError(502, MSG.upstream); }
}

const isRole = (r) => r === "admin" || r === "user";
const get = (env, id, field) => fb(env, "GET", "/" + id + "/" + field);

async function usersEmpty(env) {
  const k = await fb(env, "GET", "", undefined, "?shallow=true"); // 오류면 HttpError(502) → 처음 로그인도 안 됨
  return k === null || (typeof k === "object" && Object.keys(k).length === 0);
}

/**
 * 모든 사용자의 작은 항목만 {아이디: {항목: 값}} (prefs 는 내려받지 않음).
 * 사용자 × 항목 수가 max 를 넘으면 하위 요청 한도 때문에 _users 를 한 번에 읽음 (관리자 기능에서만 씀)
 */
async function usersFields(env, fields, max) {
  const keys = await fb(env, "GET", "", undefined, "?shallow=true");
  const ids = Object.keys(keys && typeof keys === "object" ? keys : {}).filter((id) => USER_ID_RE.test(id));
  const out = {};
  if (ids.length * fields.length > max) {
    const all = await fb(env, "GET", "");
    for (const id of ids) {
      const r = all && typeof all === "object" ? all[id] : null;
      out[id] = Object.fromEntries(fields.map((f) => [f, r && typeof r === "object" && r[f] !== undefined ? r[f] : null]));
    }
    return out;
  }
  const vals = await Promise.all(ids.flatMap((id) => fields.map((f) => get(env, id, f))));
  ids.forEach((id, i) => { out[id] = Object.fromEntries(fields.map((f, j) => [f, vals[i * fields.length + j]])); });
  return out;
}

/**
 * 쓸 수 있는 관리자 수: role 이 admin 이고 비밀번호 기록이 있는 사용자.
 * (지우는 중에 이름·권한을 고쳐 남은 {name, role} 같은 비밀번호 없는 기록은 아무도 로그인 못 하므로 세지 않음)
 * 하위 요청: 키 목록 1 + 사용자별 role + 관리자별 pw ≤ FANOUT_COUNT + 1, 넘으면 _users 를 한 번에 읽음 → 20개 이하
 */
async function adminCount(env) {
  const keys = await fb(env, "GET", "", undefined, "?shallow=true");
  const ids = Object.keys(keys && typeof keys === "object" ? keys : {}).filter((id) => USER_ID_RE.test(id));
  if (ids.length <= FANOUT_COUNT) {
    const roles = await Promise.all(ids.map((id) => get(env, id, "role")));
    const admins = ids.filter((_, i) => roles[i] === "admin");
    if (ids.length + admins.length <= FANOUT_COUNT) {
      const pws = await Promise.all(admins.map((id) => get(env, id, "pw")));
      return pws.filter((p) => verOf(p) !== "").length;
    }
  }
  const all = await fb(env, "GET", "");
  return ids.filter((id) => all && typeof all === "object" && all[id] && all[id].role === "admin" && verOf(all[id].pw) !== "").length;
}

// 데이터 요청마다 사용자 기록을 읽지 않도록 권한·세션 버전만 잠깐 기억
// (다른 인스턴스에서 지우거나 권한을 바꾼 것은 최대 ROLE_TTL_MS 뒤 반영, 이 인스턴스에서 바꾼 것은 바로 반영)
const userCache = new Map();

function remember(id, role, v) {
  if (userCache.size > 1000) userCache.clear();
  userCache.set(id, { role, v, t: Date.now() });
}

/** 저장소의 권한·비밀번호 기록 (작은 항목 두 개만 읽음). 없는 사용자면 null */
async function readAuth(env, id) {
  const [role, pw] = await Promise.all([get(env, id, "role"), get(env, id, "pw")]);
  if (!isRole(role) || typeof pw !== "string") {
    userCache.delete(id);
    return null;
  }
  remember(id, role, verOf(pw));
  return { role, pw };
}

/** 쿠키가 맞고, 사용자가 아직 있고, 그 뒤 비밀번호가 바뀌지 않았으면 {id, role, v, iat, pw?} (권한은 쿠키가 아니라 저장된 값) */
async function sessionOf(req, env, fresh) {
  const s = await readCookie(req, env);
  if (!s) return null;
  const c = userCache.get(s.u);
  if (!fresh && c && Date.now() - c.t < ROLE_TTL_MS && c.v === s.v) return { id: s.u, role: c.role, v: s.v, iat: s.iat };
  // 기억한 값이 없거나 오래됐거나 버전이 다르면(다른 인스턴스에서 비밀번호를 바꿨을 수 있음) 저장소에서 다시 확인
  const u = await readAuth(env, s.u);
  if (!u || !safeEqual(verOf(u.pw), s.v)) return null;
  return { id: s.u, role: u.role, v: s.v, iat: s.iat, pw: u.pw };
}

async function requireUser(req, env) {
  const s = await sessionOf(req, env, true);
  if (!s) throw new HttpError(401, MSG.login);
  return s;
}

async function requireAdmin(req, env) {
  const s = await requireUser(req, env);
  if (s.role !== "admin") throw new HttpError(403, MSG.admin);
  return s;
}

async function userOut(env, id, name, role, pw) {
  return { id, name: typeof name === "string" && name ? name : id, role, defaultPw: await checkPw(env, pw, id === DEFAULT_USER.id ? DEFAULT_USER.pw : DEFAULT_ADMIN.pw) };
}

const prefsOut = (p) => (p && typeof p === "object" && !Array.isArray(p) ? p : { v: 1 });

// ---------------- 잠금 (5분 안에 5번) ----------------
// _users/{아이디}/lock = { n: 이번 5분 동안 확인한 횟수, at: 마지막 확인 시각 }
// 비밀번호를 확인하기 전에 n 을 ETag 조건부 쓰기(if-match)로 하나 올리고, 그 쓰기가 된 요청만 비밀번호를 확인함.
// 여러 요청이 동시에 오면 한 번에 하나만 쓰기가 되고(나머지는 412) → 다시 읽어 시도 → 5가 차면 모두 잠김.
// 성공하면 lock 을 지움. 없는 아이디에는 lock 을 만들지 않음 (처음 로그인·"실패한 로그인은 아무것도 만들지 않음" 유지)

function lockCount(lock, now) {
  if (!lock || typeof lock !== "object" || !Number.isFinite(lock.n) || !Number.isFinite(lock.at)) return 0;
  return now - lock.at < LOCK_MS ? lock.n : 0; // 마지막 시도 뒤 5분이 지나면 다시 0부터
}

async function readLock(env, id) {
  const r = await fbReq(env, "GET", "/" + id + "/lock", undefined, { "X-Firebase-ETag": "true" }, "");
  const text = await r.text();
  const etag = r.headers.get("ETag");
  if (!r.ok || !etag) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status}${etag ? "" : ", ETag 없음"})`);
  let lock = null;
  try { lock = text ? JSON.parse(text) : null; } catch { throw new HttpError(502, MSG.upstream); }
  return { lock, etag };
}

/**
 * 비밀번호를 한 번 확인해도 되면 이번 시도 번호(1~5), 잠겼거나 계속 부딪히면 null (→ 비밀번호는 확인하지 않음).
 * deadline(로그인): 첫 시도는 늘 하고, 다시 시도는 지금까지 한 번 시도에 걸린 가장 긴 시간 안에 끝날 때만 함
 * → 동시에 여러 번 보내 부딪혀도 있는 아이디의 실패가 정한 응답 시간을 넘지 않음 (못 하면 확인 없이 null)
 */
async function takeTry(env, id, now, deadline = Infinity) {
  let round = 0;
  for (let i = 0; i < LOCK_TRIES; i++) {
    const t = Date.now();
    if (i > 0 && t + round > deadline) return null;
    const { lock, etag } = await readLock(env, id);
    const n = lockCount(lock, now);
    if (n >= LOCK_FAILS) return null;
    const r = await fbReq(env, "PUT", "/" + id + "/lock", { n: n + 1, at: now }, { "if-match": etag }, "");
    await r.text();
    if (r.ok) return n + 1;
    if (r.status !== 412) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status})`);
    // 412 인데 지금 ETag 가 보낸 것과 같으면 조건부 쓰기가 제대로 안 되는 것 → 모든 로그인이 "틀림"으로 보이지 않게 오류로
    if (r.headers.get("ETag") === etag) throw new HttpError(502, `${MSG.upstream} (조건부 쓰기 실패)`);
    // 412: 그사이 다른 요청이 바꿈 → 다시 읽음
    round = Math.max(round, Date.now() - t);
  }
  return null;
}

/**
 * 처음 로그인: _users 가 없을 때만 두 기본 계정을 만듦. ETag 조건부 쓰기(if-match) → 동시에 여러 번 와도 하나만 만들어짐
 * (나중 쓰기가 앞 기록을 덮어 먼저 로그인한 쿠키가 끊기지 않게). 만들었으면 기록, 그사이 누가 먼저 만들었으면 null
 */
async function createDefaults(env, now) {
  const recs = {
    [DEFAULT_ADMIN.id]: { name: DEFAULT_ADMIN.name, role: "admin", pw: await makePw(env, DEFAULT_ADMIN.pw), at: now },
    [DEFAULT_USER.id]: { name: DEFAULT_USER.name, role: "user", pw: await makePw(env, DEFAULT_USER.pw), at: now },
  };
  let etag = "null_etag"; // 값이 없는 자리의 ETag
  for (let i = 0; i < 2; i++) {
    const r = await fbReq(env, "PUT", "", recs, { "if-match": etag }, "");
    const text = await r.text(); // 412 면 지금 값 (usersEmpty 를 먼저 봤으므로 방금 만든 두 기록 정도)
    if (r.ok) return recs;
    if (r.status !== 412) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status})`);
    const tag = r.headers.get("ETag");
    if (!tag || tag === etag) throw new HttpError(502, `${MSG.upstream} (조건부 쓰기 실패)`);
    // 아직 비어 있는데 412 → 빈 자리의 ETag 가 다른 저장소: 돌려준 ETag 로 한 번 더
    if (text.trim() !== "null") return null;
    etag = tag;
  }
  return null;
}

// ---------------- 요청 본문 ----------------

/** 본문을 max 바이트까지만 읽음 (Content-Length 가 없어도 넘는 순간 멈추고 413) */
async function readBody(req, max) {
  const len = Number(req.headers.get("Content-Length"));
  if (len > max) throw new HttpError(413, MSG.big);
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, MSG.big);
    }
    parts.push(value);
  }
  const buf = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { throw new HttpError(400, MSG.body); }
}

async function readJson(req, max) {
  const text = await readBody(req, max);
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
  // 쿠키는 서명만 있는 상태 없는 값이라 이 쿠키 하나만 지울 수 있음 (모든 세션을 끊으려면 비밀번호 변경)
  if (path === "/logout" && m === "POST") return noContent({ "Set-Cookie": CLEAR_COOKIE });
  if (path === "/me" && m === "GET") return me(req, env);
  if (path === "/prefs" && m === "PUT") return savePrefs(req, env);
  if (path === "/password" && m === "POST") return changePassword(req, env);
  if (path === "/users" && m === "GET") return listUsers(req, env);
  // 빈 아이디(/users/ — 주소 정리로 "." 가 사라진 것 포함)도 로그인·관리자 확인 뒤 400(저장)·404(지우기): LocalAuth 와 같은 순서
  const um = path.match(/^\/users(?:\/([^/]*))?$/);
  if (um && m === "PUT") return saveUser(req, env, um[1] ?? "");
  if (um && m === "DELETE") return deleteUser(req, env, um[1] ?? "");
  throw new HttpError(404, MSG.notFound);
}

async function login(req, env) {
  const t0 = Date.now();
  const b = await readJson(req, 4096);
  const id = str(b?.id).trim().toLowerCase();
  const pw = str(b?.pw);
  // 없는 아이디·틀린 비밀번호·잠김·동시 시도 모두 같은 상태·같은 문장, 시작부터 같은 시간(padTo) 뒤에 응답
  let padTo = t0 + FAIL_PAD_MS;
  const fail = async () => {
    await sleep(padTo - Date.now());
    throw new HttpError(401, MSG.bad);
  };
  if (!USER_ID_RE.test(id) || !pw || pw.length > PW_MAX) return fail();

  const now = Date.now();
  let u = await readAuth(env, id);
  // 저장소가 느리면(왕복 시간이 길면) 있는 아이디의 실패(잠금 읽기·쓰기 = 왕복 두 번 더)가 900ms 를 넘을 수 있음
  // → 방금 읽기에 걸린 시간으로 응답 시간을 늘림. 없는 아이디도 같은 읽기를 하므로 같은 식으로 늘어남
  const rt = Date.now() - now;
  padTo = Math.max(padTo, Math.min(t0 + FAIL_PAD_MAX_MS, Date.now() + 2 * rt + FAIL_MARGIN_MS));
  if (!u) {
    // 처음: _users 가 완전히 비어 있을 때만, admin / 1234 나 test / 1234 로 들어오면 두 기록(관리자·일반)을 함께 만듦
    const first = [DEFAULT_ADMIN, DEFAULT_USER].find((d) => d.id === id && d.pw === pw);
    if (!first || !(await usersEmpty(env))) return fail();
    const recs = await createDefaults(env, now);
    if (recs) {
      const r = recs[id];
      remember(id, r.role, verOf(r.pw));
      return loggedIn(env, id, r.name, r.role, r.pw, undefined, now);
    }
    // 동시에 들어온 다른 처음 로그인이 먼저 만듦 → 그 기록으로 보통 로그인 (잠금 횟수·비밀번호 확인)
    u = await readAuth(env, id);
    if (!u) return fail();
  }
  // 비밀번호를 확인하기 전에 시도 횟수부터 올림 → 동시에 여러 번 보내도 5분에 5번까지만 확인
  if ((await takeTry(env, id, now, padTo - FAIL_MARGIN_MS)) === null) return fail();
  if (!(await checkPw(env, u.pw, pw))) return fail();
  // 확인하는 동안(잠금 쓰기 왕복) 비밀번호가 바뀌었거나(변경·관리자 초기화) 사용자가 지워졌으면 옛 비밀번호로는 들어가지 못하게:
  // 다시 읽어 같은 기록일 때만 쿠키를 줌 (다르면 잠금 기록도 지우지 않음)
  const [name, prefs, pw2, role2] = await Promise.all([get(env, id, "name"), get(env, id, "prefs"), get(env, id, "pw"), get(env, id, "role")]);
  if (typeof pw2 !== "string" || !safeEqual(pw2, u.pw) || !isRole(role2)) {
    userCache.delete(id);
    return fail();
  }
  await fb(env, "DELETE", "/" + id + "/lock");
  remember(id, role2, verOf(pw2));
  return loggedIn(env, id, name, role2, pw2, prefs, now);
}

async function loggedIn(env, id, name, role, pw, prefs, iat) {
  return json(200, { user: await userOut(env, id, name, role, pw), prefs: prefsOut(prefs) }, { "Set-Cookie": await makeCookie(env, id, role, verOf(pw), iat) });
}

async function me(req, env) {
  const s = await sessionOf(req, env, true);
  if (!s) throw new HttpError(401, MSG.login, { "Set-Cookie": CLEAR_COOKIE });
  const [name, prefs] = await Promise.all([get(env, s.id, "name"), get(env, s.id, "prefs")]);
  // 연장해도 iat 는 그대로 → 로그인 30일 뒤에는 만료
  return json(200, { user: await userOut(env, s.id, name, s.role, s.pw), prefs: prefsOut(prefs) }, { "Set-Cookie": await makeCookie(env, s.id, s.role, s.v, s.iat) });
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
  const s = await requireUser(req, env);
  const b = await readJson(req, 4096);
  const oldPw = str(b?.old);
  const newPw = str(b?.new);
  if (newPw.length < PW_MIN || newPw.length > PW_MAX) throw new HttpError(400, `새 비밀번호는 ${PW_MIN}자 이상이어야 합니다`);
  // 지금 비밀번호 확인도 로그인과 같은 잠금 횟수를 씀. 잠기면 이 쿠키도 지움
  const n = await takeTry(env, s.id, Date.now());
  if (n === null) throw new HttpError(429, MSG.locked, { "Set-Cookie": CLEAR_COOKIE });
  if (!oldPw || oldPw.length > PW_MAX || !(await checkPw(env, s.pw, oldPw))) {
    await sleep(FAIL_DELAY_MS);
    if (n >= LOCK_FAILS) throw new HttpError(429, MSG.locked, { "Set-Cookie": CLEAR_COOKIE });
    // 400: 화면이 401(로그인 풀림)과 헷갈리지 않도록
    throw new HttpError(400, MSG.oldPw);
  }
  const rec = await makePw(env, newPw);
  await fb(env, "PATCH", "/" + s.id, { pw: rec, lock: null, fail: null, failAt: null });
  // 새 salt → 이 사용자의 다른 쿠키는 모두 무효. 바꾼 이 브라우저에는 새 쿠키를 줘서 로그인 유지
  remember(s.id, s.role, verOf(rec));
  return noContent({ "Set-Cookie": await makeCookie(env, s.id, s.role, verOf(rec), Date.now()) });
}

async function listUsers(req, env) {
  await requireAdmin(req, env);
  const all = await usersFields(env, ["name", "role", "at"], FANOUT_LIST);
  const rows = Object.entries(all)
    .filter(([, r]) => isRole(r.role))
    .map(([id, r]) => ({ id, name: typeof r.name === "string" && r.name ? r.name : id, role: r.role, at: typeof r.at === "number" ? r.at : undefined }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return json(200, rows);
}

async function saveUser(req, env, id) {
  const s = await requireAdmin(req, env);
  if (!USER_ID_RE.test(id)) throw new HttpError(400, "아이디는 영문 소문자·숫자로 2~20자입니다 (_ - 사용 가능, 첫 글자는 영문·숫자)");
  const b = await readJson(req, 4096);
  const name = str(b?.name).trim();
  const role = b?.role;
  const pw = str(b?.pw);
  const isNew = b?.isNew === true;
  if (!name || name.length > NAME_MAX) throw new HttpError(400, `이름을 입력하세요 (${NAME_MAX}자 이내)`);
  if (!isRole(role)) throw new HttpError(400, "권한 값이 맞지 않습니다");
  if (pw && (pw.length < PW_MIN || pw.length > PW_MAX)) throw new HttpError(400, `비밀번호는 ${PW_MIN}자 이상이어야 합니다`);
  const [curName, curRole, curPw] = await Promise.all([get(env, id, "name"), get(env, id, "role"), get(env, id, "pw")]);
  const exists = isRole(curRole) && typeof curPw === "string";
  const rec = pw ? await makePw(env, pw) : null;
  if (isNew) {
    if (exists) throw new HttpError(409, "이미 있는 아이디입니다");
    if (!rec) throw new HttpError(400, `비밀번호를 입력하세요 (${PW_MIN}자 이상)`);
    await fb(env, "PUT", "/" + id, { name, role, pw: rec, at: Date.now() });
  } else {
    if (!exists) throw new HttpError(404, "없는 사용자입니다");
    const demote = curRole === "admin" && role !== "admin";
    if (demote && (await adminCount(env)) <= 1) {
      throw new HttpError(400, "관리자가 한 명은 있어야 합니다 (마지막 관리자의 권한은 바꿀 수 없습니다)");
    }
    await fb(env, "PATCH", "/" + id, { name, role });
    // 그사이 다른 관리자가 이 사용자를 지웠으면 방금 쓰기가 비밀번호 없는 기록({name, role})을 새로 만든 것 → 지우고 404
    // (비밀번호는 이 확인 뒤에 따로 씀. 같이 쓰면 비밀번호가 있어 지워진 것을 알 수 없음)
    if (typeof (await get(env, id, "pw")) !== "string") {
      await fb(env, "DELETE", "/" + id);
      userCache.delete(id);
      throw new HttpError(404, "없는 사용자입니다");
    }
    // 비밀번호 초기화: 새 salt → 그 사용자의 쿠키는 모두 무효, 잠금도 풂
    if (rec) await fb(env, "PATCH", "/" + id, { pw: rec, lock: null, fail: null, failAt: null });
    // 다른 관리자가 동시에 이 관리자를 내렸다면 관리자가 0명일 수 있음 → 되돌리고 409
    if (demote && (await adminCount(env)) === 0) {
      await fb(env, "PATCH", "/" + id, { name: typeof curName === "string" ? curName : null, role: curRole, ...(rec ? { pw: curPw } : {}) });
      userCache.delete(id);
      throw new HttpError(409, MSG.race);
    }
  }
  if (rec) remember(id, role, verOf(rec));
  else userCache.delete(id);
  // 관리자가 자기 비밀번호를 초기화했으면 이 브라우저는 새 쿠키로 로그인 유지
  if (rec && id === s.id) return noContent({ "Set-Cookie": await makeCookie(env, id, role, verOf(rec), Date.now()) });
  return noContent();
}

async function deleteUser(req, env, id) {
  const s = await requireAdmin(req, env);
  if (id === s.id) throw new HttpError(400, "자기 자신은 지울 수 없습니다");
  if (!USER_ID_RE.test(id)) throw new HttpError(404, "없는 사용자입니다");
  const [role, pw] = await Promise.all([get(env, id, "role"), get(env, id, "pw")]);
  if (role === null) throw new HttpError(404, "없는 사용자입니다");
  let backup = null;
  // 마지막 관리자 보호는 쓸 수 있는 관리자(비밀번호 있음)만. 비밀번호 없는 관리자 기록은 그냥 지울 수 있음
  if (role === "admin" && verOf(pw) !== "") {
    if ((await adminCount(env)) <= 1) throw new HttpError(400, "마지막 관리자는 지울 수 없습니다");
    backup = await fb(env, "GET", "/" + id); // 동시에 바뀌어 관리자가 0명이 되면 되돌리려고 (관리자를 지울 때만 전체를 읽음)
  }
  await fb(env, "DELETE", "/" + id);
  userCache.delete(id);
  if (backup && (await adminCount(env)) === 0) {
    await fb(env, "PUT", "/" + id, backup);
    throw new HttpError(409, MSG.race);
  }
  return noContent();
}

// ---------------- Firebase 전달 (/fems/_/...) ----------------

const badSeg = (g) => !SEG_RE.test(g);
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** 키가 정확히 이것들인 객체 */
const keysAre = (v, ...ks) => plain(v) && Object.keys(v).length === ks.length && ks.every((k) => Object.hasOwn(v, k));
/** 보정초: 정시 단위, ±max (기본 ±24시간) */
const isOff = (v, max = OFF_MAX) => Number.isInteger(v) && v % 3600 === 0 && Math.abs(v) <= max;
/** 서버 수신 시각(ms, latest.up): 양수, 내일까지 */
const isTime = (v) => Number.isInteger(v) && v > 0 && v <= Date.now() + 86400_000;
/**
 * 보정 이력 전체 (setTimezone, 관리자): 50항목까지, 키 = 기기 시각(초, 모레까지), 값 = 보정초(±24시간) 또는 기기 시간대 이름.
 * ±24시간 밖의 보정초는 이미 저장된 같은 항목(실제 시계로 확인해 받은 자동 보정)을 그대로 둘 때만
 */
async function isClockObj(env, meter, v) {
  if (!plain(v)) return false;
  const e = Object.entries(v);
  const maxKey = Date.now() / 1000 + 2 * 86400;
  if (!(e.length > 0 && e.length <= CLOCK_MAX && e.every(([k, x]) => TS_RE.test(k) && Number(k) <= maxKey && (isOff(x, OFF_FAR) || (typeof x === "string" && DEVICE_TZ.has(x)))))) return false;
  const far = e.filter(([, x]) => typeof x === "number" && !isOff(x));
  if (!far.length) return true;
  const old = new Map(histOf(await dataGet(env, `/_meta/clock/${meter}`)).map(([k, x]) => [String(k), x]));
  return far.every(([k, x]) => old.get(k) === x);
}
/** 시계 차이 관찰 (store.ts applyClock): PUT {off, since, last}, PATCH {last} */
const isObs = (v) => keysAre(v, "off", "since", "last") && isOff(v.off) && isTime(v.since) && isTime(v.last) && v.since <= v.last;
const isObsPatch = (v) => keysAre(v, "last") && isTime(v.last);
/** 설비 매핑 (관리자만): 한 단계 객체, 값은 글자(500자까지)·숫자·참거짓만 (.sv 같은 서버 값·중첩 객체 막음) */
const isMeterInfo = (v) => {
  if (!plain(v)) return false;
  const e = Object.entries(v);
  return e.length > 0 && e.length <= 20 && e.every(([k, x]) => SEG_RE.test(k) && ((typeof x === "string" && x.length <= 500) || (typeof x === "number" && Number.isFinite(x)) || typeof x === "boolean"));
};

const num = (x, lo, hi) => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
const int = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const nums = (a, len, lo, hi) => Array.isArray(a) && a.length === len && a.every((x) => num(x, lo, hi));
/** 한국시간 "YYYY-MM-DD" */
const kstDay = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
/** 달력에 있는 날짜인지 (2000-02-31 같은 칸은 받지 않음) */
const realDate = (d) => DATE_RE.test(d) && !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;

/**
 * 일별 요약 (_daily/<계량기>/<날짜>) 본문 검사: summarize() 가 만들 수 있는 값만.
 * 15분 구간 사용량 d 는 기록된 분 수 × 1분 최대(6kWh) 이하, kwh = d 합, 최대수요·기저부하 = 꽉 찬 구간 d × 4 의 최대·최소 …
 * 확정(fin) 요약은 어제까지만, 날짜·계산 시각(at)은 앞날이 아니어야 함 → 앞날 요약을 미리 심어 다시 계산을 막지 못하게.
 * (형식·합이 맞는 그럴듯한 값으로 지난날 요약을 바꾸는 것은 막지 못함 — 파일 첫머리 "남은 위험")
 */
function isDaySummary(s, date) {
  if (!s || typeof s !== "object" || Array.isArray(s) || !Object.keys(s).every((k) => SUM_KEYS.has(k))) return false;
  const now = Date.now();
  if (!int(s.v, 1, 999) || !int(s.n, 1, MINUTES) || (s.mode !== "i" && s.mode !== "c") || typeof s.fin !== "boolean" || !num(s.at, 1, now + 86400_000)) return false;
  if (date > kstDay(now + 86400_000) || (s.fin && date >= kstDay(now))) return false;
  if (typeof s.m !== "string" || !/^[0-9a-f]{96}$/.test(s.m) || !nums(s.d, SLOTS, 0, 15 * KWH_PER_MIN_MAX + 0.001)) return false;
  let mins = 0, sumD = 0, hi = -1, lo = Infinity;
  for (let i = 0; i < SLOTS; i++) {
    const c = parseInt(s.m[i], 16);
    if (s.d[i] > c * KWH_PER_MIN_MAX + 0.001) return false;
    mins += c;
    sumD += s.d[i];
    if (c === 15) { hi = Math.max(hi, s.d[i] * 4); lo = Math.min(lo, s.d[i] * 4); }
  }
  // n = 기록 수, m = 사용량이 있는 분 수 → m 합 ≤ n. kwh 와 d 합은 반올림(구간마다 0.0005) 차이만
  if (mins > s.n || !num(s.kwh, 0, DAY_KWH_MAX) || Math.abs(s.kwh - sumD) > 0.05) return false;
  // 무효전력·상별 값·전압·전류는 앱이 걸러 내지 않는 기기 값이라 크기만 봄 (앞의 e(사용량)만 0~6kWh/분으로 걸러짐)
  if (!num(s.kvarh, -1e6, 1e6) || !nums(s.ph, 3, -1e6, 1e6)) return false;
  // 최대수요 pk(구간 pki)·기저부하 bl: 15분이 모두 기록된 구간이 있을 때만, 그 구간들의 최대·최소
  if (hi < 0) {
    if (s.pk !== undefined || s.pki !== undefined || s.bl !== undefined) return false;
  } else {
    if (!int(s.pki, 0, SLOTS - 1) || s.m[s.pki] !== "f" || !num(s.pk, 0, hi + 0.01) || Math.abs(s.pk - hi) > 0.01 || Math.abs(s.pk - s.d[s.pki] * 4) > 0.01) return false;
    if (!num(s.bl, 0, hi + 0.01) || Math.abs(s.bl - lo) > 0.01) return false;
  }
  for (const k of ["vmin", "vavg", "vmax", "iavg", "imax"]) if (s[k] !== undefined && !nums(s[k], 3, -1e6, 1e6)) return false;
  if (s.ub !== undefined && !num(s.ub, 0, 1e6)) return false;
  if (s.pf !== undefined && !num(s.pf, 0, 1)) return false;
  return true;
}

/**
 * 월 사용량 (_monthly/<계량기>/<달>) = { kwh, fin: true, n }: 지난달까지만, 저장된 그 달 일별 요약(모두 확정)의 개수·합계와 같아야 함.
 * (store.ts monthKwh 는 일별 요약을 먼저 저장한 뒤 이 값을 씀 → 맞지 않으면 400, 앱은 무시하고 다음에 다시 계산)
 * 쓴 뒤에도 일별 요약이 바뀌면 proxy() 가 월 사용량을 지움 → 위조한 일별로 월 값을 맞춘 뒤 일별만 되돌려도 월 값이 남지 않음
 */
async function isMonthly(env, meter, ym, s) {
  if (!s || typeof s !== "object" || Array.isArray(s) || Object.keys(s).sort().join() !== "fin,kwh,n") return false;
  if (s.fin !== true || !int(s.n, 1, 31) || !num(s.kwh, 0, s.n * DAY_KWH_MAX) || ym >= kstDay(Date.now()).slice(0, 7)) return false;
  const q = `?orderBy=${encodeURIComponent('"$key"')}&startAt=${encodeURIComponent(`"${ym}-01"`)}&endAt=${encodeURIComponent(`"${ym}-31"`)}`;
  const days = await dataGet(env, `/_daily/${meter}`, q);
  const list = Object.entries(days && typeof days === "object" ? days : {}).filter(([d]) => d.startsWith(ym + "-") && realDate(d)).map(([, x]) => x);
  if (list.length !== s.n || !list.every((x) => x && x.fin === true && num(x.kwh, 0, DAY_KWH_MAX))) return false;
  return Math.abs(list.reduce((a, x) => a + x.kwh, 0) - s.kwh) <= 0.01;
}

// ---------------- 계량기 확인·시계 보정 ----------------

/** 검사한 경로 읽기 (JSON). 오류면 502 */
async function dataGet(env, where, q = "") {
  let r;
  try {
    r = await fetch(dataUrl(env, where) + q);
  } catch {
    throw new HttpError(502, MSG.upstream);
  }
  const text = await r.text();
  if (!r.ok) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status})`);
  try { return text ? JSON.parse(text) : null; } catch { throw new HttpError(502, MSG.upstream); }
}

/** "YYYY-MM-DD" ± n일 ("2026-02-31" 처럼 달 끝을 넘는 값도 달력대로 넘김) */
const dayNo = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400_000;
const addDay = (d, n) => new Date((dayNo(d) + n) * 86400_000).toISOString().slice(0, 10);

/** 원본 첫 날짜 하루 전보다 이른 요약 날짜: 기기 시계가 하루 넘게 앞서 있어 저장된 보정이 그만큼 음수면 그 날짜까지 받음 */
async function earlyDayOk(env, meter, day, first) {
  const neg = Math.min(0, ...histOf(await dataGet(env, `/_meta/clock/${meter}`)).map(([, x]) => (typeof x === "number" ? x : 0)));
  return neg < -OFF_MAX && day >= addDay(first, Math.floor(neg / 86400) - 1);
}

// 계량기별 원본(log) 첫 날짜를 인스턴스마다 잠깐 기억 (요약을 몰아서 저장해도 계량기마다 한 번만 읽음)
const meterCache = new Map();

/**
 * 계량기 id 의 원본 기록 첫 날짜. 원본이 없으면(= 없는 계량기) null.
 * <계량기>/log?shallow=true 는 날짜 키만 (1년 약 7KB). 없는 아이디는 30초만 기억
 */
async function firstLogDate(env, id) {
  const key = env.FIREBASE_URL + "|" + id;
  const c = meterCache.get(key);
  if (c && Date.now() - c.t < (c.first ? METER_TTL_MS : 30_000)) return c.first;
  const k = await dataGet(env, "/" + id + "/log", "?shallow=true");
  const first = Object.keys(k && typeof k === "object" ? k : {}).filter((d) => DATE_RE.test(d)).sort()[0] ?? null;
  if (meterCache.size > 1000) meterCache.clear();
  meterCache.set(key, { first, t: Date.now() });
  return first;
}

const tzFmt = new Map();
/** 시간대 tz 의 ts(초) 시각 UTC 차이(초). 모르는 이름이면 0 (clock.ts tzOffsetSec, Intl 사용) */
function tzOffsetSec(tz, ts) {
  try {
    let f = tzFmt.get(tz);
    if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }); tzFmt.set(tz, f); }
    const name = f.formatToParts(new Date(ts * 1000)).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
    return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3] ?? 0) * 60) : 0;
  } catch { return 0; }
}
const valAt = (v, ts) => (typeof v === "number" ? v : 9 * 3600 - tzOffsetSec(v, ts));

/** 기기 시각 ts 에 적용되는 보정초 (clock.ts offsetAt) */
function offsetAt(hist, ts) {
  let v = 0;
  for (const [from, o] of hist) { if (ts >= from) v = o; else break; }
  return valAt(v, ts);
}

/** latest 의 시계 차이 (정시 단위, clock.ts detectOffset). "지금" 대신 수신 시각 up 기준 (correctClock 버튼과 같음 → 오래된 latest 도 판단) */
function detectOffset(l) {
  if (!plain(l) || !num(l.ts, 1, 1e11) || !num(l.up, 1, 1e14)) return null;
  const lag = l.up / 1000 - (l.ts + 60) - 60;
  const h = Math.round(lag / 3600) * 3600;
  if (Math.abs(lag - h) > CLOCK_TOL) return null;
  return h === 0 ? 0 : h;
}

/** 저장된 _meta/clock/<계량기> (객체, 또는 Firebase 가 바꾼 배열) → [기기 시각부터, 보정] 오름차순 */
function histOf(raw) {
  if (!raw || typeof raw !== "object") return [];
  return Object.entries(raw).filter(([k, x]) => TS_RE.test(k) && (typeof x === "number" || typeof x === "string")).map(([k, x]) => [Number(k), x]).sort((a, b) => a[0] - b[0]);
}

/**
 * 자동 보정·"한국시간으로 보정" (store.ts addClock): PUT _meta/clock/<계량기>/<기기 시각> = 보정초.
 * Worker 가 직접 읽은 <계량기>/latest 와 저장된 이력으로 앱(nextEntry)이 만들 값만 받음:
 *   값 = latest 의 시계 차이(detectOffset) ≠ 지금 보정, 키 = 이력이 없으면 0, 있으면 floor(latest.ts + (값 - 지금 보정)/2) ± 10분
 *   (값은 latest 와 같아야 하므로 고를 수 없음. 그래서 ±24시간 밖(시계가 아예 틀린 기기)도 OFF_FAR 까지 받음)
 * 이미 들어가 있으면(지금 보정이나 마지막 항목이 같은 값 — 두 화면이 동시에 보정) SAME: 쓰지 않고 204 (요약도 지우지 않음)
 * → 로그인한 사람은 계량기 시계가 실제로 바뀌었을 때만, 그것도 한 번만 보정(= 요약 지우기)을 일으킬 수 있음
 */
async function clockEntry(env, meter, key, v) {
  if (!isOff(v, OFF_FAR)) return false;
  const [latest, raw] = await Promise.all([dataGet(env, `/${meter}/latest`), dataGet(env, `/_meta/clock/${meter}`)]);
  if (!plain(latest) || !num(latest.ts, 1, 1e11)) return false;
  const hist = histOf(raw);
  const cur = offsetAt(hist, latest.ts);
  if (v === cur || (hist.length && valAt(hist[hist.length - 1][1], latest.ts) === v)) return SAME;
  if (hist.length >= CLOCK_MAX || detectOffset(latest) !== v) return false;
  return hist.length ? Math.abs(key - Math.floor(latest.ts + (v - cur) / 2)) <= CLOCK_KEY_TOL : key === 0;
}

/** 시계 보정이 바뀐 계량기의 일별·월 요약을 지움 (앱이 원본에서 다시 계산) — store.ts invalidate() 를 서버가 대신 함 */
async function invalidate(env, meter) {
  await Promise.all([dataWrite(env, "DELETE", "/_daily/" + meter), dataWrite(env, "DELETE", "/_monthly/" + meter)]);
}

// ---------------- 읽기·쓰기 규칙 ----------------

/**
 * 읽기: 대시보드가 실제로 읽는 경로·조건만 (store.ts · pages/DataPage.tsx). q = 검사한 쿼리 {이름: 값}
 *   (맨 위)?shallow=true                           계량기 목록 (loadMeters)
 *   <계량기>/latest                                현재 상태 (loadMeters·refreshLatest)
 *   <계량기>/log?shallow=true                      기록 날짜 목록 (datesOf)
 *   <계량기>/log?orderBy="$key"&startAt&endAt      원본 백업 (backupMonth) — 시작·끝이 같은 달
 *   <계량기>/log/<날짜>[?orderBy="$key"&startAt]    하루 원본 (rawDayLog)
 *   _daily/<계량기>?orderBy="$key"&startAt&endAt   일별 요약 (summaries) — 시작·끝 날짜가 있어야 함
 *   _daily/<계량기>?shallow=true, _daily/<계량기>/<날짜>   요약 날짜 목록·마지막 요약 (DataPage)
 *   _monthly/<계량기>/<달>                          월 사용량 (monthKwh)
 *   _meta/meters, _meta/clock, _meta/clockobs     설비 매핑·시계 보정 (loadMeters)
 * 계량기 전체·원본 전체(1년 약 100MB)·_daily 전체처럼 한 번에 큰 읽기는 막음 (Firebase 무료 다운로드 월 10GB)
 */
function readOk(segs, q) {
  const keys = [...q.keys()].filter((k) => k !== "print");
  const only = (...ks) => keys.length === ks.length && ks.every((k) => q.has(k));
  const dateOf = (k) => { const x = (q.get(k) || "").slice(1, -1); return DATE_RE.test(x) ? x : null; };
  const range = () => only("orderBy", "startAt", "endAt") && q.get("orderBy") === '"$key"' && !!dateOf("startAt") && !!dateOf("endAt") && dateOf("startAt") <= dateOf("endAt");
  const [a, b, c] = segs;
  const n = segs.length;
  if (n === 0) return only("shallow");
  if (a === "_meta") return n === 2 && (b === "meters" || b === "clock" || b === "clockobs") && only();
  if (a === "_daily") return METER_RE.test(b || "") && (n === 2 ? only("shallow") || range() : n === 3 && DATE_RE.test(c) && only());
  if (a === "_monthly") return n === 3 && METER_RE.test(b) && MONTH_RE.test(c) && only();
  if (!METER_RE.test(a)) return false;
  if (n === 2 && b === "latest") return only();
  if (b !== "log") return false;
  if (n === 2) return only("shallow") || (range() && dateOf("startAt").slice(0, 7) === dateOf("endAt").slice(0, 7));
  return n === 3 && DATE_RE.test(c) && (only() || (q.get("orderBy") === '"$key"' && keys.every((k) => k === "orderBy" || k === "startAt" || k === "endAt")));
}

/**
 * 쓰기: 대시보드(dashboard/src/lib/store.ts)가 실제로 쓰는 경로·깊이·방법만. 막으면 null, 허용이면 규칙
 *   { max: 본문 한도(0 = 본문 없음), check: 본문 검사(true·false·SAME), meter: 있어야 하는 계량기, day: 요약 날짜,
 *     clock: 받으면 서버가 그 계량기 요약을 지움, noop: 보내지 않고 204, deny: 403 문장 }
 *   _daily/<계량기>/<날짜>     PUT 일별 요약 (computeDay) — isDaySummary, 날짜는 그 계량기 원본 첫날 하루 전부터
 *   _monthly/<계량기>/<달>     PUT 월 사용량 (monthKwh) — isMonthly
 *   _daily/<계량기>, _monthly/<계량기>   DELETE (invalidate, 시계 보정 뒤) — 관리자만 전달, 다른 사람은 보내지 않고 204
 *       (그 계량기 요약 지우기는 시계 보정을 받을 때 서버가 직접 함 → 공개된 test 계정으로 요약을 지울 수 없음)
 *   _meta/clock/<계량기>       PUT 보정 이력 전체 (setTimezone), DELETE (resetClock) — 관리자만, 받으면 요약 지움
 *   _meta/clock/<계량기>/<초>  PUT (addClock: 자동 보정·"한국시간으로 보정") — clockEntry 로 실제 시계 차이와 맞을 때만, 받으면 요약 지움
 *   _meta/clockobs/<계량기>    PUT {off, since, last}·PATCH {last}·DELETE (applyClock)
 *   _meta/meters/<계량기>      PUT·DELETE 설비 매핑 (saveInfo) — 관리자만
 * 계량기 칸은 원본 기록이 있는 계량기만 (없는 아이디로 _meta 를 늘리지 못하게), _meta 본문은 2KB 까지
 */
function writeRule(env, segs, method, admin) {
  const [a, b, c, d] = segs;
  const n = segs.length;
  if ((a === "_daily" || a === "_monthly") && n === 2 && METER_RE.test(b)) return method !== "DELETE" ? null : admin ? { max: 0 } : { noop: true };
  if (a === "_daily" && n === 3 && METER_RE.test(b) && realDate(c)) return method === "PUT" ? { max: BODY_MAX, meter: b, day: c, check: (v) => isDaySummary(v, c) } : null;
  if (a === "_monthly" && n === 3 && METER_RE.test(b) && MONTH_RE.test(c) && realDate(c + "-01")) return method === "PUT" ? { max: BODY_MAX, meter: b, check: (v) => isMonthly(env, b, c, v) } : null;
  if (a !== "_meta" || !METER_RE.test(c || "")) return null;
  if (b === "clock" && n === 3 && (method === "PUT" || method === "DELETE")) {
    if (!admin) return { deny: MSG.clock };
    return method === "PUT" ? { max: META_MAX, meter: c, clock: c, check: (v) => isClockObj(env, c, v) } : { max: 0, clock: c };
  }
  if (b === "clock" && n === 4 && TS_RE.test(d)) return method === "PUT" ? { max: META_MAX, meter: c, clock: c, check: (v) => clockEntry(env, c, Number(d), v) } : null;
  if (b === "clockobs" && n === 3) {
    if (method === "PUT") return { max: META_MAX, meter: c, check: isObs };
    if (method === "PATCH") return { max: META_MAX, meter: c, check: isObsPatch };
    return method === "DELETE" ? { max: 0 } : null;
  }
  if (b === "meters" && n === 3 && (method === "PUT" || method === "DELETE")) {
    if (!admin) return { deny: MSG.meters };
    return method === "PUT" ? { max: METERS_MAX, check: isMeterInfo } : { max: 0 };
  }
  return null;
}

/** FIREBASE_URL/fems/{FEMS_SECRET}<where>.json (where 는 검사한 경로 칸만) */
function dataUrl(env, where) {
  return env.FIREBASE_URL.replace(/\/+$/, "") + "/fems/" + encodeURIComponent(env.FEMS_SECRET) + where + ".json";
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

  // 쿼리: 정한 이름만, 값도 검사해 다시 만듦 (x-http-method-override·auth·format 등은 버림)
  const q = [];
  const qv = new Map();
  for (const k of QUERY_KEYS) {
    const v = url.searchParams.get(k);
    if (v === null) continue;
    if (!QUERY_RULES[k].test(v)) throw new HttpError(400, MSG.query);
    q.push(k + "=" + encodeURIComponent(v));
    qv.set(k, v);
  }

  const method = req.method === "POST" ? (req.headers.get("X-HTTP-Method-Override") || "POST").trim().toUpperCase() : req.method;
  const where = "/" + segs.join("/");
  let body, v, rule = null;
  if (method === "GET") {
    if (!readOk(segs, qv)) throw new HttpError(403, segs.length ? MSG.read : MSG.root);
  } else {
    rule = method === "PUT" || method === "PATCH" || method === "DELETE" ? writeRule(env, segs, method, s.role === "admin") : null;
    if (!rule) throw new HttpError(403, "이 사이트에서는 " + method + " " + where + " 를 할 수 없습니다 (원본 보호)");
    if (rule.deny) throw new HttpError(403, rule.deny);
    // 관리자가 아닌 사람의 계량기 요약 전체 지우기(store.ts invalidate): 보내지 않고 성공으로 답함 (시계 보정을 받을 때 서버가 이미 지웠음)
    if (rule.noop) return noContent();
    if (rule.max) {
      body = await readBody(req, rule.max);
      try { v = JSON.parse(body); } catch { throw new HttpError(400, MSG.body); }
    }
    if (rule.meter) {
      const first = await firstLogDate(env, rule.meter);
      if (!first) throw new HttpError(404, MSG.noMeter);
      // 원본 기록이 시작되기 전 날짜의 요약은 받지 않음 (시계 보정 ±24시간 때문에 하루 앞까지). 0001-01-01 같은 날짜로 저장소를 채우지 못하게
      if (rule.day && rule.day < addDay(first, -1) && !(await earlyDayOk(env, rule.meter, rule.day, first))) throw new HttpError(400, "그 계량기 원본 기록이 시작되기 전 날짜의 요약은 저장할 수 없습니다");
    }
    if (rule.check) {
      // 빈 값({}·null)을 PUT 하면 Firebase 는 그 자리를 지우므로 받지 않음. PATCH 키는 정해진 이름만 (a/b 로 더 깊이 쓰지 못하게)
      const ok = await rule.check(v);
      if (ok === SAME) return noContent();
      if (!ok) throw new HttpError(400, MSG.body);
      // 검사한 값 그대로 보냄 (같은 키를 두 번 쓴 본문 등 Firebase 가 다르게 읽을 수 있는 원문은 보내지 않음)
      body = JSON.stringify(v);
    }
    // 시계 보정이 바뀜 → 그 계량기 요약을 쓰기 앞뒤로 지움 (그사이 옛 보정으로 계산한 요약이 남지 않게)
    if (rule.clock) await invalidate(env, rule.clock);
  }

  const target = dataUrl(env, segs.length ? where : "") + (q.length ? "?" + q.join("&") : "");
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
  if (rule?.clock) await invalidate(env, rule.clock).catch(() => {});
  // 월 사용량은 늘 저장된 일별 요약에서 나온 값이어야 함:
  //  일별 요약을 쓰거나 지우면 그 달(지우면 그 계량기 전체)의 월 사용량을 지움 (다음에 앱이 다시 계산해 저장),
  //  월 사용량을 쓴 뒤 일별 요약을 다시 읽어 그사이 바뀌었으면 지우고 409 (앱은 무시하고 다음에 다시 계산)
  if (segs[0] === "_daily" && (method === "PUT" || method === "DELETE")) {
    await dataWrite(env, "DELETE", "/_monthly/" + segs[1] + (segs.length === 3 ? "/" + segs[2].slice(0, 7) : ""));
  } else if (segs[0] === "_monthly" && segs.length === 3 && method === "PUT" && !(await isMonthly(env, segs[1], segs[2], v))) {
    await r.body?.cancel();
    await dataWrite(env, "DELETE", where);
    throw new HttpError(409, "일별 요약이 그사이 바뀌어 월 사용량을 저장하지 않았습니다");
  }
  return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: JSON_HDR });
}

/** 검사한 경로에 쓰기·지우기 (본문 없음, 응답 본문 안 받음) */
async function dataWrite(env, method, where) {
  let r;
  try {
    r = await fetch(dataUrl(env, where) + "?print=silent", { method });
  } catch {
    throw new HttpError(502, MSG.upstream);
  }
  await r.body?.cancel();
  if (!r.ok) throw new HttpError(502, `${MSG.upstream} (HTTP ${r.status})`);
}
