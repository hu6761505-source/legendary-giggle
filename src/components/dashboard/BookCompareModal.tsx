import { useEffect, useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { X } from 'lucide-react';
import type { Movie } from '../../types/movie';
import { formatBoxOffice, formatReviewCount } from '../../utils/analytics';
import { PosterCover } from '../common/BookCover';
import { EChart } from '../common/EChart';
import { useIsMobile } from '../../hooks/useIsMobile';

interface MovieCompareModalProps {
  movies: Movie[];
  onClose: () => void;
  onRemove: (id: string) => void;
}

const COLORS = ['#ef4444', '#334155', '#0f766e', '#7c3aed'];

export function MovieCompareModal({ movies, onClose, onRemove }: MovieCompareModalProps) {
  const isMobile = useIsMobile();

  useEffect(() => {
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
  }, [onClose]);

  const option = useMemo<EChartsOption>(
    () => ({
      animationDuration: 350,
      color: COLORS,
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#e2e8f0',
        borderWidth: 1,
        padding: [8, 12],
        textStyle: { color: '#334155', fontSize: 12 },
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.08);',
        valueFormatter: (value) => formatReviewCount(Number(value)),
      },
      grid: { left: isMobile ? 54 : 70, right: 16, top: 18, bottom: 32 },
      xAxis: {
        type: 'category',
        data: ['评价人数', '想看人数', '票房(万元)'],
        axisLine: { lineStyle: { color: '#e2e8f0' } },
        axisTick: { show: false },
        axisLabel: { color: '#64748b', fontSize: isMobile ? 10 : 11 },
      },
      yAxis: {
        type: 'value',
        axisLabel: {
          color: '#94a3b8',
          fontSize: 10,
          formatter: (value: number) => formatReviewCount(value),
        },
        splitLine: { lineStyle: { color: '#f1f5f9' } },
      },
      series: movies.map((movie, index) => ({
        name: movie.title,
        type: 'bar',
        data: [movie.reviewCount, movie.wishCount, movie.boxOffice],
        barMaxWidth: 28,
        itemStyle: { color: COLORS[index % COLORS.length], borderRadius: [3, 3, 0, 0] },
      })),
    }),
    [isMobile, movies],
  );

  const rows: Array<{ label: string; value: (movie: Movie) => string }> = [
    { label: '平台 / 制片大区', value: (movie) => `${movie.platform} · ${movie.regionGroup}` },
    { label: '类型', value: (movie) => movie.category },
    { label: '上映状态', value: (movie) => movie.status },
    { label: '片长体量', value: (movie) => `${movie.duration.toFixed(1)} 分钟` },
    { label: '综合评分', value: (movie) => movie.rating.toFixed(1) },
    { label: '评价人数', value: (movie) => formatReviewCount(movie.reviewCount) },
    { label: '想看人数', value: (movie) => formatReviewCount(movie.wishCount) },
    { label: '票房', value: (movie) => formatBoxOffice(movie.boxOffice) },
    { label: '上映年月', value: (movie) => movie.releaseMonth },
    { label: '标签', value: (movie) => movie.tags.map((tag) => `#${tag}`).join(' ') || '—' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="多片同屏对比"
    >
      <div
        className="absolute inset-0 animate-fade-in bg-ink-900/45 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[92vh] w-full max-w-6xl animate-pop-in flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-6 sm:py-4">
          <div>
            <h2 className="text-base font-semibold text-ink-900 sm:text-lg">多片同屏对比</h2>
            <p className="mt-0.5 text-xs text-ink-500">
              已选 {movies.length} / 4 部 · 对比核心指标与影片属性
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭对比"
            className="shrink-0 rounded-md p-1.5 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
          >
            <X size={18} />
          </button>
        </header>

        <div className="scroll-thin flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          {movies.length < 2 ? (
            <p className="mb-3 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700">
              再打开其他影片详情并点击「加入对比」，即可进行多片同屏比较。
            </p>
          ) : null}

          <section className="rounded-xl border border-slate-100 p-3 sm:p-4">
            <div className="mb-3">
              <h3 className="text-sm font-semibold text-ink-900">核心指标对比</h3>
              <p className="mt-0.5 text-[11px] text-ink-500">图例颜色与柱形一一对应，可移除单部影片</p>
            </div>
            <div className="scroll-thin mb-2 flex gap-2 overflow-x-auto pb-2" aria-label="对比影片图例">
              {movies.map((movie, index) => (
                <div
                  key={movie.id}
                  className="flex min-w-[176px] flex-1 items-center gap-2.5 rounded-lg border border-slate-100 bg-slate-50/70 p-2"
                >
                  <PosterCover
                    src={movie.posterUrl}
                    title={movie.title}
                    platform={movie.platform}
                    size="sm"
                    className="!h-[58px] !w-11"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: COLORS[index % COLORS.length] }}
                        aria-hidden="true"
                      />
                      <p className="truncate text-xs font-semibold text-ink-900" title={movie.title}>
                        {movie.title}
                      </p>
                    </div>
                    <p className="mt-1 truncate text-[11px] text-ink-500">{movie.director}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRemove(movie.id)}
                    aria-label={`移除 ${movie.title}`}
                    className="shrink-0 rounded p-1 text-ink-400 transition-colors hover:bg-white hover:text-coral-500"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
            <div className="h-64 sm:h-72">
              <EChart option={option} ariaLabel="多片核心指标柱状对比图" />
            </div>
          </section>

          <section className="mt-3 overflow-hidden rounded-xl border border-slate-100">
            <div className="scroll-thin overflow-x-auto">
              <table
                className="w-full border-collapse text-left text-xs"
                style={{ minWidth: Math.max(620, 150 + movies.length * 190) }}
              >
                <thead>
                  <tr className="bg-slate-50/80">
                    <th className="w-[150px] px-4 py-3 align-bottom font-medium text-ink-500">对比项目</th>
                    {movies.map((movie) => (
                      <th key={movie.id} className="min-w-[190px] px-3 py-3 font-medium">
                        <div className="flex items-center gap-2.5">
                          <PosterCover
                            src={movie.posterUrl}
                            title={movie.title}
                            platform={movie.platform}
                            size="sm"
                            className="!h-[58px] !w-11"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-ink-900" title={movie.title}>
                              {movie.title}
                            </p>
                            <p className="mt-1 truncate text-[11px] font-normal text-ink-500">
                              {movie.director} · {movie.platform}
                            </p>
                          </div>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.label} className="border-t border-slate-100">
                      <th className="bg-slate-50/40 px-4 py-3 font-medium text-ink-500">{row.label}</th>
                      {movies.map((movie) => (
                        <td key={movie.id} className="max-w-[240px] px-3 py-3 text-ink-700">
                          <span className="line-clamp-2 break-words">{row.value(movie)}</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export default MovieCompareModal;
