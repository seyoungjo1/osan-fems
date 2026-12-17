// Firebase 원본 전체 검증 — 대시보드 코드를 전혀 쓰지 않고 따로 계산함 (대시보드 계산이 맞는지 대조용)
//
// 사용:
//   node tools/verify-db.mjs                 dashboard/public/config.json 의 dbUrl·secret 으로 Firebase 에서 직접 받음
//   node tools/verify-db.mjs 내보낸파일.json  내보낸 JSON 으로 검사 (fems/{비밀} 아래 내용)
//
// 검사 기준은 Shelly 공식 문서(EMData.GetData)에 적힌 것만 씀:
//   - 1분 기록 = period(60초)마다 모은 값. 에너지 단위 Wh, 전력 W, 전압 V, 전류 A
//   - a/b/c_total_act_energy = 그 1분의 상별 유효전력량, a/b/c_max_act_power = 그 1분의 상별 최대 유효전력
// 스크립트(shelly/shelly_firebase.js)가 저장하는 방식:
//   e = ea+eb+ec, pmax = 상별 최대전력의 합, 키 = 기기 시각(ts)의 한국 날짜/HHMM
import fs from "node:fs";
import path from "node:path";

const KST = 9 * 3600;
const pad = (n) => String(n).padStart(2, "0");
const kstDate = (ts) => { const d = new Date((ts + KST) * 1000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
const kstHM = (ts) => { const d = new Date((ts + KST) * 1000); return pad(d.getUTCHours()) + pad(d.getUTCMinutes()); };
const kstTime = (ts) => kstDate(ts) + " " + kstHM(ts).replace(/(\d\d)(\d\d)/, "$1:$2");
const FIELDS = ["ts", "e", "ea", "eb", "ec", "q", "pmax", "va", "vb", "vc", "ia", "ib", "ic"];

async function load() {
  const file = process.argv[2];
  if (file) return JSON.parse(fs.readFileSync(file, "utf8"));
  const cfgPath = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "dashboard", "public", "config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const res = await fetch(`${cfg.dbUrl.replace(/\/+$/, "")}/fems/${encodeURIComponent(cfg.secret)}.json`);
  if (!res.ok) throw new Error("Firebase 읽기 실패 " + res.status);
  return await res.json();
}

function checkMeter(id, m, nowMs) {
  const issues = []; // [규칙, 위치, 내용]
  const days = {};
  const latest = m.latest;
  const log = m.log || {};
  let maxTs = 0;
  for (const [date, day] of Object.entries(log)) {
    const recs = [];
    for (const [hm, r] of Object.entries(day || {})) {
      const at = `${date}/${hm}`;
      const miss = FIELDS.filter((f) => typeof r?.[f] !== "number" || !isFinite(r[f]));
      if (miss.length) { issues.push(["항목 누락·숫자 아님", at, miss.join(",")]); continue; }
      if (r.ts % 60 !== 0) issues.push(["ts가 1분 단위 아님", at, String(r.ts)]);
      if (kstDate(r.ts) !== date || kstHM(r.ts) !== hm) issues.push(["키와 ts 불일치", at, `ts→${kstDate(r.ts)}/${kstHM(r.ts)}`]);
      const sum = r.ea + r.eb + r.ec;
      if (Math.abs(r.e - sum) > 0.0021) issues.push(["e ≠ ea+eb+ec", at, `${r.e} vs ${sum.toFixed(3)}`]);
      if (r.e < 0 || r.ea < 0 || r.eb < 0 || r.ec < 0) issues.push(["음수 사용량", at, `${r.ea}/${r.eb}/${r.ec}`]);
      // 평균은 최대를 넘을 수 없음: 그 1분 평균전력(e×60 W) ≤ 그 1분 상별 최대전력의 합(pmax)
      if (r.e * 60 > r.pmax * 1.001 + 1) issues.push(["1분 평균전력 > 1분 최대전력", at, `${(r.e * 60).toFixed(0)}W > ${r.pmax}W`]);
      for (const [k, v] of [["va", r.va], ["vb", r.vb], ["vc", r.vc]]) if (v !== 0 && (v < 180 || v > 260)) issues.push(["전압 범위 밖(180~260V)", at, `${k}=${v}`]);
      recs.push(r);
      if (r.ts > maxTs) maxTs = r.ts;
    }
    recs.sort((a, b) => a.ts - b.ts);
    let gaps = 0; const gapList = [];
    for (let i = 1; i < recs.length; i++) { const g = (recs[i].ts - recs[i - 1].ts) / 60 - 1; if (g > 0) { gaps += g; gapList.push(`${kstHM(recs[i - 1].ts)}→${kstHM(recs[i].ts)}`); } }
    // 직접 계산 (기기 시각 기준 시간·15분 구간)
    const hourly = {}, slot = {}, slotN = {};
    let wh = 0;
    for (const r of recs) {
      wh += r.e;
      const hm = kstHM(r.ts), h = hm.slice(0, 2), s = Math.floor((+hm.slice(0, 2) * 60 + +hm.slice(2)) / 15);
      hourly[h] = (hourly[h] || 0) + r.e;
      slot[s] = (slot[s] || 0) + r.e; slotN[s] = (slotN[s] || 0) + 1;
    }
    let peak = null;
    for (const s of Object.keys(slot)) if (slotN[s] === 15) { const kw = slot[s] / 1000 * 4; if (!peak || kw > peak.kw) peak = { kw, s: +s }; }
    days[date] = { n: recs.length, first: recs[0] && kstHM(recs[0].ts), last: recs.at(-1) && kstHM(recs.at(-1).ts), gaps, gapList, kwh: wh / 1000, hourly, peak };
  }
  // latest 검사
  const lat = {};
  if (!latest) issues.push(["latest 없음", "latest", ""]);
  else {
    if (latest.ts !== maxTs) issues.push(["latest.ts ≠ 마지막 기록 ts", "latest", `${latest.ts} vs ${maxTs}`]);
    if (typeof latest.up === "number") {
      lat.lagMin = (latest.up / 1000 - latest.ts) / 60; // 서버 수신 시각 - 기기 마지막 기록 시각 (분)
      lat.ageMin = (nowMs - latest.up) / 60000;
    }
    lat.p = latest.p; lat.e_total = latest.e_total; lat.name = latest.name;
  }
  return { issues, days, lat };
}

const db = await load();
const now = Date.now();
const ids = Object.keys(db).filter((k) => !k.startsWith("_"));
console.log(`검사 시각 ${kstTime(Math.floor(now / 1000))} KST, 계량기 ${ids.length}대, 파생 경로: ${Object.keys(db).filter((k) => k.startsWith("_")).join(", ") || "없음"}`);
let total = 0;
for (const id of ids) {
  const { issues, days, lat } = checkMeter(id, db[id], now);
  const n = Object.values(days).reduce((a, d) => a + d.n, 0);
  total += n;
  console.log(`\n== ${lat.name ?? ""} (${id.slice(0, 12)}…${id.slice(-4)})  1분 기록 ${n}건`);
  if (lat.lagMin !== undefined) {
    const lagH = lat.lagMin / 60;
    console.log(`  latest: 현재 ${lat.p} W, 누적 ${lat.e_total} Wh, 수신 ${lat.ageMin.toFixed(1)}분 전, 수신시각−기기기록시각 ${lat.lagMin.toFixed(1)}분` + (Math.abs(lagH) > 0.75 ? `  ← 기기 시계가 약 ${Math.round(lagH)}시간 다름` : ""));
  }
  for (const [date, d] of Object.entries(days)) {
    console.log(`  ${date} (기기 시각): ${d.n}건 ${d.first}~${d.last}, 빠진 분 ${d.gaps}${d.gapList.length ? " (" + d.gapList.slice(0, 5).join(", ") + ")" : ""}`);
    console.log(`    사용량 합계 ${d.kwh.toFixed(3)} kWh, 15분 최대수요 ${d.peak ? d.peak.kw.toFixed(2) + " kW (" + pad(Math.floor(d.peak.s / 4)) + ":" + pad((d.peak.s % 4) * 15) + "~)" : "없음(15분을 다 채운 구간 없음)"}`);
    console.log(`    시간별 kWh: ${Object.entries(d.hourly).sort().map(([h, v]) => `${h}시 ${(v / 1000).toFixed(3)}`).join(", ")}`);
  }
  const byRule = {};
  for (const [rule, at, msg] of issues) (byRule[rule] ||= []).push(`${at} ${msg}`);
  if (!issues.length) console.log("  규칙 위반: 없음");
  for (const [rule, list] of Object.entries(byRule)) console.log(`  규칙 위반 [${rule}] ${list.length}건: ${list.slice(0, 3).join(" / ")}${list.length > 3 ? " …" : ""}`);
}
console.log(`\n전체 1분 기록 ${total}건 검사 완료`);
