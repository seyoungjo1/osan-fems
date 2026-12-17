// Firebase에 실제로 저장되는 구조 (README 4장 / shelly/shelly_firebase.js 와 같음)

/** fems/{SECRET}/{METER_ID}/log/{YYYY-MM-DD}/{HHMM} — 1분 기록 */
export interface LogRec {
  ts: number; // 기록 시작 시각 (UTC 초)
  e: number; // 1분 사용 전력량 합계 (Wh)
  ea: number; eb: number; ec: number; // 상별 사용 전력량 (Wh)
  q: number; // 지상 무효전력량 (VARh)
  pmax: number; // 상별 최대 유효전력의 합 (W, 참고용)
  va: number; vb: number; vc: number; // 상별 평균 전압 (V)
  ia: number; ib: number; ic: number; // 상별 평균 전류 (A)
}

/** fems/{SECRET}/{METER_ID}/latest */
export interface Latest {
  ts?: number; // 마지막 1분 기록 시각 (UTC 초)
  name?: string | null; // Shelly Device name (설치 위치)
  p?: number | null; // 현재 합계 유효전력 (W)
  e_total?: number | null; // 누적 사용 전력량 (Wh)
  up?: number; // Firebase 서버 수신 시각 (ms)
}

export type DayLog = Record<string, LogRec>; // HHMM -> 기록

export type EnergyMode = "interval" | "cumulative";

export type MeterStatus = "online" | "delayed" | "offline" | "nodata";

/**
 * 계량기 ↔ 설비 매핑. fems/{SECRET}/_meta/meters/{METER_ID} 에 저장 (대시보드 "설비 매핑" 화면에서 입력).
 * Shelly 기기 이름(latest.name)보다 우선함. 모든 항목 선택.
 */
export interface MeterInfo {
  name?: string; // 표시 이름 (예: 1공장 프레스 라인)
  g1?: string; // 대분류 (예: 1공장)
  g2?: string; // 중분류 (예: 프레스 라인)
  g3?: string; // 소분류 (예: 유압 설비)
  panel?: string; // 분전반·차단기 (예: MCC-3 / 3번 차단기)
  note?: string; // 메모 (설치일, 교체 이력 등)
  prev?: string; // 이 기기가 교체한 옛 계량기 ID
  order?: number; // 표시 순서 (작을수록 위)
  hidden?: boolean; // 화면 목록에서 숨김 (철거·시험용)
}

export interface Meter {
  id: string;
  info?: MeterInfo;
  name: string; // 매핑 이름 > latest.name > id
  color: string; // 계량기별 고정 색 (모든 화면에서 동일)
  colorIndex: number;
  latest: Latest | null; // ts 는 시계 보정 후 값
  status: MeterStatus;
  off?: number; // 기기 시계 보정(초). 0이면 정상, 32400 = 기기 시계가 9시간 늦어 대시보드가 더함
  clockObs?: { off: number; since: number; last: number }; // 아직 보정 안 한 시계 차이 (처음·마지막으로 본 수신 시각 ms)
}

/**
 * 하루 요약. 대시보드가 원본 1분 기록(log)으로 계산해
 * fems/{SECRET}/_daily/{METER_ID}/{YYYY-MM-DD} 에 저장 (한 번 계산하면 다시 내려받지 않음).
 * 값이 없으면 Firebase가 항목을 지우므로 대부분 선택 항목.
 */
export interface DaySummary {
  v: number; // 요약 형식 버전
  n: number; // 기록된 분 수 (최대 1440)
  kwh: number; // 하루 사용량 (kWh)
  kvarh: number; // 지상 무효전력량 (kvarh)
  d: number[]; // 15분 구간별 사용량 (kWh) 96개. 수요전력(kW) = d × 4
  m: string; // 15분 구간별 기록된 분 수, 16진수 한 글자씩 96자 ("f" = 15분 모두 있음)
  pk?: number; // 15분 최대수요 (kW) — 15분이 모두 기록된 구간만
  pki?: number; // 최대수요 구간 번호 (0~95)
  bl?: number; // 기저부하 = 15분 수요의 최솟값 (kW)
  ph: number[]; // 상별 사용량 [A,B,C] (kWh)
  vmin?: number[]; vavg?: number[]; vmax?: number[]; // 상별 전압 (V)
  iavg?: number[]; imax?: number[]; // 상별 전류 (A)
  ub?: number; // 평균 전류 불평형률 (%)
  pf?: number; // 하루 역률 (유효·지상 무효 전력량 기준). q가 기록되지 않으면 없음
  mode: "i" | "c"; // e 해석 방식: i=1분 사용량, c=누적값을 차분
  fin: boolean; // 확정 여부 (false면 나중에 다시 계산)
  at: number; // 계산 시각 (ms)
  miss?: number[]; // 합계 전용: 15분 구간별로 기록이 없던 계량기 수
}

export interface AppConfig {
  dbUrl: string;
  secret: string;
  title?: string;
  demo?: boolean;
  server?: boolean; // Cloudflare 사이트 (같은 주소의 Worker가 비밀 문자열을 붙여 전달, 로그인은 Worker가 확인)
}
