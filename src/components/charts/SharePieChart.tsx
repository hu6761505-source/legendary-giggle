import type { EChartsOption } from 'echarts';
import { useMemo } from 'react';
import type { RefObject } from 'react';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MetricKey } from '../../types/movie';
import type { ShareDimension, ShareSlice } from '../../utils/analytics';
import { CATEGORY_COLORS, SHARE_DIMENSIONS, formatPercent, formatReviewCount } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface SharePieChartProps {
  slices: ShareSlice[];
  dimension: ShareDimension;
  onDimensionChange: (dimension: ShareDimension) => void;
  /** 当前选中扇区名；未选中为 'all' */
  activeName: string;
  onSliceClick: (name: string) => void;
  metric: MetricKey;
  chartRef: RefObject<EChartHandle>;
}

export function SharePieChart({
  slices,
  dimension,
  onDimensionChange,
  activeName,
  onSliceClick,
  metric,
  chartRef,
}: SharePieChartProps) {
  const isMobile = useIsMobile();
  const dimensionLabel =
    SHARE_DIMENSIONS.find((item) => item.key === dimension)?.label ?? '类型占比';

  // 平均评分不可求和：当顶栏选择「平均评分」时自动回退按影片数统计占比，
  // 仅当顶栏选择「评价人数」时按真实评价人数占比。
  const useReviewCount = metric === 'reviewCount' && slices.some((slice) => slice.totalReviewCount > 0);
  const weightOf = (slice: ShareSlice): number =>
    useReviewCount ? slice.totalReviewCount : slice.count;
  const totalWeight = slices.reduce((sum, slice) => sum + weightOf(slice), 0);
  const shareOf = (slice: ShareSlice): number =>
    totalWeight > 0 ? (weightOf(slice) / totalWeight) * 100 : 0;
  const shareMetricLabel = useReviewCount ? '按评价人数占比' : '按影片数占比';

  const option = useMemo<EChartsOption>(() => {
    const data = slices.map((slice, index) => ({
      name: slice.name,
      value: weightOf(slice),
      selected: activeName === slice.name,
      itemStyle: { color: CATEGORY_COLORS[index % CATEGORY_COLORS.length] },
    }));

    return {
      animationDuration: 500,
      color: CATEGORY_COLORS,
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [8, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        formatter: (params: unknown) => {
          const name = String((params as { name?: string }).name ?? '');
          const slice = slices.find((item) => item.name === name);
          if (!slice) return name;
          const share = formatPercent(shareOf(slice));
          const metricLine = useReviewCount
            ? `<div>评价人数：<b>${formatReviewCount(slice.totalReviewCount)}</b>（${share}）</div>`
            : `<div>影片数：<b>${slice.count}</b> 部（${share}）</div>`;
          const secondaryLine = useReviewCount
            ? `<div>影片数：<b>${slice.count}</b> 部</div>`
            : `<div>累计评价：<b>${formatReviewCount(slice.totalReviewCount)}</b></div>`;
          const fallbackNote =
            metric === 'avgRating'
              ? '<div style="margin-top:3px;color:#94a3b8">平均评分不求和，已按影片数统计占比</div>'
              : '';
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${slice.name}</div>`,
            metricLine,
            secondaryLine,
            fallbackNote,
            `<div style="margin-top:4px;color:#94a3b8">点击扇区联动全局筛选</div>`,
          ].join('');
        },
      },
      legend: {
        type: 'scroll',
        orient: isMobile ? 'horizontal' : 'vertical',
        left: isMobile ? 'center' : 'left',
        bottom: isMobile ? 0 : undefined,
        top: isMobile ? undefined : 'middle',
        itemWidth: 9,
        itemHeight: 9,
        textStyle: { color: '#64748b', fontSize: isMobile ? 10 : 11 },
      },
      series: [
        {
          name: dimensionLabel,
          type: 'pie',
          radius: isMobile ? ['38%', '58%'] : ['46%', '70%'],
          center: isMobile ? ['50%', '44%'] : ['66%', '50%'],
          selectedMode: 'single',
          selectedOffset: 12,
          avoidLabelOverlap: true,
          itemStyle: { borderColor: '#ffffff', borderWidth: 2, borderRadius: 3 },
          label: {
            show: !isMobile,
            formatter: '{b}\n{d}%',
            color: '#475569',
            fontSize: 10,
            lineHeight: 14,
          },
          labelLine: { length: 8, length2: 8, lineStyle: { color: '#cbd5e1' } },
          emphasis: {
            scale: true,
            scaleSize: 6,
            label: { show: true, fontWeight: 'bold', color: '#0f172a' },
            itemStyle: { shadowBlur: 12, shadowColor: 'rgba(15,23,42,0.18)' },
          },
          data,
        },
      ],
    };
  }, [slices, dimensionLabel, activeName, isMobile, useReviewCount, totalWeight, metric]);

  return (
    <ChartCard
      title="结构占比分布"
      subtitle={`按${dimensionLabel.replace('占比', '')}拆分 · ${shareMetricLabel}`}
      chartRef={chartRef}
      className="h-full lg:h-[430px]"
      bodyClassName="h-64 sm:h-80 lg:h-auto lg:flex-1 lg:min-h-0"
      actions={
        <div className="flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
          {SHARE_DIMENSIONS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onDimensionChange(item.key)}
              className={`whitespace-nowrap rounded px-1.5 py-1 text-[10px] font-medium transition-colors sm:text-[11px] ${
                dimension === item.key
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
      {slices.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无占比数据
        </div>
      ) : (
        <EChart
          ref={chartRef}
          option={option}
          ariaLabel="类型与制片大区占比环形饼图"
          onChartClick={(params) => {
            const name = String((params as { name?: string }).name ?? '');
            if (name) onSliceClick(name);
          }}
        />
      )}
    </ChartCard>
  );
}

export default SharePieChart;
