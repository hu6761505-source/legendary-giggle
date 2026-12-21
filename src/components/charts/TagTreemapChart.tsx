import type { RefObject } from 'react';
import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { TagStat } from '../../utils/analytics';
import { formatPercent, formatReviewCount } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface TagTreemapChartProps {
  tags: TagStat[];
  chartRef: RefObject<EChartHandle>;
}

/** 深石板蓝渐变 + 暖珊瑚红高亮，仅在首位强调，其余保持克制。 */
const TAG_COLORS = [
  '#dc2626',
  '#0f172a',
  '#1e293b',
  '#64748b',
  '#0e7490',
  '#b91c1c',
  '#c2410c',
  '#5b21b6',
  '#475569',
  '#334155',
];

/** 手机端 TOP 8、桌面端 TOP 10，剔除长尾避免出现无字空色块。 */
const MOBILE_TAG_LIMIT = 8;
const DESKTOP_TAG_LIMIT = 10;

export function TagTreemapChart({ tags, chartRef }: TagTreemapChartProps) {
  const isMobile = useIsMobile();
  const limit = isMobile ? MOBILE_TAG_LIMIT : DESKTOP_TAG_LIMIT;
  const visibleTags = useMemo(() => tags.slice(0, limit), [tags, limit]);
  const totalValue = useMemo(
    () => visibleTags.reduce((sum, tag) => sum + tag.value, 0) || 1,
    [visibleTags],
  );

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
            `<div>出现影片：<b>${item.value}</b> 部（覆盖率 ${formatPercent(item.share)}）</div>`,
            `<div>平均评分：<b>${item.avgRating.toFixed(1)}</b></div>`,
            `<div>平均评价：<b>${formatReviewCount(item.avgReviewCount)}</b></div>`,
          ].join('');
        },
      },
      series: [
        {
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 2,
          right: 2,
          top: 2,
          bottom: 2,
          data: visibleTags.map((tag, index) => ({
            ...tag,
            itemStyle: { color: TAG_COLORS[index % TAG_COLORS.length] },
          })),
          label: {
            show: true,
            color: '#ffffff',
            fontSize: isMobile ? 10 : 11,
            lineHeight: 15,
            formatter: (params: unknown) => {
              const item = (params as { data?: TagStat }).data;
              if (!item) return '';
              const ratio = item.value / totalValue;
              // 尾部小方块只显示单行标签，避免双行文字上下都被裁切。
              return ratio < 0.06 ? item.name : `${item.name}\n${item.value} 部`;
            },
          },
          itemStyle: {
            borderColor: '#ffffff',
            borderWidth: 2,
            gapWidth: 4,
            borderRadius: 6,
          },
          emphasis: {
            label: { fontSize: 12, fontWeight: 'bold' as const },
            itemStyle: { borderColor: '#0f172a', borderWidth: 2 },
          },
        },
      ],
    }),
    [visibleTags, totalValue, isMobile],
  );

  return (
    <ChartCard
      title={`高频热门标签分布 TOP ${limit}`}
      subtitle="矩形面积映射标签出现频次"
      chartRef={chartRef}
      className="h-full lg:h-[400px]"
      bodyClassName="h-64 sm:h-80 lg:h-auto lg:flex-1 lg:min-h-0"
    >
      {visibleTags.length === 0 ? (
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
