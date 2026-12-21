import {
  ArrowDownRight,
  ArrowUpRight,
  Film,
  CalendarDays,
  Flame,
  MapPin,
  Plus,
  Star,
  Ticket,
  TrendingUp,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import type { Movie } from '../../types/movie';
import {
  computeEfficiencyMetrics,
  computeMovieRadarMetrics,
  formatBoxOffice,
  formatEfficiency,
  formatReviewCount,
} from '../../utils/analytics';
import { EChart } from '../common/EChart';
import { PosterCover } from '../common/BookCover';
import { useIsMobile } from '../../hooks/useIsMobile';

interface MovieDetailModalProps {
  movie: Movie | null;
  allMovies: Movie[];
  onClose: () => void;
  onCompare: (movie: Movie) => void;
}

export function MovieDetailModal({ movie, allMovies, onClose, onCompare }: MovieDetailModalProps) {
  const isMobile = useIsMobile();
  const radar = useMemo(
    () => (movie ? computeMovieRadarMetrics(movie, allMovies) : null),
    [movie, allMovies],
  );
  const efficiency = useMemo(() => computeEfficiencyMetrics(allMovies), [allMovies]);
  const selfEfficiency = useMemo(
    () => (movie ? efficiency.get(movie.id) ?? null : null),
    [movie, efficiency],
  );

  useEffect(() => {
    if (!movie) return undefined;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [movie, onClose]);

  const option = useMemo<EChartsOption | null>(() => {
    if (!radar) return null;
    return {
      animationDuration: 450,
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
          const data = (params as { data: { name: string; value: number[] } }).data;
          if (!data) return '';
          return [
            `<div style="font-weight:600;color:#0f172a;margin-bottom:4px">${data.name}</div>`,
            ...radar.dimensions.map(
              (dimension, index) => `<div>${dimension}：<b>${data.value[index]}</b> / 100</div>`,
            ),
          ].join('');
        },
      },
      legend: {
        bottom: 0,
        left: 'center',
        type: 'scroll',
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { color: '#64748b', fontSize: isMobile ? 10 : 11 },
      },
      radar: {
        center: ['50%', '48%'],
        radius: isMobile ? '60%' : '64%',
        splitNumber: 4,
        indicator: radar.dimensions.map((name) => ({ name, max: 100 })),
        axisName: { color: '#475569', fontSize: isMobile ? 10 : 11 },
        splitLine: { lineStyle: { color: '#e2e8f0' } },
        splitArea: {
          areaStyle: { color: ['rgba(248,250,252,0.6)', 'rgba(241,245,249,0.6)'] },
        },
        axisLine: { lineStyle: { color: '#e2e8f0' } },
      },
      series: [
        {
          type: 'radar',
          symbolSize: 5,
          data: [
            {
              value: radar.self,
              name: '单片表现',
              itemStyle: { color: '#ef4444' },
              lineStyle: { color: '#ef4444', width: 2 },
              areaStyle: { color: 'rgba(239,68,68,0.18)' },
            },
            {
              value: radar.peer,
              name: radar.peerLabel,
              symbol: 'none',
              itemStyle: { color: '#334155' },
              lineStyle: { color: '#334155', width: 1.5, type: 'dashed' },
              areaStyle: { opacity: 0 },
            },
          ],
        },
      ],
    };
  }, [radar, isMobile]);

  if (!movie || !radar || !option) return null;

  const stats = [
    { label: '综合评分', value: movie.rating.toFixed(1), icon: Star },
    { label: '评价人数', value: formatReviewCount(movie.reviewCount), icon: TrendingUp },
    { label: '想看人数', value: formatReviewCount(movie.wishCount), icon: Users },
    { label: '票房', value: formatBoxOffice(movie.boxOffice), icon: Ticket },
    { label: '制片国家/地区', value: movie.country, icon: MapPin },
    { label: '片长体量', value: `${movie.duration.toFixed(0)} 分钟`, icon: Film },
    { label: '上映年月', value: movie.releaseMonth, icon: CalendarDays },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${movie.title} 单片深度分析`}
    >
      <div
        className="absolute inset-0 animate-fade-in bg-ink-900/45 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      <div className="relative z-10 flex max-h-[92vh] w-full max-w-3xl animate-pop-in flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="flex min-w-0 items-start gap-3">
            <PosterCover
              src={movie.posterUrl}
              title={movie.title}
              platform={movie.platform}
              size="lg"
              className="mt-0.5"
            />
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold text-ink-900 sm:text-lg">
                《{movie.title}》
              </h2>
              <p className="mt-0.5 text-xs text-ink-500">
                {movie.director} · {movie.releaseMonth} 上映 · {movie.platform}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onCompare(movie)}
              title="加入多片同屏对比"
              aria-label={`将 ${movie.title} 加入对比`}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-ink-700 transition-colors hover:bg-slate-50 sm:text-xs"
            >
              <Plus size={12} />
              <span className="hidden sm:inline">加入对比</span>
            </button>
            <a
              href={movie.movieUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="前往平台查看"
              className="inline-flex items-center gap-1 rounded-lg border border-ink-900/10 bg-ink-900 px-2.5 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-ink-700 sm:text-xs"
            >
              前往平台查看
              <ArrowUpRight size={12} />
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭详情"
              className="rounded-md p-1.5 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="scroll-thin flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="chip border-ink-900/10 bg-ink-900/[0.04] text-ink-700">
              {movie.platform}
            </span>
            <span className="chip">{movie.regionGroup}</span>
            <span className="chip">{movie.category}</span>
            <span
              className={`chip ${
                movie.status === '经典佳作'
                  ? 'border-red-100 bg-red-50 text-coral-500'
                  : 'border-slate-200 bg-slate-50 text-ink-700'
              }`}
            >
              {movie.status}
            </span>
            {movie.tags.map((tag) => (
              <span key={tag} className="chip bg-white text-ink-500">
                #{tag}
              </span>
            ))}
            {selfEfficiency?.isBreakoutHit ? (
              <span className="inline-flex items-center gap-0.5 rounded-full border border-red-100 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-coral-500">
                <Flame size={10} />
                新锐黑马
              </span>
            ) : null}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.label} className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
                  <div className="flex items-center gap-1 text-[11px] text-ink-500">
                    <Icon size={12} />
                    {item.label}
                  </div>
                  <p className="mt-1 truncate text-sm font-semibold text-ink-900" title={item.value}>
                    {item.value}
                  </p>
                </div>
              );
            })}
          </div>

          {selfEfficiency ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-500">
                <Zap size={12} className="text-amber-500" />
                热度密度
              </span>
              <span className="flex items-baseline gap-1">
                <b className="text-base font-semibold tabular-nums text-ink-900">
                  {formatEfficiency(selfEfficiency.efficiency)}
                </b>
                <span className="text-[11px] text-ink-500">人/百分钟</span>
              </span>
              <span
                className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                  selfEfficiency.relativeDelta >= 0
                    ? 'bg-red-50 text-coral-500'
                    : 'bg-slate-100 text-ink-500'
                }`}
                title={`同类型平均效率 ${formatEfficiency(selfEfficiency.categoryAvgEfficiency)} 人/百分钟`}
              >
                {selfEfficiency.relativeDelta >= 0 ? (
                  <ArrowUpRight size={11} />
                ) : (
                  <ArrowDownRight size={11} />
                )}
                较同类型均值 {selfEfficiency.relativeDelta >= 0 ? '+' : ''}
                {selfEfficiency.relativeDelta.toFixed(1)}%
              </span>
              <span className="text-[11px] text-ink-500">
                同类型均值 {formatEfficiency(selfEfficiency.categoryAvgEfficiency)} 人/百分钟 · 效率排名{' '}
                {selfEfficiency.categoryRank}/{selfEfficiency.categorySize}
              </span>
            </div>
          ) : null}

          <div className="mt-4 rounded-xl border border-slate-100 p-3 sm:p-4">
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink-900">五维能力雷达</h3>
              <span className="text-[11px] text-ink-500">
                同类型样本 {Math.max(0, radar.raw.categorySize - 1)} 部
              </span>
            </div>
            <div className="h-72 sm:h-80">
              <EChart option={option} ariaLabel={`${movie.title} 五维雷达图`} />
            </div>
            <p className="mt-1 text-[11px] leading-5 text-ink-500">
              评分与片长、热度按全量区间归一化；热度取 log10 后再归一化，避免头部爆款压扁腰部影片；同类排名为同类型内「评分 × log10(热度)」的百分位。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default MovieDetailModal;
