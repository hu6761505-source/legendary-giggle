import { Minus, Plus, RotateCcw } from 'lucide-react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import { useMemo, useState } from 'react';
import type { RefObject } from 'react';
import chinaGeoRaw from '../../assets/geo/china.json?raw';
import type { EChartHandle } from '../common/EChart';
import { EChart } from '../common/EChart';
import { ChartCard } from '../common/ChartCard';
import type { MetricKey } from '../../types/novel';
import { METRIC_OPTIONS } from '../../types/novel';
import type { RegionStat } from '../../utils/analytics';
import { formatReading, regionMetricValue } from '../../utils/analytics';
import { useIsMobile } from '../../hooks/useIsMobile';

interface ChinaRegionMapProps {
  regions: RegionStat[];
  metric: MetricKey;
  /** 'all' 表示全国未选中 */
  activeRegion: string;
  onRegionClick: (region: string) => void;
  chartRef: RefObject<EChartHandle>;
}

let mapRegistered = false;

/** 本地 GeoJSON 一次性注册：构建期内置，绝不依赖线上地图服务（无 CORS / 404 风险）。 */
function ensureChinaMap(): void {
  if (mapRegistered) return;
  const geoJson = JSON.parse(chinaGeoRaw) as Parameters<typeof echarts.registerMap>[1];
  echarts.registerMap('china', geoJson);
  mapRegistered = true;
}

const ZOOM_STEP = 1.45;

export function ChinaRegionMap({
  regions,
  metric,
  activeRegion,
  onRegionClick,
  chartRef,
}: ChinaRegionMapProps) {
  ensureChinaMap();
  const isMobile = useIsMobile();
  const [zoom, setZoom] = useState(1);
  const [center, setCenter] = useState<[number, number] | null>(null);

  const metricOption = METRIC_OPTIONS.find((item) => item.key === metric) ?? METRIC_OPTIONS[0];
  const statByName = useMemo(
    () => new Map(regions.map((region) => [region.name, region])),
    [regions],
  );
  /**
   * 色阶按省份分位着色：省份热度高度集中（中位数约 81 万、最高 281 万、最低 1.3 万），
   * 线性映射会让 30 多个省份挤在色阶最浅端只剩一个深红省，对数映射又会把整张图推到深色端。
   * 分位映射让每一档颜色覆盖数量相近的省份，长尾头部仍能进入深石板蓝与暖珊瑚红；
   * 图例刻度用 formatter 反查回该分位对应的真实数值，读数不失真。
   */
  const heatScale = useMemo(() => {
    const sorted = regions.map((region) => regionMetricValue(region, metric)).sort((a, b) => a - b);
    const last = sorted.length - 1;
    const toColor = (value: number) => {
      if (last <= 0) return 1;
      let low = 0;
      let high = last;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (sorted[mid] < value) low = mid + 1;
        else high = mid;
      }
      return low / last;
    };
    const toValue = (ratio: number) => {
      if (last < 0) return 0;
      const index = Math.min(last, Math.max(0, Math.round(ratio * last)));
      return sorted[index];
    };
    return { toColor, toValue };
  }, [regions, metric]);
  const covered = regions.length;
  const totalWorks = regions.reduce((sum, region) => sum + region.count, 0);

  const option = useMemo<EChartsOption>(() => {
    const data = regions.map((region) => {
      const selected = activeRegion === region.name;
      return {
        name: region.name,
        value: heatScale.toColor(regionMetricValue(region, metric)),
        selected,
        itemStyle: selected
          ? { areaColor: '#ef4444', borderColor: '#0f172a', borderWidth: 1.6 }
          : undefined,
      };
    });

    return {
      animationDuration: 500,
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
          const stat = statByName.get(name);
          if (!stat) return `<div style="font-weight:600;color:#0f172a">${name}</div><div>暂无作品数据</div>`;
          const top = stat.topNovel;
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${stat.name}</div>`,
            `<div>作品数：<b>${stat.count}</b> 本</div>`,
            `<div>总热度：<b>${formatReading(stat.totalReading)}</b></div>`,
            `<div>总订阅：<b>${formatReading(stat.totalSubscriptions)}</b> 人</div>`,
            `<div>总月票：<b>${formatReading(stat.totalMonthlyTickets)}</b> 票</div>`,
            top
              ? `<div style="margin-top:4px">代表作：<b>《${top.title}》</b> ${top.author}（${metricOption.short} ${formatReading(top.value)}）</div>`
              : '',
            `<div style="margin-top:4px;color:#94a3b8">点击省份联动全局筛选</div>`,
          ].join('');
        },
      },
      visualMap: {
        type: 'continuous',
        min: 0,
        max: 1,
        left: isMobile ? 6 : 12,
        bottom: isMobile ? 6 : 14,
        itemWidth: isMobile ? 10 : 12,
        itemHeight: isMobile ? 84 : 120,
        calculable: true,
        text: ['高', '低'],
        textStyle: { color: '#94a3b8', fontSize: 10 },
        /** 刻度标签是分位着色值，这里反查成该分位对应的真实热度 / 订阅 / 月票数量。 */
        formatter: (value: unknown) =>
          formatReading(Math.round(heatScale.toValue(Number(value) || 0))),
        inRange: {
          color: ['#dbe5ef', '#aec3d8', '#7d9cb9', '#54748f', '#2d4257', '#ef4444'],
        },
      },
      series: [
        {
          name: '网文热度',
          type: 'map',
          map: 'china',
          roam: true,
          zoom,
          center: center ?? undefined,
          scaleLimit: { min: 1, max: 6 },
          selectedMode: 'single',
          layoutCenter: ['50%', '52%'],
          layoutSize: isMobile ? '108%' : '96%',
          itemStyle: {
            areaColor: '#eef2f7',
            borderColor: '#cbd5e1',
            borderWidth: 0.6,
          },
          label: { show: false },
          emphasis: {
            label: {
              show: true,
              color: '#0f172a',
              fontSize: isMobile ? 9 : 10,
              fontWeight: 'bold',
            },
            itemStyle: { areaColor: '#f97316', borderColor: '#0f172a', borderWidth: 1 },
          },
          select: {
            label: { show: true, color: '#ffffff', fontSize: 10, fontWeight: 'bold' },
            itemStyle: { areaColor: '#ef4444', borderColor: '#0f172a', borderWidth: 1.4 },
          },
          data,
        },
      ],
    };
  }, [regions, metric, heatScale, activeRegion, zoom, center, isMobile, statByName, metricOption.short]);

  const zoomBy = (factor: number) => {
    setZoom((prev) => {
      const next = Math.min(6, Math.max(1, Number((prev * factor).toFixed(2))));
      return next;
    });
  };

  const resetView = () => {
    setZoom(1);
    setCenter(null);
  };

  return (
    <ChartCard
      title="全国网文热度地域分布"
      subtitle={`按${metricOption.label}着色 · 覆盖 ${covered} 个省级行政区 / ${totalWorks} 本作品${
        activeRegion === 'all' ? '' : ` · 已选中 ${activeRegion}`
      }`}
      chartRef={chartRef}
      bodyClassName="h-[320px] sm:h-[420px]"
      actions={
        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5">
          <button
            type="button"
            onClick={() => zoomBy(ZOOM_STEP)}
            title="放大地图"
            aria-label="放大地图"
            className="rounded p-1 text-ink-500 transition-colors hover:bg-white hover:text-ink-900"
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1 / ZOOM_STEP)}
            title="缩小地图"
            aria-label="缩小地图"
            className="rounded p-1 text-ink-500 transition-colors hover:bg-white hover:text-ink-900"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={resetView}
            title="重置视角"
            aria-label="重置地图视角"
            className="rounded p-1 text-ink-500 transition-colors hover:bg-white hover:text-ink-900"
          >
            <RotateCcw size={13} />
          </button>
          <span className="px-1 text-[10px] tabular-nums text-ink-500">{zoom.toFixed(1)}x</span>
        </div>
      }
    >
      {regions.length === 0 ? (
        <div className="flex h-full items-center justify-center text-sm text-ink-500">
          当前筛选无地域数据
        </div>
      ) : (
        <EChart
          ref={chartRef}
          option={option}
          ariaLabel="全国网文热度地域分布地图，支持缩放与点击省份筛选"
          onChartClick={(params) => {
            const name = String((params as { name?: string }).name ?? '');
            if (name) onRegionClick(name);
          }}
        />
      )}
      <p className="pointer-events-none absolute bottom-1 right-1 rounded bg-white/85 px-1.5 py-0.5 text-[10px] text-ink-300">
        滚轮缩放 · 拖拽平移 · 点击省份筛选
      </p>
    </ChartCard>
  );
}

export default ChinaRegionMap;
