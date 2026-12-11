import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts';
import type { GridComponentOption } from 'echarts/components';
import { graphic, type ComposeOption } from 'echarts/core';
import {
  executionSeries, formatAxis, type ExecutionBucket, type ExecutionDataset, type ExecutionMode, type ExecutionSeries,
} from './executionData';

type ChartOption = ComposeOption<LineSeriesOption | BarSeriesOption | GridComponentOption>;

export type SeriesVisibility = Record<ExecutionSeries, boolean>;
export const plotBounds = { left: 44, right: 16, top: 12, bottom: 111 };
export const navigatorBounds = { left: plotBounds.left, right: plotBounds.right, bottom: 12, height: 42 };

const chartColors = {
  dark: {
    axis: '#302941', label: '#a49bb7', grid: '#262135',
    series: {}, successBar: '#9484f6', successArea: '#8e79fb', cyan: '#76dfed',
    overview: '#9d87f1', overviewArea: '#8870d836',
  },
  light: {
    axis: '#cdbfdd', label: '#62536f', grid: '#e1d8ec',
    series: { successful: '#6232a2', failed: '#9c3155', cancelled: '#825022' },
    successBar: '#7956b5', successArea: '#7956b5', cyan: '#176678',
    overview: '#7956b5', overviewArea: '#7956b536',
  },
} satisfies Record<string, {
  axis: string; label: string; grid: string; series: Partial<Record<ExecutionSeries, string>>;
  successBar: string; successArea: string; cyan: string; overview: string; overviewArea: string;
}>;

export function executionAxisMaximum(buckets: readonly ExecutionBucket[], mode: ExecutionMode) {
  const peak = Math.max(0, ...buckets.map(({ successful, failed, cancelled }) =>
    mode === 'bars' ? successful + failed + cancelled : Math.max(successful, failed, cancelled)));
  if (peak <= 4) return Math.max(1, peak);
  const target = (peak * 1.08) / 4;
  const unit = Math.pow(10, Math.floor(Math.log10(Math.max(1, target))));
  const step = [1, 2, 2.5, 5, 10].find(multiplier => multiplier * unit >= target) ?? 10;
  return 4 * Math.ceil(unit * step);
}

export type ExecutionCanvasProps = {
  dataset: ExecutionDataset;
  visible: readonly ExecutionBucket[];
  mode: ExecutionMode;
  visibility: SeriesVisibility;
  emphasis: ExecutionSeries | null;
  maximum: number;
  reducedMotion: boolean;
  directManipulation: boolean;
};

export function buildExecutionChart({
  dataset, visible, mode, visibility, emphasis, maximum, reducedMotion, directManipulation,
}: ExecutionCanvasProps, colorMode: keyof typeof chartColors = 'dark'): ChartOption {
  const colors = chartColors[colorMode];
  const seriesColors: Partial<Record<ExecutionSeries, string>> = colors.series;
  return {
    animation: !reducedMotion,
    animationDuration: 560,
    animationDurationUpdate: directManipulation ? 0 : 270,
    animationEasing: 'cubicOut',
    animationEasingUpdate: 'cubicOut',
    textStyle: { fontFamily: 'Manrope Variable, system-ui, sans-serif' },
    grid: [
      { ...plotBounds, outerBoundsMode: 'none' },
      { ...navigatorBounds, outerBoundsMode: 'none' },
    ],
    xAxis: [
      {
        gridIndex: 0, type: 'category', boundaryGap: true, silent: true,
        data: visible.map(({ start }) => String(start)),
        axisLine: { lineStyle: { color: colors.axis } },
        axisTick: { show: false },
        axisLabel: {
          color: colors.label, fontSize: 11, margin: 10, hideOverlap: true,
          formatter: value => formatAxis(Number(value), dataset.resolution),
        },
      },
      {
        gridIndex: 1, type: 'category', boundaryGap: true, show: false,
        data: dataset.buckets.map(({ start }) => String(start)),
      },
    ],
    yAxis: [
      {
        gridIndex: 0, type: 'value', silent: true, min: 0, max: maximum, interval: maximum <= 4 ? 1 : maximum / 4,
        axisLabel: { color: colors.label, fontSize: 11, margin: 9 },
        splitLine: { lineStyle: { color: colors.grid, type: [3, 5] } },
      },
      { gridIndex: 1, type: 'value', show: false, min: 0 },
    ],
    series: [
      ...executionSeries.map(({ key, label, color }, index): LineSeriesOption | BarSeriesOption => {
        const opacity = visibility[key] ? (emphasis && emphasis !== key ? 0.28 : 1) : 0;
        const success = key === 'successful';
        const seriesColor = seriesColors[key] ?? color;
        const stroke = success ? new graphic.LinearGradient(0, 0, 1, 0, [
          { offset: 0, color: seriesColor }, { offset: 1, color: colors.cyan },
        ]) : seriesColor;
        const data = visible.map(bucket => ({
          id: String(bucket.start),
          value: mode === 'bars' && !visibility[key] ? 0 : bucket[key],
        }));
        const shared = { id: key, name: label, silent: true, data, universalTransition: !reducedMotion && !directManipulation };
        if (mode === 'bars') {
          return {
            ...shared, type: 'bar', stack: 'executions', barMaxWidth: 34, barWidth: '64%',
            itemStyle: {
              color: success ? colors.successBar : seriesColor, opacity,
              borderRadius: executionSeries.slice(index + 1).some(series => visibility[series.key]) ? 0 : [3, 3, 0, 0],
            },
          };
        }
        return {
          ...shared, type: 'line', smooth: 0.32, smoothMonotone: 'x', showSymbol: false,
          lineStyle: { color: stroke, width: success ? 2.5 : 2, opacity },
          areaStyle: {
            opacity,
            color: new graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: success ? colors.successArea + '55' : seriesColor + '3e' },
              { offset: 1, color: success ? colors.successArea + '04' : seriesColor + '03' },
            ]),
          },
        };
      }),
      {
        id: 'overview', type: 'line', silent: true, smooth: 0.24, smoothMonotone: 'x', xAxisIndex: 1, yAxisIndex: 1,
        showSymbol: false, animation: false,
        data: dataset.buckets.map(bucket => bucket.successful + bucket.failed + bucket.cancelled),
        lineStyle: { color: colors.overview, width: 1.25 },
        areaStyle: { color: colors.overviewArea },
      },
    ],
  };
}
