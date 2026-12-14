import type { RefObject } from 'react';
import { useMemo } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MonthlyPoint } from '../../utils/analytics';
import { formatReading } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface MonthlyTrendChartProps {
  data: MonthlyPoint[];
  chartRef: RefObject<EChartHandle>;
}

export function MonthlyTrendChart({ data, chartRef }: MonthlyTrendChartProps) {
  const isMobile = useIsMobile();
  const option = useMemo<EChartsOption>(() => {
    const labels = data.map((point) => point.label);
    const counts = data.map((point) => point.newCount);
    const heat = data.map((point) => (point.newCount === 0 ? null : point.avgReading));

    return {
      animationDuration: 600,
      grid: { left: 4, right: 4, top: isMobile ? 12 : 36, bottom: isMobile ? 28 : 4, containLabel: true },
      legend: isMobile
        ? {
            bottom: 0,
            left: 'center',
            type: 'scroll',
            itemWidth: 10,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 10 },
            data: ['新作上架数', '平均热度'],
          }
        : {
            top: 0,
            right: 0,
            itemWidth: 10,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 11 },
            data: ['新作上架数', '平均热度'],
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
            `<div>新作上架：<b>${point.newCount}</b> 本</div>`,
            `<div>平均热度：<b>${point.newCount === 0 ? '—' : formatReading(point.avgReading)}</b></div>`,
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
          minInterval: 1,
          splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
          axisLabel: { color: '#94a3b8', fontSize: 10 },
        },
        {
          type: 'value',
          splitLine: { show: false },
          axisLabel: {
            color: '#94a3b8',
            fontSize: 10,
            formatter: (value: number) => formatReading(value),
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
              { offset: 0, color: '#475569' },
              { offset: 1, color: '#94a3b8' },
            ]),
          },
          emphasis: { itemStyle: { color: '#0f172a' } },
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
          lineStyle: { color: '#ef4444', width: 2.2 },
          itemStyle: { color: '#ef4444', borderColor: '#ffffff', borderWidth: 1.5 },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(239,68,68,0.18)' },
              { offset: 1, color: 'rgba(239,68,68,0)' },
            ]),
          },
        },
      ],
    };
  }, [data, isMobile]);

  return (
    <ChartCard
      title="近 12 个月新作上架与热度趋势"
      subtitle="柱状为新作数量，右轴暖红折线为平均在读热度"
      chartRef={chartRef}
      bodyClassName="h-64 sm:h-80"
    >
      {data.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无月度数据
        </div>
      ) : (
        <EChart ref={chartRef} option={option} ariaLabel="近12个月新作上架与热度趋势组合图" />
      )}
    </ChartCard>
  );
}

export default MonthlyTrendChart;
