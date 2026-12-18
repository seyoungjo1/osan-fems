// 모의 Firebase Realtime Database (REST) — 대시보드 개발·시연용
//
//   node tools/mock-firebase.mjs            # http://localhost:9000 , 비밀 문자열 DEMO
//   PORT=9100 DAYS=60 node tools/mock-firebase.mjs
//   DATA=내려받은.json node tools/mock-firebase.mjs   # Firebase에서 내보낸 JSON을 그대로 띄움 (가짜 생성 안 함)
//
// 1분 기록은 shelly/shelly_firebase.js 의 pack()·kstDate()·kstHM() 을 그대로 불러서 만든다.
// 즉 실제 Shelly가 Firebase에 쓰는 것과 같은 모양이다. 값(부하 패턴)만 가짜.
// 지원: GET(shallow, orderBy="$key", startAt, endAt), PUT, PATCH, POST+X-HTTP-Method-Override, DELETE
//       조건부 쓰기: GET 에 X-Firebase-ETag: true → 응답 헤더 ETag (없는 자리는 "null_etag"),
//                    PUT 에 if-match: <ETag> → 지금 값의 ETag 와 다르면 412 + 지금 값 + 지금 ETag (실제 Firebase 와 같은 방식)
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 9000);
const DAYS = Number(process.env.DAYS || 40);
const SECRET = process.env.SECRET || "DEMO";

// ---- Shelly 스크립트에서 변환 함수 가져오기 (타이머·통신은 막음) ----
const ctx = {
  Shelly: {
    getDeviceInfo: () => ({ id: "mock" }),
    getComponentConfig: () => null,
    getComponentStatus: () => null,
    call: () => {},
  },
  Timer: { set: () => 0 },
  Script: { storage: { getItem: () => null, setItem: () => {} } },
  print: () => {},
  JSON, Math,
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(HERE, "../shelly/shelly_firebase.js"), "utf8"), ctx);
const { pack, kstDate, kstHM } = ctx;

const KEYS = ["a", "b", "c"].flatMap((p) =>
  ["total_act_energy", "fund_act_energy", "total_act_ret_energy", "fund_act_ret_energy", "lag_react_energy", "lead_react_energy",
    "max_act_power", "min_act_power", "max_aprt_power", "min_aprt_power", "max_voltage", "min_voltage", "avg_voltage",
    "max_current", "min_current", "avg_current"].map((k) => p + "_" + k)).concat(["n_max_current", "n_min_current", "n_avg_current"]);
const KIDX = Object.fromEntries(KEYS.map((k, i) => [k, i]));

// ---- 결정적 난수 ----
function rnd(a, b = 0) {
  let x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return x - Math.floor(x);
}
const smooth = (t, a, b) => (t <= a ? 0 : t >= b ? 1 : (t - a) / (b - a));

// ---- 가상 계량기 4대 ----
const METERS = [
  { id: "shellypro3em-a8032ab10001", name: "1공장 프레스 라인", split: [0.36, 0.33, 0.31], pf: 0.84 },
  { id: "shellypro3em-a8032ab10002", name: "1공장 MCC-3", split: [0.34, 0.34, 0.32], pf: 0.9 },
  { id: "shellypro3em-a8032ab10003", name: "2공장 공기압축기", split: [0.33, 0.335, 0.335], pf: 0.86 },
  { id: "shellypro3em-a8032ab10004", name: "사무동", split: [0.47, 0.30, 0.23], pf: 0.95 },
];

/** 계량기 k의 ts(UTC 초) 1분 평균 전력(W) */
function powerW(k, ts) {
  const lt = ts + 9 * 3600;
  const day = Math.floor(lt / 86400);
  const h = (lt % 86400) / 3600;
  const dw = (day + 4) % 7; // 0=일
  const wk = dw >= 1 && dw <= 5;
  const sat = dw === 6;
  const m = Math.floor(lt / 60);
  const n = rnd(m, k) - 0.5;
  const work = wk ? smooth(h, 7.8, 8.3) - smooth(h, 17.5, 18) : sat ? smooth(h, 8, 8.5) - smooth(h, 12.5, 13) : 0;
  const lunch = h >= 12 && h < 13 ? 0.45 : 1;
  switch (k) {
    case 0: { // 프레스: 주간 큰 부하 + 평일 야간 일부 + 찍는 순간 변동
      const night = wk && (h >= 22 || h < 5) ? 0.35 : 0;
      const pulse = rnd(Math.floor(m / 3), 7) > 0.55 ? 1.18 : 0.92;
      return 6500 + (work * lunch + night) * 52000 * pulse + n * 2500;
    }
    case 1: { // MCC: 연속 공정, 하루 주기 완만
      return 26000 + 6000 * Math.sin(((h - 9) / 24) * 2 * Math.PI) + (wk ? 4000 : -3000) + n * 1500;
    }
    case 2: { // 공기압축기: 부하/무부하 반복, 작업 시간에 부하 비율 높음
      const duty = 0.15 + work * lunch * 0.65;
      const loaded = rnd(Math.floor(m / 4), 11 + k) < duty;
      return (loaded ? 37000 : 11000) * (work > 0 || loaded ? 1 : 0.4) + n * 800;
    }
    default: { // 사무동: 냉난방·조명 (겨울 아침 난방 피크)
      const occ = wk ? smooth(h, 8, 9) - smooth(h, 18.5, 19.5) : 0;
      const heat = wk && h >= 8 && h < 10 ? 6000 : 0;
      return 1800 + occ * (9000 + heat) + n * 400;
    }
  }
}

function makeRecord(k, ts) {
  const meter = METERS[k];
  let P = Math.max(0, powerW(k, ts));
  const lt = ts + 9 * 3600;
  const dayIdx = Math.floor(lt / 86400);
  // 전압: 220V 근처, 부하가 크면 조금 떨어짐. 프레스 라인은 특정 날 짧은 전압 강하
  const sag = k === 0 && dayIdx % 9 === 3 && Math.floor((lt % 86400) / 60) >= 615 && Math.floor((lt % 86400) / 60) < 619 ? 18 : 0;
  const v = {};
  const vals = new Array(KEYS.length).fill(0);
  ["a", "b", "c"].forEach((p, i) => {
    const Pp = P * meter.split[i];
    const volt = 221.5 - Pp / 9000 + (rnd(Math.floor(lt / 60), 20 + i) - 0.5) * 2.4 - sag;
    const pf = Math.min(0.99, meter.pf + (rnd(Math.floor(lt / 300), 30 + k) - 0.5) * 0.06 + (P < 8000 ? -0.08 : 0));
    const S = Pp / pf;
    const Q = Math.sqrt(Math.max(0, S * S - Pp * Pp));
    v[p] = { Pp, volt, cur: S / volt, Q };
    vals[KIDX[p + "_total_act_energy"]] = Pp / 60; // 1분 사용량 Wh (README 미검증 2: 1분 사용량으로 가정)
    vals[KIDX[p + "_lag_react_energy"]] = Q / 60;
    vals[KIDX[p + "_max_act_power"]] = Pp * 1.08;
    vals[KIDX[p + "_avg_voltage"]] = volt;
    vals[KIDX[p + "_avg_current"]] = S / volt;
  });
  const rec = pack(KIDX, vals);
  rec.ts = ts;
  return rec;
}

// ---- 데이터 생성 ----
const db = { fems: { [SECRET]: {} } };
const root = db.fems[SECRET];
const eTotal = METERS.map(() => 5_000_000);
const now0 = Math.floor(Date.now() / 1000);
const startTs = Math.floor((now0 + 9 * 3600) / 86400) * 86400 - 9 * 3600 - (DAYS - 1) * 86400; // DAYS일 전 0시(KST)
let genUpTo = startTs - 60;

/** 정전·통신 장애 흉내: 이 구간은 기록 없음 */
function missing(k, ts) {
  const daysAgo = Math.floor((now0 - ts) / 86400);
  const lt = (ts + 9 * 3600) % 86400;
  if (k === 1 && daysAgo === 9 && lt >= 10 * 3600 && lt < 12 * 3600) return true; // MCC 2시간 장애
  if (k === 2 && daysAgo === 3 && lt >= 14 * 3600 && lt < 14 * 3600 + 7 * 60) return true; // 압축기 7분
  return false;
}
const OFFLINE_K = 3; // 사무동: 최근 40분 통신 끊김
const offlineSince = () => Math.floor(Date.now() / 1000) - 40 * 60;

function generate(until) {
  for (let ts = genUpTo + 60; ts <= until; ts += 60) {
    METERS.forEach((m, k) => {
      if (missing(k, ts)) return;
      if (k === OFFLINE_K && ts >= offlineSince()) return;
      const rec = makeRecord(k, ts);
      eTotal[k] += rec.e;
      const node = (root[m.id] ??= { log: {} });
      ((node.log[kstDate(ts)] ??= {}))[kstHM(ts)] = rec;
      node.latest = {
        ts, name: m.name, p: Math.round(powerW(k, ts) * 1000) / 1000,
        e_total: Math.round(eTotal[k] * 1000) / 1000,
        up: (Math.ceil((ts + 60) / 300) * 300 + 25) * 1000,
      };
    });
    genUpTo = ts;
  }
}
// Shelly처럼 5분 경계 + 20초 뒤에 지난 5분치가 도착
const edge = () => Math.floor((Date.now() / 1000 - 20) / 300) * 300;
if (process.env.DATA) {
  // Firebase 콘솔 "JSON 내보내기" 결과({fems:{비밀:{계량기...}}}) 또는 계량기 묶음({계량기id:{latest,log}})
  const raw = JSON.parse(fs.readFileSync(process.env.DATA, "utf8"));
  const tree = raw.fems ? Object.values(raw.fems)[0] : raw;
  Object.assign(root, tree);
} else {
  generate(edge() - 60);
  setInterval(() => generate(edge() - 60), 15_000);
}

// ---- REST ----
function getNode(parts) {
  let n = db;
  for (const p of parts) { if (n == null || typeof n !== "object") return null; n = n[p]; }
  return n === undefined ? null : n;
}
/** 자리 값의 ETag (값이 같으면 같음). 없는 자리는 실제 Firebase 처럼 "null_etag" */
function etagOf(node) {
  return node === null || node === undefined ? "null_etag" : createHash("sha1").update(JSON.stringify(node)).digest("base64");
}
function setNode(parts, value) {
  let n = db;
  for (let i = 0; i < parts.length - 1; i++) { n[parts[i]] ??= {}; n = n[parts[i]]; }
  const last = parts[parts.length - 1];
  if (value === null) delete n[last]; else n[last] = value;
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,PUT,PATCH,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-HTTP-Method-Override, X-Firebase-ETag, If-Match");
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, "http://x");
  if (!url.pathname.endsWith(".json")) { res.writeHead(404); return res.end(); }
  const parts = decodeURIComponent(url.pathname.slice(1, -5)).split("/").filter(Boolean);
  // 보안 규칙 흉내: fems/{SECRET} 아래만 허용
  if (parts[0] !== "fems" || parts[1] !== SECRET) {
    res.writeHead(401, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "Permission denied" }));
  }
  let method = req.method;
  if (method === "POST" && req.headers["x-http-method-override"]) method = String(req.headers["x-http-method-override"]).toUpperCase();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const silent = url.searchParams.get("print") === "silent";
    const wantTag = req.headers["x-firebase-etag"] === "true";
    const send = (obj, tag) => {
      const h = tag ? { ETag: tag } : {};
      if (silent && method !== "GET") { res.writeHead(204, h); return res.end(); }
      res.writeHead(200, { "Content-Type": "application/json", ...h });
      res.end(JSON.stringify(obj));
    };
    if (method === "GET") {
      let node = getNode(parts);
      const tag = wantTag ? etagOf(node) : undefined;
      if (url.searchParams.get("shallow") === "true" && node && typeof node === "object") {
        node = Object.fromEntries(Object.keys(node).map((k) => [k, true]));
      }
      const ob = url.searchParams.get("orderBy");
      if (ob && node && typeof node === "object") {
        const sa = url.searchParams.get("startAt"), ea = url.searchParams.get("endAt");
        const s = sa ? JSON.parse(sa) : null, e = ea ? JSON.parse(ea) : null;
        node = Object.fromEntries(Object.entries(node).filter(([k]) => (s === null || k >= s) && (e === null || k <= e)));
      }
      return send(node, tag);
    }
    const val = body ? JSON.parse(body) : null;
    if (method === "PUT" && req.headers["if-match"] !== undefined) {
      // 조건부 쓰기: 읽은 뒤 다른 요청이 바꿨으면 412 (쓰지 않음)
      const cur = getNode(parts);
      if (req.headers["if-match"] !== etagOf(cur)) {
        res.writeHead(412, { "Content-Type": "application/json", ETag: etagOf(cur) });
        return res.end(JSON.stringify(cur));
      }
      setNode(parts, val);
      return send(val, etagOf(getNode(parts)));
    }
    if (method === "PUT") { setNode(parts, val); return send(val); }
    if (method === "PATCH") { for (const [k, v] of Object.entries(val || {})) setNode(parts.concat(k.split("/")), v); return send(val); }
    if (method === "DELETE") { setNode(parts, null); return send(null); }
    res.writeHead(405); res.end();
  });
});
server.listen(PORT, () => {
  console.log(`모의 Firebase: http://localhost:${PORT}  (비밀 문자열: ${SECRET}, ` + (process.env.DATA ? `파일 ${process.env.DATA}, 계량기 ${Object.keys(root).length}대)` : `${DAYS}일치, 계량기 ${METERS.length}대)`));
});
