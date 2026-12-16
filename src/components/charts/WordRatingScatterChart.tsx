import { ZoomOut } from 'lucide-react';
import type { RefObject } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EChartsOption } from 'echarts';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { ScatterPoint, ScatterSeries, WordRatingCorrelation } from '../../utils/analytics';
import { formatReading } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

type ViewMode = 'scatter' | 'buckets';

interface WordRatingScatterChartProps {
  data: ScatterSeries;
  correlation: WordRatingCorrelation;
  chartRef: RefObject<EChartHandle>;
  onSelectNovel?: (novelId: string) => void;
}

type PointDatum = ScatterPoint & { value: [number, number, number] };

function toDatum(point: ScatterPoint): PointDatum {
  return {
    ...point,
    value: [point.wordCount, point.rating, point.readingCount],
  };
}

/** 降序排列：大气泡先绘制垫底，小气泡后绘制浮在最上层。 */
function sortByReadingDesc(points: ScatterPoint[]): ScatterPoint[] {
  return [...points].sort((a, b) => b.readingCount - a.readingCount);
}

export function WordRatingScatterChart({
  data,
  correlation,
  chartRef,
  onSelectNovel,
}: WordRatingScatterChartProps) {
  const isMobile = useIsMobile();
  const [view, setView] = useState<ViewMode>('scatter');
  const [zoomed, setZoomed] = useState(false);

  const maxReading = useMemo(() => {
    let max = 0;
    for (const point of data.ongoing) if (point.readingCount > max) max = point.readingCount;
    for (const point of data.finished) if (point.readingCount > max) max = point.readingCount;
    return max;
  }, [data]);

  // 平方根压缩映射，严格限制在 6~22px（移动端 5~16px）
  const bubbleSize = useCallback(
    (value: unknown): number => {
      const arr = value as [number, number, number];
      const reading = Array.isArray(arr) ? Number(arr[2]) || 0 : 0;
      const minSize = isMobile ? 5 : 6;
      const maxSize = isMobile ? 16 : 22;
      const ratio = maxReading > 0 ? Math.sqrt(Math.min(1, reading / maxReading)) : 0;
      return Math.round((minSize + ratio * (maxSize - minSize)) * 10) / 10;
    },
    [isMobile, maxReading],
  );

  const scatterOption = useMemo<EChartsOption>(() => {
    // 移动端用短标签，避免横跨大半个画布并与轴刻度打架
    const quadrantLabels = isMobile
      ? [
          { text: '高分黑马', left: '9%', top: '11%' },
          { text: '口碑长青', right: '9%', top: '11%' },
          { text: '潜力观察区', left: '11%', bottom: '24%' },
          { text: '口碑预警', right: '11%', bottom: '24%' },
        ]
      : [
          { text: '短小精悍 · 高分黑马', left: '3%', top: '12%' },
          { text: '长篇神作 · 口碑长青', right: '3%', top: '12%' },
          { text: '潜力观察区', left: '3%', bottom: '22%' },
          { text: '长篇口碑预警', right: '3%', bottom: '22%' },
        ];

    const scatterBase = {
      type: 'scatter' as const,
      // 大数据量渲染：≥800 点进入 ECharts large 模式（合并路径绘制），
      // 配合 progressive 分片渲染，保证数千点在移动端缩放/拖拽不卡顿。
      // 注意 large 模式下 symbolSize 回调与 emphasis 细粒度样式会被 ECharts 自动简化。
      large: true,
      largeThreshold: 800,
      progressive: 400,
      progressiveThreshold: 2000,
      symbolSize: bubbleSize,
      itemStyle: {
        opacity: 0.48,
        borderColor: 'rgba(255,255,255,0.65)',
        borderWidth: 1,
      },
      emphasis: {
        focus: 'series' as const,
        scale: 1.35,
        itemStyle: {
          opacity: 0.95,
          borderColor: '#0f172a',
          borderWidth: 1.5,
        },
      },
    };

    const series: EChartsOption['series'] = [
      {
        ...scatterBase,
        name: '连载中',
        data: sortByReadingDesc(data.ongoing).map(toDatum),
        itemStyle: { ...scatterBase.itemStyle, color: '#334155' },
        markLine: {
          silent: true,
          symbol: 'none' as const,
          animation: false,
          lineStyle: { color: '#cbd5e1', type: 'dashed' as const, width: 1 },
          label: { show: false },
          data: [{ xAxis: correlation.avgWordCount }, { yAxis: correlation.avgRating }],
        },
      },
      {
        ...scatterBase,
        name: '已完结',
        data: sortByReadingDesc(data.finished).map(toDatum),
        itemStyle: { ...scatterBase.itemStyle, color: '#ef4444' },
        emphasis: {
          ...scatterBase.emphasis,
          itemStyle: { ...scatterBase.emphasis.itemStyle, borderColor: '#b91c1c' },
        },
      },
      ...(correlation.trend
        ? [
            {
              name: '线性趋势',
              type: 'line' as const,
              data: [correlation.trend.from, correlation.trend.to],
              showSymbol: false,
              silent: true,
              tooltip: { show: false },
              lineStyle: {
                color: '#334155',
                type: 'dashed' as const,
                width: 1.5,
                opacity: 0.75,
              },
              z: 10,
              animation: false,
            },
          ]
        : []),
    ];

    return {
      animationDuration: 600,
      grid: {
        left: isMobile ? 2 : 8,
        right: isMobile ? 12 : 20,
        top: isMobile ? 26 : 34,
        bottom: isMobile ? 52 : 46,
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
      graphic: quadrantLabels.map((label) => ({
        type: 'text',
        silent: true,
        z: 100,
        left: label.left,
        right: label.right,
        top: label.top,
        bottom: label.bottom,
        style: {
          text: label.text,
          fill: '#94a3b8',
          fontSize: isMobile ? 8 : 10,
          fontWeight: 500,
          // 白色文字描边：即使压在密集气泡上也能读清
          textBorderColor: 'rgba(255,255,255,0.92)',
          textBorderWidth: 2.5,
        },
      })),
      dataZoom: [
        {
          type: 'inside',
          xAxisIndex: 0,
          filterMode: 'none',
          zoomOnMouseWheel: true,
          moveOnMouseMove: true,
          moveOnMouseWheel: false,
        },
      ],
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [9, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        formatter: (params: unknown) => {
          const point = (params as { data: PointDatum }).data;
          if (!point) return '';
          return [
            `<div style="font-weight:600;color:#0f172a">《${point.title}》</div>`,
            `<div style="color:#94a3b8;margin-bottom:4px">${point.author} · ${point.platform}</div>`,
            `<div>题材：${point.category} · ${point.status}</div>`,
            `<div>字数：<b>${point.wordCount.toFixed(1)}</b> 万字 · 评分：<b>${point.rating.toFixed(1)}</b></div>`,
            `<div>在读：<b>${formatReading(point.readingCount)}</b></div>`,
            `<div style="margin-top:4px;color:#94a3b8">${point.tags.join(' · ')}</div>`,
          ].join('');
        },
      },
      xAxis: {
        type: 'value',
        name: '字数',
        nameLocation: 'middle',
        nameGap: isMobile ? 24 : 28,
        nameTextStyle: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
        min: correlation.xMin,
        max: correlation.xMax,
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: {
          color: '#94a3b8',
          fontSize: isMobile ? 9 : 10,
          formatter: (value: number) => `${Math.round(value)}万`,
        },
        axisLine: { show: false },
      },
      yAxis: {
        type: 'value',
        name: '评分',
        nameTextStyle: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
        min: correlation.yMin,
        max: correlation.yMax,
        splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
        axisLabel: {
          color: '#94a3b8',
          fontSize: isMobile ? 9 : 10,
          formatter: (value: number) => value.toFixed(1),
        },
        axisLine: { show: false },
      },
      series,
    };
  }, [data, correlation, isMobile, bubbleSize]);

  const bucketOption = useMemo<EChartsOption>(() => {
    const labels = correlation.buckets.map((bucket) => bucket.label);
    return {
      animationDuration: 600,
      grid: {
        left: isMobile ? 2 : 8,
        right: isMobile ? 12 : 20,
        top: isMobile ? 30 : 40,
        bottom: isMobile ? 42 : 34,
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
            data: ['作品数', '平均评分'],
          }
        : {
            top: 0,
            right: 0,
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: '#64748b', fontSize: 11 },
            data: ['作品数', '平均评分'],
          },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [9, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        formatter: (params: unknown) => {
          const list = params as Array<{ seriesName: string; name: string; value: number }>;
          if (!Array.isArray(list) || list.length === 0) return '';
          const header = `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${list[0].name}</div>`;
          const rows = list.map((item) => {
            const text =
              item.seriesName === '平均评分'
                ? Number(item.value).toFixed(2)
                : `${Number(item.value)} 本`;
            return `<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:#64748b">${item.seriesName}</span><b>${text}</b></div>`;
          });
          return header + rows.join('');
        },
      },
      xAxis: {
        type: 'category',
        data: labels,
        axisLabel: {
          color: '#94a3b8',
          fontSize: isMobile ? 8 : 10,
          interval: 0,
          rotate: isMobile ? 34 : 0,
        },
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisTick: { show: false },
      },
      yAxis: [
        {
          type: 'value',
          name: '作品数',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          splitLine: { lineStyle: { color: '#f1f5f9', type: 'dashed' } },
          axisLabel: { color: '#94a3b8', fontSize: isMobile ? 9 : 10 },
          axisLine: { show: false },
        },
        {
          type: 'value',
          name: '平均评分',
          nameTextStyle: { color: '#94a3b8', fontSize: 10 },
          min: correlation.yMin,
          max: correlation.yMax,
          splitLine: { show: false },
          axisLabel: {
            color: '#94a3b8',
            fontSize: isMobile ? 9 : 10,
            formatter: (value: number) => value.toFixed(1),
          },
          axisLine: { show: false },
        },
      ],
      series: [
        {
          name: '作品数',
          type: 'bar',
          data: correlation.buckets.map((bucket) => bucket.count),
          barMaxWidth: 30,
          itemStyle: { color: '#cbd5e1', borderRadius: [4, 4, 0, 0] },
          emphasis: { itemStyle: { color: '#94a3b8' } },
        },
        {
          name: '平均评分',
          type: 'line',
          yAxisIndex: 1,
          data: correlation.buckets.map((bucket) => bucket.avgRating),
          smooth: true,
          symbolSize: 7,
          lineStyle: { width: 2, color: '#ef4444' },
          itemStyle: { color: '#ef4444' },
        },
      ],
    };
  }, [correlation, isMobile]);

  // 每次 option 重算（筛选 / 视图切换）都会重置缩放状态
  useEffect(() => {
    setZoomed(false);
  }, [scatterOption, bucketOption]);

  const total = data.ongoing.length + data.finished.length;

  const subtitle = useMemo(() => {
    if (correlation.sampleSize === 0) return '当前筛选无作品可分析';
    const base = `均分 ${correlation.avgRating.toFixed(1)} / 均字数 ${correlation.avgWordCount.toFixed(1)}万`;
    if (correlation.pearson === null) {
      return `样本 ${correlation.sampleSize} 本 · 样本不足，无法判断相关性 · ${base}`;
    }
    return `相关系数 r = ${correlation.pearson.toFixed(2)}（${correlation.strength}） · ${base}`;
  }, [correlation]);

  const handleChartClick = useCallback(
    (params: unknown) => {
      if (!onSelectNovel) return;
      const payload = params as { componentType?: string; data?: unknown };
      if (payload.componentType !== 'series') return;
      const datum = payload.data as PointDatum | undefined;
      if (datum && typeof datum.id === 'string' && datum.id) onSelectNovel(datum.id);
    },
    [onSelectNovel],
  );

  const resetZoom = useCallback(() => {
    chartRef.current?.getInstance()?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    setZoomed(false);
  }, [chartRef]);

  const handleDataZoom = useCallback(() => setZoomed(true), []);

  const viewSwitch = (
    <div className="flex rounded-md bg-slate-100 p-0.5 text-[10px] sm:text-[11px]">
      <button
        type="button"
        onClick={() => setView('scatter')}
        aria-pressed={view === 'scatter'}
        className={`rounded px-1.5 py-0.5 transition-colors sm:px-2 ${
          view === 'scatter' ? 'bg-white font-medium text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
        }`}
      >
        气泡分布
      </button>
      <button
        type="button"
        onClick={() => setView('buckets')}
        aria-pressed={view === 'buckets'}
        className={`rounded px-1.5 py-0.5 transition-colors sm:px-2 ${
          view === 'buckets' ? 'bg-white font-medium text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
        }`}
      >
        区间均值
      </button>
    </div>
  );

  return (
    <ChartCard
      title="字数与评分相关性分析"
      subtitle={subtitle}
      subtitleClassName="leading-4 sm:line-clamp-1"
      actions={viewSwitch}
      chartRef={chartRef}
      bodyClassName="h-64 sm:h-80"
    >
      {total === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-1 text-sm text-ink-500">
          <span>当前筛选无作品可分析</span>
          <span className="text-xs text-ink-300">调整筛选后再查看相关性</span>
        </div>
      ) : view === 'scatter' ? (
        <>
          {zoomed ? (
            <button
              type="button"
              onClick={resetZoom}
              className="absolute right-1 top-1 z-10 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/95 px-1.5 py-0.5 text-[10px] text-ink-600 shadow-sm transition-colors hover:text-ink-900"
            >
              <ZoomOut size={11} />
              重置缩放
            </button>
          ) : null}
          <EChart
            ref={chartRef}
            option={scatterOption}
            onChartClick={handleChartClick}
            onDataZoom={handleDataZoom}
            ariaLabel="字数与评分相关性气泡散点图"
          />
        </>
      ) : (
        <EChart
          ref={chartRef}
          option={bucketOption}
          ariaLabel="各字数区间作品数与平均评分柱线组合图"
        />
      )}
    </ChartCard>
  );
}

export default WordRatingScatterChart;
