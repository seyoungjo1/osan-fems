// Shelly Pro 3EM -> Firebase Realtime Database
// - 본체가 1분마다 저장하는 기록(EMData)을 5분마다 묶어서 전송
// - 전송 실패 시 다음 회차에 빠진 구간부터 다시 전송 (본체 기록이 남아 있는 한)
// - Shelly 스크립트는 const, 화살표 함수, 함수 끌어올리기(hoisting)를 쓰지 않음

// ===== 설정 (여기만 바꾸세요) =====
let DB_URL   = "https://osan-fems-default-rtdb.asia-southeast1.firebasedatabase.app"; // Firebase 콘솔의 Realtime Database 주소
let SECRET   = "SECRET_HERE";               // 보안 규칙과 같은 문자열 (공개 저장소라 실제 값은 넣지 않음)
let METER_ID = "";                           // 비워 두면 기기 고유 ID(MAC 기반)를 자동 사용. 직접 정하려면 "m01" 처럼 입력
let SEND_SEC = 300;                          // 묶음 단위 5분
let WAIT_SEC = 20;                           // 정각 뒤 본체가 마지막 1분 기록을 저장할 때까지 기다림
let MAX_REC  = 5;                            // 한 번에 보낼 최대 기록 수 (요청 8KB 제한 대비)
let SSL_CA   = null;                         // null=기본 인증서 묶음(ca.pem), "user_ca.pem"=직접 올린 인증서, "*"=검증 끔(비권장)
// =================================

let KST = 9 * 3600;
let busy = false;
let DEV_NAME = null; // Shelly 웹 화면 Settings > Device name 에 적은 이름 (위치 구분용)
let lastTs = 0; // 마지막으로 보낸 1분 기록의 시작 시각 (UTC 초)

// 계량기 경로 이름 정하기: 직접 입력 > 기기 ID(예: shellypro3em-a1b2c3d4e5f6) > MAC
function initMeter() {
  let info = Shelly.getDeviceInfo();
  if (METER_ID === "") {
    if (info && info.id) METER_ID = info.id;
    else if (info && info.mac) METER_ID = info.mac;
  }
  let sc = Shelly.getComponentConfig("sys");
  if (sc && sc.device && sc.device.name) DEV_NAME = sc.device.name;
  print("METER_ID = " + METER_ID + ", 이름 = " + DEV_NAME);
}

function loadLast() {
  if (typeof Script !== "undefined" && Script.storage) {
    let v = Script.storage.getItem("last_ts");
    if (v) lastTs = JSON.parse(v);
  }
}

function saveLast() {
  if (typeof Script !== "undefined" && Script.storage) {
    Script.storage.setItem("last_ts", JSON.stringify(lastTs));
  }
}

function r3(x) {
  return Math.round(x * 1000) / 1000;
}

function pad2(n) {
  return (n < 10 ? "0" : "") + n;
}

// 유닉스 초 -> 한국시간 "YYYY-MM-DD" (Date 객체 대신 계산식 사용)
function kstDate(ts) {
  let z = Math.floor((ts + KST) / 86400) + 719468;
  let era = Math.floor(z / 146097);
  let doe = z - era * 146097;
  let yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  let y = yoe + era * 400;
  let doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  let mp = Math.floor((5 * doy + 2) / 153);
  let d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  let m = mp < 10 ? mp + 3 : mp - 9;
  if (m <= 2) y = y + 1;
  return y + "-" + pad2(m) + "-" + pad2(d);
}

// 유닉스 초 -> 한국시간 "HHMM" (그날 안에서 정렬되는 키)
function kstHM(ts) {
  let s = (ts + KST) % 86400;
  return pad2(Math.floor(s / 3600)) + pad2(Math.floor((s % 3600) / 60));
}

// 1분 기록 하나를 짧은 항목으로 변환
function pack(k, v) {
  function g(name) {
    let i = k[name];
    return i === undefined ? 0 : v[i];
  }
  let ea = g("a_total_act_energy"), eb = g("b_total_act_energy"), ec = g("c_total_act_energy");
  return {
    e:  r3(ea + eb + ec),                                                     // 1분 사용 전력량 합계 (Wh)
    ea: r3(ea), eb: r3(eb), ec: r3(ec),                                       // 상별 사용 전력량 (Wh)
    q:  r3(g("a_lag_react_energy") + g("b_lag_react_energy") + g("c_lag_react_energy")), // 지상 무효전력량 (VARh), 역률 계산용
    pmax: r3(g("a_max_act_power") + g("b_max_act_power") + g("c_max_act_power")),        // 상별 최대전력의 합 (W, 참고용)
    va: r3(g("a_avg_voltage")), vb: r3(g("b_avg_voltage")), vc: r3(g("c_avg_voltage")), // 평균 전압 (V)
    ia: r3(g("a_avg_current")), ib: r3(g("b_avg_current")), ic: r3(g("c_avg_current"))  // 평균 전류 (A)
  };
}

// EMData.GetData 응답 -> {업데이트 경로: 값}, 마지막 기록 시각
function buildUpdates(res) {
  let k = {};
  for (let i = 0; i < res.keys.length; i++) k[res.keys[i]] = i;
  let upd = {};
  let last = 0;
  let n = 0;
  for (let b = 0; b < res.data.length; b++) {
    let blk = res.data[b];
    for (let j = 0; j < blk.values.length; j++) {
      let ts = blk.ts + j * blk.period;
      if (ts <= lastTs) continue;
      let rec = pack(k, blk.values[j]);
      rec.ts = ts;
      upd["log/" + kstDate(ts) + "/" + kstHM(ts)] = rec;
      if (ts > last) last = ts;
      n++;
    }
  }
  return { upd: upd, last: last, n: n };
}

function sendToFirebase(upd, last, n) {
  let em = Shelly.getComponentStatus("em", 0);
  let ed = Shelly.getComponentStatus("emdata", 0);
  upd["latest"] = {
    ts: last,                                         // 마지막 1분 기록 시각 (UTC 초)
    name: DEV_NAME,                                   // 웹 화면에 적은 기기 이름 (설치 위치)
    p:  em ? r3(em.total_act_power) : null,           // 현재 합계 유효전력 (W)
    e_total: ed ? r3(ed.total_act) : null,            // 누적 사용 전력량 (Wh)
    up: { ".sv": "timestamp" }                        // Firebase 서버 수신 시각 (ms)
  };
  let body = JSON.stringify(upd);
  let url = DB_URL + "/fems/" + SECRET + "/" + METER_ID + ".json?print=silent";
  Shelly.call("HTTP.Request", {
    method: "POST",
    url: url,
    headers: { "X-HTTP-Method-Override": "PATCH" },
    body: body,
    ssl_ca: SSL_CA,
    timeout: 15
  }, function (r, ec, em2) {
    if (ec === 0 && r && r.code >= 200 && r.code < 300) {
      lastTs = last;
      saveLast();
      print("OK " + n + " records, last " + kstDate(last) + " " + kstHM(last) + " " + body.length + " bytes");
    } else {
      print("FAIL " + ec + " " + em2 + " " + (r ? r.code : "") + " " + (r && r.body ? r.body : ""));
    }
    busy = false;
  });
}

function tick() {
  if (busy) return;
  if (METER_ID === "") { print("METER_ID 없음"); return; }
  let sys = Shelly.getComponentStatus("sys");
  let now = sys ? sys.unixtime : null;
  if (!now) { print("시간 동기화 대기 중"); return; }

  let edge = Math.floor((now - WAIT_SEC) / SEND_SEC) * SEND_SEC; // 지난 5분 경계
  if (lastTs === 0) lastTs = edge - SEND_SEC - 60;                // 처음 실행: 직전 5분부터
  let from = lastTs + 60;
  if (from >= edge) return;                                       // 보낼 것 없음
  let to = from + MAX_REC * 60 - 1;
  if (to > edge - 1) to = edge - 1;

  busy = true;
  Shelly.call("EMData.GetData", { id: 0, ts: from, end_ts: to, add_keys: true }, function (res, ec, em2) {
    if (ec !== 0 || !res || !res.data) {
      print("GetData FAIL " + ec + " " + em2);
      busy = false;
      return;
    }
    let o = buildUpdates(res);
    if (o.n === 0) {
      // 이 구간에 기록이 없음 (전원 꺼짐 등) -> 건너뜀
      lastTs = to - 59;
      saveLast();
      busy = false;
      return;
    }
    sendToFirebase(o.upd, o.last, o.n);
  });
}

initMeter();
loadLast();
Timer.set(30 * 1000, true, tick);
tick();
