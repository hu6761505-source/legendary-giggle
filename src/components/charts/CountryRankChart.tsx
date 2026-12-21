import type { RefObject } from 'react';
import { useMemo, useState } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { CountryStat } from '../../utils/analytics';
import { countryMetricValue, formatReviewCount } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

type CountryMetricMode = 'reviewCount' | 'avgRating' | 'count';

const COUNTRY_METRICS: Array<{ key: CountryMetricMode; label: string }> = [
  { key: 'reviewCount', label: '评价人数' },
  { key: 'avgRating', label: '平均评分' },
  { key: 'count', label: '影片数' },
];

interface CountryRankChartProps {
  countries: CountryStat[];
  /** 'all' 表示全球未选中 */
  activeCountry: string;
  onCountryClick: (country: string) => void;
  chartRef: RefObject<EChartHandle>;
}

function formatCountryValue(value: number, mode: CountryMetricMode): string {
  if (mode === 'avgRating') return value.toFixed(2);
  if (mode === 'count') return `${Math.round(value)}`;
  return formatReviewCount(value);
}

/** 制片国家 / 地区 TOP 12 横向排行：三指标切换 + Tooltip 明细 + 点击柱条联动全局筛选。 */
export function CountryRankChart({
  countries,
  activeCountry,
  onCountryClick,
  chartRef,
}: CountryRankChartProps) {
  const isMobile = useIsMobile();
  const [mode, setMode] = useState<CountryMetricMode>('reviewCount');
  const modeLabel = COUNTRY_METRICS.find((item) => item.key === mode)?.label ?? '评价人数';

  const ranked = useMemo(
    () =>
      [...countries]
        .sort(
          (a, b) =>
            countryMetricValue(b, mode) - countryMetricValue(a, mode) ||
            b.count - a.count ||
            a.name.localeCompare(b.name, 'zh-Hans-CN'),
        )
        .slice(0, 12),
    [countries, mode],
  );

  const option = useMemo<EChartsOption>(() => {
    const rows = [...ranked].reverse();
    return {
      animationDuration: 500,
      grid: {
        left: 4,
        right: isMobile ? 48 : 64,
        top: 8,
        bottom: 4,
        containLabel: true,
      },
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
          const stat = countries.find((item) => item.name === name);
          if (!stat) return '';
          const top = stat.topMovie;
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${stat.name}</div>`,
            `<div>影片数：<b>${stat.count}</b> 部</div>`,
            `<div>平均评分：<b>${stat.avgRating.toFixed(2)}</b> 分</div>`,
            `<div>评价总数：<b>${formatReviewCount(stat.totalReviewCount)}</b> 人</div>`,
            `<div>累计票房：<b>${formatReviewCount(stat.totalBoxOffice)}</b> 万元</div>`,
            top
              ? `<div style="margin-top:4px">代表作 TOP 1：<b>《${top.title}》</b> ${top.director}</div>`
              : '',
            `<div style="margin-top:4px;color:#94a3b8">点击柱条联动全屏筛选</div>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: {
          color: '#94a3b8',
          fontSize: 10,
          formatter: (value: number) =>
            mode === 'avgRating'
              ? value.toFixed(1)
              : mode === 'count'
                ? String(value)
                : formatReviewCount(value),
        },
      },
      yAxis: {
        type: 'category',
        data: rows.map((item) => item.name),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisLabel: {
          color: '#475569',
          fontSize: isMobile ? 10 : 11,
          width: 78,
          overflow: 'truncate',
        },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 18,
          data: rows.map((item) => ({
            name: item.name,
            value: countryMetricValue(item, mode),
            itemStyle: {
              borderRadius: [0, 4, 4, 0],
              color:
                activeCountry === item.name
                  ? '#ef4444'
                  : new echarts.graphic.LinearGradient(0, 0, 1, 0, [
                      { offset: 0, color: '#334155' },
                      { offset: 1, color: '#94a3b8' },
                    ]),
            },
            label: {
              show: true,
              position: 'right',
              color: activeCountry === item.name ? '#ef4444' : '#64748b',
              fontSize: 10,
              formatter: () => formatCountryValue(countryMetricValue(item, mode), mode),
            },
          })),
        },
      ],
    };
  }, [ranked, countries, mode, activeCountry, isMobile]);

  const totalWorks = countries.reduce((sum, item) => sum + item.count, 0);

  return (
    <ChartCard
      title="制片国家 / 地区热力排行 TOP 12"
      subtitle={`按${modeLabel}排序 · 覆盖 ${countries.length} 个国家/地区 / ${totalWorks} 部影片${
        activeCountry === 'all' ? '' : ` · 已选中 ${activeCountry}`
      }`}
      chartRef={chartRef}
      className="h-full lg:h-[430px]"
      bodyClassName="h-[360px] sm:h-[420px] lg:h-auto lg:flex-1 lg:min-h-0"
      actions={
        <div className="flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
          {COUNTRY_METRICS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setMode(item.key)}
              aria-pressed={mode === item.key}
              className={`whitespace-nowrap rounded px-2 py-1 text-[10px] font-medium transition-colors sm:text-[11px] ${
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
      {countries.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无国家 / 地区数据
        </div>
      ) : (
        <EChart
          ref={chartRef}
          option={option}
          ariaLabel="制片国家地区热力排行，支持评价人数、平均评分、影片数切换，点击柱条筛选"
          onChartClick={(params) => {
            const name = String((params as { name?: string }).name ?? '');
            if (name) onCountryClick(name);
          }}
        />
      )}
    </ChartCard>
  );
}

export default CountryRankChart;
