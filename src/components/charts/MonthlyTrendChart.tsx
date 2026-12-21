import type { RefObject } from 'react';
import { useMemo } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MetricKey, MonthRange } from '../../types/movie';
import type { MonthlyPoint } from '../../utils/analytics';
import { formatReviewCount } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface MonthlyTrendChartProps {
  data: MonthlyPoint[];
  metric: MetricKey;
  range: MonthRange;
  chartRef: RefObject<EChartHandle>;
}

const SERIES_COLORS = {
  review: '#ef4444',
  wishCount: '#334155',
  tickets: '#0e7490',
};

export function MonthlyTrendChart({ data, metric, range, chartRef }: MonthlyTrendChartProps) {
  const isMobile = useIsMobile();

  const option = useMemo<EChartsOption>(() => {
    const labels = data.map((point) => point.label);
    const counts = data.map((point) => point.newCount);
    const nullIfEmpty = (value: number, count: number) => (count === 0 ? null : value);
    const heat = data.map((point) => nullIfEmpty(point.avgReviewCount, point.newCount));
    const wishCount = data.map((point) => nullIfEmpty(point.avgWishCount, point.newCount));
    const tickets = data.map((point) => nullIfEmpty(point.avgBoxOffice, point.newCount));
    const ratings = data.map((point) => nullIfEmpty(point.avgRating, point.newCount));

    const legendData = ['新片上映数', '平均评价', '平均想看人数', '平均票房(万元)', '平均评分'];
    const seriesOpacity = (key: MetricKey) => (metric === key ? 1 : 0.4);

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
        right: isMobile ? 6 : 10,
        top: isMobile ? 50 : 60,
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
            data: legendData,
          }
        : {
            top: 0,
            left: 'center',
            itemWidth: 10,
            itemHeight: 8,
            itemGap: 10,
            textStyle: { color: '#64748b', fontSize: 10 },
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
          const dash = (value: number) => (point.newCount === 0 ? '—' : formatReviewCount(value));
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${point.month}</div>`,
            `<div>新片上映：<b>${point.newCount}</b> 部</div>`,
            `<div>平均评价：<b>${dash(point.avgReviewCount)}</b></div>`,
            `<div>平均想看：<b>${dash(point.avgWishCount)}</b> 人</div>`,
            `<div>平均票房：<b>${dash(point.avgBoxOffice)}</b> 万元</div>`,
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
          name: '均值',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          splitLine: { show: false },
          axisLabel: {
            color: '#94a3b8',
            fontSize: 10,
            formatter: (value: number) => formatReviewCount(value),
          },
        },
        {
          type: 'value',
          name: '评分',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          position: 'right',
          offset: isMobile ? 30 : 44,
          min: 6,
          max: 10,
          splitLine: { show: false },
          axisLine: { show: false },
          axisLabel: {
            color: '#b45309',
            fontSize: 9,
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
          name: '平均评价',
          type: 'line',
          yAxisIndex: 1,
          data: heat,
          smooth: true,
          connectNulls: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { color: SERIES_COLORS.review, width: 2.2, opacity: seriesOpacity('reviewCount') },
          itemStyle: { color: SERIES_COLORS.review, borderColor: '#ffffff', borderWidth: 1.5 },
          areaStyle: {
            opacity: metric === 'reviewCount' ? 1 : 0,
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(239,68,68,0.16)' },
              { offset: 1, color: 'rgba(239,68,68,0)' },
            ]),
          },
        },
        {
          name: '平均想看人数',
          type: 'line',
          yAxisIndex: 1,
          data: wishCount,
          smooth: true,
          connectNulls: false,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: {
            color: SERIES_COLORS.wishCount,
            width: 2.2,
            opacity: seriesOpacity('wishCount'),
          },
          itemStyle: { color: SERIES_COLORS.wishCount, borderColor: '#ffffff', borderWidth: 1.5 },
        },
        {
          name: '平均票房(万元)',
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
            opacity: seriesOpacity('boxOffice'),
          },
          itemStyle: { color: SERIES_COLORS.tickets, borderColor: '#ffffff', borderWidth: 1.5 },
        },
        {
          name: '平均评分',
          type: 'line',
          yAxisIndex: 2,
          data: ratings,
          smooth: true,
          connectNulls: false,
          symbol: 'diamond',
          symbolSize: 5,
          lineStyle: {
            color: '#d97706',
            width: metric === 'avgRating' ? 2.6 : 1.8,
            type: 'dashed',
            opacity: metric === 'avgRating' ? 1 : 0.6,
          },
          itemStyle: { color: '#d97706', borderColor: '#ffffff', borderWidth: 1.2 },
        },
      ],
    };
  }, [data, isMobile, metric]);

  return (
    <ChartCard
      title="上映趋势：新片数量 / 评价 / 想看 / 票房 / 评分"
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
        <EChart ref={chartRef} option={option} ariaLabel="月度热度、想看人数与票房趋势组合图" />
      )}
    </ChartCard>
  );
}

export default MonthlyTrendChart;
