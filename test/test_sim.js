// Shelly 동작을 흉내 내서 스크립트를 검증 (node 로 실행)
const fs = require("fs");
const vm = require("vm");

const KEYS = ("a_total_act_energy,a_fund_act_energy,a_total_act_ret_energy,a_fund_act_ret_energy,a_lag_react_energy,a_lead_react_energy,a_max_act_power,a_min_act_power,a_max_aprt_power,a_min_aprt_power,a_max_voltage,a_min_voltage,a_avg_voltage,a_max_current,a_min_current,a_avg_current," +
  "b_total_act_energy,b_fund_act_energy,b_total_act_ret_energy,b_fund_act_ret_energy,b_lag_react_energy,b_lead_react_energy,b_max_act_power,b_min_act_power,b_max_aprt_power,b_min_aprt_power,b_max_voltage,b_min_voltage,b_avg_voltage,b_max_current,b_min_current,b_avg_current," +
  "c_total_act_energy,c_fund_act_energy,c_total_act_ret_energy,c_fund_act_ret_energy,c_lag_react_energy,c_lead_react_energy,c_max_act_power,c_min_act_power,c_max_aprt_power,c_min_aprt_power,c_max_voltage,c_min_voltage,c_avg_voltage,c_max_current,c_min_current,c_avg_current," +
  "n_max_current,n_min_current,n_avg_current").split(",");
if (KEYS.length !== 51) throw new Error("keys " + KEYS.length);

let now = Date.UTC(2026, 11, 17, 14, 58, 7) / 1000; // KST 23:58:07 -> 자정 넘김 시험
let storage = {};
let timers = [];
let db = {};           // 가짜 Firebase
let failNext = 0;
let maxReq = 0;
let logs = [];

function rec(ts) {      // 1분 기록 값: 결정적으로 생성
  const m = ts / 60;
  return KEYS.map((k, i) => +(((m % 7) + i * 0.137) % 50).toFixed(3) + (k.includes("energy") ? 10 : 0));
}

const Shelly = {
  getDeviceInfo() { return { id: "shellypro3em-a8032ab12345", mac: "A8032AB12345" }; },
  getComponentConfig(t) { return t === "sys" ? { device: { name: "1공장 MCC-3" } } : null; },
  getComponentStatus(t) {
    if (t === "sys") return { unixtime: Math.floor(now) };
    if (t === "em") return { total_act_power: 1234.5678 };
    if (t === "emdata") return { total_act: 987654.3219 };
    return null;
  },
  call(method, p, cb) {
    if (method === "EMData.GetData") {
      const vals = [];
      let start = Math.ceil(p.ts / 60) * 60;
      for (let t = start; t <= p.end_ts && t + 60 <= now; t += 60) vals.push(rec(t));
      const res = { keys: KEYS, data: vals.length ? [{ ts: start, period: 60, values: vals }] : [] };
      return setImmediate(() => cb(res, 0, ""));
    }
    if (method === "HTTP.Request") {
      const hdr = Object.entries(p.headers).map(([a, b]) => a + ": " + b + "\r\n").join("");
      const total = ("POST " + p.url + " HTTP/1.1\r\n").length + hdr.length + 120 + p.body.length;
      maxReq = Math.max(maxReq, total);
      if (total > 8192) throw new Error("8KB 초과: " + total);
      if (!("ssl_ca" in p)) throw new Error("ssl_ca 없음"); if (p.method !== "POST" || p.headers["X-HTTP-Method-Override"] !== "PATCH") throw new Error("method");
      if (!p.url.endsWith("/fems/TESTSECRET/shellypro3em-a8032ab12345.json?print=silent")) throw new Error("url " + p.url);
      if (failNext > 0) { failNext--; return setImmediate(() => cb(null, -1, "network down")); }
      const body = JSON.parse(p.body);
      for (const [path, v] of Object.entries(body)) db[path] = v; // PATCH 다중 경로
      return setImmediate(() => cb({ code: 204 }, 0, ""));
    }
    throw new Error("unknown " + method);
  }
};
const ctx = {
  Shelly,
  Timer: { set(ms, rep, fn) { timers.push(fn); return 1; } },
  Script: { storage: { getItem: k => storage[k] ?? null, setItem: (k, v) => { storage[k] = String(v); } } },
  print: (...a) => logs.push(a.join(" ")),
  JSON, Math
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + "/../shelly/shelly_firebase.js", "utf8").replace("SECRET_HERE", "TESTSECRET"), ctx);

const flush = () => new Promise(r => setTimeout(r, 5));
(async () => {
  await flush();
  const step = async (sec) => { for (let s = 0; s < sec; s += 30) { now += 30; timers[0](); await flush(); } };
  await step(600);                  // 10분 정상
  failNext = 3; await step(600);    // 통신 장애 (3회 실패)
  await step(1800);                 // 회복 후 30분
  const keys = Object.keys(db).filter(k => k.startsWith("log/")).sort();
  // 검증: 빠진 분 없음, 중복 없음
  const ts = keys.map(k => db[k].ts).sort((a, b) => a - b);
  for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] !== 60) throw new Error("누락 " + ts[i - 1] + "->" + ts[i]);
  const k0 = keys[0], kN = keys[keys.length - 1];
  // 값 검증: e = ea+eb+ec, 원본과 일치
  const r = rec(db[k0].ts);
  const exp = +(r[0] + r[16] + r[32]).toFixed(3);
  if (Math.abs(db[k0].e - exp) > 0.002) throw new Error("e 불일치");
  // 시각 키 검증
  const d = new Date((db[k0].ts + 9 * 3600) * 1000).toISOString();
  const want = "log/" + d.slice(0, 10) + "/" + d.slice(11, 13) + d.slice(14, 16);
  if (k0 !== want) throw new Error("키 " + k0 + " vs " + want);
  console.log(logs.join("\n"));
  console.log("기록", keys.length, "건:", k0, "~", kN);
  console.log("최대 요청 크기", maxReq, "bytes (한도 8192)");
  console.log("latest", JSON.stringify(db.latest));
  console.log("예시", k0, JSON.stringify(db[k0]));
})();
