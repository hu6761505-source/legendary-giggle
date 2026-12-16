import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  FilterState,
  MetricKey,
  MonthRange,
  Novel,
  NovelLoadResult,
  SortConfig,
} from './types/novel';
import { CATEGORIES, PLATFORMS } from './types/novel';
import { useIsMobile } from './hooks/useIsMobile';
import {
  clearRemoteUrl,
  getRemoteUrl,
  isOfficialShareRequest,
  loadNovels,
  saveRemoteUrl,
} from './services/novelService';
import {
  ALL_FILTERS,
  computeCategoryStats,
  computeKpis,
  computeMonthlyTrend,
  computePlatformStructure,
  computeRegionStats,
  computeScatterData,
  computeShareStats,
  computeTagFrequency,
  computeWordRatingCorrelation,
  datasetMonthBounds,
  distinctValues,
  filterNovels,
  formatBeijingShort,
} from './utils/analytics';
import type { ShareDimension } from './utils/analytics';
import { importNovelFile } from './utils/fileImport';
import type { EChartHandle } from './components/common/EChart';
import { DashboardSkeleton } from './components/common/DashboardSkeleton';
import { ToastStack, type ToastItem, type ToastType } from './components/common/Toast';
import { Header } from './components/layout/Header';
import { FilterBar } from './components/layout/FilterBar';
import { KpiCards } from './components/dashboard/KpiCards';
import { SnapshotDiffPanel } from './components/dashboard/SnapshotDiffPanel';
import { NovelDetailModal } from './components/dashboard/NovelDetailModal';
import { BookCompareModal } from './components/dashboard/BookCompareModal';
import { AiBriefingDrawer } from './components/dashboard/AiBriefingDrawer';
import { CategoryBarChart, type CategoryRankMode } from './components/charts/CategoryBarChart';
import { ChinaRegionMap } from './components/charts/ChinaRegionMap';
import { SharePieChart } from './components/charts/SharePieChart';
import { WordRatingScatterChart } from './components/charts/WordRatingScatterChart';
import { MonthlyTrendChart } from './components/charts/MonthlyTrendChart';
import { TagTreemapChart } from './components/charts/TagTreemapChart';
import { PlatformStructureChart } from './components/charts/PlatformStructureChart';
import { NovelTable } from './components/table/NovelTable';

export default function App() {
  const isMobile = useIsMobile();
  const [dataset, setDataset] = useState<NovelLoadResult | null>(null);
  const [filters, setFilters] = useState<FilterState>(ALL_FILTERS);
  const [sort, setSort] = useState<SortConfig>({ key: 'rating', order: 'desc' });
  const [rankMode, setRankMode] = useState<CategoryRankMode>('count');
  const [metric, setMetric] = useState<MetricKey>('readingCount');
  const [shareDimension, setShareDimension] = useState<ShareDimension>('category');
  const [monthRange, setMonthRange] = useState<MonthRange>(() => datasetMonthBounds([]));
  const [selectedNovel, setSelectedNovel] = useState<Novel | null>(null);
  const [compareNovels, setCompareNovels] = useState<Novel[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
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
    (loaded: NovelLoadResult, announce: boolean) => {
      setDataset(loaded);
      setFilters(ALL_FILTERS);
      setSelectedNovel(null);
      setCompareNovels([]);
      setCompareOpen(false);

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
            `${loaded.novels.length} 本作品 · ${loaded.sourceUrl ?? ''}`,
          );
        } else if (loaded.sourceMode === 'custom-file') {
          pushToast('success', '已切换为自定义数据', `${loaded.novels.length} 本作品`);
        } else {
          pushToast('success', '已恢复内置数据', `${loaded.novels.length} 本作品 · 内置演示数据`);
        }
      }
    },
    [pushToast],
  );

  useEffect(() => {
    let alive = true;
    const startedAt = Date.now();
    void loadNovels().then((loaded) => {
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

  const novels = dataset?.novels ?? [];
  const monthBounds = useMemo(() => datasetMonthBounds(novels), [novels]);

  const inMonthRange = useCallback(
    (month: string) => month >= monthRange.from && month <= monthRange.to,
    [monthRange],
  );

  /** 地图口径：忽略地域筛选，保证任意省份都能被点击选中。 */
  const regionScope = useMemo(
    () => filterNovels(novels, { ...filters, region: 'all' }).filter((n) => inMonthRange(n.publishMonth)),
    [novels, filters, inMonthRange],
  );

  const filtered = useMemo(
    () => filterNovels(novels, filters).filter((n) => inMonthRange(n.publishMonth)),
    [novels, filters, inMonthRange],
  );

  const kpis = useMemo(() => computeKpis(filtered, novels), [filtered, novels]);
  const categoryStats = useMemo(() => computeCategoryStats(filtered), [filtered]);
  const scatterData = useMemo(() => computeScatterData(filtered), [filtered]);
  const wordRatingCorrelation = useMemo(
    () => computeWordRatingCorrelation(filtered),
    [filtered],
  );
  const monthlyTrend = useMemo(() => computeMonthlyTrend(filtered, monthRange), [filtered, monthRange]);
  const tagStats = useMemo(() => computeTagFrequency(filtered, 15), [filtered]);
  const platformStats = useMemo(() => computePlatformStructure(filtered), [filtered]);
  const regionStats = useMemo(() => computeRegionStats(regionScope, metric), [regionScope, metric]);
  const shareStats = useMemo(
    () => computeShareStats(filtered, shareDimension),
    [filtered, shareDimension],
  );

  const activeShareName =
    shareDimension === 'category'
      ? String(filters.category)
      : shareDimension === 'channel'
        ? String(filters.channel)
        : String(filters.status);

  const platformOptions = useMemo(() => {
    const present = distinctValues(novels.map((novel) => novel.platform as string));
    const known = PLATFORMS.filter((platform) => present.includes(platform));
    return [
      ...known,
      ...present.filter((platform) => !(PLATFORMS as string[]).includes(platform)),
    ];
  }, [novels]);

  const categoryOptions = useMemo(() => {
    const present = distinctValues(novels.map((novel) => novel.category as string));
    const known = CATEGORIES.filter((category) => present.includes(category));
    return [
      ...known,
      ...present.filter((category) => !(CATEGORIES as string[]).includes(category)),
    ];
  }, [novels]);

  const datasetKey = useMemo(
    () => `${dataset?.sourceMode ?? 'none'}:${dataset?.sourceUrl ?? ''}:${novels.length}:${dataset?.loadedAt ?? 0}`,
    [dataset?.sourceMode, dataset?.sourceUrl, dataset?.loadedAt, novels.length],
  );

  // 数据集切换（刷新 / 远程 / 导入）后，时间段自动对齐到新的数据区间
  useEffect(() => {
    setMonthRange(datasetMonthBounds(novels));
  }, [datasetKey]);

  const handleFilterChange = useCallback((patch: Partial<FilterState>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetFilters = useCallback(() => {
    setFilters(ALL_FILTERS);
    setMonthRange(datasetMonthBounds(novels));
    pushToast('info', '已重置筛选条件');
  }, [pushToast, novels]);

  const handleMetricChange = useCallback((next: MetricKey) => {
    setMetric(next);
  }, []);

  /** 地图省份点击：再次点击同一省份取消筛选。 */
  const handleRegionClick = useCallback((region: string) => {
    setFilters((prev) => ({ ...prev, region: prev.region === region ? 'all' : region }));
  }, []);

  /** 饼图扇区点击：按当前维度（题材 / 频道 / 状态）联动全局筛选。 */
  const handleShareClick = useCallback(
    (name: string) => {
      setFilters((prev) => {
        if (shareDimension === 'category') {
          return { ...prev, category: prev.category === name ? 'all' : (name as FilterState['category']) };
        }
        if (shareDimension === 'channel') {
          return { ...prev, channel: prev.channel === name ? 'all' : (name as FilterState['channel']) };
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

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const loaded = await loadNovels({ forceRefresh: true });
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
      void loadNovels({ forceRefresh: true })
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
    void loadNovels({ forceRefresh: true })
      .then((loaded) => applyLoaded(loaded, true))
      .finally(() => setRefreshing(false));
  }, [applyLoaded]);

  const handleRestoreDefault = useCallback(() => {
    clearRemoteUrl();
    setRemoteUrl(getRemoteUrl());
    setRefreshing(true);
    void loadNovels({ forceRefresh: true })
      .then((loaded) => applyLoaded(loaded, true))
      .finally(() => setRefreshing(false));
  }, [applyLoaded]);

  const handleImportFile = useCallback(
    async (file: File) => {
      setImporting(true);
      try {
        const result = await importNovelFile(file);
        if (result.imported === 0) {
          pushToast(
            'error',
            '导入失败：0 条有效数据',
            result.errors[0] ?? '请对照 CSV 模板检查字段与数值范围',
          );
          return;
        }
        setDataset({
          novels: result.novels,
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
        setSelectedNovel(null);
        setCompareNovels([]);
        setCompareOpen(false);
        pushToast(
          'success',
          `已导入 ${result.imported} 本作品`,
          result.skipped > 0
            ? `已安全跳过 ${result.skipped} 条脏数据（${result.errors[0] ?? '详见控制台'}）`
            : `${result.sourceName} 已替换当前数据集`,
        );
        if (result.errors.length > 0) {
          console.warn('[novel-import] 跳过的数据行：', result.errors);
        }
      } catch (error) {
        pushToast(
          'error',
          '文件解析异常',
          error instanceof Error ? error.message : '请确认文件为 UTF-8 编码的 CSV 或 JSON',
        );
      } finally {
        setImporting(false);
      }
    },
    [pushToast],
  );

  const handleSelectNovel = useCallback((novel: Novel) => {
    setSelectedNovel(novel);
  }, []);

  /** 散点气泡点击：按 id 从当前筛选结果定位作品并打开五维雷达详情。 */
  const handleSelectNovelById = useCallback(
    (novelId: string) => {
      const target = filtered.find((novel) => novel.id === novelId);
      if (target) setSelectedNovel(target);
    },
    [filtered],
  );

  const closeDetail = useCallback(() => setSelectedNovel(null), []);

  const handleCompareNovel = useCallback(
    (novel: Novel) => {
      const exists = compareNovels.some((item) => item.id === novel.id);
      if (!exists && compareNovels.length >= 4) {
        pushToast('warning', '最多同时对比 4 本作品', '请先移除一本，再加入新的作品');
      } else if (!exists) {
        setCompareNovels((prev) => [...prev, novel]);
      }
      setSelectedNovel(null);
      setCompareOpen(true);
    },
    [compareNovels, pushToast],
  );

  const handleRemoveCompare = useCallback(
    (id: string) => {
      const next = compareNovels.filter((novel) => novel.id !== id);
      setCompareNovels(next);
      if (next.length === 0) setCompareOpen(false);
    },
    [compareNovels],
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
        novelCount={novels.length}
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
      />

      <main className="mx-auto w-full max-w-[1440px] px-3 pb-14 pt-3 sm:px-6 sm:pt-4">
        <FilterBar
          filters={filters}
          platforms={platformOptions}
          categories={categoryOptions}
          matched={filtered.length}
          total={novels.length}
          onChange={handleFilterChange}
          onReset={handleResetFilters}
          metric={metric}
          onMetricChange={handleMetricChange}
          monthBounds={monthBounds}
          monthRange={monthRange}
          onMonthRangeChange={setMonthRange}
        />

        <KpiCards kpis={kpis} metric={metric} />

        <div className="mt-3">
          <SnapshotDiffPanel
            snapshot={dataset.snapshotDiff}
            allNovels={novels}
            sourceMode={dataset.sourceMode}
            filters={filters}
            isMobile={isMobile}
            onSelectNovel={handleSelectNovel}
            onToast={pushToast}
          />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="lg:col-span-2">
            <ChinaRegionMap
              regions={regionStats}
              metric={metric}
              activeRegion={String(filters.region)}
              onRegionClick={handleRegionClick}
              chartRef={mapChartRef}
            />
          </div>
          <CategoryBarChart
            stats={categoryStats}
            mode={rankMode}
            onModeChange={setRankMode}
            metric={metric}
            activeCategory={filters.category === 'all' ? 'all' : String(filters.category)}
            onCategoryClick={handleCategoryDrilldown}
            chartRef={categoryChartRef}
          />
          <MonthlyTrendChart
            data={monthlyTrend}
            metric={metric}
            range={monthRange}
            chartRef={monthlyChartRef}
          />
          <SharePieChart
            slices={shareStats}
            dimension={shareDimension}
            onDimensionChange={setShareDimension}
            activeName={activeShareName}
            onSliceClick={handleShareClick}
            metric={metric}
            chartRef={pieChartRef}
          />
          <TagTreemapChart tags={tagStats} chartRef={tagChartRef} />
          <div className="lg:col-span-2">
            <WordRatingScatterChart
              data={scatterData}
              correlation={wordRatingCorrelation}
              chartRef={scatterChartRef}
              onSelectNovel={handleSelectNovelById}
            />
          </div>
          <div className="lg:col-span-2">
            <PlatformStructureChart stats={platformStats} chartRef={platformChartRef} />
          </div>
        </div>

        <div className="mt-3">
          <NovelTable
            novels={filtered}
            allNovels={novels}
            sort={sort}
            onSortChange={setSort}
            onSelectNovel={handleSelectNovel}
            datasetKey={datasetKey}
          />
        </div>

        <footer className="mt-5 flex flex-col items-center justify-between gap-1 text-[11px] text-ink-300 sm:flex-row">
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

      <NovelDetailModal
        novel={selectedNovel}
        allNovels={novels}
        onClose={closeDetail}
        onCompare={handleCompareNovel}
      />

      {compareOpen && compareNovels.length > 0 ? (
        <BookCompareModal
          novels={compareNovels}
          onClose={closeCompare}
          onRemove={handleRemoveCompare}
        />
      ) : null}

      <AiBriefingDrawer
        open={aiOpen}
        onClose={closeAi}
        filtered={filtered}
        all={novels}
        filters={filters}
        snapshot={dataset.snapshotDiff}
        isMobile={isMobile}
        onToast={pushToast}
      />

      <ToastStack items={toasts} onDismiss={dismissToast} />
    </div>
  );
}
