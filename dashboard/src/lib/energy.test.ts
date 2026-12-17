import { describe, expect, it } from "vitest";
import fs from "node:fs";
import vm from "node:vm";
import { detectMode, demandOf, hourlyOf, mergeSummaries, projected, summarize, toSeries, unbalance, powerFactor } from "./energy";
import { addDays, dateStartTs, dow, kstDate, kstHM, monthLast } from "./kst";
import type { DayLog, LogRec } from "./types";
import { type ClockHist, detectOffset, deviceDates, mergeRec, nextEntry, offsetAt, remap } from "./clock";

// Shelly 스크립트의 날짜 함수와 결과가 같은지 확인
const ctx: Record<string, unknown> = {
  Shelly: { getDeviceInfo: () => ({ id: "t" }), getComponentConfig: () => null, getComponentStatus: () => null, call: () => {} },
  Timer: { set: () => 0 }, Script: { storage: { getItem: () => null, setItem: () => {} } }, print: () => {}, JSON, Math,
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL("../../../shelly/shelly_firebase.js", import.meta.url), "utf8"), ctx);
const shellyDate = ctx.kstDate as (ts: number) => string;
const shellyHM = ctx.kstHM as (ts: number) => string;

const DATE = "2026-12-16";
function rec(min: number, w: number, extra: Partial<LogRec> = {}): LogRec {
  const e = (w / 60);
  return {
    ts: dateStartTs(DATE) + min * 60, e, ea: e / 3, eb: e / 3, ec: e / 3, q: e * 0.5, pmax: w,
    va: 220, vb: 221, vc: 219, ia: 10, ib: 10, ic: 10, ...extra,
  };
}
function dayLog(fn: (min: number) => number | null): DayLog {
  const log: DayLog = {};
  for (let m = 0; m < 1440; m++) {
    const w = fn(m);
    if (w === null) continue;
    const r = rec(m, w);
    log[kstHM(r.ts)] = r;
  }
  return log;
}

describe("한국시간 날짜", () => {
  it("Shelly 스크립트 kstDate/kstHM 과 같음", () => {
    for (let ts = 1767225600 - 86400 * 3; ts < 1767225600 + 86400 * 400; ts += 3607 * 7) {
      expect(kstDate(ts)).toBe(shellyDate(ts));
      expect(kstHM(ts)).toBe(shellyHM(ts));
    }
  });
  it("날짜 계산", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(monthLast("2028-02")).toBe("2028-02-29");
    expect(dow("2026-12-17")).toBe(4); // 목요일
    expect(kstDate(dateStartTs("2026-12-17"))).toBe("2026-12-17");
    expect(kstHM(dateStartTs("2026-12-17"))).toBe("0000");
  });
});

describe("하루 요약", () => {
  it("일정 부하 60kW: 하루 1440kWh, 15분 수요 60kW, 부하율 100%", () => {
    const s = summarize(toSeries(DATE, dayLog(() => 60000)), true);
    expect(s.n).toBe(1440);
    expect(s.kwh).toBeCloseTo(1440, 2);
    expect(s.pk).toBeCloseTo(60, 3);
    expect(s.bl).toBeCloseTo(60, 3);
    expect(s.m).toBe("f".repeat(96));
    expect(s.pf).toBeCloseTo(1 / Math.sqrt(1.25), 3);
    expect(s.ub).toBe(0);
    expect(s.vavg).toEqual([220, 221, 219]);
    expect(hourlyOf(s)[5]).toBeCloseTo(60, 3);
  });

  it("14:00~14:15 만 120kW -> 최대수요 그 구간", () => {
    const s = summarize(toSeries(DATE, dayLog((m) => (m >= 840 && m < 855 ? 120000 : 30000))), true);
    expect(s.pki).toBe(56);
    expect(s.pk).toBeCloseTo(120, 3);
  });

  it("빠진 분이 있는 구간은 수요전력 계산에서 제외 (0으로 채우지 않음)", () => {
    const s = summarize(toSeries(DATE, dayLog((m) => (m >= 600 && m < 610 ? null : m >= 600 && m < 615 ? 200000 : 10000))), true);
    expect(s.n).toBe(1430);
    expect(s.m[40]).toBe("5");
    expect(s.pki).not.toBe(40); // 5분만 있는 구간은 최대수요 후보가 아님
    expect(demandOf(s)[40]).toBeNull();
    expect(demandOf(s, false)[40]).not.toBeNull();
  });

  it("e 가 누적값이면 차분으로 바꿔 계산", () => {
    const log: DayLog = {};
    let acc = 1_000_000;
    for (let m = 0; m < 1440; m++) {
      acc += 1000; // 1분에 1kWh = 60kW
      const r = rec(m, 0);
      log[kstHM(r.ts)] = { ...r, e: acc, ea: acc / 3, eb: acc / 3, ec: acc / 3, q: 0 };
    }
    expect(detectMode(Object.values(log))).toBe("cumulative");
    const s = summarize(toSeries(DATE, log), true);
    expect(s.mode).toBe("c");
    expect(s.kwh).toBeCloseTo(1439, 1); // 첫 분은 앞 값이 없어 알 수 없음
  });

  it("변동하는 1분 사용량은 interval 로 판단", () => {
    const log = dayLog((m) => 30000 + 20000 * Math.sin(m / 7));
    expect(detectMode(Object.values(log))).toBe("interval");
  });

  it("두 계량기 합산", () => {
    const a = summarize(toSeries(DATE, dayLog(() => 60000)), true);
    const b = summarize(toSeries(DATE, dayLog((m) => (m < 720 ? 30000 : null))), true);
    const t = mergeSummaries([a, b])!;
    expect(t.kwh).toBeCloseTo(1440 + 360, 2);
    expect(t.m).toBe("f".repeat(96)); // 한 계량기가 끊겨도 나머지 계량기 값은 보여 줌
    expect(t.miss!.slice(0, 48)).toEqual(new Array(48).fill(0));
    expect(t.miss!.slice(48)).toEqual(new Array(48).fill(1)); // 오후는 b 없이 a만의 합
    expect(t.d[60]).toBeCloseTo(a.d[60], 6);
    expect(t.pk).toBeCloseTo(90, 3);
  });
});

// 실기기(2026-12-17) 기록에서 본 특성을 흉내 낸 가짜 데이터 — 실제 측정값은 공개 저장소에 넣지 않음
// 특성: e는 분마다 오르내림(1분 사용량), q=0
describe("실기기 특성 재현 (가짜 데이터)", () => {
  const log: DayLog = {};
  for (let k = 0; k < 10; k++) {
    const ts = dateStartTs(DATE) + (14 * 60 + 45 + k) * 60;
    const w = [40, 55, 70, 90, 120, 80, 60, 75, 85, 100][k]; // 상별 1분 사용량 Wh
    const amp = [6, 18, 6, 7, 12, 26, 15, 9, 16, 22][k]; // 상별 평균 전류 A (사용량에 비해 작게 기록됨)
    log[kstHM(ts)] = { ts, e: w * 3, ea: w, eb: w, ec: w, q: 0, pmax: w * 3 * 60 * 1.6, va: 225, vb: 226, vc: 224, ia: amp, ib: amp, ic: amp };
  }
  const s = summarize(toSeries(DATE, log), false);
  it("e는 1분 사용량으로 판정", () => {
    expect(s.mode).toBe("i");
    expect(s.n).toBe(10);
    expect(s.kwh).toBeCloseTo(2.325, 3);
  });
  it("q=0 이면 역률 없음", () => {
    expect(s.kvarh).toBe(0);
    expect(s.pf).toBeUndefined();
  });
});

describe("전력 품질 계산", () => {
  it("불평형률·역률", () => {
    expect(unbalance(10, 10, 10)).toBe(0);
    expect(unbalance(12, 9, 9)).toBeCloseTo(20, 5);
    expect(powerFactor(100, 0)).toBeNull(); // q 미기록(실기기 q=0)이면 계산하지 않음
    expect(powerFactor(80, 60)).toBeCloseTo(0.8, 5);
    expect(powerFactor(0, 10)).toBeNull();
  });
});

describe("합산 (가짜 데이터)", () => {
  const T0 = 1_800_000_000 - (1_800_000_000 % 60);
  const mk = (i: number, e: number) => ({ ts: T0 + i * 60, e, ea: e / 3, eb: e / 3, ec: e / 3, q: 0, pmax: 0, va: 220, vb: 220, vc: 220, ia: 10, ib: 10, ic: 10 });
  const log: Record<string, ReturnType<typeof mk>> = {};
  for (let i = 0; i < 30; i++) log[String(1000 + i)] = mk(i, 100);
  it("합산: 그날 기록이 없는 계량기는 합계에서 뺌", () => {
    const full = summarize(toSeries("2027-01-15", log as DayLog), true);
    const empty = summarize(toSeries("2027-01-15", {}), true);
    const t = mergeSummaries([full, empty])!;
    expect(t.pk).toBeCloseTo(full.pk!, 6);
  });
});

describe("계량기 시계(시간대) 자동 보정", () => {
  const now = Date.UTC(2026, 11, 17, 6, 15, 0); // KST 15:15
  const up = now - 30_000;
  it("정상 계량기는 0", () => {
    expect(detectOffset({ ts: up / 1000 - 90, up }, now)).toBe(0);
  });
  it("9시간 늦은 계량기 감지 (#7 사례)", () => {
    expect(detectOffset({ ts: up / 1000 - 9 * 3600 - 90, up }, now)).toBe(32400);
  });
  it("애매한 차이(밀린 전송 2시간 반)는 판단 안 함", () => {
    expect(detectOffset({ ts: up / 1000 - 9000, up }, now)).toBeNull();
  });
  it("다른 정시 차이(3시간 빠름)도 계량기별로 감지", () => {
    expect(detectOffset({ ts: up / 1000 + 3 * 3600 - 150, up }, now)).toBe(-3 * 3600);
  });
  it("오래된 수신(15분 넘음)은 판단 안 함", () => {
    expect(detectOffset({ ts: up / 1000 - 90, up: now - 20 * 60_000 }, now)).toBeNull();
  });
  it("보정 이력: 처음 발견은 모든 기록, 시계가 맞춰진 뒤는 새 기록만", () => {
    const raw = up / 1000 - 32400 - 90;
    const e1 = nextEntry(undefined, raw, 32400)!;
    expect(e1).toEqual([0, 32400]);
    const fixedRaw = up / 1000 + 3 * 3600 - 90; // 3시간 뒤 시계가 맞춰짐
    const e2 = nextEntry([e1], fixedRaw, 0)!;
    expect(offsetAt([e1, e2], raw + 600)).toBe(32400); // 맞춰지기 전 기록
    expect(offsetAt([e1, e2], fixedRaw)).toBe(0); // 맞춰진 뒤 기록
  });
  it("기기 06:01 기록은 실제 15:01 로 옮겨짐", () => {
    const hist: [number, number][] = [[0, 32400]];
    const devTs = dateStartTs("2026-12-17") + 6 * 3600 + 60;
    const raw = { "0601": { ts: devTs, e: 1, ea: 0, eb: 0, ec: 0, q: 0, pmax: 0, va: 0, vb: 0, vc: 0, ia: 0, ib: 0, ic: 0 } };
    expect(deviceDates("2026-12-17", hist)).toEqual(["2026-12-16", "2026-12-17"]);
    const out = remap("2026-12-17", [{}, raw], hist);
    expect(Object.keys(out)).toEqual(["1501"]);
    expect(out["1501"].ts).toBe(devTs + 32400);
  });
});

describe("기기 시간대 직접 지정 (가짜 시각)", () => {
  const winter = Date.UTC(2027, 0, 15, 6, 0) / 1000; // 1월
  const summer = Date.UTC(2027, 6, 15, 6, 0) / 1000; // 7월
  it("영국: 겨울 9시간, 여름(서머타임) 8시간 보정", () => {
    expect(offsetAt([[0, "Europe/London"]], winter)).toBe(9 * 3600);
    expect(offsetAt([[0, "Europe/London"]], summer)).toBe(8 * 3600);
  });
  it("한국으로 지정하면 보정 없음, 중부유럽 겨울 8시간", () => {
    expect(offsetAt([[0, "Asia/Seoul"]], winter)).toBe(0);
    expect(offsetAt([[0, "Europe/Berlin"]], winter)).toBe(8 * 3600);
  });
  it("영국 시간대 기록을 한국 날짜로 옮김", () => {
    const ts = Date.UTC(2027, 0, 14, 21, 30) / 1000; // 기기 기준 2027-01-15 06:30 (KST 환산)
    const raw = { [kstHM(ts)]: { ts, e: 1, ea: 1, eb: 0, ec: 0, q: 0, pmax: 60, va: 220, vb: 220, vc: 220, ia: 1, ib: 1, ic: 1 } };
    const out = remap("2027-01-15", [raw], [[0, "Europe/London"]]);
    expect(Object.keys(out)).toEqual(["1530"]);
  });
});

describe("직접 고른 시간대 뒤에 기기 시계가 한국시간으로 바뀐 경우", () => {
  it("새 기록부터 보정 0, 옛 기록은 그대로 +9시간", () => {
    const hist: ClockHist = [[0, "Europe/London"]];
    const oldRaw = Date.UTC(2026, 11, 16, 21, 30) / 1000; // 기기 시계가 9시간 늦던 때 (실제 12/17 15:30 KST)
    const newRaw = Date.UTC(2026, 11, 17, 7, 39) / 1000; // 시계가 맞은 뒤 (실제 12/17 16:39 KST)
    const add = nextEntry(hist, newRaw, 0)!;
    expect(add[1]).toBe(0);
    const next: ClockHist = [...hist, add];
    expect(offsetAt(next, oldRaw)).toBe(9 * 3600);
    expect(offsetAt(next, newRaw)).toBe(0);
    expect(offsetAt(next, Date.UTC(2026, 11, 17, 6, 1) / 1000)).toBe(0); // 15:01 KST 새 기록
  });
});


describe("일부 분만 기록된 구간 환산 (그래프용)", () => {
  // 60kW 일정 부하 = 1분 1000Wh
  const day = (mins: number[]) => { const log: DayLog = {}; for (const m of mins) log[kstHM(dateStartTs(DATE) + m * 60)] = rec(m, 60000); return summarize(toSeries(DATE, log), false); };
  it("15분 구간: 5분 기록 ×3, 10분 ×1.5, 15분 그대로", () => {
    const s = day([...Array.from({ length: 5 }, (_, k) => k), ...Array.from({ length: 10 }, (_, k) => 15 + k), ...Array.from({ length: 15 }, (_, k) => 30 + k)]);
    const p = projected([s], 1);
    expect(p.v[0]).toBeCloseTo(15, 6); // 5kWh × 3
    expect(p.v[1]).toBeCloseTo(15, 6); // 10kWh × 1.5
    expect(p.v[2]).toBeCloseTo(15, 6);
    expect(p.scaled.slice(0, 3)).toEqual([true, true, false]);
    expect(p.v[3]).toBeNull();
    expect(s.kwh).toBeCloseTo(30, 6); // 하루 합계는 실측 그대로
  });
  it("계량기마다 따로 환산한 뒤 더함 (한 대는 15분, 한 대는 5분)", () => {
    const a = day(Array.from({ length: 15 }, (_, k) => k)), b = day(Array.from({ length: 5 }, (_, k) => k));
    expect(projected([a, b], 1).v[0]).toBeCloseTo(30, 6); // 15 + 5×3
  });
  it("시간 단위: 30분 기록 ×2", () => {
    const p = projected([day(Array.from({ length: 30 }, (_, k) => k))], 4);
    expect(p.v[0]).toBeCloseTo(60, 6);
    expect(p.scaled[0]).toBe(true);
  });
});

describe("시계가 한 분 중간에 바뀌어 같은 분이 두 조각으로 기록된 경우", () => {
  // 실제로 있었던 모양(값은 가짜): 15:01 에 한국→영국으로 바뀌고 15:30 에 영국→한국으로 돌아옴.
  // 기기 기록 이름: "1501"(한국, 앞 조각) "0601"(영국, 뒤 조각) … "0630"(영국, 앞 조각) "1530"(한국, 뒤 조각) "1531"
  const D = "2026-12-17";
  const at = (hm: string) => dateStartTs(D) + Number(hm.slice(0, 2)) * 3600 + Number(hm.slice(2)) * 60;
  const r = (hm: string, e: number, pmax: number, va = 220): LogRec => ({ ts: at(hm), e, ea: e / 2, eb: e / 4, ec: e / 4, q: 0, pmax, va, vb: va, vc: va, ia: 10, ib: 10, ic: 10 });
  const raw: DayLog = { "0601": r("0601", 80, 9000), "0602": r("0602", 200, 15000), "0630": r("0630", 110, 20000, 230), "1501": r("1501", 40, 12000), "1530": r("1530", 60, 14000, 210), "1531": r("1531", 180, 13000) };
  const hist: ClockHist = [[0, 32400], [at("1200"), 0]]; // 12:00(기기 시각) 이후 기록은 보정 없음
  const out = remap(D, [raw], hist);
  it("두 조각을 더해 한 분으로 (버리지 않음)", () => {
    expect(Object.keys(out).sort()).toEqual(["1501", "1502", "1530", "1531"]);
    expect(out["1501"].e).toBeCloseTo(120);
    expect(out["1530"].e).toBeCloseTo(170);
    expect(out["1530"].ea).toBeCloseTo(85);
    expect(out["1502"].e).toBe(200);
    const total = Object.values(out).reduce((a, x) => a + x.e, 0);
    expect(total).toBeCloseTo(80 + 200 + 110 + 40 + 60 + 180); // 하루 합계는 원본 합과 같음
  });
  it("최대전력은 큰 값, 전압은 전력량 비율 가중 평균, 시각은 그 분 시작", () => {
    expect(out["1501"].pmax).toBe(12000);
    expect(out["1530"].pmax).toBe(20000);
    expect(out["1530"].va).toBeCloseTo((230 * 110 + 210 * 60) / 170);
    expect(out["1530"].ts).toBe(at("1530"));
  });
  it("같은 기록이 두 번 들어오면 합치지 않음", () => {
    const one = r("1531", 180, 13000);
    const o2 = remap(D, [{ "1531": one }, { "1531": one }], undefined);
    expect(o2["1531"].e).toBe(180);
    expect(mergeRec(one, one).e).toBe(360); // 직접 합치면 더해짐 (remap 은 원래 시각이 같으면 안 합침)
  });
});
