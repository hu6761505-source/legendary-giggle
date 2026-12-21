import type { RefObject } from 'react';
import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MetricKey } from '../../types/movie';
import { METRIC_OPTIONS } from '../../types/movie';
import type { CategoryStat } from '../../utils/analytics';
import { categoryMetricValue, formatMetric, formatPercent, formatReviewCount } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

export type CategoryRankMode = 'count' | 'metric';

interface CategoryBarChartProps {
  stats: CategoryStat[];
  mode: CategoryRankMode;
  onModeChange: (mode: CategoryRankMode) => void;
  metric: MetricKey;
  activeCategory: string;
  onCategoryClick: (category: string) => void;
  chartRef: RefObject<EChartHandle>;
}

const SLATE = '#334155';
const CORAL = '#ef4444';

export function CategoryBarChart({
  stats,
  mode,
  onModeChange,
  metric,
  activeCategory,
  onCategoryClick,
  chartRef,
}: CategoryBarChartProps) {
  const isMobile = useIsMobile();
  const metricOption = METRIC_OPTIONS.find((item) => item.key === metric) ?? METRIC_OPTIONS[0];

  const option = useMemo<EChartsOption>(() => {
    const valueOf = (stat: CategoryStat) =>
      mode === 'count' ? stat.count : categoryMetricValue(stat, metric);
    const sorted = [...stats].sort((a, b) => valueOf(a) - valueOf(b));
    const hasSelection = activeCategory !== 'all';

    return {
      animationDuration: 500,
      grid: { left: 0, right: isMobile ? 34 : 52, top: 8, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,23,42,0.04)' } },
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [8, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        formatter: (params: unknown) => {
          const list = params as Array<{ name: string }>;
          const name = list?.[0]?.name ?? '';
          const stat = stats.find((item) => item.category === name);
          if (!stat) return name;
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${stat.category}</div>`,
            `<div>影片数：<b>${stat.count}</b> 部（${formatPercent(stat.share)}）</div>`,
            `<div>总评价：<b>${formatReviewCount(stat.totalReviewCount)}</b></div>`,
            `<div>总想看：<b>${formatReviewCount(stat.totalWishCount)}</b> 人</div>`,
            `<div>总票房：<b>${formatReviewCount(stat.totalBoxOffice)}</b> 票</div>`,
            `<div>平均评分：<b>${stat.avgRating.toFixed(1)}</b> · 经典占比 ${formatPercent(
              stat.finishedRate,
            )}</div>`,
            `<div style="margin-top:4px;color:#94a3b8">点击柱体可下钻该类型</div>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: {
          color: '#94a3b8',
          fontSize: 10,
          formatter: (value: number) => (mode === 'count' ? `${value}` : formatMetric(value, metric)),
        },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'category',
        data: sorted.map((item) => item.category),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: '#475569',
          fontSize: isMobile ? 10 : 11,
          formatter: (value: string) =>
            isMobile && value.length > 4 ? `${value.slice(0, 4)}…` : value,
        },
      },
      series: [
        {
          type: 'bar',
          cursor: 'pointer',
          barWidth: '58%',
          data: sorted.map((item) => {
            const selected = activeCategory === item.category;
            return {
              value: valueOf(item),
              itemStyle: {
                color: selected ? CORAL : SLATE,
                opacity: hasSelection && !selected ? 0.3 : 1,
                borderRadius: [0, 4, 4, 0],
              },
            };
          }),
          label: {
            show: true,
            position: 'right',
            color: '#64748b',
            fontSize: 10,
            formatter: (params: unknown) => {
              const value = Number((params as { value?: number }).value ?? 0);
              return mode === 'count' ? `${value}` : formatMetric(value, metric);
            },
          },
          emphasis: {
            itemStyle: { color: CORAL },
          },
        },
      ],
    };
  }, [stats, mode, metric, activeCategory, isMobile]);

  return (
    <ChartCard
      title={mode === 'count' ? '类型影片数排行' : `类型${metricOption.label}排行`}
      subtitle="点击柱体下钻为全局类型筛选，再次点击取消"
      chartRef={chartRef}
      className="h-full lg:h-[420px]"
      bodyClassName="h-64 sm:h-80 lg:h-auto lg:flex-1 lg:min-h-0"
      actions={
        <div className="flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
          {(
            [
              { key: 'count', label: '影片数' },
              { key: 'metric', label: metricOption.label },
            ] as Array<{ key: CategoryRankMode; label: string }>
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onModeChange(item.key)}
              className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                mode === item.key
                  ? 'bg-white text-ink-900 shadow-sm'
                  : 'text-ink-500 hover:text-ink-700'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      }
    >
      {stats.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-1 text-sm text-ink-500">
          <span>当前筛选无类型数据</span>
          <span className="text-xs text-ink-300">试着放宽筛选条件</span>
        </div>
      ) : (
        <EChart
          ref={chartRef}
          option={option}
          ariaLabel="类型热度排行横向柱状图"
          onChartClick={(params) => {
            if (typeof params.name === 'string' && params.name) onCategoryClick(params.name);
          }}
        />
      )}
    </ChartCard>
  );
}

export default CategoryBarChart;
