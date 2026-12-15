import type { RefObject } from 'react';
import { useMemo } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MetricKey, MonthRange } from '../../types/novel';
import type { MonthlyPoint } from '../../utils/analytics';
import { formatReading } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface MonthlyTrendChartProps {
  data: MonthlyPoint[];
  metric: MetricKey;
  range: MonthRange;
  chartRef: RefObject<EChartHandle>;
}

const SERIES_COLORS = {
  reading: '#ef4444',
  subscriptions: '#334155',
  tickets: '#0e7490',
};

export function MonthlyTrendChart({ data, metric, range, chartRef }: MonthlyTrendChartProps) {
  const isMobile = useIsMobile();

  const option = useMemo<EChartsOption>(() => {
    const labels = data.map((point) => point.label);
    const counts = data.map((point) => point.newCount);
    const nullIfEmpty = (value: number, count: number) => (count === 0 ? null : value);
    const heat = data.map((point) => nullIfEmpty(point.avgReading, point.newCount));
    const subscriptions = data.map((point) => nullIfEmpty(point.avgSubscriptions, point.newCount));
    const tickets = data.map((point) => nullIfEmpty(point.avgMonthlyTickets, point.newCount));

    const legendData = ['新作上架数', '平均热度', '平均订阅人数', '平均月票数'];
    const seriesOpacity = (key: MetricKey) => (metric === key ? 1 : 0.45);

    return {
      animationDuration: 600,
      grid: {
        left: 4,
        right: 4,
        top: isMobile ? 16 : 36,
        bottom: isMobile ? 62 : 56,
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
            data: legendData,
          }
        : {
            top: 0,
            right: 0,
            itemWidth: 10,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 11 },
            data: legendData,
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
          const dash = (value: number) => (point.newCount === 0 ? '—' : formatReading(value));
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${point.month}</div>`,
            `<div>新作上架：<b>${point.newCount}</b> 本</div>`,
            `<div>平均热度：<b>${dash(point.avgReading)}</b></div>`,
            `<div>平均订阅：<b>${dash(point.avgSubscriptions)}</b> 人</div>`,
            `<div>平均月票：<b>${dash(point.avgMonthlyTickets)}</b> 票</div>`,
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
          name: '作品数',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          minInterval: 1,
          splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
          axisLabel: { color: '#94a3b8', fontSize: 10 },
        },
        {
          type: 'value',
          name: '均值',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          splitLine: { show: false },
          axisLabel: {
            color: '#94a3b8',
            fontSize: 10,
            formatter: (value: number) => formatReading(value),
          },
        },
      ],
      dataZoom: [
        {
          type: 'inside',
          xAxisIndex: 0,
          start: 0,
          end: 100,
          zoomOnMouseWheel: false,
          moveOnMouseMove: true,
        },
        {
          type: 'slider',
          xAxisIndex: 0,
          start: 0,
          end: 100,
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
          name: '新作上架数',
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
          name: '平均热度',
          type: 'line',
          yAxisIndex: 1,
          data: heat,
          smooth: true,
          connectNulls: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { color: SERIES_COLORS.reading, width: 2.2, opacity: seriesOpacity('readingCount') },
          itemStyle: { color: SERIES_COLORS.reading, borderColor: '#ffffff', borderWidth: 1.5 },
          areaStyle: {
            opacity: metric === 'readingCount' ? 1 : 0,
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(239,68,68,0.16)' },
              { offset: 1, color: 'rgba(239,68,68,0)' },
            ]),
          },
        },
        {
          name: '平均订阅人数',
          type: 'line',
          yAxisIndex: 1,
          data: subscriptions,
          smooth: true,
          connectNulls: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: {
            color: SERIES_COLORS.subscriptions,
            width: 2.2,
            opacity: seriesOpacity('subscriptions'),
          },
          itemStyle: { color: SERIES_COLORS.subscriptions, borderColor: '#ffffff', borderWidth: 1.5 },
        },
        {
          name: '平均月票数',
          type: 'line',
          yAxisIndex: 1,
          data: tickets,
          smooth: true,
          connectNulls: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: {
            color: SERIES_COLORS.tickets,
            width: 2.2,
            opacity: seriesOpacity('monthlyTickets'),
          },
          itemStyle: { color: SERIES_COLORS.tickets, borderColor: '#ffffff', borderWidth: 1.5 },
        },
      ],
    };
  }, [data, isMobile, metric]);

  return (
    <ChartCard
      title="月度趋势：热度 / 订阅 / 月票"
      subtitle={`${range.from} 至 ${range.to} · 拖动底部滑块可细看任意月份区间`}
      chartRef={chartRef}
      bodyClassName="h-64 sm:h-80"
    >
      {data.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无月度数据
        </div>
      ) : (
        <EChart ref={chartRef} option={option} ariaLabel="月度热度、订阅人数与月票趋势组合图" />
      )}
    </ChartCard>
  );
}

export default MonthlyTrendChart;
