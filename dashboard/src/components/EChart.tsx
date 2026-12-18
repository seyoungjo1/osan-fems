// Apache ECharts 래퍼 — 필요한 모듈만 불러 크기를 줄임
import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart, GaugeChart, HeatmapChart, LineChart, PieChart } from "echarts/charts";
import {
  DataZoomComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, MarkPointComponent, TooltipComponent, VisualMapComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";

echarts.use([BarChart, LineChart, HeatmapChart, GaugeChart, PieChart, GridComponent, LegendComponent, TooltipComponent, DataZoomComponent, MarkLineComponent, MarkAreaComponent, MarkPointComponent, VisualMapComponent, CanvasRenderer]);

export type Option = EChartsCoreOption;

/** 글꼴: Pretendard (iOS 기본 글꼴과 비슷한 한글 글꼴, index.html 에서 불러옴). 못 불러오면 기기 글꼴 */
export const FONT = '"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", sans-serif';

// 차트는 캔버스에 글자를 그리고, 글자 폭을 글꼴 이름별로 기억해 둠(zrender).
// 웹 글꼴이 늦게 도착하면 그 전에 잰 폭이 남으므로, 도착할 때마다 이름 끝에 안 쓰이는 이름을 바꿔 붙여 새로 재게 함
let fontGen = 0;
const chartFont = () => (fontGen ? `${FONT}, fems-f${fontGen}` : FONT);
const fontSubs = new Set<() => void>();
if (typeof document !== "undefined" && document.fonts) {
  let t = 0;
  document.fonts.addEventListener("loadingdone", () => {
    clearTimeout(t);
    t = window.setTimeout(() => { fontGen++; fontSubs.forEach((f) => f()); }, 150);
  });
}

/** 옵션에 글꼴을 넣음 (전체 글자 + HTML 툴팁) */
function withFont(o: Option): Option {
  const tip = o.tooltip;
  const tooltip = tip && typeof tip === "object" && !Array.isArray(tip)
    ? { ...tip, textStyle: { ...((tip as { textStyle?: object }).textStyle ?? {}), fontFamily: FONT } }
    : tip;
  return { ...o, textStyle: { ...((o.textStyle as object | undefined) ?? {}), fontFamily: chartFont() }, ...(tooltip ? { tooltip } : {}) };
}

export function EChart({ option, height = 300, className, onClick }: { option: Option; height?: number | string; className?: string; onClick?: (p: { dataIndex: number; seriesIndex: number; data: unknown }) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "canvas" });
    chart.current = c;
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => { ro.disconnect(); c.dispose(); chart.current = null; };
  }, []);

  const opt = useRef(option);
  useEffect(() => {
    opt.current = option;
    chart.current?.setOption(withFont(option), { notMerge: true });
  }, [option]);

  // 웹 글꼴이 도착하면 글꼴만 바꿔 다시 그림 (합치기 모드라 범례 선택·확대 상태는 그대로)
  useEffect(() => {
    const redraw = () => chart.current?.setOption({ textStyle: { fontFamily: chartFont() } });
    fontSubs.add(redraw);
    return () => { fontSubs.delete(redraw); };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c || !onClick) return;
    const h = (p: unknown) => onClick(p as { dataIndex: number; seriesIndex: number; data: unknown });
    c.on("click", h);
    return () => { c.off("click", h); };
  }, [onClick]);

  return <div ref={el} className={className} style={{ height, width: "100%" }} />;
}

/** 현재 테마의 차트 기본값 (그리드·축·툴팁은 눈에 덜 띄게). base는 option에 펼쳐 넣고, ax는 축마다 펼쳐 넣음 */
export function chartTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  const text = v("--muted-foreground"), grid = v("--chart-grid"), card = v("--card"), fg = v("--foreground"), border = v("--border");
  const base = {
    animation: false,
    textStyle: { fontFamily: FONT, color: text },
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      backgroundColor: card,
      borderColor: border,
      textStyle: { color: fg, fontSize: 12 },
      axisPointer: { type: "line", lineStyle: { color: text, type: "dashed" } },
      confine: true,
    },
  };
  const ax = {
    axisLine: { lineStyle: { color: grid } },
    axisTick: { show: false },
    axisLabel: { color: text, fontSize: 11 },
    splitLine: { lineStyle: { color: grid } },
  };
  return { base, ax, text, grid, card, fg, border, muted: v("--muted") };
}

export function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
