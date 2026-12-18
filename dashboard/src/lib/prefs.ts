// 로그인 사용자·사용자별 화면 설정(즐겨찾기·테마·시작 화면·종합 대시보드 칸 배치)의 형식
//
// 저장 위치: Firebase fems/{SECRET}/_users/{아이디} = { name, role, pw, at, prefs, fail?, failAt? }
//   - Cloudflare 사이트: 서버(Worker)만 _users 를 읽고 씀 (브라우저는 /api/... 로만 접근, 비밀번호 기록은 내려가지 않음)
//   - PC에서 연 HTML·예시(demo): 브라우저가 Firebase를 직접 읽음 → 로그인은 "사람별 화면 설정"용일 뿐 보호 기능이 아님
// 비밀번호: pw = "h1$" + salt + "$" + base64url(HMAC-SHA256(key = 비밀 문자열, msg = salt + ":" + 비밀번호))
// 처음(_users 가 비어 있을 때)은 admin / 1234 로 로그인 → 그때 admin 기록을 만듦
import type { Unit } from "./usage";

export type Role = "admin" | "user";
export const ROLE_LABEL: Record<Role, string> = { admin: "관리자", user: "일반" };

export interface User {
  id: string;
  name: string;
  role: Role;
  defaultPw?: boolean; // 아직 처음 비밀번호(1234)를 쓰는 중
}

export interface UserRow {
  id: string;
  name: string;
  role: Role;
  at?: number; // 만든 시각 (ms)
}

export type Theme = "dark" | "light";

/** 즐겨찾기: 화면 + (그때의) 대상 + (종합 대시보드면) 칸 배치 */
export interface Fav {
  id: string;
  page: string;
  sel?: string; // 대상 ("all" | 계량기 id | "grp:...")
  board?: string; // 종합 대시보드 화면 id
  label: string;
}

/** 종합 대시보드 가운데 칸: 무엇을 어떤 그래프로 볼지 */
export type TileKind = "usage" | "power" | "demand" | "compare" | "share" | "kpi" | "measure";
export type ChartType = "bar" | "line" | "area" | "stack" | "donut" | "hbar";

export interface Tile {
  i: string; // 칸 id (배치용)
  target: string; // "all" | "top:1".."top:5" (오늘 사용량 n위 설비) | "grp:대분류>중분류>소분류" | 계량기 id
  kind: TileKind;
  chart?: ChartType;
  unit?: Unit; // 사용량: 1m 5m 15m 1h 1d 1M
  range?: string; // 단위별 범위 키 (lib/usage RANGES)
  // 격자 위치·크기 (12열 × 12행, 끌어서 옮기기·모서리 끌어서 크기 조절)
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Board {
  id: string;
  name: string;
  tiles: Tile[];
}

export interface Prefs {
  v: 1;
  theme?: Theme;
  home?: string; // 로그인 뒤 처음 보일 화면 (Page)
  nav?: "wide" | "narrow"; // 메뉴 펼침/접힘
  sel?: string; // 마지막으로 고른 대상
  favs?: Fav[];
  boards?: Board[]; // 종합 대시보드 화면들
  board?: string; // 지금 보는 화면 id
}

export interface Session {
  user: User;
  prefs: Prefs;
}

export class AuthError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

/** 로그인·사용자 관리. Cloudflare 사이트(server)와 PC·예시(local) 두 가지 구현 (lib/auth.ts) */
export interface AuthApi {
  readonly kind: "server" | "local";
  /** 로그인된 상태면 사용자와 설정, 아니면 null */
  me(): Promise<Session | null>;
  /** 실패하면 AuthError (메시지는 화면에 그대로 보여 줄 한국어) */
  login(id: string, pw: string): Promise<Session>;
  logout(): Promise<void>;
  savePrefs(p: Prefs): Promise<void>;
  changePassword(oldPw: string, newPw: string): Promise<void>;
  // 관리자 전용
  listUsers(): Promise<UserRow[]>;
  /** isNew 면 pw 필수. 기존 사용자는 pw 를 주면 비밀번호 초기화 */
  saveUser(u: { id: string; name: string; role: Role; pw?: string }, isNew: boolean): Promise<void>;
  deleteUser(id: string): Promise<void>;
}

export const USER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,19}$/;
export const PW_MIN = 6;
export const DEFAULT_ADMIN = { id: "admin", pw: "1234", name: "관리자" } as const;
/** 처음 로그인할 때(_users 가 비어 있을 때) admin 과 함께 만드는 일반 사용자 */
export const DEFAULT_USER = { id: "test", pw: "1234", name: "일반 사용자" } as const;
export const PREFS_MAX_BYTES = 60_000;

/** 서버·저장소에서 읽은 값을 형식에 맞게 정리 (모르는 값은 버림) */
export function cleanPrefs(x: unknown): Prefs {
  const p: Prefs = { v: 1 };
  if (!x || typeof x !== "object") return p;
  const o = x as Record<string, unknown>;
  if (o.theme === "dark" || o.theme === "light") p.theme = o.theme;
  if (typeof o.home === "string") p.home = o.home;
  if (o.nav === "wide" || o.nav === "narrow") p.nav = o.nav;
  if (typeof o.sel === "string") p.sel = o.sel;
  if (Array.isArray(o.favs)) p.favs = o.favs.filter((f) => f && typeof f.page === "string" && typeof f.label === "string" && typeof f.id === "string");
  if (Array.isArray(o.boards)) {
    p.boards = o.boards
      .filter((b) => b && typeof b.id === "string" && typeof b.name === "string" && Array.isArray(b.tiles))
      .map((b) => ({ ...b, tiles: (b.tiles as Tile[]).filter((t) => t && typeof t.i === "string" && typeof t.kind === "string" && typeof t.target === "string" && [t.x, t.y, t.w, t.h].every((n) => Number.isFinite(n))) }));
  }
  if (typeof o.board === "string") p.board = o.board;
  return p;
}
