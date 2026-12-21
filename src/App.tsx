import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FilterState,
  MetricKey,
  MonthRange,
  Movie,
  MovieLoadResult,
  SortConfig,
} from './types/movie';
import { CATEGORIES, PLATFORMS } from './types/movie';
import { useIsMobile } from './hooks/useIsMobile';
import {
  clearRemoteUrl,
  getRemoteUrl,
  isOfficialShareRequest,
  loadMovies,
  saveRemoteUrl,
} from './services/novelService';
import {
  ALL_FILTERS,
  computeCategoryStats,
  computeKpis,
  computeMonthlyTrend,
  computePlatformStructure,
  computeCountryStats,
  computeScatterData,
  computeShareStats,
  computeTagFrequency,
  computeDurationRatingCorrelation,
  computeTopBoard,
  datasetMonthBounds,
  decadeRangeFor,
  distinctValues,
  filterMovies,
  formatBeijingFull,
  formatBeijingShort,
  TOP_BOARD_DIMENSIONS,
} from './utils/analytics';
import type { ShareDimension, TopBoardDimension, TopBoardItem } from './utils/analytics';
import type { MrPipelineMeta } from './types/mr';
import { downloadTextFile, importMovieFile } from './utils/fileImport';
import type { EChartHandle } from './components/common/EChart';
import { DashboardSkeleton } from './components/common/DashboardSkeleton';
import { ToastStack, type ToastItem, type ToastType } from './components/common/Toast';
import { Header } from './components/layout/Header';
import { FilterBar } from './components/layout/FilterBar';
import { KpiCards } from './components/dashboard/KpiCards';
import { TopRatingBoard } from './components/dashboard/TopRatingBoard';
import type { TopPool } from './components/dashboard/TopRatingBoard';
import { MrPipelinePanel } from './components/dashboard/MrPipelinePanel';
import { SnapshotDiffPanel } from './components/dashboard/SnapshotDiffPanel';
import { MovieDetailModal } from './components/dashboard/NovelDetailModal';
import { MovieCompareModal } from './components/dashboard/BookCompareModal';
import { AiBriefingDrawer } from './components/dashboard/AiBriefingDrawer';
import { CategoryBarChart, type CategoryRankMode } from './components/charts/CategoryBarChart';
import { CountryRankChart } from './components/charts/CountryRankChart';
import { SharePieChart } from './components/charts/SharePieChart';
import { WordRatingScatterChart } from './components/charts/WordRatingScatterChart';
import { MonthlyTrendChart } from './components/charts/MonthlyTrendChart';
import { TagTreemapChart } from './components/charts/TagTreemapChart';
import { PlatformStructureChart } from './components/charts/PlatformStructureChart';
import { MovieTable } from './components/table/NovelTable';

export default function App() {
  const isMobile = useIsMobile();
  const [dataset, setDataset] = useState<MovieLoadResult | null>(null);
  const [filters, setFilters] = useState<FilterState>(ALL_FILTERS);
  const [sort, setSort] = useState<SortConfig>({ key: 'rating', order: 'desc' });
  const [rankMode, setRankMode] = useState<CategoryRankMode>('count');
  const [metric, setMetric] = useState<MetricKey>('reviewCount');
  const [shareDimension, setShareDimension] = useState<ShareDimension>('category');
  const [monthRange, setMonthRange] = useState<MonthRange>(() => datasetMonthBounds([]));
  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null);
  const [compareMovies, setCompareMovies] = useState<Movie[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [topDimension, setTopDimension] = useState<TopBoardDimension>('movie');
  const [topThreshold, setTopThreshold] = useState(10);
  const [topPool, setTopPool] = useState<TopPool>('classic');
  const [mrOverrideMeta, setMrOverrideMeta] = useState<MrPipelineMeta | null>(null);
  const [publicMrMeta, setPublicMrMeta] = useState<MrPipelineMeta | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [importing, setImporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState<string>(() =>
    isOfficialShareRequest() ? '' : getRemoteUrl(),
  );

  const categoryChartRef = useRef<EChartHandle>(null);
  const scatterChartRef = useRef<EChartHandle>(null);
  const monthlyChartRef = useRef<EChartHandle>(null);
  const tagChartRef = useRef<EChartHandle>(null);
  const platformChartRef = useRef<EChartHandle>(null);
  const mapChartRef = useRef<EChartHandle>(null);
  const pieChartRef = useRef<EChartHandle>(null);
  const toastSeed = useRef(0);

  const pushToast = useCallback((type: ToastType, title: string, description?: string) => {
    toastSeed.current += 1;
    const id = toastSeed.current;
    setToasts((prev) => [...prev.slice(-2), { id, type, title, description }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const applyLoaded = useCallback(
    (loaded: MovieLoadResult, announce: boolean) => {
      setDataset(loaded);
      setFilters(ALL_FILTERS);
      setSelectedMovie(null);
      setCompareMovies([]);
      setCompareOpen(false);
      setMrOverrideMeta(null);
      setTopDimension('movie');
      setTopThreshold(10);
      setTopPool('classic');

      if (loaded.sourceMode === 'local-fallback') {
        pushToast(
          'warning',
          '远程数据不可用，已自动降级',
          loaded.fallbackReason ?? '当前展示内置数据集，可稍后重试',
        );
        return;
      }

      if (announce) {
        if (loaded.sourceMode === 'remote') {
          pushToast(
            'success',
            '已拉取远程数据',
            `${loaded.movies.length} 部影片 · ${loaded.sourceUrl ?? ''}`,
          );
        } else if (loaded.sourceMode === 'custom-file') {
          pushToast('success', '已切换为自定义数据', `${loaded.movies.length} 部影片`);
        } else {
          pushToast('success', '已恢复内置数据', `${loaded.movies.length} 部影片 · 内置演示数据`);
        }
      }
    },
    [pushToast],
  );

  useEffect(() => {
    let alive = true;
    const startedAt = Date.now();
    void loadMovies().then((loaded) => {
      if (!alive) return;
      const remaining = Math.max(0, 250 - (Date.now() - startedAt));
      window.setTimeout(() => {
        if (alive) applyLoaded(loaded, false);
      }, remaining);
    });
    return () => {
      alive = false;
    };
  }, [applyLoaded]);

  const movies = dataset?.movies ?? [];
  const monthBounds = useMemo(() => datasetMonthBounds(movies), [movies]);

  const inMonthRange = useCallback(
    (month: string) => month >= monthRange.from && month <= monthRange.to,
    [monthRange],
  );

  /** 地图口径：忽略国家/地区筛选，保证任意国家/地区都能被点击选中。 */
  const regionScope = useMemo(
    () => filterMovies(movies, { ...filters, country: 'all' }).filter((n) => inMonthRange(n.releaseMonth)),
    [movies, filters, inMonthRange],
  );

  const filtered = useMemo(
    () => filterMovies(movies, filters).filter((n) => inMonthRange(n.releaseMonth)),
    [movies, filters, inMonthRange],
  );

  const pipelineMeta = mrOverrideMeta ?? publicMrMeta;
  const kpis = useMemo(() => computeKpis(filtered, movies), [filtered, movies]);
  const classicBoardItems = useMemo(
    () => computeTopBoard(filtered, topDimension, topThreshold, 10),
    [filtered, topDimension, topThreshold],
  );
  const thresholdInfo = useMemo(
    () => pipelineMeta?.thresholds?.find((item) => item.minCount === topThreshold) ?? null,
    [pipelineMeta, topThreshold],
  );
  const fullPoolTotal = pipelineMeta?.totalMovies ?? pipelineMeta?.aggregatedMovies ?? 0;
  const fullPoolAvailable = Boolean(pipelineMeta?.thresholds?.length && fullPoolTotal > 0);
  const fullPoolItems = useMemo<TopBoardItem[]>(() => {
    if (topPool !== 'full') return [];
    const stats = thresholdInfo?.top10 ?? [];
    return stats.map((stat, index) => {
      const base =
        movies.find((movie) => movie.dimMovieId === stat.movieId) ??
        (stat.sourceMovieId ? movies.find((movie) => movie.id === stat.sourceMovieId) : undefined);
      const avgRounded = Math.round(stat.avgRating * 100) / 100;
      const representative: Movie = base
        ? {
            ...base,
            posterUrl: base.posterUrl ?? stat.posterUrl,
            mrRatingCount: stat.ratingCount,
            mrAvgRating: stat.avgRating,
            mrRatingSum: stat.sumRating,
          }
        : {
            id: `full_${stat.movieId}`,
            title: stat.title,
            director: stat.director || '—',
            platform: 'TMDb' as Movie['platform'],
            regionGroup: '其他地区' as Movie['regionGroup'],
            category: '其他' as Movie['category'],
            tags: ['全库日志池'],
            duration: 100,
            status: '经典佳作' as Movie['status'],
            rating: Math.round(avgRounded * 10) / 10,
            reviewCount: stat.ratingCount,
            releaseMonth: stat.releaseYear ? `${stat.releaseYear}-01` : '2020-01',
            releaseYear: stat.releaseYear || 2020,
            wishCount: 0,
            boxOffice: 0,
            country: stat.country || '其他',
            movieUrl: '',
            posterUrl: stat.posterUrl || undefined,
            dimMovieId: stat.movieId,
            mrRatingCount: stat.ratingCount,
            mrAvgRating: stat.avgRating,
            mrRatingSum: stat.sumRating,
          };
      const year = stat.releaseYear ?? representative.releaseYear;
      const metaParts = [stat.director, year ? String(year) : '', stat.category]
        .filter((part) => Boolean(part))
        .slice(0, 3);
      return {
        rank: index + 1,
        dimension: 'movie',
        key: representative.id,
        label: stat.title,
        sublabel: `${metaParts.length > 0 ? `${metaParts.join(' · ')} · ` : ''}全库日志池`,
        avgRating: avgRounded,
        ratingCount: stat.ratingCount,
        totalRating: Math.round(stat.sumRating * 100) / 100,
        movieCount: 1,
        representative,
        isRealData: true,
      };
    });
  }, [topPool, thresholdInfo, movies]);
  const topBoardItems = topPool === 'full' ? fullPoolItems : classicBoardItems;
  const classicPoolStats = useMemo(() => {
    let matched = 0;
    let excluded = 0;
    for (const movie of movies) {
      const count = movie.mrRatingCount ?? movie.realRatingCount ?? 0;
      if (count > 0) {
        matched += 1;
        if (count < topThreshold) excluded += 1;
      }
    }
    return { matched, excluded };
  }, [movies, topThreshold]);
  const isTopRealData = useMemo(
    () =>
      topPool === 'full' ||
      filtered.some(
        (movie) => (movie.mrRatingCount ?? movie.realRatingCount ?? 0) > 0,
      ),
    [filtered, topPool],
  );
  const categoryStats = useMemo(() => computeCategoryStats(filtered), [filtered]);
  const scatterData = useMemo(() => computeScatterData(filtered), [filtered]);
  const durationRatingCorrelation = useMemo(
    () => computeDurationRatingCorrelation(filtered),
    [filtered],
  );
  const monthlyTrend = useMemo(() => computeMonthlyTrend(filtered, monthRange), [filtered, monthRange]);
  const tagStats = useMemo(() => computeTagFrequency(filtered, 15), [filtered]);
  const platformStats = useMemo(() => computePlatformStructure(filtered), [filtered]);
  const countryStats = useMemo(() => computeCountryStats(regionScope), [regionScope]);
  const shareStats = useMemo(
    () => computeShareStats(filtered, shareDimension),
    [filtered, shareDimension],
  );

  const activeShareName =
    shareDimension === 'category'
      ? String(filters.category)
      : shareDimension === 'regionGroup'
        ? String(filters.regionGroup)
        : String(filters.status);

  const platformOptions = useMemo(() => {
    const present = distinctValues(movies.map((movie) => movie.platform as string));
    const known = PLATFORMS.filter((platform) => present.includes(platform));
    return [
      ...known,
      ...present.filter((platform) => !(PLATFORMS as string[]).includes(platform)),
    ];
  }, [movies]);

  const categoryOptions = useMemo(() => {
    const present = distinctValues(movies.map((movie) => movie.category as string));
    const known = CATEGORIES.filter((category) => present.includes(category));
    return [
      ...known,
      ...present.filter((category) => !(CATEGORIES as string[]).includes(category)),
    ];
  }, [movies]);

  const datasetKey = useMemo(
    () => `${dataset?.sourceMode ?? 'none'}:${dataset?.sourceUrl ?? ''}:${movies.length}:${dataset?.loadedAt ?? 0}`,
    [dataset?.sourceMode, dataset?.sourceUrl, dataset?.loadedAt, movies.length],
  );

  // 数据集切换（刷新 / 远程 / 导入）后，时间段自动对齐到新的数据区间
  useEffect(() => {
    setMonthRange(datasetMonthBounds(movies));
  }, [datasetKey]);

  const handleFilterChange = useCallback((patch: Partial<FilterState>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetFilters = useCallback(() => {
    setFilters(ALL_FILTERS);
    setMonthRange(datasetMonthBounds(movies));
    pushToast('info', '已重置筛选条件');
  }, [pushToast, movies]);

  const handleMetricChange = useCallback((next: MetricKey) => {
    setMetric(next);
  }, []);

  /** 地图国家/地区点击：再次点击同一国家/地区取消筛选。 */
  const handleCountryClick = useCallback((country: string) => {
    setFilters((prev) => ({ ...prev, country: prev.country === country ? 'all' : country }));
  }, []);

  /** 饼图扇区点击：按当前维度（类型 / 制片大区 / 状态）联动全局筛选。 */
  const handleShareClick = useCallback(
    (name: string) => {
      setFilters((prev) => {
        if (shareDimension === 'category') {
          return { ...prev, category: prev.category === name ? 'all' : (name as FilterState['category']) };
        }
        if (shareDimension === 'regionGroup') {
          return { ...prev, regionGroup: prev.regionGroup === name ? 'all' : (name as FilterState['regionGroup']) };
        }
        return { ...prev, status: prev.status === name ? 'all' : (name as FilterState['status']) };
      });
    },
    [shareDimension],
  );

  const handleCategoryDrilldown = useCallback((category: string) => {
    setFilters((prev) => ({
      ...prev,
      category: prev.category === category ? 'all' : (category as FilterState['category']),
    }));
  }, []);

  /** TOP 10 五个维度点击联动：单片打开详情，其余维度切换全局筛选 / 时间段。 */
  const handleTopBoardSelect = useCallback(
    (item: TopBoardItem) => {
      if (item.dimension === 'movie') {
        setSelectedMovie(item.representative);
        return;
      }
      if (item.dimension === 'category') {
        setFilters((prev) => ({
          ...prev,
          category:
            prev.category === item.key ? 'all' : (item.key as FilterState['category']),
        }));
        return;
      }
      if (item.dimension === 'director') {
        setFilters((prev) => ({
          ...prev,
          director: prev.director === item.key ? 'all' : item.key,
        }));
        return;
      }
      if (item.dimension === 'country') {
        setFilters((prev) => ({
          ...prev,
          country: prev.country === item.key ? 'all' : item.key,
        }));
        return;
      }
      const target = decadeRangeFor(Number(item.key), monthBounds);
      if (!target) return;
      setMonthRange((prev) =>
        prev.from === target.from && prev.to === target.to ? monthBounds : target,
      );
    },
    [monthBounds],
  );

  const activeTopKey = useMemo(() => {
    if (topDimension === 'movie') return selectedMovie?.id ?? '';
    if (topDimension === 'category') {
      return filters.category === 'all' ? '' : String(filters.category);
    }
    if (topDimension === 'director') {
      return filters.director === 'all' ? '' : filters.director;
    }
    if (topDimension === 'country') {
      return filters.country === 'all' ? '' : String(filters.country);
    }
    const decade = Math.floor(Number(monthRange.from.slice(0, 4)) / 10) * 10;
    const target = decadeRangeFor(decade, monthBounds);
    if (target && monthRange.from === target.from && monthRange.to === target.to) {
      return String(decade);
    }
    return '';
  }, [topDimension, selectedMovie, filters, monthRange, monthBounds]);

  const handleMrMetaLoaded = useCallback((meta: MrPipelineMeta | null) => {
    setPublicMrMeta(meta);
  }, []);

  const handleTopPoolChange = useCallback((next: TopPool) => {
    setTopPool(next);
    if (next === 'full') setTopDimension('movie');
  }, []);

  /** 导出当前筛选范围的轻量 Markdown 分析报告（顶栏「导出报告」）。 */
  const handleExportReport = useCallback(() => {
    const meta = mrOverrideMeta ?? publicMrMeta;
    const dimensionLabel =
      topPool === 'full'
        ? `全库真实日志池 · 单片 TOP 10（最低评分人数 ${topThreshold === 1 ? '不过滤' : `>= ${topThreshold}`}）`
        : `${TOP_BOARD_DIMENSIONS.find((item) => item.key === topDimension)?.label ?? '单片 TOP 10'}（最低评分人数 ${topThreshold === 1 ? '不过滤' : `>= ${topThreshold}`}）`;
    const nowIso = new Date().toISOString();
    const dateStamp = formatBeijingFull(nowIso).slice(0, 10);
    const activeFilters = (Object.keys(filters) as Array<keyof FilterState>)
      .filter((key) => filters[key] !== 'all')
      .map((key) => `${key}=${String(filters[key])}`)
      .join('，');
    const lines: string[] = [
      '# 电影评分平均分 TOP 10 · 数据洞察报告',
      '',
      `- 生成时间（北京时间）：${formatBeijingFull(nowIso)}`,
      `- 数据源：${dataset?.sourceMode ?? '—'} · ${movies.length} 部影片`,
      `- 当前筛选：${activeFilters || '无'} · 时间段 ${monthRange.from} 至 ${monthRange.to}`,
      `- 命中影片：${filtered.length} / ${movies.length} 部`,
      `- 平均评分：${kpis.avgRating.toFixed(2)} 分 · 平均片长：${kpis.avgDuration.toFixed(1)} 分钟 · 经典佳作占比：${kpis.finishRate.toFixed(1)}%`,
      '',
      `## ${dimensionLabel}`,
      '',
      '| 排名 | 名称 | 平均分 | 评分人数 | 说明 |',
      '| ---: | --- | ---: | ---: | --- |',
      ...topBoardItems.map(
        (item) =>
          `| ${item.rank} | ${item.label} | ${item.avgRating.toFixed(2)} | ${item.ratingCount} | ${item.sublabel} |`,
      ),
    ];
    if (meta) {
      lines.push(
        '',
        '## MapReduce / Hive 计算流水线摘要',
        '',
        `- 数据源：${meta.dataset ?? 'GroupLens 真实评分日志'} · 全库真实评分日志：${(meta.totalLogs ?? meta.realLogRows).toLocaleString('zh-CN')} 行 · Map 输出键值对：${(meta.mapPairs ?? meta.mapOutputPairs).toLocaleString('zh-CN')} 对`,
        `- Reduce 聚合影片：${(meta.totalMovies ?? meta.aggregatedMovies).toLocaleString('zh-CN')} 部 · 过滤人数 < 10 剔除：${meta.filteredMoviesUnder10.toLocaleString('zh-CN')} 部`,
      );
      if (meta.thresholds && meta.thresholds.length > 0) {
        lines.push(
          `- 多档阈值：${meta.thresholds
            .map(
              (item) =>
                `${item.minCount === 1 ? '不过滤' : `>= ${item.minCount}`} 剔除 ${item.filteredMovies.toLocaleString('zh-CN')} 部 / 候选 ${item.candidateMovies.toLocaleString('zh-CN')} 部`,
            )
            .join('；')}`,
        );
      }
      lines.push(
        `- 「高分佳作」TOP 10：${meta.top10
          .slice(0, 10)
          .map((item) => `${item.title} ${item.avgRating.toFixed(2)} 分/${item.ratingCount.toLocaleString('zh-CN')} 人`)
          .join('；')}`,
      );
    }
    const filename = `电影评分TOP10报告_${dateStamp}.md`;
    downloadTextFile(filename, lines.join('\n'), 'text/markdown;charset=utf-8');
    pushToast('success', '已导出分析报告', `${filename} 已开始下载`);
  }, [
    dataset?.sourceMode,
    filtered.length,
    filters,
    kpis,
    monthRange,
    movies.length,
    mrOverrideMeta,
    publicMrMeta,
    pushToast,
    topBoardItems,
    topDimension,
    topPool,
    topThreshold,
  ]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const loaded = await loadMovies({ forceRefresh: true });
      applyLoaded(loaded, true);
      pushToast(
        'success',
        '已重新拉取最新远端数据',
        `数据生成于 ${formatBeijingShort(loaded.meta?.generatedAt)}（北京时间）`,
      );
    } finally {
      setRefreshing(false);
    }
  }, [applyLoaded, pushToast]);

  const handleApplyRemote = useCallback(
    (url: string) => {
      if (isOfficialShareRequest()) {
        const current = new URL(window.location.href);
        current.searchParams.delete('source');
        window.history.replaceState(null, '', `${current.pathname}${current.search}${current.hash}`);
      }
      const saved = saveRemoteUrl(url);
      setRemoteUrl(saved);
      setRefreshing(true);
      void loadMovies({ forceRefresh: true })
        .then((loaded) => applyLoaded(loaded, true))
        .finally(() => setRefreshing(false));
    },
    [applyLoaded],
  );

  const handleClearRemote = useCallback(() => {
    clearRemoteUrl();
    const next = getRemoteUrl();
    setRemoteUrl(next);
    setRefreshing(true);
    void loadMovies({ forceRefresh: true })
      .then((loaded) => applyLoaded(loaded, true))
      .finally(() => setRefreshing(false));
  }, [applyLoaded]);

  const handleRestoreDefault = useCallback(() => {
    clearRemoteUrl();
    setRemoteUrl(getRemoteUrl());
    setRefreshing(true);
    void loadMovies({ forceRefresh: true })
      .then((loaded) => applyLoaded(loaded, true))
      .finally(() => setRefreshing(false));
  }, [applyLoaded]);

  const handleImportFile = useCallback(
    async (file: File) => {
      setImporting(true);
      try {
        const result = await importMovieFile(file, movies);
        if (result.imported === 0) {
          pushToast(
            'error',
            '导入失败：0 条有效数据',
            result.errors[0] ?? '请对照 CSV 模板检查字段与数值范围，或检查 4 列 TSV 评分日志格式',
          );
          return;
        }
        if (result.pipeline) {
          const pipeline = result.pipeline;
          setMrOverrideMeta(pipeline.meta);
          setDataset({
            movies: pipeline.movies,
            meta: {
              generatedAt: new Date().toISOString(),
              totalRecords: pipeline.movies.length,
              sources: [{ sourceId: result.sourceName, count: pipeline.movies.length }],
            },
            snapshotDiff: null,
            sourceMode: 'custom-file',
            sourceUrl: null,
            loadedAt: Date.now(),
          });
          setFilters(ALL_FILTERS);
          setSelectedMovie(null);
          setCompareMovies([]);
          setCompareOpen(false);
          setTopDimension('movie');
          setTopThreshold(10);
          setTopPool('classic');
          const topTitle = pipeline.meta.top10[0]?.title ?? '—';
          pushToast(
            'success',
            `已解析真实评分日志 ${pipeline.realLogRows.toLocaleString('zh-CN')} 行`,
            `Map → Reduce → Filter(<10) → TOP 10 完成 · 聚合 ${pipeline.aggregatedMovies} 部 · 过滤剔除 ${pipeline.filteredMoviesUnder10} 部 · TOP 1《${topTitle}》${
              pipeline.invalidRows > 0 ? ` · 跳过 ${pipeline.invalidRows} 行非法数据` : ''
            }`,
          );
          return;
        }
        setMrOverrideMeta(null);
        setDataset({
          movies: result.movies,
          meta: {
            generatedAt: new Date().toISOString(),
            totalRecords: result.imported,
            sources: [{ sourceId: result.sourceName, count: result.imported }],
          },
          snapshotDiff: null,
          sourceMode: 'custom-file',
          sourceUrl: null,
          loadedAt: Date.now(),
        });
        setFilters(ALL_FILTERS);
        setSelectedMovie(null);
        setCompareMovies([]);
        setCompareOpen(false);
        setTopDimension('movie');
        setTopThreshold(10);
        setTopPool('classic');
        pushToast(
          'success',
          `已导入 ${result.imported} 部影片`,
          result.skipped > 0
            ? `已安全跳过 ${result.skipped} 条脏数据（${result.errors[0] ?? '详见控制台'}）`
            : `${result.sourceName} 已替换当前数据集`,
        );
        if (result.errors.length > 0) {
          console.warn('[movie-import] 跳过的数据行：', result.errors);
        }
      } catch (error) {
        pushToast(
          'error',
          '文件解析异常',
          error instanceof Error ? error.message : '请确认文件为 UTF-8 编码的 CSV / JSON / 4 列 TSV',
        );
      } finally {
        setImporting(false);
      }
    },
    [pushToast, movies],
  );

  const handleSelectMovie = useCallback((movie: Movie) => {
    setSelectedMovie(movie);
  }, []);

  /** 散点气泡点击：按 id 从当前筛选结果定位影片并打开五维雷达详情。 */
  const handleSelectMovieById = useCallback(
    (movieId: string) => {
      const target = filtered.find((movie) => movie.id === movieId);
      if (target) setSelectedMovie(target);
    },
    [filtered],
  );

  const closeDetail = useCallback(() => setSelectedMovie(null), []);

  const handleCompareMovie = useCallback(
    (movie: Movie) => {
      const exists = compareMovies.some((item) => item.id === movie.id);
      if (!exists && compareMovies.length >= 4) {
        pushToast('warning', '最多同时对比 4 部影片', '请先移除一部，再加入新的影片');
      } else if (!exists) {
        setCompareMovies((prev) => [...prev, movie]);
      }
      setSelectedMovie(null);
      setCompareOpen(true);
    },
    [compareMovies, pushToast],
  );

  const handleRemoveCompare = useCallback(
    (id: string) => {
      const next = compareMovies.filter((movie) => movie.id !== id);
      setCompareMovies(next);
      if (next.length === 0) setCompareOpen(false);
    },
    [compareMovies],
  );

  const closeCompare = useCallback(() => setCompareOpen(false), []);
  const openAi = useCallback(() => setAiOpen(true), []);
  const closeAi = useCallback(() => setAiOpen(false), []);

  if (!dataset) {
    return <DashboardSkeleton />;
  }

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-canvas">
      <Header
        sourceMode={dataset.sourceMode}
        sourceUrl={dataset.sourceUrl}
        movieCount={movies.length}
        syncAt={dataset.meta?.generatedAt ?? new Date(dataset.loadedAt).toISOString()}
        fetchedAt={dataset.loadedAt}
        fallbackReason={dataset.fallbackReason}
        remoteUrl={remoteUrl}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        onApplyRemote={handleApplyRemote}
        onClearRemote={handleClearRemote}
        onRestoreDefault={handleRestoreDefault}
        onImportFile={handleImportFile}
        onOpenAi={openAi}
        onExportReport={handleExportReport}
      />

      <main className="mx-auto w-full max-w-[1480px] space-y-4 px-4 py-4 lg:px-6">
        <FilterBar
          filters={filters}
          platforms={platformOptions}
          categories={categoryOptions}
          matched={filtered.length}
          total={movies.length}
          onChange={handleFilterChange}
          onReset={handleResetFilters}
          metric={metric}
          onMetricChange={handleMetricChange}
          monthBounds={monthBounds}
          monthRange={monthRange}
          onMonthRangeChange={setMonthRange}
        />

        <KpiCards kpis={kpis} metric={metric} />

        <div id="top10" className="scroll-mt-24">
          <TopRatingBoard
            items={topBoardItems}
            total={filtered.length}
            dimension={topDimension}
            onDimensionChange={setTopDimension}
            threshold={topThreshold}
            onThresholdChange={setTopThreshold}
            pool={topPool}
            onPoolChange={handleTopPoolChange}
            fullPoolAvailable={fullPoolAvailable}
            fullPoolTotal={fullPoolTotal}
            thresholdFilteredCount={thresholdInfo?.filteredMovies ?? classicPoolStats.excluded}
            thresholdCandidateCount={thresholdInfo?.candidateMovies ?? null}
            classicExcludedCount={classicPoolStats.excluded}
            classicMatchedCount={classicPoolStats.matched}
            activeKey={activeTopKey}
            onSelectItem={handleTopBoardSelect}
            isRealData={isTopRealData}
          />
        </div>

        <div id="pipeline" className="scroll-mt-24">
          <MrPipelinePanel overrideMeta={mrOverrideMeta} onMetaLoaded={handleMrMetaLoaded} />
        </div>

        {/* 第 3 层：7:5 等高双栏 —— 榜单异动追踪 / 各平台结构对比 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div id="diff" className="h-full scroll-mt-24 lg:col-span-7">
            <SnapshotDiffPanel
              snapshot={dataset.snapshotDiff}
              allMovies={movies}
              sourceMode={dataset.sourceMode}
              filters={filters}
              isMobile={isMobile}
              onSelectMovie={handleSelectMovie}
              onToast={pushToast}
            />
          </div>
          <div className="h-full lg:col-span-5">
            <PlatformStructureChart stats={platformStats} chartRef={platformChartRef} />
          </div>
        </div>

        {/* 第 4 层：7:5 双栏 —— 上映趋势 / 国家排行 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div id="trend" className="h-full scroll-mt-24 lg:col-span-7">
            <MonthlyTrendChart
              data={monthlyTrend}
              metric={metric}
              range={monthRange}
              chartRef={monthlyChartRef}
            />
          </div>
          <div className="h-full lg:col-span-5">
            <CountryRankChart
              countries={countryStats}
              activeCountry={String(filters.country)}
              onCountryClick={handleCountryClick}
              chartRef={mapChartRef}
            />
          </div>
        </div>

        {/* 第 5 层：5:7 错落双栏 —— 类型排行 / 片长与评分相关性 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="h-full lg:col-span-5">
            <CategoryBarChart
              stats={categoryStats}
              mode={rankMode}
              onModeChange={setRankMode}
              metric={metric}
              activeCategory={filters.category === 'all' ? 'all' : String(filters.category)}
              onCategoryClick={handleCategoryDrilldown}
              chartRef={categoryChartRef}
            />
          </div>
          <div id="rating" className="h-full scroll-mt-24 lg:col-span-7">
            <WordRatingScatterChart
              data={scatterData}
              correlation={durationRatingCorrelation}
              chartRef={scatterChartRef}
              onSelectMovie={handleSelectMovieById}
            />
          </div>
        </div>

        {/* 第 6 层：6:6 对称双栏 —— 结构占比分布 / 高频标签分布 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="h-full lg:col-span-6">
            <SharePieChart
              slices={shareStats}
              dimension={shareDimension}
              onDimensionChange={setShareDimension}
              activeName={activeShareName}
              onSliceClick={handleShareClick}
              metric={metric}
              chartRef={pieChartRef}
            />
          </div>
          <div className="h-full lg:col-span-6">
            <TagTreemapChart tags={tagStats} chartRef={tagChartRef} />
          </div>
        </div>

        {/* 第 7 层：全宽明细数据表 */}
        <div id="detail" className="scroll-mt-24">
          <MovieTable
            movies={filtered}
            allMovies={movies}
            sort={sort}
            onSortChange={setSort}
            onSelectMovie={handleSelectMovie}
            datasetKey={datasetKey}
          />
        </div>

        <footer className="flex flex-col items-center justify-between gap-1 pt-1 text-[11px] text-ink-300 sm:flex-row">
          <p>
            数据契约 16 字段 · 前端导入器与 Python 管道（scraper/）100% 对齐 · 导出编码 UTF-8-SIG
          </p>
          <p>
            {importing
              ? '正在导入…'
              : '仅用于公开榜单数据的学习研究，请遵守各平台 robots.txt 与版权规定'}
          </p>
        </footer>
      </main>

      <MovieDetailModal
        movie={selectedMovie}
        allMovies={movies}
        onClose={closeDetail}
        onCompare={handleCompareMovie}
      />

      {compareOpen && compareMovies.length > 0 ? (
        <MovieCompareModal
          movies={compareMovies}
          onClose={closeCompare}
          onRemove={handleRemoveCompare}
        />
      ) : null}

      <AiBriefingDrawer
        open={aiOpen}
        onClose={closeAi}
        filtered={filtered}
        all={movies}
        filters={filters}
        snapshot={dataset.snapshotDiff}
        mrMeta={mrOverrideMeta ?? publicMrMeta}
        isMobile={isMobile}
        onToast={pushToast}
      />

      <ToastStack items={toasts} onDismiss={dismissToast} />
    </div>
  );
}
