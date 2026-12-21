import type { RefObject } from 'react';
import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { PlatformStat } from '../../utils/analytics';
import { formatPercent } from '../../utils/analytics';
import { platformColor, platformShort } from '../../utils/platformTheme';
import { useIsMobile } from '../../hooks/useIsMobile';

interface PlatformStructureChartProps {
  stats: PlatformStat[];
  chartRef: RefObject<EChartHandle>;
}

const RATING_TIERS = [
  { name: '9.0+ 高分', color: '#ef4444', emphasis: '#f97316', value: (stat: PlatformStat) => stat.high },
  { name: '8.0-8.9 佳作', color: '#475569', emphasis: '#334155', value: (stat: PlatformStat) => stat.mid },
  { name: '<8.0 普通', color: '#94a3b8', emphasis: '#64748b', value: (stat: PlatformStat) => stat.low },
];

export function PlatformStructureChart({ stats, chartRef }: PlatformStructureChartProps) {
  const isMobile = useIsMobile();

  const option = useMemo<EChartsOption>(() => {
    const totals = new Map(stats.map((item) => [item.platform, item.total]));
    const tiers = RATING_TIERS;

    // 自动适配均衡后的 6 平台列表（豆瓣 / TMDb / IMDb / 猫眼 / 淘票票 / MovieLens）：
    // 用「平台色名称 + 数量」两行富文本，平台较多或移动端时自动收紧字号与柱宽
    const manyPlatforms = stats.length >= 6;
    const rich: Record<
      string,
      { color: string; fontSize: number; fontWeight: number; lineHeight: number; align: 'center' }
    > = {};
    stats.forEach((item, index) => {
      rich[`p${index}`] = {
        color: platformColor(item.platform),
        fontSize: isMobile ? 9 : manyPlatforms ? 9 : 10,
        fontWeight: 600,
        lineHeight: isMobile ? 12 : 13,
        align: 'center',
      };
    });
    rich.count = {
      color: '#94a3b8',
      fontSize: isMobile ? 8 : 9,
      fontWeight: 400,
      lineHeight: isMobile ? 11 : 12,
      align: 'center',
    };

    return {
      animationDuration: 500,
      grid: {
        left: '4%',
        right: '4%',
        top: isMobile ? 8 : 36,
        bottom: isMobile ? 44 : 6,
        containLabel: true,
      },
      legend: isMobile
        ? {
            bottom: 0,
            left: 'center',
            type: 'scroll',
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 10 },
            data: tiers.map((tier) => tier.name),
          }
        : {
            top: 0,
            right: 0,
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 11 },
            data: tiers.map((tier) => tier.name),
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
          const list = params as Array<{ name: string }>;
          const name = list?.[0]?.name ?? '';
          const stat = stats.find((item) => item.platform === name);
          if (!stat) return name;
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${stat.platform}</div>`,
            `<div>影片总量：<b>${stat.total}</b> 部（占全量 ${formatPercent(stat.share)}）</div>`,
            `<div>9.0+ 高分：<b>${stat.high}</b> 部 · 8.0-8.9 佳作：<b>${stat.mid}</b> 部 · &lt;8.0 普通：<b>${stat.low}</b> 部</div>`,
            `<div>平均评分：<b>${stat.avgRating.toFixed(1)}</b></div>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'category',
        data: stats.map((item) => item.platform),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisLabel: {
          interval: 0,
          rich,
          formatter: (value: string) => {
            const index = stats.findIndex((item) => item.platform === value);
            if (index < 0) return value;
            const label = isMobile ? platformShort(value) : value;
            return `{p${index}|${label}}\n{count|${totals.get(value) ?? 0}部}`;
          },
        },
      },
      yAxis: {
        type: 'value',
        max: 100,
        name: '占比',
        nameTextStyle: { color: '#94a3b8', fontSize: 10 },
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: { color: '#94a3b8', fontSize: 10, formatter: '{value}%' },
      },
      series: tiers.map((tier) => ({
        name: tier.name,
        type: 'bar' as const,
        stack: 'structure',
        barMaxWidth: manyPlatforms ? 52 : 64,
        data: stats.map((item) =>
          item.total === 0 ? 0 : Math.round((tier.value(item) / item.total) * 1000) / 10,
        ),
        itemStyle: { color: tier.color },
        emphasis: { itemStyle: { color: tier.emphasis } },
        label: {
          show: true,
          color: '#ffffff',
          fontSize: 10,
          formatter: (params: unknown) => {
            const value = Number((params as { value?: number }).value ?? 0);
            return value >= 8 ? `${value}%` : '';
          },
        },
      })),
    };
  }, [stats, isMobile]);

  return (
    <ChartCard
      title="各平台评分分层结构对比"
      subtitle={'评分分层结构：9.0+ 高分 / 8.0-8.9 佳作 / <8.0 普通 百分比堆叠'}
      chartRef={chartRef}
      className="h-full lg:h-[430px]"
      bodyClassName="h-64 sm:h-80 lg:h-auto lg:flex-1 lg:min-h-0"
    >
      {stats.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无平台数据
        </div>
      ) : (
        <EChart
          ref={chartRef}
          option={option}
          ariaLabel="各平台评分分层结构百分比堆叠柱状图"
        />
      )}
    </ChartCard>
  );
}

export default PlatformStructureChart;
