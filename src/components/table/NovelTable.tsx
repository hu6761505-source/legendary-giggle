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
import type { Novel, SortConfig, SortKey } from '../../types/novel';
import { BookCover } from '../common/BookCover';
import {
  computeEfficiencyIndex,
  computeEfficiencyMetrics,
  formatEfficiency,
  formatReading,
} from '../../utils/analytics';

interface NovelTableProps {
  novels: Novel[];
  allNovels: Novel[];
  sort: SortConfig;
  onSortChange: (sort: SortConfig) => void;
  onSelectNovel: (novel: Novel) => void;
  datasetKey: string;
}

const PAGE_SIZE = 10;

function statusClass(status: Novel['status']): string {
  return status === '已完结'
    ? 'border-red-100 bg-red-50 text-coral-500'
    : 'border-slate-200 bg-slate-50 text-ink-700';
}

export function NovelTable({
  novels,
  allNovels,
  sort,
  onSortChange,
  onSelectNovel,
  datasetKey,
}: NovelTableProps) {
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [onlyDarkHorses, setOnlyDarkHorses] = useState(false);

  const efficiencyMap = useMemo(
    () => computeEfficiencyMetrics(allNovels),
    [allNovels],
  );
  const darkHorseCount = useMemo(
    () => novels.filter((novel) => efficiencyMap.get(novel.id)?.isBreakoutHit).length,
    [novels, efficiencyMap],
  );

  useEffect(() => {
    setKeyword('');
    setPage(1);
    setOnlyDarkHorses(false);
  }, [datasetKey]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    let list = query
      ? novels.filter(
          (novel) =>
            novel.title.toLowerCase().includes(query) ||
            novel.author.toLowerCase().includes(query),
        )
      : novels;
    if (onlyDarkHorses) {
      list = list.filter((novel) => efficiencyMap.get(novel.id)?.isBreakoutHit);
    }
    return [...list].sort((a, b) => {
      const left = sort.key === 'efficiency' ? computeEfficiencyIndex(a) : a[sort.key];
      const right = sort.key === 'efficiency' ? computeEfficiencyIndex(b) : b[sort.key];
      const delta = left - right;
      if (delta !== 0) return sort.order === 'asc' ? delta : -delta;
      // 主字段相同：依次按评分、月票、订阅降序，最后书名升序，保证稳定可预期。
      return (
        b.rating - a.rating ||
        b.monthlyTickets - a.monthlyTickets ||
        b.subscriptions - a.subscriptions ||
        a.title.localeCompare(b.title, 'zh-CN')
      );
    });
  }, [novels, keyword, sort, onlyDarkHorses, efficiencyMap]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [keyword, novels, sort]);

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
        {keyword ? '没有匹配的作品' : '当前筛选下暂无作品'}
      </p>
      <p className="text-xs text-ink-500">
        {keyword ? '试试其他书名或作者关键词' : '调整上方筛选条件，或导入自己的数据集'}
      </p>
    </div>
  );

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-col gap-2 border-b border-slate-100 p-3 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <h3 className="text-sm font-semibold text-ink-900 sm:text-[15px]">作品榜单明细</h3>
          <p className="mt-0.5 text-[11px] text-ink-500 sm:text-xs">
            共 {filtered.length} 本作品 · 吸量效率 = 每万字在读人数，点击查看五维分析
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
            title="筛选字数 ≤ 60 万且吸量效率位于同题材前 20% 的新书黑马"
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors sm:py-2 ${
              onlyDarkHorses
                ? 'border-coral-500/30 bg-red-50 text-coral-500'
                : 'border-slate-200 bg-white text-ink-500 hover:text-ink-700'
            }`}
          >
            <Flame size={12} />
            新书黑马
            <span className="tabular-nums text-ink-300">{darkHorseCount}</span>
          </button>
          <div className="relative w-full sm:w-56">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500"
            />
            <input
              type="search"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索书名 / 作者"
              className="field py-1.5 pl-8 pr-8 text-[13px] sm:py-2 sm:text-sm"
              aria-label="搜索书名或作者"
            />
            {keyword ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setKeyword('')}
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
            <table className="w-full min-w-[1040px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] uppercase tracking-wide text-ink-500">
                  <th className="px-4 py-2.5 font-medium sm:px-5">作品</th>
                  <th className="px-3 py-2.5 font-medium">题材</th>
                  <th className="hidden px-3 py-2.5 font-medium lg:table-cell">标签</th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('wordCount')}
                      className="ml-auto inline-flex items-center gap-1 hover:text-ink-900"
                    >
                      字数
                      {renderSortIcon('wordCount')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('rating')}
                      className="ml-auto inline-flex items-center gap-1 hover:text-ink-900"
                    >
                      评分
                      {renderSortIcon('rating')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('readingCount')}
                      className="ml-auto inline-flex items-center gap-1 hover:text-ink-900"
                    >
                      在读
                      {renderSortIcon('readingCount')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('subscriptions')}
                      className="ml-auto inline-flex items-center gap-1 whitespace-nowrap hover:text-ink-900"
                      title="起点订阅人数口径"
                    >
                      订阅
                      {renderSortIcon('subscriptions')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('monthlyTickets')}
                      className="ml-auto inline-flex items-center gap-1 whitespace-nowrap hover:text-ink-900"
                      title="月度月票数口径"
                    >
                      月票
                      {renderSortIcon('monthlyTickets')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort('efficiency')}
                      className="ml-auto inline-flex items-center gap-1 whitespace-nowrap hover:text-ink-900"
                      title="吸量效率指数：每万字在读人数（人/万字），字数 ≤ 60 万且同题材前 20% 标记新书黑马"
                    >
                      吸量效率
                      {renderSortIcon('efficiency')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell sm:px-5">
                    上架
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageItems.map((novel) => (
                  <tr
                    key={novel.id}
                    onClick={() => onSelectNovel(novel)}
                    className="cursor-pointer border-b border-slate-50 transition-colors last:border-0 hover:bg-slate-50/80"
                  >
                    <td className="max-w-[240px] px-4 py-3 sm:px-5">
                      <div className="flex items-center gap-2.5">
                        <BookCover
                          src={novel.coverUrl}
                          title={novel.title}
                          platform={novel.platform}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <p className="flex items-center gap-1 font-medium text-ink-900">
                            <span className="truncate" title={novel.title}>
                              {novel.title}
                            </span>
                            <a
                              href={novel.bookUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="前往起点/平台查看"
                              aria-label={`前往平台查看《${novel.title}》`}
                              onClick={(event) => event.stopPropagation()}
                              className="shrink-0 rounded p-0.5 text-ink-300 transition-colors hover:bg-red-50 hover:text-coral-500"
                            >
                              <ExternalLink size={12} />
                            </a>
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-ink-500">
                            {novel.author} · {novel.platform} · {novel.region}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-ink-700">
                      <span className="rounded-md bg-slate-100 px-2 py-0.5">{novel.category}</span>
                    </td>
                    <td className="hidden px-3 py-3 lg:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {novel.tags.slice(0, 2).map((tag) => (
                          <span
                            key={tag}
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-ink-500"
                          >
                            {tag}
                          </span>
                        ))}
                        {novel.tags.length > 2 ? (
                          <span className="px-1 py-0.5 text-[10px] text-ink-300">
                            +{novel.tags.length - 2}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {novel.wordCount.toFixed(1)}
                      <span className="ml-0.5 text-[10px] text-ink-500">万</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs font-semibold tabular-nums text-ink-900">
                      {novel.rating.toFixed(1)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {formatReading(novel.readingCount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {formatReading(novel.subscriptions)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-xs tabular-nums text-ink-700">
                      {formatReading(novel.monthlyTickets)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right">
                      {(() => {
                        const point = efficiencyMap.get(novel.id);
                        if (!point) return <span className="text-xs text-ink-300">—</span>;
                        return (
                          <div className="flex flex-col items-end gap-0.5">
                            <span className="flex items-baseline gap-1">
                              <span className="text-xs font-semibold tabular-nums text-ink-900">
                                {formatEfficiency(point.efficiency)}
                              </span>
                              <span className="text-[10px] text-ink-500">人/万字</span>
                            </span>
                            {point.isBreakoutHit ? (
                              <span
                                className="inline-flex items-center gap-0.5 rounded-full border border-red-100 bg-red-50 px-1.5 py-0.5 text-[9px] font-medium text-coral-500"
                                title={`字数 ${novel.wordCount} 万字 · 同题材效率第 ${point.categoryRank} / ${point.categorySize}`}
                              >
                                <Flame size={9} />
                                新书黑马
                              </span>
                            ) : (
                              <span
                                className={`text-[10px] tabular-nums ${
                                  point.relativeDelta >= 0 ? 'text-coral-500' : 'text-ink-300'
                                }`}
                                title={`同题材均值 ${point.categoryAvgEfficiency} 人/万字`}
                              >
                                {point.relativeDelta >= 0 ? '+' : ''}
                                {point.relativeDelta.toFixed(1)}%
                              </span>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusClass(
                          novel.status,
                        )}`}
                      >
                        {novel.status}
                      </span>
                    </td>
                    <td className="hidden whitespace-nowrap px-4 py-3 text-right text-[11px] text-ink-500 sm:table-cell sm:px-5">
                      {novel.publishMonth}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* 移动端：紧凑纵向卡片 */}
          <ul className="block divide-y divide-slate-100 md:hidden">
            {pageItems.map((novel) => (
              <li key={novel.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectNovel(novel)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectNovel(novel);
                    }
                  }}
                  className="w-full cursor-pointer px-3 py-3 text-left transition-colors active:bg-slate-50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <BookCover
                        src={novel.coverUrl}
                        title={novel.title}
                        platform={novel.platform}
                        size="md"
                      />
                      <div className="min-w-0">
                        <p className="flex items-center gap-1 text-[13px] font-medium text-ink-900">
                          <span className="truncate">{novel.title}</span>
                          <a
                            href={novel.bookUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="前往起点/平台查看"
                            aria-label={`前往平台查看《${novel.title}》`}
                            onClick={(event) => event.stopPropagation()}
                            className="shrink-0 rounded p-0.5 text-ink-300 transition-colors active:text-coral-500"
                          >
                            <ExternalLink size={12} />
                          </a>
                        </p>
                        <p className="mt-0.5 truncate text-[11px] text-ink-500">
                          {novel.author} · {novel.platform}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusClass(
                        novel.status,
                      )}`}
                    >
                      {novel.status}
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-3 gap-2 rounded-lg bg-slate-50/80 px-2.5 py-1.5">
                    <span className="text-[10px] text-ink-500">
                      评分
                      <b className="ml-1 text-xs text-ink-900">{novel.rating.toFixed(1)}</b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      在读
                      <b className="ml-1 text-xs text-ink-900">
                        {formatReading(novel.readingCount)}
                      </b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      字数
                      <b className="ml-1 text-xs text-ink-900">{novel.wordCount.toFixed(1)}万</b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      订阅
                      <b className="ml-1 text-xs text-ink-900">
                        {formatReading(novel.subscriptions)}
                      </b>
                    </span>
                    <span className="text-[10px] text-ink-500">
                      月票
                      <b className="ml-1 text-xs text-ink-900">
                        {formatReading(novel.monthlyTickets)}
                      </b>
                    </span>
                    <span className="truncate text-[10px] text-ink-500">
                      地域
                      <b className="ml-1 text-xs text-ink-900">{novel.region}</b>
                    </span>
                  </div>

                  {(() => {
                    const point = efficiencyMap.get(novel.id);
                    if (!point) return null;
                    return (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] text-ink-500">吸量效率</span>
                        <b className="text-[11px] tabular-nums text-ink-900">
                          {formatEfficiency(point.efficiency)}
                        </b>
                        <span className="text-[9px] text-ink-500">人/万字</span>
                        <span
                          className={`text-[10px] tabular-nums ${
                            point.relativeDelta >= 0 ? 'text-coral-500' : 'text-ink-500'
                          }`}
                        >
                          {point.relativeDelta >= 0 ? '+' : ''}
                          {point.relativeDelta.toFixed(1)}%
                        </span>
                        {point.isBreakoutHit ? (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-red-50 px-1.5 py-0.5 text-[9px] font-medium text-coral-500">
                            <Flame size={9} />
                            新书黑马
                          </span>
                        ) : null}
                      </div>
                    );
                  })()}

                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="rounded bg-ink-900/[0.04] px-1.5 py-0.5 text-[10px] text-ink-700">
                      {novel.category}
                    </span>
                    {novel.tags.slice(0, 3).map((tag) => (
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

      <div className="flex flex-col gap-2 border-t border-slate-100 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <p className="text-[11px] text-ink-500">
          第 {currentPage} / {totalPages} 页 · 每页 {PAGE_SIZE} 条
        </p>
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
      </div>
    </section>
  );
}

export default NovelTable;
