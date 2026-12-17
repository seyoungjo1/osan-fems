// 종합 대시보드 가운데: 모듈식 칸 (Grafana·Kibana 방식 — react-grid-layout)
// - 제목 줄을 끌어 옮기고, 오른쪽 아래 모서리를 끌어 크기를 늘이고 줄임
// - 칸마다 ⚙ 로 대상(전체·대/중/소분류·설비·사용량 n위)·보기·그래프 형식·단위를 고름
// - 바꾸면 사용자별로 자동 저장. 화면을 여러 개 만들어 두고 골라 볼 수 있음 (☆ 즐겨찾기에도 넣을 수 있음)
// - 기본 배치는 12행이 화면 높이에 딱 맞음: 전체(2×2 중 왼쪽 위 한 칸) + 나머지 6칸
import "react-grid-layout/css/styles.css";
import { useEffect, useMemo, useRef, useState } from "react";
import GridLayout, { type Layout, useContainerWidth, verticalCompactor } from "react-grid-layout";
import { Check, LayoutGrid, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useFems } from "../../state";
import { cn } from "../../components/ui";
import type { Board as BoardT, Tile } from "../../lib/prefs";
import { useOverview } from "../../overview-data";
import { COLS, DEFAULT_BOARD_ID, MAX_TILES, ROWS, boardsOf, currentBoard, defaultTiles, newTileId, normTile, rankIds, resolveTarget, withBoard } from "./model";
import { TileView } from "./TileView";

const GAP = 10;

export default function Board() {
  const { prefs, setPrefs, meters } = useFems();
  const n = meters.length;
  const boards = boardsOf(prefs, n);
  const board = currentBoard(prefs, n);
  const ov = useOverview();
  const rank = useMemo(() => {
    const d = ov.data;
    return rankIds(meters, (id) => (d ? d.hist[id]?.[d.today]?.kwh ?? null : null));
  }, [meters, ov.data]);

  const { width, containerRef, mounted } = useContainerWidth();
  // 높이: 기본 12행이 보이는 높이에 딱 맞게 (칸을 키워 넘치면 아래로 스크롤)
  const box = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el);
    setH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const rowH = h ? Math.max(36, Math.floor((h - GAP * (ROWS - 1)) / ROWS)) : 60;

  const [editing, setEditing] = useState<string | null>(null);
  const save = (b: BoardT) => setPrefs((p) => withBoard(p, n, b));
  const setTiles = (tiles: Tile[]) => save({ ...board, tiles });

  const layout: Layout = board.tiles.map((t) => ({ i: t.i, x: t.x, y: t.y, w: t.w, h: t.h, minW: 2, minH: 2 }));
  const onLayoutChange = (l: Layout) => {
    const changed = l.some((it) => { const t = board.tiles.find((x) => x.i === it.i); return t && (t.x !== it.x || t.y !== it.y || t.w !== it.w || t.h !== it.h); });
    if (!changed) return;
    setTiles(board.tiles.map((t) => { const it = l.find((x) => x.i === t.i); return it ? { ...t, x: it.x, y: it.y, w: it.w, h: it.h } : t; }));
  };

  const swap = (a: number, b: number) => {
    const ta = board.tiles[a], tb = board.tiles[b];
    if (!ta || !tb) return;
    const pos = (t: Tile) => ({ x: t.x, y: t.y, w: t.w, h: t.h });
    const tiles = [...board.tiles];
    tiles[a] = { ...tb, ...pos(ta) };
    tiles[b] = { ...ta, ...pos(tb) };
    // 번호(순서)는 자리 기준으로 다시 맞춤
    tiles.sort((p, q) => p.y - q.y || p.x - q.x);
    setTiles(tiles);
  };

  const addTile = () => {
    if (board.tiles.length >= MAX_TILES) return;
    const bottom = board.tiles.reduce((m, t) => Math.max(m, t.y + t.h), 0);
    const t: Tile = normTile({ i: newTileId(), target: "all", kind: "kpi", x: 0, y: bottom, w: 6, h: 3 });
    setTiles([...board.tiles, t]);
    setEditing(t.i);
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <Toolbar boards={boards} board={board} onAdd={addTile} canAdd={board.tiles.length < MAX_TILES} />
      <div ref={box} className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div ref={containerRef} className="board-grid">
          {mounted && h > 0 && (
            <GridLayout
              width={width}
              layout={layout}
              gridConfig={{ cols: COLS, rowHeight: rowH, margin: [GAP, GAP], containerPadding: [0, 0] }}
              dragConfig={{ enabled: true, handle: ".tile-drag", cancel: ".no-drag", threshold: 4 }}
              resizeConfig={{ enabled: true, handles: ["se"] }}
              compactor={verticalCompactor}
              onLayoutChange={onLayoutChange}
            >
              {board.tiles.map((t, k) => (
                <div key={t.i}>
                  <TileView tile={t} target={resolveTarget(t.target, meters, rank)} index={k} count={board.tiles.length}
                    editing={editing === t.i} setEditing={(on) => setEditing(on ? t.i : null)}
                    onChange={(nt) => setTiles(board.tiles.map((x) => (x.i === t.i ? nt : x)))}
                    onRemove={() => { setEditing(null); setTiles(board.tiles.filter((x) => x.i !== t.i)); }}
                    onSwap={(o) => { setEditing(null); swap(k, o); }} />
                </div>
              ))}
            </GridLayout>
          )}
        </div>
      </div>
    </div>
  );
}

/** 화면 고르기·새 화면·이름 바꾸기·지우기·칸 추가·기본 배치 */
function Toolbar({ boards, board, onAdd, canAdd }: { boards: BoardT[]; board: BoardT; onAdd: () => void; canAdd: boolean }) {
  const { setPrefs, meters, prefsSaving } = useFems();
  const n = meters.length;
  const [rename, setRename] = useState<string | null>(null);
  const [ask, setAsk] = useState<"del" | "reset" | null>(null);
  const stored = (boards.length > 1 || board.id !== DEFAULT_BOARD_ID);

  const newBoard = () => {
    const k = boards.length + 1;
    const b: BoardT = { id: "b" + Date.now().toString(36), name: `내 화면 ${k}`, tiles: defaultTiles(n) };
    setPrefs((p) => withBoard(withBoard(p, n, board), n, b));
  };
  const del = () => {
    setPrefs((p) => {
      const rest = boardsOf(p, n).filter((b) => b.id !== board.id);
      return { ...p, boards: rest, board: rest[0]?.id, favs: (p.favs ?? []).filter((f) => f.board !== board.id) };
    });
    setAsk(null);
  };
  const reset = () => { setPrefs((p) => withBoard(p, n, { ...board, tiles: defaultTiles(n) })); setAsk(null); };
  const btn = "flex h-8 items-center gap-1 rounded-md border bg-card px-2 text-xs hover:bg-muted disabled:opacity-40";

  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5">
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground"><LayoutGrid className="size-3.5 text-primary" />화면</span>
      {rename !== null ? (
        <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); const name = rename.trim(); if (name) setPrefs((p) => withBoard(p, n, { ...board, name: name.slice(0, 30) })); setRename(null); }}>
          <input autoFocus value={rename} onChange={(e) => setRename(e.target.value)} maxLength={30} className="h-8 w-40 rounded-md border bg-card px-2 text-[13px]" />
          <button type="submit" className={btn} title="이름 저장"><Check className="size-3.5" /></button>
          <button type="button" onClick={() => setRename(null)} className={btn} title="취소"><X className="size-3.5" /></button>
        </form>
      ) : (
        <>
          <select value={board.id} onChange={(e) => setPrefs((p) => ({ ...p, board: e.target.value }))} className="h-8 max-w-48 rounded-md border bg-card px-2 text-[13px]">
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.tiles.length}칸)</option>)}
          </select>
          <button onClick={() => setRename(board.name)} className={btn} title="이 화면 이름 바꾸기"><Pencil className="size-3.5" /></button>
        </>
      )}
      <button onClick={newBoard} className={btn} title="기본 배치로 새 화면 만들기"><Plus className="size-3.5" />새 화면</button>
      {ask === "del" ? (
        <span className="flex items-center gap-1 text-xs"><span className="text-text-critical">"{board.name}" 지울까요?</span><button onClick={del} className="h-7 rounded-md bg-critical px-2 font-medium text-white">지우기</button><button onClick={() => setAsk(null)} className={btn}>취소</button></span>
      ) : ask === "reset" ? (
        <span className="flex items-center gap-1 text-xs"><span>칸을 기본 배치로 되돌릴까요?</span><button onClick={reset} className="h-7 rounded-md bg-primary px-2 font-medium text-primary-foreground">되돌리기</button><button onClick={() => setAsk(null)} className={btn}>취소</button></span>
      ) : (
        <>
          <button onClick={() => setAsk("del")} disabled={!stored || boards.length < 2} className={btn} title={boards.length < 2 ? "화면이 하나뿐이라 지울 수 없음" : "이 화면 지우기"}><Trash2 className="size-3.5" /></button>
          <span className="mx-1 h-5 w-px bg-border" />
          <button onClick={onAdd} disabled={!canAdd} className={btn} title={canAdd ? "칸 추가 (아래에 붙음)" : `칸은 ${MAX_TILES}개까지`}><Plus className="size-3.5" />칸 추가</button>
          <button onClick={() => setAsk("reset")} className={btn} title="전체(2×2 중 왼쪽 위 한 칸) + 6칸 기본 배치로"><RotateCcw className="size-3.5" />기본 배치</button>
        </>
      )}
      <span className={cn("ml-auto truncate text-[11px]", prefsSaving === "error" ? "text-text-critical" : "text-muted-foreground")}>
        {prefsSaving === "saving" ? "저장 중…" : prefsSaving === "error" ? "저장 실패 — 다시 바꾸면 다시 저장" : "제목 줄을 끌어 옮기기 · 모서리를 끌어 크기 조절 · ⚙ 대상·그래프 바꾸기 (내 화면에 자동 저장)"}
      </span>
    </div>
  );
}
