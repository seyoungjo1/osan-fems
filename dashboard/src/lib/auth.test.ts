import { afterAll, describe, expect, it, vi } from "vitest";
import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { b64url, hashPw, hmacSha256, makePwRecord, randomSalt, safeEqual, sha256, verifyPw } from "./hmac";
import { dbTag, LocalAuth, ServerAuth, type DbLike, type KV } from "./auth";
import { MAX_WH_PER_MIN, SUMMARY_VERSION, summarize, toSeries } from "./energy";
import { AuthError, type AuthApi, type Prefs } from "./prefs";
import type { DayLog, DaySummary, LogRec } from "./types";

const SECRET = "DEMO";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// ---------------------------------------------------------------- hmac.ts

describe("hmac.ts (node:crypto 와 대조)", () => {
  const msgs = [
    "", "a", "abc", "비밀번호", "한글과 English 섞인 문장 🙂",
    ...[55, 56, 63, 64, 65, 119, 120, 127, 128, 1000].map((n) => "x".repeat(n)),
    "가".repeat(40), // 120 바이트
  ];

  it("SHA-256", () => {
    for (const m of msgs) expect(hex(sha256(m)), JSON.stringify(m.slice(0, 20))).toBe(createHash("sha256").update(m).digest("hex"));
    for (const n of [0, 1, 31, 64, 200]) {
      const b = new Uint8Array(randomBytes(n));
      expect(hex(sha256(b))).toBe(createHash("sha256").update(b).digest("hex"));
    }
  });

  it("HMAC-SHA256: 짧은·긴(64바이트 넘는)·한글 키", () => {
    const keys = ["", "k", SECRET, "k".repeat(63), "k".repeat(64), "k".repeat(65), "k".repeat(200), "오산공장비밀문자열", "비밀".repeat(30)];
    for (const k of keys) for (const m of msgs) {
      expect(b64url(hmacSha256(k, m)), `${k.length}/${m.length}`).toBe(createHmac("sha256", k).update(m).digest("base64url"));
    }
  });

  it("base64url", () => {
    for (let n = 0; n < 40; n++) {
      const b = new Uint8Array(randomBytes(n));
      expect(b64url(b)).toBe(Buffer.from(b).toString("base64url"));
    }
  });

  it("randomSalt: 16바이트 base64url, 매번 다름", () => {
    const a = randomSalt(), b = randomSalt();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(a, "base64url").length).toBe(16);
    expect(a).not.toBe(b);
  });

  it("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "ab")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });

  it("비밀번호 기록: 형식·확인·틀림", () => {
    const rec = makePwRecord(SECRET, "1234");
    const m = /^h1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(rec);
    expect(m).not.toBeNull();
    expect(m![2]).toBe(createHmac("sha256", SECRET).update(m![1] + ":1234").digest("base64url"));
    expect(hashPw(SECRET, m![1], "1234")).toBe(m![2]);
    expect(verifyPw(SECRET, rec, "1234")).toBe(true);
    expect(verifyPw(SECRET, rec, "12345")).toBe(false);
    expect(verifyPw(SECRET, rec, "")).toBe(false);
    expect(verifyPw("OTHER", rec, "1234")).toBe(false);
    expect(makePwRecord(SECRET, "1234")).not.toBe(rec); // salt 가 다름
    for (const bad of [null, undefined, 1, "", "h1$", "h1$$", "h1$a$", "h2$" + m![1] + "$" + m![2], rec + "$x", "1234"]) expect(verifyPw(SECRET, bad, "1234")).toBe(false);
  });

  it("node:crypto 로 만든 기록(Worker 와 같은 방식)도 확인됨 (한글 비밀번호, 긴 키)", () => {
    for (const [key, pw] of [[SECRET, "새비번123"], ["k".repeat(100), "p@ss word"], ["비밀".repeat(40), "가나다라"]]) {
      const salt = randomBytes(16).toString("base64url");
      const rec = "h1$" + salt + "$" + createHmac("sha256", key).update(salt + ":" + pw).digest("base64url");
      expect(verifyPw(key, rec, pw)).toBe(true);
      expect(verifyPw(key, rec, pw + " ")).toBe(false);
    }
  });
});

// ---------------------------------------------------------------- 메모리 Firebase

type Tree = Record<string, unknown>;

/** Firebase 처럼: null 값·빈 객체·빈 배열은 저장하지 않음 */
function clean(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.length ? v.map(clean) : null;
  if (typeof v !== "object") return v;
  const out: Tree = {};
  for (const [k, x] of Object.entries(v as Tree)) {
    const c = clean(x);
    if (c !== null) out[k] = c;
  }
  return Object.keys(out).length ? out : null;
}

/** 실제 Firebase 처럼: 값의 ETag (값이 같으면 같음), 없는 자리는 "null_etag" */
const etagOf = (v: unknown) => (v === null ? "null_etag" : createHash("sha1").update(JSON.stringify(v)).digest("base64"));

class MemFirebase {
  root: Tree = {};
  broken = false;
  writes = 0;
  /** 쓰기 직후 한 번 불림 (다른 관리자의 동시 변경 흉내). 경로는 fems/{SECRET} 아래, 앞 / 없음 */
  onWrite?: (p: string) => void;

  private parts(p: string) { return p.split("/").filter(Boolean); }

  read(p: string): unknown {
    let n: unknown = this.root;
    for (const k of this.parts(p)) {
      if (!n || typeof n !== "object") return null;
      n = (n as Tree)[k];
    }
    return n === undefined ? null : structuredClone(n);
  }

  write(p: string, value: unknown) {
    this.writes++;
    const parts = this.parts(p);
    const v = clean(value);
    const stack: Tree[] = [this.root];
    let n = this.root;
    for (const k of parts.slice(0, -1)) {
      if (!n[k] || typeof n[k] !== "object") {
        if (v === null) return;
        n[k] = {};
      }
      n = n[k] as Tree;
      stack.push(n);
    }
    const last = parts[parts.length - 1];
    if (v === null) delete n[last];
    else n[last] = v;
    // 비어 버린 부모는 지움
    for (let i = parts.length - 2; i >= 0; i--) {
      if (Object.keys(stack[i + 1]).length) break;
      delete stack[i][parts[i]];
    }
    this.onWrite?.(parts.join("/"));
  }

  /** LocalAuth 용 (fems/{SECRET} 아래 경로) */
  db(): DbLike {
    const guard = () => { if (this.broken) throw new Error("연결 실패"); };
    const db = {
      get: async (p: string, q?: Record<string, unknown>) => {
        guard();
        const v = this.read(p);
        if (q?.shallow && v && typeof v === "object") return Object.fromEntries(Object.keys(v).map((k) => [k, true]));
        return v;
      },
      keys: async (p: string) => { guard(); const v = this.read(p); return v && typeof v === "object" ? Object.keys(v).sort() : []; },
      put: async (p: string, v: unknown) => { guard(); this.write(p, v); return null; },
      patch: async (p: string, v: Record<string, unknown>) => { guard(); for (const [k, x] of Object.entries(v)) this.write(p + "/" + k, x); return null; },
      del: async (p: string) => { guard(); this.write(p, null); return null; },
    };
    return db as unknown as DbLike;
  }

  /** Worker 용: FIREBASE_URL/fems/DEMO/... REST 를 흉내내는 fetch */
  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    if (this.broken) throw new TypeError("fetch failed");
    const u = new URL(String(input));
    const m = /^\/fems\/([^/]+)(\/.*)?\.json$/.exec(u.pathname);
    if (!m || decodeURIComponent(m[1]) !== SECRET) return new Response(JSON.stringify({ error: "Permission denied" }), { status: 401 });
    const p = (m[2] || "").split("/").map(decodeURIComponent).join("/");
    const method = init.method || "GET";
    const silent = u.searchParams.get("print") === "silent";
    const h = new Headers(init.headers);
    if (method === "GET") {
      let v = this.read(p);
      const tag = etagOf(v);
      if (u.searchParams.get("shallow") === "true" && v && typeof v === "object") v = Object.fromEntries(Object.keys(v).map((k) => [k, true]));
      return new Response(JSON.stringify(v), { headers: h.get("X-Firebase-ETag") === "true" ? { ETag: tag } : {} });
    }
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const ifMatch = h.get("if-match");
    if (method === "PUT" && ifMatch !== null && ifMatch !== etagOf(this.read(p))) {
      // 조건부 쓰기: 읽은 뒤 다른 요청이 바꿨으면 412 (쓰지 않음)
      return new Response(JSON.stringify(this.read(p)), { status: 412, headers: { ETag: etagOf(this.read(p)) } });
    }
    if (method === "PUT") this.write(p, body);
    else if (method === "PATCH") for (const [k, x] of Object.entries(body as Tree)) this.write(p + "/" + k, x);
    else if (method === "DELETE") this.write(p, null);
    else return new Response(null, { status: 405 });
    return silent ? new Response(null, { status: 204 }) : new Response(JSON.stringify(body));
  };
}

function memKV(): KV & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

// ---------------------------------------------------------------- Worker 불러오기 (ServerAuth ↔ worker.js)

type WorkerMod = { fetch(req: Request, env: Record<string, string>): Promise<Response> };
const tmpFiles: string[] = [];
const workerSrc = fs.readFileSync(new URL("../../../cloudflare/worker.js", import.meta.url), "utf8");
async function loadWorker(): Promise<WorkerMod> {
  // 시험마다 새로 불러 Worker 안의 기억(권한 캐시)이 섞이지 않게 함
  const f = path.join(os.tmpdir(), `fems-auth-test-${process.pid}-${tmpFiles.length}-${Date.now()}.mjs`);
  fs.writeFileSync(f, workerSrc.replace("const HTML = __HTML__;", () => 'const HTML = "<!doctype html>";'));
  tmpFiles.push(f);
  return (await import(/* @vite-ignore */ f)).default as WorkerMod;
}
afterAll(() => {
  for (const f of tmpFiles) fs.rmSync(f, { force: true });
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------- 두 구현에 같은 시나리오

interface Env {
  fb: MemFirebase;
  /** 새 "브라우저" (로그인 상태 따로) */
  client(): AuthApi;
  kvs: ReturnType<typeof memKV>[];
}

async function localEnv(): Promise<Env> {
  const fb = new MemFirebase();
  const db = fb.db();
  const kvs: ReturnType<typeof memKV>[] = [];
  return {
    fb, kvs,
    client: () => {
      const kv = memKV();
      kvs.push(kv);
      return new LocalAuth(SECRET, db, { storage: kv, delayMs: 0 });
    },
  };
}

async function serverEnv(): Promise<Env> {
  const fb = new MemFirebase();
  vi.stubGlobal("fetch", fb.fetch); // Worker 가 Firebase 로 보내는 요청
  const worker = await loadWorker();
  const env = { FIREBASE_URL: "https://fb.test", FEMS_SECRET: SECRET };
  return {
    fb, kvs: [],
    client: () => {
      const jar = new Map<string, string>();
      const fetchFn = async (input: string, init: RequestInit = {}) => {
        expect(init.credentials).toBe("same-origin");
        const h = new Headers(init.headers);
        const c = jar.get("fems_s");
        if (c) h.set("Cookie", "fems_s=" + c);
        if (init.method && init.method !== "GET") h.set("Origin", "https://fems.test");
        const res = await worker.fetch(new Request(input, { method: init.method, headers: h, body: init.body }), env);
        const sc = res.headers.get("set-cookie");
        if (sc) {
          const v = sc.split(";")[0].slice("fems_s=".length);
          if (!v || /Max-Age=0/i.test(sc)) jar.delete("fems_s");
          else jar.set("fems_s", v);
        }
        return res;
      };
      return new ServerAuth("https://fems.test", fetchFn);
    },
  };
}

async function fails(p: Promise<unknown>): Promise<AuthError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AuthError);
    return e as AuthError;
  }
  throw new Error("실패해야 하는데 성공함");
}

const BAD = "아이디 또는 비밀번호가 맞지 않습니다. 5번 틀리면 5분 동안 잠깁니다";
const LOCKED = "비밀번호를 5번 틀려 5분 동안 잠겼습니다. 5분 뒤 다시 로그인하세요";
const RACE = "다른 관리자가 동시에 바꿨습니다. 다시 시도하세요";

describe.each([
  ["LocalAuth (PC·예시: Firebase 직접)", localEnv],
  ["ServerAuth ↔ cloudflare/worker.js", serverEnv],
] as const)("%s", (_name, makeEnv) => {
  it("처음 로그인(admin/1234)·잘못된 로그인", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    expect(await a.me()).toBeNull();
    let err = await fails(a.login("admin", "0000"));
    expect([err.status, err.message]).toEqual([401, BAD]);
    err = await fails(a.login("nobody", "1234"));
    expect([err.status, err.message]).toEqual([401, BAD]);
    err = await fails(a.login("kim", "1234"));
    expect(err.status).toBe(401);
    expect(e.fb.read("_users")).toBeNull(); // 실패한 로그인은 아무것도 만들지 않음

    const s = await a.login(" Admin ", "1234");
    expect(s.user).toEqual({ id: "admin", name: "관리자", role: "admin", defaultPw: true });
    expect(s.prefs).toEqual({ v: 1 });
    const rec = e.fb.read("_users/admin") as Record<string, unknown>;
    expect(rec.name).toBe("관리자");
    expect(rec.role).toBe("admin");
    expect(typeof rec.at).toBe("number");
    const m = /^h1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(String(rec.pw));
    expect(m && createHmac("sha256", SECRET).update(m[1] + ":1234").digest("base64url")).toBe(m?.[2]);
    expect((await a.me())?.user.id).toBe("admin");
    const trec = e.fb.read("_users/test") as Record<string, unknown>; // 처음 로그인 때 일반 사용자 test 도 함께
    expect([trec.name, trec.role]).toEqual(["일반 사용자", "user"]);
    const tm = /^h1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/.exec(String(trec.pw));
    expect(tm && createHmac("sha256", SECRET).update(tm[1] + ":1234").digest("base64url")).toBe(tm?.[2]);
    expect((await e.client().login("test", "1234")).user).toEqual({ id: "test", name: "일반 사용자", role: "user", defaultPw: true });
    for (const kv of e.kvs) for (const v of kv.m.values()) { // 비밀번호는 브라우저에 남지 않음 (아이디·저장소 구분값·세션 버전·로그인 시각만)
      expect(Object.keys(JSON.parse(v)).sort()).toEqual(["db", "iat", "id", "v"]);
      expect(v).not.toMatch(/"1234"|h1\$/);
    }

    await a.logout();
    expect(await a.me()).toBeNull();
  });

  it("처음 로그인이 동시에 두 번 와도 둘 다 로그인 유지 (나중 쓰기가 앞 세션을 끊지 않음)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const [a, b, c] = [e.client(), e.client(), e.client()];
    const [sa, sb] = await Promise.all([a.login("admin", "1234"), b.login("admin", "1234")]);
    expect([sa.user.id, sb.user.id]).toEqual(["admin", "admin"]);
    expect((await a.me())?.user.id).toBe("admin");
    expect((await b.me())?.user.id).toBe("admin");
    expect(Object.keys(e.fb.read("_users") as object).sort()).toEqual(["admin", "test"]);
    // admin 과 test 가 동시에 처음 로그인
    e.fb.write("_users", null);
    const [x, y] = [e.client(), e.client()];
    await Promise.all([x.login("admin", "1234"), y.login("test", "1234")]);
    expect((await x.me())?.user.role).toBe("admin");
    expect((await y.me())?.user.role).toBe("user");
    expect((await c.login("test", "1234")).user.id).toBe("test");
  });

  it("Firebase 를 못 읽으면 처음 로그인도 만들지 않음 (fail closed)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    e.fb.broken = true;
    const err = await fails(e.client().login("admin", "1234"));
    expect(err.status).toBe(502);
    expect(err.message).not.toContain(SECRET);
    e.fb.broken = false;
    expect(e.fb.read("_users")).toBeNull();
  });

  it("사용자 만들기·목록·권한·비밀번호 변경", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김철수", role: "user", pw: "kimpw1" }, true);
    expect((await fails(a.saveUser({ id: "kim", name: "김", role: "user", pw: "abcdef" }, true))).status).toBe(409);
    expect((await fails(a.saveUser({ id: "ghost", name: "유령", role: "user" }, false))).status).toBe(404);
    expect((await fails(a.saveUser({ id: "Bad!", name: "x", role: "user", pw: "abcdef" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "user", pw: "12" }, true))).status).toBe(400);
    const short = await fails(a.saveUser({ id: "lee", name: "이", role: "user", pw: "12345" }, true)); // PW_MIN 6
    expect([short.status, short.message]).toEqual([400, "비밀번호는 6자 이상이어야 합니다"]);
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "user" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: " ", role: "user", pw: "abcdef" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "boss" as "user", pw: "abcdef" }, true))).status).toBe(400);
    expect(e.fb.read("_users/lee")).toBeNull();
    const rows = await a.listUsers();
    expect(rows.map((r) => [r.id, r.name, r.role])).toEqual([["admin", "관리자", "admin"], ["kim", "김철수", "user"], ["test", "일반 사용자", "user"]]);
    expect(typeof rows[1].at).toBe("number");
    expect(JSON.stringify(rows)).not.toMatch(/h1\$|"pw"/);

    const k = e.client();
    const s = await k.login("kim", "kimpw1");
    expect(s.user).toEqual({ id: "kim", name: "김철수", role: "user", defaultPw: false });
    expect((await fails(k.listUsers())).status).toBe(403);
    expect((await fails(k.saveUser({ id: "kim", name: "김", role: "admin" }, false))).status).toBe(403);
    expect((await fails(k.deleteUser("admin"))).status).toBe(403);

    expect((await fails(k.changePassword("wrong", "newpw1"))).status).toBe(400);
    expect((await fails(k.changePassword("kimpw1", "12345"))).status).toBe(400);
    await k.changePassword("kimpw1", "새비번123");
    expect((await fails(e.client().login("kim", "kimpw1"))).status).toBe(401);
    expect((await e.client().login("kim", "새비번123")).user.id).toBe("kim");

    await a.changePassword("1234", "adminpw9");
    expect((await a.me())?.user.defaultPw).toBe(false);
    expect((await fails(e.client().login("admin", "1234"))).status).toBe(401); // 사용자가 있으면 처음 로그인 안 됨

    // 관리자가 비밀번호 초기화
    await a.saveUser({ id: "kim", name: "김철수", role: "user", pw: "reset99" }, false);
    expect((await e.client().login("kim", "reset99")).user.id).toBe("kim");
  });

  it("마지막 관리자 보호·자기 자신 삭제 금지·지운 사용자", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    expect((await fails(a.deleteUser("admin"))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "admin", name: "관리자", role: "user" }, false))).status).toBe(400);
    expect(e.fb.read("_users/admin/role")).toBe("admin");

    await a.saveUser({ id: "kim", name: "김", role: "admin", pw: "kimpw1" }, true);
    const k = e.client();
    await k.login("kim", "kimpw1");
    await k.saveUser({ id: "admin", name: "관리자", role: "user" }, false); // 관리자 둘 → 하나 내릴 수 있음
    expect((await fails(a.listUsers())).status).toBe(403); // 권한은 저장된 값 기준
    expect((await fails(k.saveUser({ id: "kim", name: "김", role: "user" }, false))).status).toBe(400); // 이제 kim 이 마지막
    expect((await fails(k.deleteUser("kim"))).status).toBe(400);
    await k.saveUser({ id: "admin", name: "관리자", role: "admin" }, false);
    await a.deleteUser("kim");
    expect(e.fb.read("_users/kim")).toBeNull();
    expect((await fails(a.deleteUser("kim"))).status).toBe(404);

    // 지워진 사용자: me() 는 null, 설정 저장은 401 이고 빈 기록을 만들지 않음
    expect(await k.me()).toBeNull();
    expect((await fails(k.savePrefs({ v: 1, theme: "light" }))).status).toBe(401);
    expect(e.fb.read("_users/kim")).toBeNull();
  });

  it("5분 안에 5번 틀리면 잠금 (틀림·잠김 같은 401·같은 문장), 성공하면 초기화", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "park", name: "박", role: "user", pw: "parkpw" }, true);
    const p = e.client();
    const errs: AuthError[] = [];
    for (let i = 0; i < 5; i++) errs.push(await fails(p.login("park", "wrong" + i)));
    expect(errs.map((x) => [x.status, x.message])).toEqual(Array(5).fill([401, BAD]));
    const err = await fails(p.login("park", "parkpw"));
    expect([err.status, err.message]).toEqual([401, BAD]); // 잠김도 같은 응답 (아이디가 있는지 알 수 없게)
    expect(await p.me()).toBeNull();
    expect(e.fb.read("_users/park/lock/n")).toBe(5);
    expect(e.fb.read("_users/nobody")).toBeNull();
    expect((await fails(p.login("nobody", "wrong1"))).message).toBe(BAD);
    expect(e.fb.read("_users/nobody")).toBeNull(); // 없는 아이디에는 잠금 기록도 만들지 않음

    // 5분 지난 것으로
    e.fb.write("_users/park/lock/at", Date.now() - 5 * 60_000 - 1000);
    expect((await p.login("park", "parkpw")).user.id).toBe("park");
    expect(e.fb.read("_users/park/lock")).toBeNull();
    expect((await fails(p.login("park", "x"))).status).toBe(401);
    expect(e.fb.read("_users/park/lock/n")).toBe(1);
  });

  it("비밀번호 변경: 지금 비밀번호를 5번 틀리면 잠금 + 로그아웃 (로그인과 같은 횟수)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "kimpw1" }, true);
    const k = e.client();
    const k2 = e.client();
    await k.login("kim", "kimpw1");
    await k2.login("kim", "kimpw1");
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await fails(k.changePassword("wrong" + i, "newpw123"))).status);
    expect(codes).toEqual([400, 400, 400, 400]);
    const err = await fails(k.changePassword("wrong4", "newpw123"));
    expect([err.status, err.message]).toEqual([429, LOCKED]);
    expect(await k.me()).toBeNull(); // 이 세션은 로그아웃
    expect(e.fb.read("_users/kim/lock/n")).toBe(5);
    // 잠긴 동안에는 맞는 비밀번호로도 바꿀 수 없고 로그인도 안 됨
    const err2 = await fails(k2.changePassword("kimpw1", "newpw123"));
    expect([err2.status, err2.message]).toEqual([429, LOCKED]);
    expect(await k2.me()).toBeNull();
    const err3 = await fails(e.client().login("kim", "kimpw1"));
    expect([err3.status, err3.message]).toEqual([401, BAD]);
    e.fb.write("_users/kim/lock/at", Date.now() - 6 * 60_000);
    expect((await e.client().login("kim", "kimpw1")).user.id).toBe("kim");
  });

  it("비밀번호를 바꾸거나 초기화하면 그 사용자의 다른 세션은 끊김 (바꾼 쪽은 유지)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "kimpw1" }, true);
    const k1 = e.client();
    const k2 = e.client();
    await k1.login("kim", "kimpw1");
    await k2.login("kim", "kimpw1");
    await k1.changePassword("kimpw1", "kimpw22");
    expect((await k1.me())?.user.id).toBe("kim");
    expect(await k2.me()).toBeNull();
    expect((await fails(k2.savePrefs({ v: 1 }))).status).toBe(401);
    await k2.login("kim", "kimpw22");
    // 관리자가 비밀번호 초기화 → kim 의 세션 모두 끊김
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "reset999" }, false);
    expect(await k1.me()).toBeNull();
    expect((await fails(k2.changePassword("kimpw22", "another1"))).status).toBe(401);
    // 이름·권한만 바꾸면 세션 유지
    await k1.login("kim", "reset999");
    await a.saveUser({ id: "kim", name: "김철수", role: "user" }, false);
    expect((await k1.me())?.user.name).toBe("김철수");
    // 관리자가 자기 비밀번호를 초기화하면 자기 세션은 유지
    await a.saveUser({ id: "admin", name: "관리자", role: "admin", pw: "adminpw10" }, false);
    expect((await a.me())?.user.id).toBe("admin");
    expect((await e.client().login("admin", "adminpw10")).user.role).toBe("admin");
    // 로그아웃: 이 세션만
    await k1.logout();
    expect(await k1.me()).toBeNull();
  });

  it("마지막 관리자: 두 관리자가 동시에 서로 내리거나 지우면 되돌리고 409", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "admin", pw: "kimpw1" }, true);
    const k = e.client();
    await k.login("kim", "kimpw1");
    const admins = () => Object.values((e.fb.read("_users") ?? {}) as Record<string, { role?: string }>).filter((u) => u.role === "admin").length;
    // admin 이 kim 을 내리는 쓰기 직후, 같은 때 kim 이 admin 을 내린 것처럼
    e.fb.onWrite = (p) => {
      if (p !== "_users/kim/role") return;
      e.fb.onWrite = undefined;
      e.fb.write("_users/admin/role", "user");
    };
    const err = await fails(a.saveUser({ id: "kim", name: "김", role: "user" }, false));
    expect([err.status, err.message]).toEqual([409, RACE]);
    expect(e.fb.onWrite).toBeUndefined();
    expect(e.fb.read("_users/kim/role")).toBe("admin"); // 되돌림
    expect(admins()).toBe(1);
    e.fb.write("_users/admin/role", "admin");
    // 지우기도 같은 식
    const kimRec = e.fb.read("_users/kim");
    e.fb.onWrite = (p) => {
      if (p !== "_users/kim") return;
      e.fb.onWrite = undefined;
      e.fb.write("_users/admin/role", "user");
    };
    const err2 = await fails(a.deleteUser("kim"));
    expect([err2.status, err2.message]).toEqual([409, RACE]);
    expect(e.fb.read("_users/kim")).toEqual(kimRec); // 기록(비밀번호·설정 포함) 되돌림
    expect(admins()).toBe(1);
    expect((await k.me())?.user.role).toBe("admin"); // 되돌린 kim 의 세션은 그대로
  });

  it("사용자별 화면 설정 저장·읽기", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "kimpw1" }, true);
    const k = e.client();
    await k.login("kim", "kimpw1");
    const prefs: Prefs = {
      v: 1, theme: "light", home: "overview", nav: "narrow", sel: "all",
      favs: [{ id: "f1", page: "usage", sel: "all", label: "전체 사용량" }],
      boards: [
        { id: "b1", name: "내 화면", tiles: [{ i: "t1", target: "all", kind: "usage", chart: "bar", unit: "1h", x: 0, y: 0, w: 6, h: 4 }] },
        { id: "b2", name: "빈 화면", tiles: [] }, // Firebase 는 빈 배열을 저장하지 않음 → 읽을 때 되살려야 함
      ],
      board: "b1",
    };
    await k.savePrefs(prefs);
    expect(e.fb.read("_users/kim/prefs/boards/1")).toEqual({ id: "b2", name: "빈 화면" });
    expect((await k.me())?.prefs).toEqual(prefs);
    expect((await e.client().login("kim", "kimpw1")).prefs).toEqual(prefs);
    expect((await a.me())?.prefs).toEqual({ v: 1 }); // 사람마다 따로

    await a.saveUser({ id: "kim", name: "김철수", role: "user" }, false); // 이름만 바꿔도 설정 유지
    const s = await k.me();
    expect(s?.user.name).toBe("김철수");
    expect(s?.prefs).toEqual(prefs);

    expect((await fails(k.savePrefs({ v: 1, sel: "x".repeat(61_000) }))).status).toBe(413);
    expect((await fails(k.savePrefs([1, 2] as unknown as Prefs))).status).toBe(400);
    expect((await k.me())?.prefs).toEqual(prefs);

    // 저장소에 이상한 값이 있어도 cleanPrefs 로 정리
    e.fb.write("_users/kim/prefs", { v: 1, theme: "purple", boards: [{ id: "b", name: "n", tiles: [{ i: "t", kind: "usage", target: "all", x: "a", y: 0, w: 1, h: 1 }] }] });
    expect((await k.me())?.prefs).toEqual({ v: 1, boards: [{ id: "b", name: "n", tiles: [] }] });

    await k.logout();
    expect((await fails(k.savePrefs(prefs))).status).toBe(401);
  });

  it("상태 코드 순서: 세션(401) → 크기(413) → 형식(400) (두 구현 같음)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "kimpw1" }, true);
    const k1 = e.client(), k2 = e.client();
    await k1.login("kim", "kimpw1");
    await k2.login("kim", "kimpw1");
    const huge = { v: 1, sel: "x".repeat(70_000) } as Prefs;
    const hugeArr = Array(20_000).fill(1234) as unknown as Prefs;
    // 살아 있는 세션: 큰 배열은 413 (Worker 는 본문 크기를 먼저 봄)
    expect((await fails(k1.savePrefs(hugeArr))).status).toBe(413);
    expect((await fails(k1.savePrefs(huge))).status).toBe(413);
    expect((await fails(k1.savePrefs([1] as unknown as Prefs))).status).toBe(400);
    // 다른 곳에서 비밀번호를 바꿔 끊긴 세션: 크기·형식과 상관없이 401
    await k1.changePassword("kimpw1", "kimpw22");
    expect((await fails(k2.savePrefs(huge))).status).toBe(401);
    expect((await fails(k2.savePrefs(hugeArr))).status).toBe(401);
    expect((await fails(k2.savePrefs([1] as unknown as Prefs))).status).toBe(401);
    // 지워진 사용자도 401
    await a.deleteUser("kim");
    expect((await fails(k1.savePrefs(huge))).status).toBe(401);
    expect(e.fb.read("_users/kim")).toBeNull();
    // 요청 본문 한도(4KB)는 두 구현 모두 413
    expect((await fails(e.client().login("admin", "x".repeat(5000)))).status).toBe(413);
    expect((await fails(e.client().login("y".repeat(5000), "1234"))).status).toBe(413);
    expect((await fails(a.changePassword("x".repeat(5000), "newpw123"))).status).toBe(413);
    expect(e.fb.read("_users/admin/lock")).toBeNull(); // 413 은 잠금 횟수를 쓰지 않음
    expect((await fails(a.saveUser({ id: "lee", name: "이".repeat(2000), role: "user", pw: "abcdef" }, true))).status).toBe(413);
    expect((await fails(a.saveUser({ id: "Bad!", name: "이".repeat(2000), role: "user", pw: "abcdef" }, true))).status).toBe(400); // 아이디 검사가 먼저
    expect(e.fb.read("_users/lee")).toBeNull();
  });

  it("확인하는 동안 비밀번호가 바뀌면(관리자 초기화) 옛 비밀번호 로그인은 401, 잠금 횟수는 남음 (검토 L1)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "kimpw1" }, true);
    // kim 로그인이 옛 기록을 읽고 시도 횟수를 쓴 직후 (비밀번호 확인 전) 관리자가 비밀번호를 초기화한 것처럼
    e.fb.onWrite = (p) => {
      if (p !== "_users/kim/lock") return;
      e.fb.onWrite = undefined;
      e.fb.write("_users/kim/pw", makePwRecord(SECRET, "reset999"));
    };
    const k = e.client();
    const err = await fails(k.login("kim", "kimpw1"));
    expect([err.status, err.message]).toEqual([401, BAD]);
    expect(e.fb.onWrite).toBeUndefined();
    expect(await k.me()).toBeNull();
    expect((e.fb.read("_users/kim/lock") as { n?: number } | null)?.n).toBe(1); // 틀린 시도로 셈
    expect((await fails(k.login("kim", "kimpw1"))).status).toBe(401);
    expect((await k.login("kim", "reset999")).user.id).toBe("kim");
    expect(e.fb.read("_users/kim/lock")).toBeNull();
  });

  it("지우는 중인 사용자 고치기 → 404·찌꺼기 지움, 비밀번호 없는 관리자 기록은 관리자 수에 넣지 않음 (검토 L2)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "kim", name: "김", role: "user", pw: "kimpw1" }, true);
    // 관리자 admin 이 kim 이름을 고치는 쓰기 직후, 다른 관리자가 kim 을 지운 것처럼
    e.fb.onWrite = (p) => {
      if (p !== "_users/kim/name") return;
      e.fb.onWrite = undefined;
      e.fb.write("_users/kim", null);
    };
    const err = await fails(a.saveUser({ id: "kim", name: "김2", role: "admin" }, false));
    expect([err.status, err.message]).toEqual([404, "없는 사용자입니다"]);
    expect(e.fb.read("_users/kim")).toBeNull(); // {role: "admin"} 찌꺼기(유령 관리자)를 남기지 않음
    // 비밀번호 초기화가 지우기와 겹쳐도 같음
    await a.saveUser({ id: "lee", name: "이", role: "user", pw: "leepw1" }, true);
    e.fb.onWrite = (p) => {
      if (p !== "_users/lee/role") return;
      e.fb.onWrite = undefined;
      e.fb.write("_users/lee", null);
    };
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "user", pw: "reset999" }, false))).status).toBe(404);
    expect(e.fb.read("_users/lee")).toBeNull();
    // 비밀번호 없는 관리자 기록(손으로 넣은 기록·옛 찌꺼기): 로그인할 수 없으므로 관리자 수에 넣지 않음
    e.fb.write("_users/ghost", { name: "유령", role: "admin" });
    const err2 = await fails(a.saveUser({ id: "admin", name: "관리자", role: "user" }, false));
    expect([err2.status, err2.message]).toEqual([400, "관리자가 한 명은 있어야 합니다 (마지막 관리자의 권한은 바꿀 수 없습니다)"]);
    expect(e.fb.read("_users/admin/role")).toBe("admin");
    await a.deleteUser("ghost"); // 유령은 마지막 관리자 보호 대상이 아님
    expect(e.fb.read("_users/ghost")).toBeNull();
    // 진짜 관리자가 둘이면 내릴 수 있음
    await a.saveUser({ id: "park", name: "박", role: "admin", pw: "parkpw1" }, true);
    await a.saveUser({ id: "admin", name: "관리자", role: "user" }, false);
    expect(e.fb.read("_users/admin/role")).toBe("user");
  });

  it("빈 아이디·'.'·'..'·이상한 아이디: 로그인 없음 401, 일반 403, 관리자 저장 400·지우기 404 (두 구현 같음, 검토 L3)", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    const t = e.client();
    await t.login("test", "1234");
    const anon = e.client();
    const st = async (p: Promise<unknown>) => (await fails(p)).status;
    for (const id of ["", ".", "..", "./x", "a/b", "%2e%2e", "../admin", "_users", "Bad!"]) {
      const u = { id, name: "x", role: "user" as const, pw: "abcdef" };
      const got = [
        await st(anon.saveUser(u, true)), await st(anon.deleteUser(id)),
        await st(t.saveUser(u, true)), await st(t.deleteUser(id)),
        await st(a.saveUser(u, true)), await st(a.saveUser(u, false)), await st(a.deleteUser(id)),
      ];
      expect(got, JSON.stringify(id)).toEqual([401, 401, 403, 403, 400, 400, 404]);
    }
    expect(Object.keys(e.fb.read("_users") as object).sort()).toEqual(["admin", "test"]);
  });
});

// ---------------------------------------------------------------- Worker: 요약 쓰기 검사 ↔ energy.ts summarize()

describe("Worker 요약 쓰기 검사: summarize() 가 만든 요약은 받고, 위조는 거절", () => {
  /** 한 사람(test 계정, 일반 사용자)으로 Worker 를 부르는 작은 도구 */
  async function harness() {
    const fb = new MemFirebase();
    // 원본이 있는 계량기만 요약을 받음 (원본 첫 날짜 하루 전부터) → 원본 첫 기록을 미리 둠
    fb.write(`${M}/log/2025-10-01/0000`, { ts: 1759244400, e: 0 });
    vi.stubGlobal("fetch", fb.fetch);
    const worker = await loadWorker();
    const env = { FIREBASE_URL: "https://fb.test", FEMS_SECRET: SECRET };
    let cookie = "";
    const call = async (method: string, p: string, body?: unknown) => {
      const h = new Headers({ Origin: "https://fems.test" });
      if (cookie) h.set("Cookie", "fems_s=" + cookie);
      if (body !== undefined) h.set("Content-Type", "application/json");
      const res = await worker.fetch(new Request("https://fems.test" + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
      const sc = res.headers.get("set-cookie");
      if (sc && !/Max-Age=0/i.test(sc)) cookie = sc.split(";")[0].slice("fems_s=".length);
      return res.status;
    };
    expect(await call("POST", "/api/login", { id: "test", pw: "1234" })).toBe(200);
    return { fb, call };
  }

  const M = "shellypro3em-a8032ab10001";
  const hm = (i: number) => String(Math.floor(i / 60)).padStart(2, "0") + String(i % 60).padStart(2, "0");

  /** 1분 기록 하루치 (Shelly pack() 모양). w(i) = i 분의 사용량(Wh), null 이면 그 분 기록 없음 */
  function dayLog(date: string, w: (i: number) => number | null, o: { cumulative?: boolean; noQ?: boolean; noV?: boolean; noA?: boolean } = {}): DayLog {
    const base = Date.parse(date + "T00:00:00Z") / 1000 - 9 * 3600;
    const log: DayLog = {};
    const tot = [0, 0, 0, 0, 0];
    for (let i = 0; i < 1440; i++) {
      const e = w(i);
      if (e === null) continue;
      const ea = Math.round(e * 0.4 * 1000) / 1000, eb = Math.round(e * 0.35 * 1000) / 1000, ec = Math.round((e - ea - eb) * 1000) / 1000;
      const q = o.noQ ? 0 : Math.round(e * 0.3 * 1000) / 1000;
      tot[0] += e; tot[1] += ea; tot[2] += eb; tot[3] += ec; tot[4] += q;
      const v = (x: number, k: number) => (o.cumulative ? tot[k] : x);
      const rec = {
        ts: base + i * 60, e: v(e, 0), ea: v(ea, 1), eb: v(eb, 2), ec: v(ec, 3), q: v(q, 4), pmax: e * 60,
        va: o.noV ? 0 : 221 + (i % 7) / 10, vb: o.noV ? 0 : 220.5, vc: o.noV ? 0 : 222, ia: e / 10, ib: e / 12, ic: e / 11,
      } as LogRec;
      if (o.noA) delete (rec as Partial<LogRec>).ea;
      log[hm(i)] = rec;
    }
    return log;
  }

  const load = (i: number) => 40 + 30 * Math.sin(i / 90) + ((i * 7919) % 13);
  const cases: [string, string, DayLog, boolean][] = [
    ["하루 꽉 참", "2026-01-01", dayLog("2026-01-01", load), true],
    ["반나절 + 빠진 분 (미확정)", "2026-01-02", dayLog("2026-01-02", (i) => (i < 600 && i % 7 ? load(i) : null)), false],
    ["반나절 + 빠진 분 (3일 지나 확정)", "2026-01-03", dayLog("2026-01-03", (i) => (i < 600 && i % 7 ? load(i) : null)), true],
    ["무효전력 없음(q=0, 역률 없음)", "2026-01-04", dayLog("2026-01-04", load, { noQ: true }), true],
    ["전압 없음", "2026-01-05", dayLog("2026-01-05", load, { noV: true }), true],
    ["A상 값 없음", "2026-01-06", dayLog("2026-01-06", load, { noA: true }), true],
    ["누적값 기록", "2026-01-07", dayLog("2026-01-07", load, { cumulative: true }), true],
    ["비정상 1분 값(6kWh 초과) 섞임", "2026-01-08", dayLog("2026-01-08", (i) => (i % 97 === 0 ? 9000 : load(i))), true],
    ["한도 끝 (1분 6kWh 내내)", "2026-01-09", dayLog("2026-01-09", () => MAX_WH_PER_MIN), true],
    ["사용량 0", "2026-01-10", dayLog("2026-01-10", () => 0), true],
    ["한 분만", "2026-01-11", dayLog("2026-01-11", (i) => (i === 725 ? 33 : null)), true],
  ];

  it("summarize() 결과 PUT → 204 (일반 사용자), 월 사용량은 저장된 일별 합과 같을 때만", { timeout: 20_000 }, async () => {
    const { fb, call } = await harness();
    const sums: Record<string, DaySummary> = {};
    for (const [name, date, log, fin] of cases) {
      const s = summarize(toSeries(date, log), fin);
      expect(s.v, name).toBe(SUMMARY_VERSION);
      expect(await call("PUT", `/fems/_/_daily/${M}/${date}.json?print=silent`, s), name).toBe(204);
      expect((fb.read(`_daily/${M}/${date}`) as DaySummary).kwh, name).toBe(s.kwh);
      sums[date] = s;
    }
    expect(sums["2026-01-07"].mode).toBe("c");
    expect(sums["2026-01-04"].pf).toBeUndefined();
    expect(sums["2026-01-05"].vmin).toBeUndefined();
    expect(sums["2026-01-09"].kwh).toBe(8640);
    expect(sums["2026-01-11"].pk).toBeUndefined();

    // 월: store.ts monthKwh 와 같은 계산. 1월에는 미확정(01-02)이 있어 거절 → 다시 계산해 확정되면 받음
    const month = () => ({ kwh: Math.round(Object.values(sums).reduce((a, x) => a + x.kwh, 0) * 1000) / 1000, fin: true, n: Object.keys(sums).length });
    expect(await call("PUT", `/fems/_/_monthly/${M}/2026-01.json?print=silent`, month())).toBe(400);
    sums["2026-01-02"] = summarize(toSeries("2026-01-02", cases[1][2]), true);
    expect(await call("PUT", `/fems/_/_daily/${M}/2026-01-02.json?print=silent`, sums["2026-01-02"])).toBe(204);
    expect(await call("PUT", `/fems/_/_monthly/${M}/2026-01.json?print=silent`, { ...month(), kwh: month().kwh + 1 })).toBe(400);
    expect(await call("PUT", `/fems/_/_monthly/${M}/2026-01.json?print=silent`, { ...month(), n: month().n - 1 })).toBe(400);
    expect(fb.read(`_monthly/${M}/2026-01`)).toBeNull();
    expect(await call("PUT", `/fems/_/_monthly/${M}/2026-01.json?print=silent`, month())).toBe(204);
    expect(fb.read(`_monthly/${M}/2026-01`)).toEqual(month());
  });

  it("위조한 요약·월 사용량 → 400, 저장 안 함", { timeout: 20_000 }, async () => {
    const { fb, call } = await harness();
    const honest = summarize(toSeries("2026-01-01", cases[0][2]), true);
    const bad: [string, unknown][] = [
      ["kwh 987654 + d×1000 (검토 재현)", { ...honest, kwh: 987654.321, d: honest.d.map((x) => x * 1000), fin: true }],
      ["kwh 두 배", { ...honest, kwh: honest.kwh * 2 }],
      ["d 한 구간 두 배 (최대수요와 안 맞음)", { ...honest, d: honest.d.map((x, i) => (i === 40 ? x * 2 : x)), kwh: Math.round((honest.kwh + honest.d[40]) * 1000) / 1000 }],
      ["상별 값 크기 한도 넘음", { ...honest, ph: [1e7, 0, 0] }],
      ["15분 구간이 1분 6kWh × 기록된 분 수를 넘음", { ...honest, d: honest.d.map((x, i) => (i === 0 ? 90.5 : x)), kwh: Math.round((honest.kwh - honest.d[0] + 90.5) * 1000) / 1000 }],
      ["앞날 계산 시각 (다시 계산 막기)", { ...honest, fin: false, at: Date.now() + 30 * 86400e3 }],
      ["최대수요 부풀림", { ...honest, pk: (honest.pk ?? 0) * 2 }],
      ["기저부하 바꿈", { ...honest, bl: (honest.bl ?? 0) + 1 }],
      ["모르는 항목", { ...honest, miss: [1] }],
    ];
    for (const [name, body] of bad) expect(await call("PUT", `/fems/_/_daily/${M}/2026-01-01.json?print=silent`, body), name).toBe(400);
    expect(fb.read(`_daily/${M}/2026-01-01`)).toBeNull();
    expect(await call("PUT", `/fems/_/_monthly/${M}/2025-11.json?print=silent`, { kwh: 5e6, fin: true, n: 30 })).toBe(400);
    expect(fb.read(`_monthly/${M}/2025-11`)).toBeNull();
    expect(await call("PUT", `/fems/_/_daily/${M}/2026-01-01.json?print=silent`, honest)).toBe(204);
  });
});

// ---------------------------------------------------------------- 그 밖

describe("LocalAuth 세부", () => {
  it("틀렸을 때 기다림 (delayMs)", async () => {
    const fb = new MemFirebase();
    const a = new LocalAuth(SECRET, fb.db(), { storage: memKV(), delayMs: 80 });
    const t0 = Date.now();
    await fails(a.login("admin", "0000"));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(70);
  });

  it("now() 로 잠금 시간 계산", async () => {
    const fb = new MemFirebase();
    let t = 1_000_000;
    const mk = () => new LocalAuth(SECRET, fb.db(), { storage: memKV(), delayMs: 0, now: () => t });
    await mk().login("admin", "1234");
    const p = mk();
    for (let i = 0; i < 5; i++) await fails(p.login("admin", "x"));
    t += 4 * 60_000;
    const err = await fails(p.login("admin", "1234"));
    expect([err.status, err.message]).toEqual([401, BAD]);
    t += 61_000;
    expect((await p.login("admin", "1234")).user.id).toBe("admin");
  });

  it("로그인 30일이 지나면 세션 만료", async () => {
    const fb = new MemFirebase();
    let t = 1_000_000;
    const a = new LocalAuth(SECRET, fb.db(), { storage: memKV(), delayMs: 0, now: () => t });
    await a.login("admin", "1234");
    t += 29 * 86400_000;
    expect((await a.me())?.user.id).toBe("admin");
    t += 2 * 86400_000;
    expect(await a.me()).toBeNull();
  });

  it("세션은 저장소(dbUrl + 비밀 문자열)마다 따로", async () => {
    const fbA = new MemFirebase();
    const fbB = new MemFirebase();
    const kv = memKV();
    const a = new LocalAuth(SECRET, fbA.db(), { storage: kv, delayMs: 0, dbKey: dbTag("https://a.firebaseio.com", SECRET) });
    const b = new LocalAuth(SECRET, fbB.db(), { storage: kv, delayMs: 0, dbKey: dbTag("https://demo.firebaseio.com", SECRET) });
    await a.login("admin", "1234");
    fbB.root = structuredClone(fbA.root); // 같은 아이디·같은 비밀번호 기록이 있어도
    expect((await a.me())?.user.id).toBe("admin");
    expect(await b.me()).toBeNull(); // 다른 저장소에서 한 로그인은 받지 않음
    expect((await fails(b.savePrefs({ v: 1 }))).status).toBe(401);
    expect((await a.me())?.user.id).toBe("admin"); // A 의 세션은 지우지 않음
    expect(dbTag("https://a.firebaseio.com/", SECRET)).toBe(dbTag("https://a.firebaseio.com", SECRET));
    expect(dbTag("https://a.firebaseio.com", "OTHER")).not.toBe(dbTag("https://a.firebaseio.com", SECRET));
    expect(dbTag("https://a.firebaseio.com", SECRET)).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(kv.m.get("fems.session")).not.toContain(SECRET);
  });

  it("세션 저장 형식 {id, db, v, iat} 와 망가진 값", async () => {
    const fb = new MemFirebase();
    const kv = memKV();
    const a = new LocalAuth(SECRET, fb.db(), { storage: kv, delayMs: 0, dbKey: "db-A" });
    await a.login("admin", "1234");
    const saved = JSON.parse(kv.m.get("fems.session")!);
    expect(saved).toEqual({ id: "admin", db: "db-A", v: String(fb.read("_users/admin/pw")).split("$")[1], iat: expect.any(Number) });
    kv.m.set("fems.session", "{not json");
    expect(await a.me()).toBeNull();
    kv.m.set("fems.session", JSON.stringify({ ...saved, id: "../_users" }));
    expect(await a.me()).toBeNull();
    kv.m.set("fems.session", JSON.stringify({ id: "admin" })); // 옛 형식 (저장소·버전 없음)
    expect(await a.me()).toBeNull();
    kv.m.set("fems.session", JSON.stringify({ ...saved, v: (saved.v[0] === "x" ? "y" : "x") + saved.v.slice(1) })); // 다른 세션 버전
    expect(await a.me()).toBeNull();
    kv.m.set("fems.session", JSON.stringify(saved));
    expect((await a.me())?.user.role).toBe("admin");
    // 기록이 사라지면 null + 세션 지움
    fb.write("_users/admin", null);
    expect(await a.me()).toBeNull();
    expect(kv.m.has("fems.session")).toBe(false);
  });

  it("localStorage 가 없어도 동작 (메모리)", async () => {
    const fb = new MemFirebase();
    const a = new LocalAuth(SECRET, fb.db(), { delayMs: 0 });
    expect((await a.login("admin", "1234")).user.id).toBe("admin");
    expect((await a.me())?.user.id).toBe("admin");
  });
});

describe("ServerAuth 세부 (fetch 흉내)", () => {
  type Call = { url: string; init: RequestInit };
  const stub = (status: number, body: unknown, calls: Call[]) => async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status });
  };

  it("401 이면 me() = null, 서버 메시지는 그대로", async () => {
    const calls: Call[] = [];
    expect(await new ServerAuth("", stub(401, { error: "로그인이 필요합니다" }, calls)).me()).toBeNull();
    expect(calls[0].url).toBe("/api/me");
    const err = await fails(new ServerAuth("", stub(429, { error: LOCKED }, calls)).login("a1", "b"));
    expect([err.status, err.message]).toEqual([429, LOCKED]);
    const err2 = await fails(new ServerAuth("", stub(500, "oops", calls)).me());
    expect(err2.status).toBe(500);
    expect(err2.message).toMatch(/서버 오류/);
  });

  it("연결 실패 → AuthError(0)", async () => {
    const a = new ServerAuth("", async () => { throw new TypeError("Failed to fetch"); });
    const err = await fails(a.me());
    expect(err.status).toBe(0);
  });

  it("요청 모양: JSON Content-Type·same-origin·주소", async () => {
    const calls: Call[] = [];
    const a = new ServerAuth("", stub(204, null, calls));
    await a.logout();
    await a.savePrefs({ v: 1 });
    await a.changePassword("o", "nnnn");
    await a.saveUser({ id: "kim", name: "김", role: "user" }, false);
    await a.deleteUser("kim");
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual(["POST /api/logout", "PUT /api/prefs", "POST /api/password", "PUT /api/users/kim", "DELETE /api/users/kim"]);
    for (const c of calls) expect(c.init.credentials).toBe("same-origin");
    for (const c of calls.slice(0, 4)) expect(new Headers(c.init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ old: "o", new: "nnnn" });
    expect(JSON.parse(String(calls[3].init.body))).toEqual({ name: "김", role: "user", isNew: false });
  });
});
