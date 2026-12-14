import type { RefObject } from 'react';
import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { ScatterPoint, ScatterSeries } from '../../utils/analytics';
import { formatReading } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface WordRatingScatterChartProps {
  data: ScatterSeries;
  chartRef: RefObject<EChartHandle>;
}

type PointDatum = ScatterPoint & { value: [number, number, number] };

const SYMBOL_SIZE_MAX = 40;
const SYMBOL_SIZE_MAX_MOBILE = 28;

function bubbleSizeFactory(maxSize: number) {
  return (value: unknown): number => {
    const arr = value as [number, number, number];
    const reading = Array.isArray(arr) ? arr[2] : 0;
    return 7 + Math.sqrt(Math.max(0, reading) / 1200000) * (maxSize - 7);
  };
}

const bubbleSize = bubbleSizeFactory(SYMBOL_SIZE_MAX);
const bubbleSizeMobile = bubbleSizeFactory(SYMBOL_SIZE_MAX_MOBILE);

function toDatum(point: ScatterPoint): PointDatum {
  return {
    ...point,
    value: [point.wordCount, point.rating, point.readingCount],
  };
}

export function WordRatingScatterChart({ data, chartRef }: WordRatingScatterChartProps) {
  const isMobile = useIsMobile();
  const sizeOf = isMobile ? bubbleSizeMobile : bubbleSize;
  const option = useMemo<EChartsOption>(() => {
    const series = [
      {
        name: '连载中',
        type: 'scatter' as const,
        data: data.ongoing.map(toDatum),
        symbolSize: sizeOf,
        itemStyle: {
          color: '#334155',
          opacity: 0.55,
          borderColor: '#ffffff',
          borderWidth: 1,
        },
        emphasis: {
          focus: 'self' as const,
          itemStyle: { opacity: 0.95, borderColor: '#0f172a' },
        },
      },
      {
        name: '已完结',
        type: 'scatter' as const,
        data: data.finished.map(toDatum),
        symbolSize: sizeOf,
        itemStyle: {
          color: '#ef4444',
          opacity: 0.6,
          borderColor: '#ffffff',
          borderWidth: 1,
        },
        emphasis: {
          focus: 'self' as const,
          itemStyle: { opacity: 0.95, borderColor: '#b91c1c' },
        },
      },
    ];

    return {
      animationDuration: 600,
      grid: { left: 2, right: isMobile ? 10 : 18, top: isMobile ? 24 : 34, bottom: isMobile ? 26 : 10, containLabel: true },
      legend: isMobile
        ? {
            bottom: 0,
            left: 'center',
            type: 'scroll',
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 10 },
          }
        : {
            top: 0,
            right: 0,
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 11 },
          },
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [9, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        formatter: (params: unknown) => {
          const point = (params as { data: PointDatum }).data;
          if (!point) return '';
          return [
            `<div style="font-weight:600;color:#0f172a">《${point.title}》</div>`,
            `<div style="color:#94a3b8;margin-bottom:4px">${point.author} · ${point.platform}</div>`,
            `<div>题材：${point.category} · ${point.status}</div>`,
            `<div>字数：<b>${point.wordCount.toFixed(1)}</b> 万字 · 评分：<b>${point.rating.toFixed(1)}</b></div>`,
            `<div>在读：<b>${formatReading(point.readingCount)}</b></div>`,
            `<div style="margin-top:4px;color:#94a3b8">${point.tags.join(' · ')}</div>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'value',
        name: '字数（万字）',
        nameLocation: 'end',
        nameGap: 8,
        nameTextStyle: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
        axisLine: { show: false },
      },
      yAxis: {
        type: 'value',
        name: '评分',
        nameTextStyle: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
        min: 6,
        max: 10,
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
        axisLine: { show: false },
      },
      series,
    };
  }, [data, isMobile, sizeOf]);

  const total = data.ongoing.length + data.finished.length;

  return (
    <ChartCard
      title="字数与评分相关性分析"
      subtitle="气泡大小映射在读人数，颜色区分连载状态"
      chartRef={chartRef}
      bodyClassName="h-64 sm:h-80"
    >
      {total === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-1 text-sm text-ink-500">
          <span>当前筛选无作品可分析</span>
          <span className="text-xs text-ink-300">调整筛选后再查看相关性</span>
        </div>
      ) : (
        <EChart ref={chartRef} option={option} ariaLabel="字数与评分相关性气泡散点图" />
      )}
    </ChartCard>
  );
}

export default WordRatingScatterChart;
