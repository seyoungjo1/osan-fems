// 종합 대시보드 가운데 모듈 칸: 종류·그래프 형식·대상·기본 배치
// 격자 12열 × 12행. 기본 = 전체(2×2 사분면 중 왼쪽 위 한 칸) + 나머지 세 사분면을 위아래로 나눈 6칸
import type { Board, ChartType, Prefs, Tile, TileKind } from "../../lib/prefs";
import type { Meter } from "../../lib/types";
import { type Unit, DEFAULT_RANGE, RANGES } from "../../lib/usage";
import { buildTree, flatten, hasGroups, idsOf, isGroupSel, labelOf } from "../../lib/groups";

export const COLS = 12;
export const ROWS = 12; // 기본 배치가 화면 높이에 딱 맞는 행 수
export const MAX_TILES = 12;

export interface KindInfo {
  kind: TileKind;
  label: string;
  short: string;
  desc: string;
  charts: { value: ChartType; label: string }[];
  units?: Unit[]; // 고를 수 있는 단위 (사용량·전력)
}

export const KINDS: KindInfo[] = [
  { kind: "usage", label: "사용량 (kWh)", short: "사용량", desc: "1분~월별 단위 사용량. 일부 분만 기록된 구간은 구간 길이로 환산해 그림",
    charts: [{ value: "bar", label: "막대" }, { value: "line", label: "선" }, { value: "area", label: "면적" }, { value: "stack", label: "계량기별 누적" }],
    units: ["1m", "5m", "15m", "1h", "1d", "1M"] },
  { kind: "power", label: "전력 추이 (kW)", short: "전력", desc: "구간 평균 전력 (사용량 ÷ 시간)",
    charts: [{ value: "area", label: "면적" }, { value: "line", label: "선" }, { value: "bar", label: "막대" }, { value: "stack", label: "계량기별 누적" }],
    units: ["1m", "5m", "15m", "1h"] },
  { kind: "demand", label: "15분 수요 (오늘·어제)", short: "15분 수요", desc: "15분 평균 수요전력 오늘 vs 어제",
    charts: [{ value: "area", label: "면적" }, { value: "line", label: "선" }] },
  { kind: "compare", label: "시간별 비교 (오늘·어제·지난주)", short: "시간별 비교", desc: "오늘 막대, 어제·지난주 같은 요일 선",
    charts: [{ value: "bar", label: "막대+선" }, { value: "line", label: "선" }] },
  { kind: "share", label: "구성 비중 (오늘)", short: "비중", desc: "대상 아래 분류·설비별 오늘 사용량 비중 (설비 하나면 A·B·C상)",
    charts: [{ value: "donut", label: "도넛" }, { value: "hbar", label: "가로 막대" }] },
  { kind: "kpi", label: "숫자 요약", short: "숫자 요약", desc: "지금 전력·금일·어제 대비·이번 달·최대수요", charts: [] },
  { kind: "measure", label: "계측 추이 (최근 3시간)", short: "계측", desc: "1분 전력·상별 전압·전류", charts: [] },
];
export const kindInfo = (k: TileKind) => KINDS.find((x) => x.kind === k) ?? KINDS[0];

/** 칸 설정을 형식에 맞게 (단위·범위·그래프가 종류에 맞지 않으면 기본값) */
export function normTile(t: Tile): Tile {
  const ki = kindInfo(t.kind);
  const out: Tile = { ...t, kind: ki.kind };
  if (ki.charts.length && !ki.charts.some((c) => c.value === t.chart)) out.chart = ki.charts[0].value;
  if (!ki.charts.length) delete out.chart;
  if (ki.units) {
    const unit = ki.units.includes(t.unit as Unit) ? (t.unit as Unit) : ki.kind === "power" ? "1m" : "15m";
    out.unit = unit;
    out.range = RANGES[unit].some((r) => r.key === t.range) ? t.range : ki.kind === "power" && unit === "1m" ? "3h" : DEFAULT_RANGE[unit];
  } else { delete out.unit; delete out.range; }
  out.w = Math.max(2, Math.min(COLS, Math.round(t.w)));
  out.h = Math.max(2, Math.round(t.h));
  out.x = Math.max(0, Math.min(COLS - out.w, Math.round(t.x)));
  out.y = Math.max(0, Math.round(t.y));
  return out;
}

let seq = 0;
export const newTileId = () => "t" + Date.now().toString(36) + (seq++).toString(36);

/** 기본 배치: 전체(왼쪽 위 사분면) + 사용량 많은 설비 + 이것저것. 계량기가 적으면 설비 칸 대신 다른 보기로 채움 */
export function defaultTiles(meterCount: number): Tile[] {
  // 2×2 사분면 기준: 공장 전체 = 왼쪽 위 사분면(1/4), 나머지 세 사분면을 위아래 반씩 나눠 6칸
  const SPOTS = [[6, 0], [6, 3], [0, 6], [6, 6], [0, 9], [6, 9]];
  const at = (k: number) => ({ x: SPOTS[k][0], y: SPOTS[k][1], w: 6, h: 3 });
  const six: Omit<Tile, "i" | "x" | "y" | "w" | "h">[] = [];
  for (let n = 1; n <= Math.min(2, meterCount); n++) six.push({ target: `top:${n}`, kind: "usage", chart: "bar", unit: "15m", range: "1d" });
  six.push({ target: "all", kind: "compare", chart: "bar" });
  six.push({ target: "all", kind: "share", chart: "donut" });
  six.push({ target: "all", kind: "power", chart: "area", unit: "1m", range: "3h" });
  six.push({ target: "all", kind: "usage", chart: "bar", unit: "1d", range: "31d" });
  if (six.length < 6) six.push({ target: "all", kind: "demand", chart: "area" });
  if (six.length < 6) six.push({ target: "all", kind: "kpi" });
  return [
    { i: "t0", target: "all", kind: "usage", chart: "bar", unit: "15m", range: "1d", x: 0, y: 0, w: 6, h: 6 },
    ...six.slice(0, 6).map((t, k) => ({ ...t, i: "t" + (k + 1), ...at(k) })),
  ];
}

export const DEFAULT_BOARD_ID = "main";

/** 사용자의 화면 목록 (아직 바꾼 적 없으면 기본 화면 하나) */
export function boardsOf(prefs: Prefs, meterCount: number): Board[] {
  const list = (prefs.boards ?? []).filter((b) => b.tiles.length);
  return list.length ? list : [{ id: DEFAULT_BOARD_ID, name: "기본 화면", tiles: defaultTiles(meterCount) }];
}

export function currentBoard(prefs: Prefs, meterCount: number): Board {
  const list = boardsOf(prefs, meterCount);
  return list.find((b) => b.id === prefs.board) ?? list[0];
}

/** 화면 하나를 바꿔 prefs 에 저장할 값 (기본 화면을 처음 바꾸면 그때 목록에 들어감) */
export function withBoard(prefs: Prefs, meterCount: number, b: Board): Prefs {
  const list = boardsOf(prefs, meterCount);
  const has = list.some((x) => x.id === b.id);
  return { ...prefs, boards: has ? list.map((x) => (x.id === b.id ? b : x)) : [...list, b], board: b.id };
}

// ---------- 대상 ----------
/** 오늘 사용량 순위 (계량기 id, 많은 순). 오늘 기록이 없으면 설비 매핑 순서 */
export function rankIds(meters: Meter[], todayKwh: (id: string) => number | null): string[] {
  return [...meters].map((m, k) => ({ id: m.id, v: todayKwh(m.id) ?? -1, k })).sort((a, b) => b.v - a.v || a.k - b.k).map((x) => x.id);
}

export interface Target { ids: string[]; label: string; sel: string; rank?: number }

export function resolveTarget(target: string, meters: Meter[], rank: string[]): Target {
  if (target.startsWith("top:")) {
    const n = Number(target.slice(4));
    const id = rank[n - 1];
    if (!id) return { ids: [], label: `사용량 ${n}위 설비`, sel: "all", rank: n };
    return { ids: [id], label: labelOf(id, meters), sel: id, rank: n };
  }
  const ids = idsOf(target, meters);
  if (!ids.length) return { ids: [], label: target === "all" ? "전체" : "없는 대상", sel: "all" };
  return { ids, label: target === "all" ? "공장 전체" : labelOf(target, meters), sel: target };
}

/** 대상 고르기 목록: 전체 · 사용량 순위 · 대분류 · 중분류 · 소분류 · 설비 */
export function targetOptions(meters: Meter[]): { value: string; label: string; group?: string }[] {
  const out: { value: string; label: string; group?: string }[] = [{ value: "all", label: `공장 전체 (${meters.length}대)`, group: "전체" }];
  for (let n = 1; n <= Math.min(5, meters.length); n++) out.push({ value: `top:${n}`, label: `오늘 사용량 ${n}위 설비`, group: "사용량 순위 (자동)" });
  if (hasGroups(meters)) {
    const nodes = flatten(buildTree(meters)).filter((n) => !n.meter);
    const names = ["대분류", "중분류", "소분류"];
    for (let lv = 0; lv < 3; lv++) for (const n of nodes.filter((x) => x.level === lv)) out.push({ value: n.key, label: `${n.key.slice(4).split(">").join(" › ")} (${n.ids.length}대)`, group: names[lv] });
  }
  for (const m of meters) out.push({ value: m.id, label: m.name, group: "설비 (계량기)" });
  return out;
}

export const isMulti = (t: Target) => t.ids.length > 1 || isGroupSel(t.sel) || t.sel === "all";
