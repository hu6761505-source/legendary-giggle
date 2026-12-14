import type { RefObject } from 'react';
import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { TagStat } from '../../utils/analytics';
import { formatPercent, formatReading } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface TagTreemapChartProps {
  tags: TagStat[];
  chartRef: RefObject<EChartHandle>;
}

const TAG_COLORS = [
  '#0f172a',
  '#1e293b',
  '#334155',
  '#475569',
  '#64748b',
  '#94a3b8',
  '#be123c',
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#0e7490',
  '#155e75',
  '#7c3aed',
  '#6d28d9',
  '#9f1239',
];

export function TagTreemapChart({ tags, chartRef }: TagTreemapChartProps) {
  const isMobile = useIsMobile();
  const option = useMemo<EChartsOption>(
    () => ({
      animationDuration: 500,
      tooltip: {
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [8, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        formatter: (params: unknown) => {
          const item = (params as { data: TagStat }).data;
          if (!item) return '';
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${item.name}</div>`,
            `<div>出现作品：<b>${item.value}</b> 本（覆盖率 ${formatPercent(item.share)}）</div>`,
            `<div>平均评分：<b>${item.avgRating.toFixed(1)}</b></div>`,
            `<div>平均热度：<b>${formatReading(item.avgReading)}</b></div>`,
          ].join('');
        },
      },
      series: [
        {
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          data: tags.map((tag, index) => ({
            ...tag,
            itemStyle: { color: TAG_COLORS[index % TAG_COLORS.length] },
          })),
          label: {
            show: true,
            color: '#ffffff',
            fontSize: isMobile ? 10 : 11,
            lineHeight: 15,
            formatter: (params: unknown) => {
              const item = params as { name?: string; value?: number };
              const name = item.name ?? '';
              const shortName =
                isMobile && name.length > 3 ? `${name.slice(0, 3)}…` : name;
              return `${shortName}\n${item.value ?? 0} 本`;
            },
          },
          itemStyle: {
            borderColor: '#ffffff',
            borderWidth: 2,
            gapWidth: 2,
            borderRadius: 4,
          },
          emphasis: {
            label: { fontSize: 12, fontWeight: 'bold' as const },
            itemStyle: { borderColor: '#0f172a', borderWidth: 2 },
          },
        },
      ],
    }),
    [tags, isMobile],
  );

  return (
    <ChartCard
      title="高频热门标签分布 TOP 15"
      subtitle="矩形面积映射标签出现频次"
      chartRef={chartRef}
      bodyClassName="h-64 sm:h-80"
    >
      {tags.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无标签数据
        </div>
      ) : (
        <EChart ref={chartRef} option={option} ariaLabel="高频热门标签矩形树图" />
      )}
    </ChartCard>
  );
}

export default TagTreemapChart;
