import { afterAll, describe, expect, it, vi } from "vitest";
import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { b64url, hashPw, hmacSha256, makePwRecord, randomSalt, safeEqual, sha256, verifyPw } from "./hmac";
import { LocalAuth, ServerAuth, type DbLike, type KV } from "./auth";
import { AuthError, type AuthApi, type Prefs } from "./prefs";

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

class MemFirebase {
  root: Tree = {};
  broken = false;
  writes = 0;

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
    if (method === "GET") {
      let v = this.read(p);
      if (u.searchParams.get("shallow") === "true" && v && typeof v === "object") v = Object.fromEntries(Object.keys(v).map((k) => [k, true]));
      return new Response(JSON.stringify(v));
    }
    const body = init.body ? JSON.parse(String(init.body)) : null;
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

const BAD = "아이디 또는 비밀번호가 맞지 않습니다";
const LOCKED = "비밀번호를 5번 틀려 5분 동안 로그인할 수 없습니다";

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
    for (const kv of e.kvs) for (const v of kv.m.values()) expect(v).not.toMatch(/1234|h1\$/); // 비밀번호는 브라우저에 남지 않음

    await a.logout();
    expect(await a.me()).toBeNull();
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
    expect((await fails(a.saveUser({ id: "kim", name: "김", role: "user", pw: "abcd" }, true))).status).toBe(409);
    expect((await fails(a.saveUser({ id: "ghost", name: "유령", role: "user" }, false))).status).toBe(404);
    expect((await fails(a.saveUser({ id: "Bad!", name: "x", role: "user", pw: "abcd" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "user", pw: "12" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "user" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: " ", role: "user", pw: "abcd" }, true))).status).toBe(400);
    expect((await fails(a.saveUser({ id: "lee", name: "이", role: "boss" as "user", pw: "abcd" }, true))).status).toBe(400);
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
    expect((await fails(k.changePassword("kimpw1", "12"))).status).toBe(400);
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

  it("5번 틀리면 5분 잠금, 성공하면 초기화", { timeout: 20_000 }, async () => {
    const e = await makeEnv();
    const a = e.client();
    await a.login("admin", "1234");
    await a.saveUser({ id: "park", name: "박", role: "user", pw: "parkpw" }, true);
    const p = e.client();
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fails(p.login("park", "wrong" + i))).status);
    expect(codes).toEqual([401, 401, 401, 401, 429]);
    const err = await fails(p.login("park", "parkpw"));
    expect([err.status, err.message]).toEqual([429, LOCKED]);
    expect(await p.me()).toBeNull();
    expect(e.fb.read("_users/park/fail")).toBe(5);

    // 5분 지난 것으로
    e.fb.write("_users/park/failAt", Date.now() - 5 * 60_000 - 1000);
    expect((await p.login("park", "parkpw")).user.id).toBe("park");
    expect(e.fb.read("_users/park/fail")).toBeNull();
    expect(e.fb.read("_users/park/failAt")).toBeNull();
    expect((await fails(p.login("park", "x"))).status).toBe(401);
    expect(e.fb.read("_users/park/fail")).toBe(1);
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
    expect((await fails(p.login("admin", "1234"))).status).toBe(429);
    t += 61_000;
    expect((await p.login("admin", "1234")).user.id).toBe("admin");
  });

  it("세션 저장 형식 {\"id\"} 와 망가진 값", async () => {
    const fb = new MemFirebase();
    const kv = memKV();
    const a = new LocalAuth(SECRET, fb.db(), { storage: kv, delayMs: 0 });
    await a.login("admin", "1234");
    expect(JSON.parse(kv.m.get("fems.session")!)).toEqual({ id: "admin" });
    kv.m.set("fems.session", "{not json");
    expect(await a.me()).toBeNull();
    kv.m.set("fems.session", JSON.stringify({ id: "../_users" }));
    expect(await a.me()).toBeNull();
    kv.m.set("fems.session", JSON.stringify({ id: "admin" }));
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
