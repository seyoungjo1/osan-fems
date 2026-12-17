// 색상 — dataviz 기준 팔레트 (색각 이상 대비 검증된 순서). 계량기 색은 순서대로 고정 배정, 순위로 바꾸지 않음.
export const SERIES_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
export const SERIES_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
export const OTHER = "#8a8a8a";

/** 9번째 계량기부터는 같은 색을 다시 쓰지 않고 회색(기타) — 이름·범례로 구분 */
export function meterColor(i: number, dark = isDark()): string {
  const p = dark ? SERIES_DARK : SERIES_LIGHT;
  return i < p.length ? p[i] : OTHER;
}

export function isDark(): boolean {
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark");
}

/** 상(A·B·C)은 계량기와 다른 의미라 별도 고정: 청·주황·청록 (첫 3색, 모든 쌍 검증됨) */
export function phaseColors(dark = isDark()) {
  const p = dark ? SERIES_DARK : SERIES_LIGHT;
  return [p[0], p[1], p[2]];
}

/** 크기(연속값) — 파랑 단일 색상 밝음→어두움 */
export const SEQ_BLUE = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"];

export const STATUS = { good: "#0aac23", warning: "#fbb315", serious: "#f18a59", critical: "#dc3c3d" };
