// 로그인·사용자별 설정·사용자 관리 (형식은 lib/prefs.ts)
//
// - ServerAuth: Cloudflare 사이트 (cfg.server). 같은 주소의 /api/... 로 요청, 로그인은 Worker가 HttpOnly 쿠키로 유지
//               → 브라우저는 비밀번호 기록·_users 를 볼 수 없음 (cloudflare/worker.js)
// - LocalAuth : PC에서 연 HTML·예시(demo). 브라우저가 Firebase(_users)를 직접 읽고 씀.
//               로그인 상태는 localStorage "fems.session" = {"id", "db": 저장소 구분값, "v": 세션 버전, "iat": 로그인 시각} (비밀번호는 남기지 않음)
//               비밀 문자열을 가진 사람은 누구나 _users 를 바꿀 수 있으므로 "사람별 화면 설정"용이지 보호 기능은 아님
// 두 쪽 규칙과 상태 코드는 같게 맞춤 (auth.test.ts 가 같은 시나리오를 두 구현에 돌림):
//   처음 admin/1234·test/1234 (동시에 두 번 와도 두 세션 모두 유지), 5분 안에 5번 틀리면 잠금(_users/{id}/lock = {n, at}, 비밀번호 확인 전에 올림 — 틀림·잠김은 같은 401),
//   비밀번호 변경도 같은 횟수(잠기면 429 + 로그아웃), 비밀번호를 바꾸면 그 사용자의 다른 세션 끊김(v = 비밀번호 기록의 salt),
//   로그인 30일 뒤 만료, 마지막 관리자 보호(동시에 바뀌어 0명이 되면 되돌리고 409. 비밀번호 기록이 있는 관리자만 셈),
//   로그인 중 비밀번호가 바뀌면 옛 비밀번호 로그인은 401, 지우는 중인 사용자를 고치면 404(비밀번호 없는 기록을 남기지 않음),
//   검사 순서: 세션(401) → 아이디 형식(400·404) → 본문 크기(413, Worker 와 같은 한도) → 형식·값(400)
import type { Db } from "./firebase";
import { b64url, makePwRecord, safeEqual, sha256, verifyPw } from "./hmac";
import { AuthError, cleanPrefs, DEFAULT_ADMIN, DEFAULT_USER, PREFS_MAX_BYTES, PW_MIN, USER_ID_RE } from "./prefs";
import type { AuthApi, Prefs, Role, Session, User, UserRow } from "./prefs";
import type { AppConfig } from "./types";

const SESSION_KEY = "fems.session";
const SESSION_MAX_MS = 30 * 86400_000; // 로그인한 때부터 30일
const LOCK_FAILS = 5;
const LOCK_MS = 5 * 60_000;
const FAIL_DELAY_MS = 400;
const PW_MAX = 200;
const NAME_MAX = 40;
const BODY_MAX = 4096; // Worker 의 /api 요청 본문 한도 (로그인·비밀번호 변경·사용자 저장). 넘으면 413

const MSG = {
  login: "로그인이 필요합니다",
  // 없는 아이디·틀린 비밀번호·잠김 모두 같은 문장 (cloudflare/worker.js 와 같음)
  bad: "아이디 또는 비밀번호가 맞지 않습니다. 5번 틀리면 5분 동안 잠깁니다",
  locked: "비밀번호를 5번 틀려 5분 동안 잠겼습니다. 5분 뒤 다시 로그인하세요",
  race: "다른 관리자가 동시에 바꿨습니다. 다시 시도하세요",
  admin: "관리자만 할 수 있습니다",
  big: "보낸 내용이 너무 큽니다",
  prefs: "화면 설정 형식이 맞지 않습니다",
  oldPw: "지금 비밀번호가 맞지 않습니다",
  newPw: `새 비밀번호는 ${PW_MIN}자 이상이어야 합니다`,
  pw: `비밀번호는 ${PW_MIN}자 이상이어야 합니다`,
  needPw: `비밀번호를 입력하세요 (${PW_MIN}자 이상)`,
  id: "아이디는 영문 소문자·숫자로 2~20자입니다 (_ - 사용 가능, 첫 글자는 영문·숫자)",
  name: `이름을 입력하세요 (${NAME_MAX}자 이내)`,
  role: "권한 값이 맞지 않습니다",
  exists: "이미 있는 아이디입니다",
  missing: "없는 사용자입니다",
  self: "자기 자신은 지울 수 없습니다",
  lastAdminRole: "관리자가 한 명은 있어야 합니다 (마지막 관리자의 권한은 바꿀 수 없습니다)",
  lastAdminDel: "마지막 관리자는 지울 수 없습니다",
  network: "서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요",
};

export function makeAuth(cfg: AppConfig, db: Db): AuthApi {
  return cfg.server ? new ServerAuth() : new LocalAuth(cfg.secret, db, { dbKey: dbTag(cfg.dbUrl, cfg.secret) });
}

/** 저장소 구분값: SHA-256(dbUrl + "|" + 비밀 문자열) 앞 12자. 다른 저장소(예시 DB 등)의 로그인 세션을 받지 않으려고 씀 */
export function dbTag(dbUrl: string, secret: string): string {
  return b64url(sha256(String(dbUrl).replace(/\/+$/, "") + "|" + secret)).slice(0, 12);
}

/** 세션 버전 = 비밀번호 기록의 salt (비밀번호를 새로 정할 때마다 바뀜). 형식이 틀리면 "" */
function verOf(rec: unknown): string {
  const parts = typeof rec === "string" ? rec.split("$") : [];
  return parts.length === 3 && parts[0] === "h1" ? parts[1] : "";
}

/**
 * 저장소에서 읽은 설정 → Prefs.
 * Firebase 는 빈 배열을 저장하지 않아 칸이 하나도 없는 화면(board.tiles = [])이 tiles 없이 돌아옴
 * → cleanPrefs 가 그 화면을 버리지 않도록 tiles: [] 를 되살린 뒤 정리
 */
export function readPrefs(x: unknown): Prefs {
  if (x && typeof x === "object" && Array.isArray((x as { boards?: unknown }).boards)) {
    const o = x as { boards: unknown[] };
    x = { ...o, boards: o.boards.map((b) => (b && typeof b === "object" && !("tiles" in b) ? { ...b, tiles: [] } : b)) };
  }
  return cleanPrefs(x);
}

// ---------------------------------------------------------------- 서버 (Cloudflare Worker)

function defaultMsg(status: number): string {
  if (status === 401) return MSG.login;
  if (status === 403) return "권한이 없습니다";
  if (status === 404) return "찾을 수 없습니다";
  if (status === 409) return "이미 있습니다";
  if (status === 413) return MSG.big;
  if (status === 429) return MSG.locked;
  if (status >= 500) return `서버 오류가 났습니다 (HTTP ${status})`;
  return `요청이 실패했습니다 (HTTP ${status})`;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class ServerAuth implements AuthApi {
  readonly kind = "server" as const;
  private readonly base: string;
  private readonly fetchFn: FetchFn;

  /** base: 사이트 주소 앞부분 (기본 "" = 같은 주소). fetchFn 은 시험용 */
  constructor(base = "", fetchFn?: FetchFn) {
    this.base = base.replace(/\/+$/, "");
    this.fetchFn = fetchFn ?? ((input, init) => fetch(input, init));
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(this.base + "/api" + path, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        // Worker는 POST·PUT 에 JSON Content-Type 을 요구함 (다른 사이트에서 보낸 요청 막기)
        headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new AuthError(0, MSG.network);
    }
    const text = await res.text().catch(() => "");
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* JSON 아님 */ }
    if (!res.ok) {
      const err = data && typeof data === "object" ? (data as { error?: unknown }).error : undefined;
      throw new AuthError(res.status, typeof err === "string" && err ? err : defaultMsg(res.status));
    }
    return data as T;
  }

  private session(d: { user?: Partial<User>; prefs?: unknown } | null): Session {
    const u = d?.user;
    if (!u || typeof u.id !== "string" || (u.role !== "admin" && u.role !== "user")) throw new AuthError(502, "서버 응답 형식이 맞지 않습니다");
    return { user: { id: u.id, name: typeof u.name === "string" && u.name ? u.name : u.id, role: u.role, defaultPw: u.defaultPw === true }, prefs: readPrefs(d?.prefs) };
  }

  async me(): Promise<Session | null> {
    try {
      return this.session(await this.req("GET", "/me"));
    } catch (e) {
      if (e instanceof AuthError && e.status === 401) return null;
      throw e;
    }
  }

  async login(id: string, pw: string): Promise<Session> {
    return this.session(await this.req("POST", "/login", { id, pw }));
  }

  async logout(): Promise<void> {
    await this.req("POST", "/logout", {});
  }

  async savePrefs(p: Prefs): Promise<void> {
    await this.req("PUT", "/prefs", p);
  }

  async changePassword(oldPw: string, newPw: string): Promise<void> {
    await this.req("POST", "/password", { old: oldPw, new: newPw });
  }

  async listUsers(): Promise<UserRow[]> {
    const rows = await this.req<unknown>("GET", "/users");
    return (Array.isArray(rows) ? rows : [])
      .filter((r): r is UserRow => !!r && typeof r.id === "string" && (r.role === "admin" || r.role === "user"))
      .map((r) => ({ id: r.id, name: typeof r.name === "string" && r.name ? r.name : r.id, role: r.role, ...(typeof r.at === "number" ? { at: r.at } : {}) }));
  }

  async saveUser(u: { id: string; name: string; role: Role; pw?: string }, isNew: boolean): Promise<void> {
    await this.req("PUT", "/users/" + idSeg(u.id), { name: u.name, role: u.role, ...(u.pw ? { pw: u.pw } : {}), isNew });
  }

  async deleteUser(id: string): Promise<void> {
    await this.req("DELETE", "/users/" + idSeg(id));
  }
}

/**
 * 주소의 아이디 칸. 형식이 틀린 아이디는 "_"(역시 틀린 아이디)로 보냄:
 * "", ".", ".." 는 주소 정리로 사라져(/api/users/.. → /api/) 서버가 로그인 확인 전에 404 를 주게 되므로.
 * 서버는 로그인(401)·관리자(403) 확인 뒤 400(저장)·404(지우기) → LocalAuth 와 같은 순서·같은 상태 코드
 */
function idSeg(id: string): string {
  return typeof id === "string" && USER_ID_RE.test(id) ? id : "_";
}

// ---------------------------------------------------------------- PC·예시 (Firebase 직접)

/** LocalAuth 가 쓰는 Db 기능 (시험에서는 메모리로 흉내) */
export type DbLike = Pick<Db, "get" | "put" | "patch" | "del" | "keys">;

/** localStorage 와 같은 모양 */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export interface LocalAuthOptions {
  storage?: KV;
  now?: () => number;
  /** 로그인 실패 응답까지 걸리는 시간 (기본 400ms, 시작부터 셈) */
  delayMs?: number;
  /** 어느 저장소의 로그인인지 (dbTag). 다른 값으로 저장된 세션은 받지 않음. 없으면 비밀 문자열만으로 만듦 */
  dbKey?: string;
}

interface Sess {
  id: string;
  v: string;
  iat: number;
}

const isRole = (r: unknown): r is Role => r === "admin" || r === "user";
const utf8Len = (s: string) => new TextEncoder().encode(s).length;
/** ServerAuth 가 보내는 것과 같은 JSON 본문이 Worker 한도를 넘는지 (두 구현의 413 을 맞춤) */
const tooBig = (body: unknown, max = BODY_MAX) => utf8Len(JSON.stringify(body) ?? "") > max;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

/** 잠금 기록 {n, at} → 지금 셀 횟수 (마지막 시도 뒤 5분이 지나면 0) */
function lockCount(lock: unknown, now: number): number {
  const l = lock as { n?: unknown; at?: unknown } | null;
  if (!l || typeof l !== "object" || typeof l.n !== "number" || typeof l.at !== "number" || !Number.isFinite(l.n) || !Number.isFinite(l.at)) return 0;
  return now - l.at < LOCK_MS ? l.n : 0;
}

function memoryKV(): KV {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

function defaultKV(): KV {
  try {
    const s = (globalThis as { localStorage?: KV }).localStorage;
    if (s) {
      s.getItem(SESSION_KEY);
      return s;
    }
  } catch { /* 막힌 브라우저 (파일로 연 HTML 등) */ }
  return memoryKV();
}

export class LocalAuth implements AuthApi {
  readonly kind = "local" as const;
  private readonly secret: string;
  private readonly db: DbLike;
  private readonly kv: KV;
  private readonly now: () => number;
  private readonly delayMs: number;
  private readonly dbKey: string;

  constructor(secret: string, db: DbLike, opts: LocalAuthOptions = {}) {
    this.secret = secret;
    this.db = db;
    this.kv = opts.storage ?? defaultKV();
    this.now = opts.now ?? (() => Date.now());
    this.delayMs = opts.delayMs ?? FAIL_DELAY_MS;
    this.dbKey = opts.dbKey ?? dbTag("", secret);
  }

  // ---- 내부 ----

  /** Firebase 오류를 화면용 AuthError 로 */
  private async call<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError(502, "저장소(Firebase)에 연결할 수 없습니다" + (e instanceof Error && e.message ? ` (${e.message})` : ""));
    }
  }

  /** 저장된 세션 (다른 저장소의 세션·옛 형식·30일 넘은 세션은 null) */
  private sid(): Sess | null {
    try {
      const raw = this.kv.getItem(SESSION_KEY);
      const s = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      if (!s || typeof s.id !== "string" || !USER_ID_RE.test(s.id)) return null;
      if (s.db !== this.dbKey || typeof s.v !== "string" || !s.v || typeof s.iat !== "number") return null;
      const age = this.now() - s.iat;
      if (!(age <= SESSION_MAX_MS) || age < -60_000) return null;
      return { id: s.id, v: s.v, iat: s.iat };
    } catch {
      return null;
    }
  }

  private setSid(s: Sess | null): void {
    try {
      if (s) this.kv.setItem(SESSION_KEY, JSON.stringify({ id: s.id, db: this.dbKey, v: s.v, iat: s.iat }));
      else this.kv.removeItem(SESSION_KEY);
    } catch { /* 저장 못 해도 이번 화면에서는 계속 */ }
  }

  /** 사용자 기록의 작은 항목만 (prefs 는 필요할 때만 따로) */
  private async fields(id: string, keys: string[]): Promise<Record<string, unknown>> {
    const vals = await this.call(() => Promise.all(keys.map((k) => this.db.get<unknown>(`_users/${id}/${k}`))));
    return Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
  }

  /** 모든 사용자의 작은 항목 (키 목록 + 사용자별 항목) */
  private async usersFields(keys: string[]): Promise<Record<string, Record<string, unknown>>> {
    const ids = (await this.call(() => this.db.keys("_users"))).filter((id) => USER_ID_RE.test(id));
    const rows = await Promise.all(ids.map((id) => this.fields(id, keys)));
    return Object.fromEntries(ids.map((id, i) => [id, rows[i]]));
  }

  /** 쓸 수 있는 관리자 수: role 이 admin 이고 비밀번호 기록이 있는 사용자 (비밀번호 없는 기록은 아무도 로그인 못 하므로 세지 않음) */
  private async adminCount(): Promise<number> {
    return Object.values(await this.usersFields(["role", "pw"])).filter((r) => r.role === "admin" && verOf(r.pw) !== "").length;
  }

  /** 지금 세션: 사용자가 아직 있고 그 뒤 비밀번호가 바뀌지 않았어야 함 (role·pw 만 읽음) */
  private async current(): Promise<{ id: string; role: Role; pw: string }> {
    const s = this.sid();
    const f = s ? await this.fields(s.id, ["role", "pw"]) : null;
    if (!s || !f || !isRole(f.role) || typeof f.pw !== "string" || !safeEqual(verOf(f.pw), s.v)) {
      if (s) this.setSid(null);
      throw new AuthError(401, MSG.login);
    }
    return { id: s.id, role: f.role, pw: f.pw };
  }

  private async admin(): Promise<{ id: string; role: Role; pw: string }> {
    const c = await this.current();
    if (c.role !== "admin") throw new AuthError(403, MSG.admin);
    return c;
  }

  /**
   * 비밀번호를 확인하기 전에 시도 횟수를 올림 (Worker 와 같은 규칙). 잠겼으면 null.
   * 이 화면은 보호 기능이 아니므로 조건부 쓰기 없이 읽고 씀 (동시에 여러 번 보내면 더 셀 수 있음)
   */
  private async takeTry(id: string, now: number): Promise<number | null> {
    const n = lockCount(await this.call(() => this.db.get<unknown>(`_users/${id}/lock`)), now);
    if (n >= LOCK_FAILS) return null;
    await this.call(() => this.db.put(`_users/${id}/lock`, { n: n + 1, at: now }));
    return n + 1;
  }

  private lockedOut(): never {
    this.setSid(null);
    throw new AuthError(429, MSG.locked);
  }

  private user(id: string, name: unknown, role: Role, pw: string): User {
    return { id, name: typeof name === "string" && name ? name : id, role, defaultPw: verifyPw(this.secret, pw, id === DEFAULT_USER.id ? DEFAULT_USER.pw : DEFAULT_ADMIN.pw) };
  }

  // ---- AuthApi ----

  async me(): Promise<Session | null> {
    let c: { id: string; role: Role; pw: string };
    try {
      c = await this.current();
    } catch (e) {
      if (e instanceof AuthError && e.status === 401) return null;
      throw e;
    }
    const f = await this.fields(c.id, ["name", "prefs"]);
    return { user: this.user(c.id, f.name, c.role, c.pw), prefs: readPrefs(f.prefs) };
  }

  async login(idIn: string, pw: string): Promise<Session> {
    const t0 = Date.now();
    // 없는 아이디·틀린 비밀번호·잠김 모두 같은 401·같은 문장, 시작부터 같은 시간 뒤
    const fail = async (): Promise<never> => {
      await sleep(t0 + this.delayMs - Date.now());
      throw new AuthError(401, MSG.bad);
    };
    if (tooBig({ id: idIn, pw })) throw new AuthError(413, MSG.big);
    const id = String(idIn ?? "").trim().toLowerCase();
    if (!USER_ID_RE.test(id) || typeof pw !== "string" || !pw || pw.length > PW_MAX) return fail();
    const now = this.now();
    const f = await this.fields(id, ["role", "pw"]);
    let role: Role, rec: string, name: unknown, prefs: unknown;
    if (!isRole(f.role) || typeof f.pw !== "string") {
      // 처음: _users 가 완전히 비어 있을 때만, admin / 1234 나 test / 1234 로 들어오면 두 기록(관리자·일반)을 함께 만듦 (읽기 실패면 만들지 않음)
      const first = [DEFAULT_ADMIN, DEFAULT_USER].find((d) => d.id === id && d.pw === pw);
      if (!first || (await this.call(() => this.db.keys("_users"))).length !== 0) return fail();
      const recs: Record<string, { name: string; role: Role; pw: string; at: number }> = {
        [DEFAULT_ADMIN.id]: { name: DEFAULT_ADMIN.name, role: "admin", pw: makePwRecord(this.secret, DEFAULT_ADMIN.pw), at: now },
        [DEFAULT_USER.id]: { name: DEFAULT_USER.name, role: "user", pw: makePwRecord(this.secret, DEFAULT_USER.pw), at: now },
      };
      await this.call(() => this.db.patch("_users", recs));
      // 다른 화면이 동시에 처음 로그인을 했으면 나중에 쓴 기록이 남음 → 다시 읽어 저장된 기록으로 세션을 만듦
      // (Worker 는 ETag 조건부 쓰기로 한 번만 만들지만, 이 화면은 보호 기능이 아니라 다시 읽기만 함 — 동시에 오면 드물게 한쪽 세션이 끊길 수 있음)
      const g = await this.fields(id, ["role", "pw", "name"]);
      if (!isRole(g.role) || typeof g.pw !== "string" || !verifyPw(this.secret, g.pw, pw)) return fail();
      role = g.role;
      rec = g.pw;
      name = g.name;
    } else {
      // 비밀번호를 확인하기 전에 시도 횟수부터 올림
      if ((await this.takeTry(id, now)) === null) return fail();
      if (!verifyPw(this.secret, f.pw, pw)) return fail();
      // 확인하는 동안 비밀번호가 바뀌었거나(변경·관리자 초기화) 사용자가 지워졌으면 옛 비밀번호로는 들어가지 못하게 (Worker 와 같음)
      const g = await this.fields(id, ["name", "prefs", "pw", "role"]);
      if (typeof g.pw !== "string" || g.pw !== f.pw || !isRole(g.role)) return fail();
      await this.call(() => this.db.del(`_users/${id}/lock`));
      ({ name, prefs } = g);
      role = g.role;
      rec = g.pw;
    }
    this.setSid({ id, v: verOf(rec), iat: now });
    return { user: this.user(id, name, role, rec), prefs: readPrefs(prefs) };
  }

  async logout(): Promise<void> {
    this.setSid(null);
  }

  async savePrefs(p: Prefs): Promise<void> {
    // Worker 와 같은 순서: 세션(401) → 크기(413) → 형식(400)
    // 지워진 사용자·비밀번호가 바뀐 세션이면 401 (prefs 만 있는 기록을 새로 만들지 않도록 먼저 확인)
    const c = await this.current();
    const body = JSON.stringify(p) ?? "";
    if (utf8Len(body) > PREFS_MAX_BYTES) throw new AuthError(413, MSG.big);
    if (!p || typeof p !== "object" || Array.isArray(p)) throw new AuthError(400, MSG.prefs);
    await this.call(() => this.db.put(`_users/${c.id}/prefs`, JSON.parse(body)));
  }

  async changePassword(oldPw: string, newPw: string): Promise<void> {
    const c = await this.current();
    if (tooBig({ old: oldPw, new: newPw })) throw new AuthError(413, MSG.big);
    if (typeof newPw !== "string" || newPw.length < PW_MIN || newPw.length > PW_MAX) throw new AuthError(400, MSG.newPw);
    // 지금 비밀번호 확인도 로그인과 같은 잠금 횟수. 잠기면 로그아웃
    const n = await this.takeTry(c.id, this.now());
    if (n === null) return this.lockedOut();
    if (typeof oldPw !== "string" || !oldPw || oldPw.length > PW_MAX || !verifyPw(this.secret, c.pw, oldPw)) {
      await sleep(this.delayMs);
      if (n >= LOCK_FAILS) return this.lockedOut();
      throw new AuthError(400, MSG.oldPw);
    }
    const rec = makePwRecord(this.secret, newPw);
    await this.call(() => this.db.patch(`_users/${c.id}`, { pw: rec, lock: null, fail: null, failAt: null }));
    // 새 salt → 다른 세션은 끊김. 이 화면은 새 버전으로 로그인 유지
    this.setSid({ id: c.id, v: verOf(rec), iat: this.now() });
  }

  async listUsers(): Promise<UserRow[]> {
    await this.admin();
    return Object.entries(await this.usersFields(["name", "role", "at"]))
      .filter(([, r]) => isRole(r.role))
      .map(([id, r]): UserRow => ({ id, name: typeof r.name === "string" && r.name ? r.name : id, role: r.role as Role, ...(typeof r.at === "number" ? { at: r.at } : {}) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async saveUser(u: { id: string; name: string; role: Role; pw?: string }, isNew: boolean): Promise<void> {
    const me = await this.admin();
    const id = u?.id;
    if (typeof id !== "string" || !USER_ID_RE.test(id)) throw new AuthError(400, MSG.id);
    if (tooBig({ name: u.name, role: u.role, ...(u.pw ? { pw: u.pw } : {}), isNew })) throw new AuthError(413, MSG.big);
    const name = typeof u.name === "string" ? u.name.trim() : "";
    if (!name || name.length > NAME_MAX) throw new AuthError(400, MSG.name);
    if (!isRole(u.role)) throw new AuthError(400, MSG.role);
    const pw = typeof u.pw === "string" ? u.pw : "";
    if (pw && (pw.length < PW_MIN || pw.length > PW_MAX)) throw new AuthError(400, MSG.pw);
    const cur = await this.fields(id, ["name", "role", "pw"]);
    const exists = isRole(cur.role) && typeof cur.pw === "string";
    if (isNew) {
      if (exists) throw new AuthError(409, MSG.exists);
      if (!pw) throw new AuthError(400, MSG.needPw);
      await this.call(() => this.db.put(`_users/${id}`, { name, role: u.role, pw: makePwRecord(this.secret, pw), at: this.now() }));
      return;
    }
    if (!exists) throw new AuthError(404, MSG.missing);
    const demote = cur.role === "admin" && u.role !== "admin";
    if (demote && (await this.adminCount()) <= 1) throw new AuthError(400, MSG.lastAdminRole);
    // 이름·권한(·비밀번호)만 바꿈 → prefs 등 나머지는 그대로. 비밀번호를 바꾸면 그 사용자의 세션은 끊기고 잠금도 풂
    const rec = pw ? makePwRecord(this.secret, pw) : null;
    await this.call(() => this.db.patch(`_users/${id}`, { name, role: u.role }));
    // 그사이 다른 관리자가 이 사용자를 지웠으면 방금 쓰기가 비밀번호 없는 기록({name, role})을 새로 만든 것 → 지우고 404 (Worker 와 같음)
    // 비밀번호는 이 확인 뒤에 따로 씀 (같이 쓰면 비밀번호가 있어 지워진 것을 알 수 없음)
    if (typeof (await this.call(() => this.db.get<unknown>(`_users/${id}/pw`))) !== "string") {
      await this.call(() => this.db.del(`_users/${id}`));
      throw new AuthError(404, MSG.missing);
    }
    if (rec) await this.call(() => this.db.patch(`_users/${id}`, { pw: rec, lock: null, fail: null, failAt: null }));
    // 다른 관리자가 동시에 이 관리자를 내렸다면 0명일 수 있음 → 되돌리고 409
    if (demote && (await this.adminCount()) === 0) {
      await this.call(() => this.db.patch(`_users/${id}`, { name: typeof cur.name === "string" ? cur.name : null, role: cur.role, ...(rec ? { pw: cur.pw } : {}) }));
      throw new AuthError(409, MSG.race);
    }
    // 자기 비밀번호를 초기화했으면 이 화면은 새 버전으로 로그인 유지
    if (rec && id === me.id) this.setSid({ id, v: verOf(rec), iat: this.now() });
  }

  async deleteUser(id: string): Promise<void> {
    const me = await this.admin();
    if (id === me.id) throw new AuthError(400, MSG.self);
    if (typeof id !== "string" || !USER_ID_RE.test(id)) throw new AuthError(404, MSG.missing);
    const { role, pw } = await this.fields(id, ["role", "pw"]);
    if (role === null) throw new AuthError(404, MSG.missing);
    let backup: unknown = null;
    // 마지막 관리자 보호는 쓸 수 있는 관리자(비밀번호 있음)만. 비밀번호 없는 관리자 기록(동시 변경으로 남은 것)은 그냥 지울 수 있음
    if (role === "admin" && verOf(pw) !== "") {
      if ((await this.adminCount()) <= 1) throw new AuthError(400, MSG.lastAdminDel);
      backup = await this.call(() => this.db.get<unknown>(`_users/${id}`)); // 동시에 바뀌어 0명이 되면 되돌리려고
    }
    await this.call(() => this.db.del(`_users/${id}`));
    if (backup && (await this.adminCount()) === 0) {
      await this.call(() => this.db.put(`_users/${id}`, backup));
      throw new AuthError(409, MSG.race);
    }
  }
}
