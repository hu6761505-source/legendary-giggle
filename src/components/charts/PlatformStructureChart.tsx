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

export function PlatformStructureChart({ stats, chartRef }: PlatformStructureChartProps) {
  const isMobile = useIsMobile();
  const option = useMemo<EChartsOption>(() => {
    const totals = new Map(stats.map((item) => [item.platform, item.total]));

    // 6 平台时用「平台色简称 + 数量」两行富文本，移动端一律用简称避免重叠
    const rich: Record<
      string,
      { color: string; fontSize: number; fontWeight: number; lineHeight: number; align: 'center' }
    > = {};
    stats.forEach((item, index) => {
      rich[`p${index}`] = {
        color: platformColor(item.platform),
        fontSize: isMobile ? 9 : 10,
        fontWeight: 600,
        lineHeight: isMobile ? 12 : 14,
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
      grid: { left: '4%', right: '4%', top: isMobile ? 8 : 36, bottom: isMobile ? 44 : 6, containLabel: true },
      legend: isMobile
        ? {
            bottom: 0,
            left: 'center',
            type: 'scroll',
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 10 },
            data: ['连载中', '已完结'],
          }
        : {
            top: 0,
            right: 0,
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 11 },
            data: ['连载中', '已完结'],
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
            `<div>作品总量：<b>${stat.total}</b> 本（占全量 ${formatPercent(stat.share)}）</div>`,
            `<div>连载中：<b>${stat.ongoing}</b> 本 · 已完结：<b>${stat.finished}</b> 本</div>`,
            `<div>完结率：<b>${formatPercent(stat.finishedRate)}</b> · 平均评分 <b>${stat.avgRating.toFixed(
              1,
            )}</b></div>`,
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
            return `{p${index}|${label}}\n{count|${totals.get(value) ?? 0}本}`;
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
      series: [
        {
          name: '连载中',
          type: 'bar',
          stack: 'structure',
          barMaxWidth: 64,
          data: stats.map((item) => Math.round((item.ongoing / item.total) * 1000) / 10),
          itemStyle: { color: '#94a3b8' },
          emphasis: { itemStyle: { color: '#64748b' } },
          label: {
            show: true,
            color: '#ffffff',
            fontSize: 10,
            formatter: (params: unknown) => {
              const value = Number((params as { value?: number }).value ?? 0);
              return value >= 8 ? `${value}%` : '';
            },
          },
        },
        {
          name: '已完结',
          type: 'bar',
          stack: 'structure',
          barMaxWidth: 64,
          data: stats.map((item) => Math.round((item.finished / item.total) * 1000) / 10),
          itemStyle: { color: '#ef4444', borderRadius: [0, 0, 0, 0] },
          emphasis: { itemStyle: { color: '#f97316' } },
          label: {
            show: true,
            color: '#ffffff',
            fontSize: 10,
            formatter: (params: unknown) => {
              const value = Number((params as { value?: number }).value ?? 0);
              return value >= 8 ? `${value}%` : '';
            },
          },
        },
      ],
    };
  }, [stats, isMobile]);

  return (
    <ChartCard
      title="各平台连载与完结结构对比"
      subtitle="百分比堆叠柱状图：平台作品量与完本结构"
      chartRef={chartRef}
      bodyClassName="h-64 sm:h-80"
    >
      {stats.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无平台数据
        </div>
      ) : (
        <EChart ref={chartRef} option={option} ariaLabel="各平台连载与完结百分比堆叠柱状图" />
      )}
    </ChartCard>
  );
}

export default PlatformStructureChart;
