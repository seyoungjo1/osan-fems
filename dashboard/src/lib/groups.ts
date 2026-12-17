// 대분류 > 중분류 > 소분류 묶음 (설비 매핑의 g1·g2·g3)
// 선택값: "all" | 계량기 id | "grp:" + "대분류" | "grp:대분류>중분류" | "grp:대분류>중분류>소분류"
import type { Meter } from "./types";

export const UNSET = "미분류";
const SEP = ">";

export function pathOf(m: Meter): string[] {
  const g = [m.info?.g1, m.info?.g2, m.info?.g3].map((x) => (x ?? "").trim());
  const out: string[] = [];
  for (const x of g) { if (!x) break; out.push(x); }
  return out.length ? out : [UNSET];
}

export function hasGroups(meters: Meter[]): boolean {
  return meters.some((m) => m.info?.g1?.trim());
}

export const grpKey = (path: string[]) => "grp:" + path.join(SEP);
export const isGroupSel = (sel: string) => sel.startsWith("grp:");
export const groupPath = (sel: string) => sel.slice(4).split(SEP);

/** 선택값에 해당하는 계량기 id들 */
export function idsOf(sel: string, meters: Meter[]): string[] {
  if (sel === "all") return meters.map((m) => m.id);
  if (isGroupSel(sel)) {
    const p = groupPath(sel);
    return meters.filter((m) => { const q = pathOf(m); return p.every((x, i) => q[i] === x); }).map((m) => m.id);
  }
  return meters.some((m) => m.id === sel) ? [sel] : [];
}

export function labelOf(sel: string, meters: Meter[]): string {
  if (sel === "all") return "전체";
  if (isGroupSel(sel)) return groupPath(sel).join(" › ");
  return meters.find((m) => m.id === sel)?.name ?? sel;
}

export interface GroupNode {
  key: string; // 선택값 (grp:... 또는 계량기 id)
  label: string;
  level: number; // 0=대분류, 1=중분류, 2=소분류, 3=계량기
  ids: string[];
  children: GroupNode[];
  meter?: Meter;
}

/** 묶음 나무. 계량기는 가장 깊은 분류 아래 잎으로 붙음. 순서 = 계량기 표시 순서(설비 매핑의 순서) */
export function buildTree(meters: Meter[]): GroupNode[] {
  const roots: GroupNode[] = [];
  for (const m of meters) {
    const p = pathOf(m);
    let level = roots;
    for (let i = 0; i < p.length; i++) {
      const key = grpKey(p.slice(0, i + 1));
      let n = level.find((x) => x.key === key);
      if (!n) { n = { key, label: p[i], level: i, ids: [], children: [] }; level.push(n); }
      n.ids.push(m.id);
      level = n.children;
    }
    level.push({ key: m.id, label: m.name, level: 3, ids: [m.id], children: [], meter: m });
  }
  return roots;
}

/** 나무를 펼친 목록 (표·선택 목록용). 자식이 계량기 하나뿐인 묶음도 그대로 둠 */
export function flatten(nodes: GroupNode[], out: GroupNode[] = []): GroupNode[] {
  for (const n of nodes) { out.push(n); flatten(n.children, out); }
  return out;
}

/** 대분류 이름 목록 (색 고정 순서) */
export function topGroups(meters: Meter[]): string[] {
  const out: string[] = [];
  for (const m of meters) { const g = pathOf(m)[0]; if (!out.includes(g)) out.push(g); }
  return out;
}
