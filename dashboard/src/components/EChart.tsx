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

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true });
  }, [option]);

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
    textStyle: { fontFamily: "Pretendard Variable, Pretendard, sans-serif", color: text },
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
