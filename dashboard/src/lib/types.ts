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

export interface Meter {
  id: string;
  name: string; // latest.name 이 없으면 id
  color: string; // 계량기별 고정 색 (모든 화면에서 동일)
  colorIndex: number;
  latest: Latest | null;
  status: MeterStatus;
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
  psr?: number; // 계측 일관성: (1분 사용량×60) ÷ (평균전압×평균전류) 의 중앙값. 정상이면 1 이하
  psx?: number; // 위 비율이 1.05를 넘는(물리적으로 불가능한) 상·분의 비율 (%)
  mode: "i" | "c"; // e 해석 방식: i=1분 사용량, c=누적값을 차분
  fin: boolean; // 확정 여부 (false면 나중에 다시 계산)
  at: number; // 계산 시각 (ms)
}

export interface AppConfig {
  dbUrl: string;
  secret: string;
  title?: string;
  demo?: boolean;
}
