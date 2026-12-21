import type { RefObject } from 'react';
import { useMemo } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MonthRange } from '../../types/movie';
import type { MonthlyPoint } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface MonthlyTrendChartProps {
  data: MonthlyPoint[];
  range: MonthRange;
  chartRef: RefObject<EChartHandle>;
}

export function MonthlyTrendChart({ data, range, chartRef }: MonthlyTrendChartProps) {
  const isMobile = useIsMobile();

  const option = useMemo<EChartsOption>(() => {
    const labels = data.map((point) => point.label);
    const counts = data.map((point) => point.newCount);
    const ratings = data.map((point) => (point.newCount === 0 ? null : point.avgRating));

    // 全量年份序列默认聚焦 1990 至最新年份，避免左侧早期稀疏年份造成大片空白
    const isYearly = labels.length > 0 && labels.every((label) => /^\d{4}$/.test(label));
    const firstFocusIndex = isYearly
      ? labels.findIndex((label) => Number(label) >= 1990)
      : -1;
    const zoomWindow = isYearly
      ? {
          startValue: labels[firstFocusIndex >= 0 ? firstFocusIndex : 0],
          endValue: labels[labels.length - 1],
        }
      : { start: 0, end: 100 };

    return {
      animationDuration: 600,
      grid: {
        left: 4,
        right: isMobile ? 8 : 14,
        top: isMobile ? 46 : 52,
        bottom: isMobile ? 70 : 62,
        containLabel: true,
      },
      legend: isMobile
        ? {
            bottom: 26,
            left: 'center',
            type: 'scroll',
            itemWidth: 10,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 10 },
            data: ['新片上映数', '平均评分'],
          }
        : {
            top: 0,
            left: 'center',
            itemWidth: 10,
            itemHeight: 8,
            itemGap: 14,
            textStyle: { color: '#64748b', fontSize: 10 },
            data: ['新片上映数', '平均评分'],
          },
      tooltip: {
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,23,42,0.04)' } },
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [8, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        formatter: (params: unknown) => {
          const list = params as Array<{ dataIndex: number }>;
          const index = list?.[0]?.dataIndex ?? 0;
          const point = data[index];
          if (!point) return '';
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${point.month}</div>`,
            `<div>新片上映：<b>${point.newCount}</b> 部</div>`,
            `<div>平均评分：<b>${point.newCount === 0 ? '—' : point.avgRating.toFixed(1)}</b></div>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisLabel: {
          color: '#94a3b8',
          fontSize: isMobile ? 9 : 10,
          hideOverlap: true,
          formatter: (value: string) => (isMobile ? value.replace('-', '/') : value),
        },
      },
      yAxis: [
        {
          type: 'value',
          name: '影片数',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          minInterval: 1,
          splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
          axisLabel: { color: '#94a3b8', fontSize: 10 },
        },
        {
          type: 'value',
          name: '评分',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          position: 'right',
          min: 6,
          max: 10,
          splitLine: { show: false },
          axisLine: { show: false },
          axisLabel: {
            color: '#b45309',
            fontSize: 10,
            formatter: (value: number) => value.toFixed(1),
          },
        },
      ],
      dataZoom: [
        {
          type: 'inside',
          xAxisIndex: 0,
          ...zoomWindow,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
        },
        {
          type: 'slider',
          xAxisIndex: 0,
          ...zoomWindow,
          height: 16,
          bottom: 6,
          borderColor: 'transparent',
          backgroundColor: '#f1f5f9',
          fillerColor: 'rgba(51,65,85,0.12)',
          handleSize: '110%',
          handleStyle: { color: '#334155' },
          moveHandleStyle: { color: '#94a3b8' },
          textStyle: { color: '#94a3b8', fontSize: 9 },
          dataBackground: {
            lineStyle: { color: '#cbd5e1' },
            areaStyle: { color: '#e2e8f0' },
          },
        },
      ],
      series: [
        {
          name: '新片上映数',
          type: 'bar',
          barMaxWidth: 22,
          data: counts,
          itemStyle: {
            borderRadius: [4, 4, 0, 0],
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: '#94a3b8' },
              { offset: 1, color: '#e2e8f0' },
            ]),
          },
          emphasis: { itemStyle: { color: '#64748b' } },
        },
        {
          name: '平均评分',
          type: 'line',
          yAxisIndex: 1,
          data: ratings,
          smooth: true,
          connectNulls: false,
          symbol: 'diamond',
          symbolSize: 6,
          lineStyle: { color: '#d97706', width: 2.4 },
          itemStyle: { color: '#d97706', borderColor: '#ffffff', borderWidth: 1.2 },
        },
      ],
    };
  }, [data, isMobile]);

  return (
    <ChartCard
      title="上映趋势：新片上映数 / 平均评分"
      subtitle={`${range.from} 至 ${range.to} · 区间超过 36 个月时自动按年份聚合，可拖动滑块细看`}
      chartRef={chartRef}
      className="h-full lg:h-[430px]"
      bodyClassName="h-64 sm:h-80 lg:h-auto lg:flex-1 lg:min-h-0"
    >
      {data.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无月度数据
        </div>
      ) : (
        <EChart ref={chartRef} option={option} ariaLabel="月度新片上映数与平均评分趋势组合图" />
      )}
    </ChartCard>
  );
}

export default MonthlyTrendChart;
