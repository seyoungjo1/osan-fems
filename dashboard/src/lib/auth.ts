// 로그인·사용자별 설정·사용자 관리 (형식은 lib/prefs.ts)
//
// - ServerAuth: Cloudflare 사이트 (cfg.server). 같은 주소의 /api/... 로 요청, 로그인은 Worker가 HttpOnly 쿠키로 유지
//               → 브라우저는 비밀번호 기록·_users 를 볼 수 없음 (cloudflare/worker.js)
// - LocalAuth : PC에서 연 HTML·예시(demo). 브라우저가 Firebase(_users)를 직접 읽고 씀.
//               로그인 상태는 localStorage "fems.session" = {"id": "..."} (비밀번호는 남기지 않음)
//               비밀 문자열을 가진 사람은 누구나 _users 를 바꿀 수 있으므로 "사람별 화면 설정"용이지 보호 기능은 아님
// 두 쪽 규칙(처음 admin/1234·test/1234, 5번 틀리면 5분 잠금, 마지막 관리자 보호 등)과 상태 코드는 같게 맞춤
import type { Db } from "./firebase";
import { makePwRecord, verifyPw } from "./hmac";
import { AuthError, cleanPrefs, DEFAULT_ADMIN, DEFAULT_USER, PREFS_MAX_BYTES, PW_MIN, USER_ID_RE } from "./prefs";
import type { AuthApi, Prefs, Role, Session, User, UserRow } from "./prefs";
import type { AppConfig } from "./types";

const SESSION_KEY = "fems.session";
const LOCK_FAILS = 5;
const LOCK_MS = 5 * 60_000;
const FAIL_DELAY_MS = 400;
const PW_MAX = 200;
const NAME_MAX = 40;

const MSG = {
  login: "로그인이 필요합니다",
  bad: "아이디 또는 비밀번호가 맞지 않습니다",
  locked: "비밀번호를 5번 틀려 5분 동안 로그인할 수 없습니다",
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
  return cfg.server ? new ServerAuth() : new LocalAuth(cfg.secret, db);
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
    await this.req("PUT", "/users/" + encodeURIComponent(u.id), { name: u.name, role: u.role, ...(u.pw ? { pw: u.pw } : {}), isNew });
  }

  async deleteUser(id: string): Promise<void> {
    await this.req("DELETE", "/users/" + encodeURIComponent(id));
  }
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
  /** 틀렸을 때 기다리는 시간 (기본 400ms) */
  delayMs?: number;
}

interface UserRec {
  name?: string;
  role: Role;
  pw: string;
  at?: number;
  prefs?: unknown;
  fail?: number | null;
  failAt?: number | null;
}

const isRole = (r: unknown): r is Role => r === "admin" || r === "user";
/** 비밀번호와 권한이 있는 기록만 사용자로 봄 */
const validRec = (r: unknown): r is UserRec => !!r && typeof r === "object" && typeof (r as UserRec).pw === "string" && isRole((r as UserRec).role);
const utf8Len = (s: string) => new TextEncoder().encode(s).length;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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

  constructor(secret: string, db: DbLike, opts: LocalAuthOptions = {}) {
    this.secret = secret;
    this.db = db;
    this.kv = opts.storage ?? defaultKV();
    this.now = opts.now ?? (() => Date.now());
    this.delayMs = opts.delayMs ?? FAIL_DELAY_MS;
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

  private sid(): string | null {
    try {
      const raw = this.kv.getItem(SESSION_KEY);
      const id = raw ? (JSON.parse(raw) as { id?: unknown }).id : null;
      return typeof id === "string" && USER_ID_RE.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  private setSid(id: string | null): void {
    try {
      if (id) this.kv.setItem(SESSION_KEY, JSON.stringify({ id }));
      else this.kv.removeItem(SESSION_KEY);
    } catch { /* 저장 못 해도 이번 화면에서는 계속 */ }
  }

  private async rec(id: string): Promise<UserRec | null> {
    if (!USER_ID_RE.test(id)) return null;
    const r = await this.call(() => this.db.get<UserRec>(`_users/${id}`));
    return validRec(r) ? r : null;
  }

  private async all(): Promise<Record<string, UserRec>> {
    const all = await this.call(() => this.db.get<Record<string, unknown>>("_users"));
    const out: Record<string, UserRec> = {};
    for (const [id, r] of Object.entries(all && typeof all === "object" ? all : {})) if (USER_ID_RE.test(id) && validRec(r)) out[id] = r;
    return out;
  }

  private async current(): Promise<{ id: string; rec: UserRec }> {
    const id = this.sid();
    const rec = id ? await this.rec(id) : null;
    if (!id || !rec) {
      if (id) this.setSid(null);
      throw new AuthError(401, MSG.login);
    }
    return { id, rec };
  }

  private async admin(): Promise<{ id: string; rec: UserRec }> {
    const c = await this.current();
    if (c.rec.role !== "admin") throw new AuthError(403, MSG.admin);
    return c;
  }

  private async fail(status: number, msg: string): Promise<never> {
    await sleep(this.delayMs);
    throw new AuthError(status, msg);
  }

  private user(id: string, rec: UserRec): User {
    return { id, name: rec.name || id, role: rec.role, defaultPw: verifyPw(this.secret, rec.pw, id === DEFAULT_USER.id ? DEFAULT_USER.pw : DEFAULT_ADMIN.pw) };
  }

  // ---- AuthApi ----

  async me(): Promise<Session | null> {
    const id = this.sid();
    if (!id) return null;
    const rec = await this.rec(id);
    if (!rec) {
      this.setSid(null);
      return null;
    }
    return { user: this.user(id, rec), prefs: readPrefs(rec.prefs) };
  }

  async login(idIn: string, pw: string): Promise<Session> {
    const id = String(idIn ?? "").trim().toLowerCase();
    if (!USER_ID_RE.test(id) || typeof pw !== "string" || !pw || pw.length > PW_MAX) return this.fail(401, MSG.bad);
    let rec = await this.rec(id);
    const now = this.now();
    if (!rec) {
      // 처음: _users 가 완전히 비어 있을 때만, admin / 1234 나 test / 1234 로 들어오면 두 기록(관리자·일반)을 함께 만듦 (읽기 실패면 만들지 않음)
      const first = [DEFAULT_ADMIN, DEFAULT_USER].find((d) => d.id === id && d.pw === pw);
      if (first && (await this.call(() => this.db.keys("_users"))).length === 0) {
        const recs: Record<string, UserRec> = {
          [DEFAULT_ADMIN.id]: { name: DEFAULT_ADMIN.name, role: "admin", pw: makePwRecord(this.secret, DEFAULT_ADMIN.pw), at: now },
          [DEFAULT_USER.id]: { name: DEFAULT_USER.name, role: "user", pw: makePwRecord(this.secret, DEFAULT_USER.pw), at: now },
        };
        await this.call(() => this.db.patch("_users", recs));
        rec = recs[id];
      } else {
        return this.fail(401, MSG.bad);
      }
    } else {
      const fails = Number(rec.fail) || 0;
      const failAt = Number(rec.failAt) || 0;
      if (fails >= LOCK_FAILS && now - failAt < LOCK_MS) return this.fail(429, MSG.locked);
      if (!verifyPw(this.secret, rec.pw, pw)) {
        const next = fails >= LOCK_FAILS ? 1 : fails + 1; // 잠금이 풀린 뒤에는 다시 1부터
        await this.call(() => this.db.patch(`_users/${id}`, { fail: next, failAt: now }));
        return this.fail(next >= LOCK_FAILS ? 429 : 401, next >= LOCK_FAILS ? MSG.locked : MSG.bad);
      }
      if (rec.fail != null || rec.failAt != null) await this.call(() => this.db.patch(`_users/${id}`, { fail: null, failAt: null }));
    }
    this.setSid(id);
    return { user: this.user(id, rec), prefs: readPrefs(rec.prefs) };
  }

  async logout(): Promise<void> {
    this.setSid(null);
  }

  async savePrefs(p: Prefs): Promise<void> {
    const id = this.sid();
    if (!id) throw new AuthError(401, MSG.login);
    if (!p || typeof p !== "object" || Array.isArray(p)) throw new AuthError(400, MSG.prefs);
    const body = JSON.stringify(p);
    if (utf8Len(body) > PREFS_MAX_BYTES) throw new AuthError(413, MSG.big);
    // 지워진 사용자면 prefs 만 있는 기록을 새로 만들지 않도록 먼저 확인
    const role = await this.call(() => this.db.get<unknown>(`_users/${id}/role`));
    if (!isRole(role)) {
      this.setSid(null);
      throw new AuthError(401, MSG.login);
    }
    await this.call(() => this.db.put(`_users/${id}/prefs`, JSON.parse(body)));
  }

  async changePassword(oldPw: string, newPw: string): Promise<void> {
    const { id, rec } = await this.current();
    if (typeof newPw !== "string" || newPw.length < PW_MIN || newPw.length > PW_MAX) throw new AuthError(400, MSG.newPw);
    if (typeof oldPw !== "string" || !verifyPw(this.secret, rec.pw, oldPw)) return this.fail(400, MSG.oldPw);
    await this.call(() => this.db.patch(`_users/${id}`, { pw: makePwRecord(this.secret, newPw), fail: null, failAt: null }));
  }

  async listUsers(): Promise<UserRow[]> {
    await this.admin();
    return Object.entries(await this.all())
      .map(([id, r]): UserRow => ({ id, name: r.name || id, role: r.role, ...(typeof r.at === "number" ? { at: r.at } : {}) }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async saveUser(u: { id: string; name: string; role: Role; pw?: string }, isNew: boolean): Promise<void> {
    await this.admin();
    const id = u?.id;
    if (typeof id !== "string" || !USER_ID_RE.test(id)) throw new AuthError(400, MSG.id);
    const name = typeof u.name === "string" ? u.name.trim() : "";
    if (!name || name.length > NAME_MAX) throw new AuthError(400, MSG.name);
    if (!isRole(u.role)) throw new AuthError(400, MSG.role);
    const pw = typeof u.pw === "string" ? u.pw : "";
    if (pw && (pw.length < PW_MIN || pw.length > PW_MAX)) throw new AuthError(400, MSG.pw);
    const cur = await this.rec(id);
    if (isNew) {
      if (cur) throw new AuthError(409, MSG.exists);
      if (!pw) throw new AuthError(400, MSG.needPw);
      await this.call(() => this.db.put(`_users/${id}`, { name, role: u.role, pw: makePwRecord(this.secret, pw), at: this.now() }));
      return;
    }
    if (!cur) throw new AuthError(404, MSG.missing);
    if (cur.role === "admin" && u.role !== "admin") {
      const admins = Object.values(await this.all()).filter((r) => r.role === "admin").length;
      if (admins <= 1) throw new AuthError(400, MSG.lastAdminRole);
    }
    // 이름·권한(·비밀번호)만 바꿈 → prefs 등 나머지는 그대로
    const patch: Record<string, unknown> = { name, role: u.role };
    if (pw) Object.assign(patch, { pw: makePwRecord(this.secret, pw), fail: null, failAt: null });
    await this.call(() => this.db.patch(`_users/${id}`, patch));
  }

  async deleteUser(id: string): Promise<void> {
    const me = await this.admin();
    if (id === me.id) throw new AuthError(400, MSG.self);
    if (typeof id !== "string" || !USER_ID_RE.test(id)) throw new AuthError(404, MSG.missing);
    const role = await this.call(() => this.db.get<unknown>(`_users/${id}/role`));
    if (role === null) throw new AuthError(404, MSG.missing);
    if (role === "admin") {
      const admins = Object.values(await this.all()).filter((r) => r.role === "admin").length;
      if (admins <= 1) throw new AuthError(400, MSG.lastAdminDel);
    }
    await this.call(() => this.db.del(`_users/${id}`));
  }
}
