import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ExternalLink,
  Flame,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Movie, SortConfig, SortKey } from '../../types/movie';
import { PosterCover } from '../common/BookCover';
import {
  computeEfficiencyIndex,
  computeEfficiencyMetrics,
  formatReviewCount,
} from '../../utils/analytics';

const DUAL_METRIC_TOOLTIP =
  '日志口径源自 MovieLens 32M MapReduce 聚合结果，平台口径源自多平台公开榜单';

interface MovieTableProps {
  movies: Movie[];
  allMovies: Movie[];
  sort: SortConfig;
  onSortChange: (sort: SortConfig) => void;
  onSelectMovie: (movie: Movie) => void;
  datasetKey: string;
}

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 20;
const SEARCH_DEBOUNCE_MS = 200;

export function MovieTable({
  movies,
  allMovies,
  sort,
  onSortChange,
  onSelectMovie,
  datasetKey,
}: MovieTableProps) {
  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [jumpInput, setJumpInput] = useState('');
  const [onlyDarkHorses, setOnlyDarkHorses] = useState(false);

  const efficiencyMap = useMemo(
    () => computeEfficiencyMetrics(allMovies),
    [allMovies],
  );
  const darkHorseCount = useMemo(
    () => movies.filter((movie) => efficiencyMap.get(movie.id)?.isBreakoutHit).length,
    [movies, efficiencyMap],
  );

  useEffect(() => {
    setKeywordInput('');
    setKeyword('');
    setPage(1);
    setPageSize(DEFAULT_PAGE_SIZE);
    setJumpInput('');
    setOnlyDarkHorses(false);
  }, [datasetKey]);

  // 搜索框 200ms 防抖，避免 5,000+ 行大库每次按键都全量过滤排序
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(keywordInput), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    let list = query
      ? movies.filter(
          (movie) =>
            movie.title.toLowerCase().includes(query) ||
            movie.director.toLowerCase().includes(query),
        )
      : movies;
    if (onlyDarkHorses) {
      list = list.filter((movie) => efficiencyMap.get(movie.id)?.isBreakoutHit);
    }
    return [...list].sort((a, b) => {
      const left = sort.key === 'efficiency' ? computeEfficiencyIndex(a) : a[sort.key];
      const right = sort.key === 'efficiency' ? computeEfficiencyIndex(b) : b[sort.key];
      const delta = left - right;
      if (delta !== 0) return sort.order === 'asc' ? delta : -delta;
      // 主字段相同：依次按评分、票房、想看降序，最后片名升序，保证稳定可预期。
      return (
        b.rating - a.rating ||
        (b.boxOffice ?? 0) - (a.boxOffice ?? 0) ||
        (b.wishCount ?? 0) - (a.wishCount ?? 0) ||
        a.title.localeCompare(b.title, 'zh-CN')
      );
    });
  }, [movies, keyword, sort, onlyDarkHorses, efficiencyMap]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageItems = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setPage(1);
    setJumpInput('');
  }, [keyword, movies, sort, onlyDarkHorses, pageSize]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const applyJump = () => {
    const raw = Number.parseInt(jumpInput.trim(), 10);
    if (!Number.isFinite(raw)) return;
    const target = Math.min(totalPages, Math.max(1, raw));
    setPage(target);
    setJumpInput('');
  };

  const toggleSort = (key: SortKey) => {
    if (sort.key === key) {
      onSortChange({ key, order: sort.order === 'desc' ? 'asc' : 'desc' });
    } else {
      onSortChange({ key, order: 'desc' });
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sort.key !== key) return <ChevronsUpDown size={12} className="text-ink-300" />;
    return sort.order === 'desc' ? (
      <ArrowDown size={12} className="text-ink-900" />
    ) : (
      <ArrowUp size={12} className="text-ink-900" />
    );
  };

  const pageNumbers = useMemo(() => {
    const pages: number[] = [];
    const start = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
    const end = Math.min(totalPages, start + 4);
    for (let i = start; i <= end; i += 1) pages.push(i);
    return pages;
  }, [currentPage, totalPages]);

  const emptyState = (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-14 text-center">
      <p className="text-sm font-medium text-ink-700">
        {keyword ? '没有匹配的影片' : '当前筛选下暂无影片'}
      </p>
      <p className="text-xs text-ink-500">
        {keyword ? '试试其他片名或导演关键词' : '调整上方筛选条件，或导入自己的数据集'}
      </p>
    </div>
  );

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-col gap-2 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between lg:p-5">
        <div>
          <h3 className="text-sm font-semibold text-ink-900 sm:text-[15px]">影片榜单明细</h3>
          <p className="mt-0.5 text-[11px] text-ink-500 sm:text-xs">
            共 {filtered.length} 部影片 · 平台口径与日志口径双列对照，点击查看五维分析
          </p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <button
            type="button"
            onClick={() => {
              setOnlyDarkHorses((prev) => !prev);
              setPage(1);
            }}
            aria-pressed={onlyDarkHorses}
            title="筛选 2020 年后上映且评价热度位于同类型前 20% 的新锐黑马"
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors sm:py-2 ${
              onlyDarkHorses
                ? 'border-coral-500/30 bg-red-50 text-coral-500'
                : 'border-slate-200 bg-white text-ink-500 hover:text-ink-700'
            }`}
          >
            <Flame size={12} />
            新锐黑马
            <span className="tabular-nums text-ink-300">{darkHorseCount}</span>
          </button>
          <div className="relative w-full sm:w-56">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500"
            />
            <input
              type="search"
              value={keywordInput}
              onChange={(event) => setKeywordInput(event.target.value)}
              placeholder="搜索片名 / 导演"
              className="field py-1.5 pl-8 pr-8 text-[13px] sm:py-2 sm:text-sm"
              aria-label="搜索片名或导演"
            />
            {keywordInput ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => {
                  setKeywordInput('');
                  setKeyword('');
                  setPage(1);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-500 hover:bg-slate-100"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        emptyState
      ) : (
        <>
          {/* 桌面端：标准数据表 */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-ink-500">
                  <th className="w-[26%] min-w-[250px] px-4 py-2.5 font-medium sm:px-5">影片</th>
                  <th className="w-[80px] px-2.5 py-2.5 font-medium">类型</th>
                  <th className="hidden w-[13%] min-w-[120px] px-2.5 py-2.5 font-medium lg:table-cell">标签</th>
                  <th className="w-[64px] px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('duration')}
                      className="ml-auto inline-flex items-center gap-1 hover:text-ink-900"
                    >
                      片长
                      {renderSortIcon('duration')}
                    </button>
                  </th>
                  <th
                    className="w-[78px] cursor-help px-2 py-2.5 text-right font-medium"
                    title={DUAL_METRIC_TOOLTIP}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort('rating')}
                      className="ml-auto inline-flex items-center gap-1 whitespace-nowrap hover:text-ink-900"
                    >
                      平台评分
                      {renderSortIcon('rating')}
                    </button>
                  </th>
                  <th
                    className="w-[84px] cursor-help px-2 py-2.5 text-right font-medium"
                    title={DUAL_METRIC_TOOLTIP}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort('reviewCount')}
                      className="ml-auto inline-flex items-center gap-1 whitespace-nowrap hover:text-ink-900"
                    >
                      平台评价
                      {renderSortIcon('reviewCount')}
                    </button>
                  </th>
                  <th
                    className="w-[78px] cursor-help px-2 py-2.5 text-right font-medium"
                    title={DUAL_METRIC_TOOLTIP}
                  >
                    日志均分
                  </th>
                  <th
                    className="w-[84px] cursor-help px-2 py-2.5 text-right font-medium"
                    title={DUAL_METRIC_TOOLTIP}
                  >
                    日志人数
                  </th>
                  <th className="w-[88px] px-4 py-2.5 text-right font-medium sm:px-5">
                    上映年份
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((movie) => (
                  <tr
                    key={movie.id}
                    onClick={() => onSelectMovie(movie)}
                    className="cursor-pointer border-b border-slate-50 transition-colors last:border-0 hover:bg-slate-50/80"
                  >
                    <td className="px-4 py-2.5 sm:px-5">
                      <div className="flex items-center gap-2.5">
                        <PosterCover
                          src={movie.posterUrl}
                          title={movie.title}
                          platform={movie.platform}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <p className="flex items-center gap-1 font-medium text-ink-900">
                            <span className="truncate" title={movie.title}>
                              {movie.title}
                            </span>
                            <a
                              href={movie.movieUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="前往平台查看"
                              aria-label={`前往平台查看《${movie.title}》`}
                              onClick={(event) => event.stopPropagation()}
                              className="shrink-0 rounded p-0.5 text-ink-300 transition-colors hover:bg-red-50 hover:text-coral-500"
                            >
                              <ExternalLink size={12} />
                            </a>
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-ink-500">
                            {movie.director} · {movie.platform} · {movie.country}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-ink-700">
                      <span className="rounded-md bg-slate-100 px-2 py-0.5">{movie.category}</span>
                    </td>
                    <td className="hidden min-w-[150px] px-2.5 py-2.5 lg:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {movie.tags.slice(0, 2).map((tag) => (
                          <span
                            key={tag}
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-ink-500"
                          >
                            {tag}
                          </span>
                        ))}
                        {movie.tags.length > 2 ? (
                          <span className="px-1 py-0.5 text-[10px] text-ink-300">
                            +{movie.tags.length - 2}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {movie.duration.toFixed(0)}
                      <span className="ml-0.5 text-[10px] text-ink-500">分钟</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-semibold tabular-nums text-ink-900">
                      {movie.rating.toFixed(1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {formatReviewCount(movie.reviewCount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {typeof movie.mrAvgRating === 'number' && movie.mrAvgRating > 0
                        ? movie.mrAvgRating.toFixed(2)
                        : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {typeof movie.mrRatingCount === 'number' && movie.mrRatingCount > 0
                        ? formatReviewCount(movie.mrRatingCount)
                        : '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-xs tabular-nums text-ink-700 sm:px-5">
                      {movie.releaseYear}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 移动端：紧凑纵向卡片 */}
          <ul className="block divide-y divide-slate-100 md:hidden">
            {pageItems.map((movie) => (
              <li key={movie.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectMovie(movie)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectMovie(movie);
                    }
                  }}
                  className="w-full cursor-pointer px-3 py-3 text-left transition-colors active:bg-slate-50"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <PosterCover
                      src={movie.posterUrl}
                      title={movie.title}
                      platform={movie.platform}
                      size="md"
                    />
                    <div className="min-w-0">
                      <p className="flex items-center gap-1 text-[13px] font-medium text-ink-900">
                        <span className="truncate">{movie.title}</span>
                        <a
                          href={movie.movieUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="前往平台查看"
                          aria-label={`前往平台查看《${movie.title}》`}
                          onClick={(event) => event.stopPropagation()}
                          className="shrink-0 rounded p-0.5 text-ink-300 transition-colors active:text-coral-500"
                        >
                          <ExternalLink size={12} />
                        </a>
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-ink-500">
                        {movie.director} · {movie.platform} · {movie.country}
                      </p>
                    </div>
                  </div>

                  <div
                    className="mt-2 grid grid-cols-2 gap-2 rounded-lg bg-slate-50/80 px-2.5 py-1.5 sm:grid-cols-4"
                    title={DUAL_METRIC_TOOLTIP}
                  >
                    <span className="text-[10px] text-ink-500">
                      平台评分
                      <b className="ml-1 text-xs text-ink-900">{movie.rating.toFixed(1)}</b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      平台评价
                      <b className="ml-1 text-xs text-ink-900">
                        {formatReviewCount(movie.reviewCount)}
                      </b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      日志均分
                      <b className="ml-1 text-xs text-ink-900">
                        {typeof movie.mrAvgRating === 'number' && movie.mrAvgRating > 0
                          ? movie.mrAvgRating.toFixed(2)
                          : '—'}
                      </b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      日志人数
                      <b className="ml-1 text-xs text-ink-900">
                        {typeof movie.mrRatingCount === 'number' && movie.mrRatingCount > 0
                          ? formatReviewCount(movie.mrRatingCount)
                          : '—'}
                      </b>
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-ink-500">
                    <span>
                      上映年份 <b className="text-ink-700">{movie.releaseYear}</b>
                    </span>
                    <span>
                      片长 <b className="text-ink-700">{movie.duration.toFixed(0)} 分钟</b>
                    </span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="rounded bg-ink-900/[0.04] px-1.5 py-0.5 text-[10px] text-ink-700">
                      {movie.category}
                    </span>
                    {movie.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-ink-500"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="flex flex-col gap-2.5 border-t border-slate-100 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-500">
          <span>
            第 <b className="tabular-nums text-ink-700">{currentPage}</b> /{' '}
            <b className="tabular-nums text-ink-700">{totalPages}</b> 页 · 共{' '}
            <b className="tabular-nums text-ink-700">{filtered.length}</b> 部
          </span>
          <label className="inline-flex items-center gap-1">
            每页
            <select
              aria-label="每页显示条数"
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.target.value));
                setPage(1);
              }}
              className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-ink-700 outline-none focus:border-ink-700"
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            条
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="btn px-2 py-1.5"
              disabled={currentPage <= 1}
              onClick={() => setPage(currentPage - 1)}
              aria-label="上一页"
            >
              <ChevronLeft size={14} />
            </button>
            {pageNumbers.map((num) => (
              <button
                key={num}
                type="button"
                onClick={() => setPage(num)}
                aria-current={num === currentPage ? 'page' : undefined}
                className={`h-7 min-w-7 rounded-md px-2 text-xs font-medium transition-colors ${
                  num === currentPage
                    ? 'bg-ink-900 text-white'
                    : 'border border-slate-200 bg-white text-ink-700 hover:bg-slate-50'
                }`}
              >
                {num}
              </button>
            ))}
            <button
              type="button"
              className="btn px-2 py-1.5"
              disabled={currentPage >= totalPages}
              onClick={() => setPage(currentPage + 1)}
              aria-label="下一页"
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="flex items-center gap-1">
            <input
              type="number"
              min={1}
              max={totalPages}
              inputMode="numeric"
              value={jumpInput}
              onChange={(event) => setJumpInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyJump();
                }
              }}
              placeholder="页码"
              aria-label="跳转页码"
              className="h-7 w-14 rounded-md border border-slate-200 bg-white px-2 text-xs tabular-nums text-ink-700 outline-none focus:border-ink-700"
            />
            <button
              type="button"
              onClick={applyJump}
              disabled={!jumpInput.trim()}
              className="h-7 rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-ink-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              跳转
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

export default MovieTable;
