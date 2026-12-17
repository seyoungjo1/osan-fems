// Firebase Realtime Database REST 클라이언트 (SDK 없이 fetch만 사용)
// 무료(Spark) 다운로드 한도(월 10GB)를 지키기 위해:
//  - 목록은 ?shallow=true 로 키만 받음
//  - 오늘 기록은 orderBy="$key"&startAt 으로 새로 생긴 분만 받음
//  - 지난 날은 _daily 요약만 받음 (원본은 요약이 없을 때 한 번만)
import type { AppConfig } from "./types";

export type Query = Record<string, string | number | boolean>;

export class FirebaseError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

export class Db {
  readonly base: string;
  /** 이번 세션에 받은 바이트 (본문 기준, 대략값) */
  downloaded = 0;
  requests = 0;
  onTraffic?: () => void;

  constructor(cfg: AppConfig) {
    this.base = cfg.dbUrl.replace(/\/+$/, "") + "/fems/" + encodeURIComponent(cfg.secret);
  }

  url(path: string, q?: Query): string {
    const p = path ? "/" + path.split("/").map(encodeURIComponent).join("/") : "";
    const qs = q
      ? "?" +
        Object.entries(q)
          .map(([k, v]) => {
            // orderBy/startAt/endAt/equalTo 는 JSON 문자열이어야 함
            const val = ["orderBy", "startAt", "endAt", "equalTo"].includes(k) && typeof v === "string" ? JSON.stringify(v) : String(v);
            return encodeURIComponent(k) + "=" + encodeURIComponent(val);
          })
          .join("&")
      : "";
    return this.base + p + ".json" + qs;
  }

  private async req<T>(method: string, path: string, body?: unknown, q?: Query): Promise<T> {
    const res = await fetch(this.url(path, q), {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const text = await res.text();
    this.downloaded += text.length;
    this.requests++;
    this.onTraffic?.();
    if (!res.ok) {
      let msg = text;
      try { msg = JSON.parse(text).error ?? text; } catch { /* 그대로 */ }
      throw new FirebaseError(res.status, `${res.status} ${msg}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  get<T>(path: string, q?: Query): Promise<T | null> {
    return this.req<T | null>("GET", path, undefined, q);
  }

  /** 키 목록만 (값은 받지 않음) */
  async keys(path: string): Promise<string[]> {
    const r = await this.get<Record<string, unknown>>(path, { shallow: true });
    return r && typeof r === "object" ? Object.keys(r).sort() : [];
  }

  /** 키 범위 조회 (색인 불필요) */
  range<T>(path: string, startAt?: string, endAt?: string): Promise<Record<string, T> | null> {
    const q: Query = { orderBy: "$key" };
    if (startAt !== undefined) q.startAt = startAt;
    if (endAt !== undefined) q.endAt = endAt;
    return this.get<Record<string, T>>(path, q);
  }

  put(path: string, value: unknown): Promise<unknown> {
    return this.req("PUT", path, value, { print: "silent" });
  }

  patch(path: string, value: Record<string, unknown>): Promise<unknown> {
    return this.req("PATCH", path, value, { print: "silent" });
  }

  del(path: string): Promise<unknown> {
    return this.req("DELETE", path, undefined, { print: "silent" });
  }
}

/** 기본은 ./config.json. 주소 끝에 ?config=demo 를 붙이면 ./config.demo.json (모의 서버 시연용) */
export async function loadConfig(): Promise<AppConfig> {
  // 한 파일(HTML) 빌드: 설정이 <script id="fems-config" type="application/json"> 안에 들어 있음
  const embedded = document.getElementById("fems-config")?.textContent?.trim();
  if (embedded && !embedded.startsWith("__")) return checkConfig(JSON.parse(embedded) as AppConfig);
  const name = new URLSearchParams(location.search).get("config");
  const file = name && /^[a-z0-9-]+$/.test(name) ? `./config.${name}.json` : "./config.json";
  const res = await fetch(file, { cache: "no-store" });
  if (!res.ok) throw new Error("config.json 을 찾을 수 없습니다 (HTTP " + res.status + ")");
  return checkConfig((await res.json()) as AppConfig);
}

function checkConfig(cfg: AppConfig): AppConfig {
  // Cloudflare 사이트: 같은 주소의 /fems/_/... 로 요청하면 서버(Worker)가 비밀 문자열을 붙여 Firebase로 전달
  if (cfg.dbUrl === "same-origin") cfg = { ...cfg, dbUrl: location.origin, server: true };
  if (!cfg.dbUrl || !cfg.secret || cfg.secret === "SECRET_HERE") throw new Error("config.json 의 dbUrl·secret 값을 확인하세요");
  return cfg;
}
