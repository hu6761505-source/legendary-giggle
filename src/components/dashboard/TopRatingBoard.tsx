import { Database, Filter, Layers, Trophy } from 'lucide-react';
import type { TopBoardDimension, TopBoardItem } from '../../utils/analytics';
import { TOP_BOARD_DIMENSIONS, formatReviewCount } from '../../utils/analytics';
import { PosterCover } from '../common/BookCover';

export type TopPool = 'classic' | 'full';

interface TopRatingBoardProps {
  items: TopBoardItem[];
  total: number;
  /** 当前已加载的完整主库影片数（不随全局筛选变化，用于数据池标签） */
  libraryTotal: number;
  dimension: TopBoardDimension;
  onDimensionChange: (dimension: TopBoardDimension) => void;
  /** 最低评分人数阈值：1（不过滤）/ 10（课设标准）/ 100 / 1000 / 5000 */
  threshold: number;
  onThresholdChange: (threshold: number) => void;
  /** classic = 292 部精品中文维表池；full = 全库 8 万+ 部真实日志池 */
  pool: TopPool;
  onPoolChange: (pool: TopPool) => void;
  fullPoolAvailable: boolean;
  fullPoolTotal: number;
  /** 全库多档阈值统计（来自 mr_pipeline_meta.json） */
  thresholdFilteredCount: number | null;
  thresholdCandidateCount: number | null;
  /** 经典维表池当前阈值下的剔除 / 有效影片统计 */
  classicExcludedCount: number;
  classicMatchedCount: number;
  /** 当前已联动的筛选键（用于高亮） */
  activeKey: string;
  onSelectItem: (item: TopBoardItem) => void;
  /** 当前维度数据口径：真实评分日志 or 精选数据集 */
  isRealData: boolean;
}

const DIMENSION_SUBTITLE: Record<TopBoardDimension, string> = {
  movie: '单片评分降序 · 同分按评分人数优先',
  category: '类型加权均分降序 · 精确到 2 位小数',
  director: '导演加权均分降序 · 自动排除作品数 < 2 部的导演',
  country: '国家 / 地区加权均分降序 · 精确到 2 位小数',
  decade: '年代加权均分降序 · 精确到 2 位小数',
};

export const TOP_RATING_THRESHOLDS = [1, 10, 100, 1000, 5000] as const;

const THRESHOLD_LABELS: Record<number, string> = {
  1: '不过滤',
  10: '>= 10（课设标准）',
  100: '>= 100',
  1000: '>= 1,000',
  5000: '>= 5,000',
};

function formatInteger(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('zh-CN');
}

/** 统一万/亿人数格式：10.3万人评分 / 8.10亿人评分；万以下使用千分位。 */
export function formatRatingPeople(count: number): string {
  if (!Number.isFinite(count)) return '—';
  return `${formatReviewCount(count)}人评分`;
}

function fullPoolLabel(totalMovies: number): string {
  if (totalMovies >= 10000) return `全库 ${(totalMovies / 10000).toFixed(1)} 万部日志池`;
  return `全库 ${totalMovies.toLocaleString('zh-CN')} 部日志池`;
}

/** 点题模块：电影评分平均分 TOP 10（5 维切换 + 多档阈值 + 双数据池 + 点击联动筛选）。 */
export function TopRatingBoard({
  items,
  total,
  libraryTotal,
  dimension,
  onDimensionChange,
  threshold,
  onThresholdChange,
  pool,
  onPoolChange,
  fullPoolAvailable,
  fullPoolTotal,
  thresholdFilteredCount,
  thresholdCandidateCount,
  classicExcludedCount,
  classicMatchedCount,
  activeKey,
  onSelectItem,
  isRealData,
}: TopRatingBoardProps) {
  const currentDimension = TOP_BOARD_DIMENSIONS.find((item) => item.key === dimension);
  const isFullPool = pool === 'full';
  const isUnfiltered = threshold === 1;

  const subtitle = isFullPool
    ? `全库真实评分日志池 · 单片评分降序 · 精确到 2 位小数 · 当前作用域共 ${formatInteger(
        fullPoolTotal,
      )} 部影片`
    : `${currentDimension?.label ?? '单片 TOP 10'} · ${DIMENSION_SUBTITLE[dimension]} · 当前作用域共 ${total} 部影片`;

  return (
    <section className="panel overflow-hidden p-4 lg:p-5" aria-label="电影评分平均分 TOP 10">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-white">
            <Trophy size={14} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold leading-tight text-ink-900 sm:text-base">
              电影评分平均分 TOP 10
            </h2>
            <p className="text-[11px] text-ink-500">{subtitle}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isRealData ? (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
              真实评分日志口径
            </span>
          ) : null}
          <span className="rounded-full border border-coral-500/25 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-coral-600">
            评分维度 · 满分 10.0
          </span>
        </div>
      </div>

      {/* 维度切换 + 数据池切换 */}
      <div className="mt-2.5 flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
        <div
          className={`scroll-thin -mx-0.5 flex items-center gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-0.5 ${
            isFullPool ? 'opacity-70' : ''
          }`}
          title={isFullPool ? '全库日志池仅提供单片 TOP 10（其余 4 维需完整维表，请切换回中文维表主库）' : undefined}
        >
          {TOP_BOARD_DIMENSIONS.map((item) => {
            const disabled = isFullPool && item.key !== 'movie';
            return (
              <button
                key={item.key}
                type="button"
                disabled={disabled}
                onClick={() => onDimensionChange(item.key)}
                aria-pressed={!isFullPool && dimension === item.key}
                title={
                  disabled
                    ? '全库日志池仅支持单片 TOP 10，切换回中文维表主库可使用 5 维聚合'
                    : item.label
                }
                className={`shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[10px] font-medium transition-colors sm:text-[11px] ${
                  disabled
                    ? 'cursor-not-allowed text-slate-300'
                    : !isFullPool && dimension === item.key
                      ? 'bg-white text-ink-900 shadow-sm'
                      : 'text-ink-500 hover:text-ink-700'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {fullPoolAvailable ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[10px] text-ink-500">
              <Layers size={11} />
              数据池
            </span>
            <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => onPoolChange('classic')}
                aria-pressed={pool === 'classic'}
                className={`whitespace-nowrap rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                  pool === 'classic'
                    ? 'bg-white text-ink-900 shadow-sm'
                    : 'text-ink-500 hover:text-ink-700'
                }`}
              >
                中文维表主库（{formatInteger(libraryTotal)} 部）
              </button>
              <button
                type="button"
                onClick={() => onPoolChange('full')}
                aria-pressed={pool === 'full'}
                title={`全库 ${formatInteger(fullPoolTotal)} 部影片真实日志聚合`}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                  pool === 'full'
                    ? 'bg-coral-500 text-white shadow-sm'
                    : 'text-ink-500 hover:text-ink-700'
                }`}
              >
                <Database size={10} />
                {fullPoolLabel(fullPoolTotal)}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 多档最低评分人数阈值 */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-ink-500">
          <Filter size={11} />
          最低评分人数
        </span>
        <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {TOP_RATING_THRESHOLDS.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => onThresholdChange(value)}
              aria-pressed={threshold === value}
              className={`shrink-0 whitespace-nowrap rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                threshold === value
                  ? value === 1
                    ? 'bg-amber-500 text-white shadow-sm'
                    : 'bg-ink-900 text-white shadow-sm'
                  : 'text-ink-500 hover:text-ink-700'
              }`}
            >
              {THRESHOLD_LABELS[value]}
            </button>
          ))}
        </div>
      </div>

      {/* 当前门槛下的真实过滤动态 */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[10px] leading-4 text-ink-600">
        {isUnfiltered ? (
          <span className="font-medium text-amber-700">
            当前不过滤：包含评分人数 &lt; 10 的冷门片，1-2 人打出的满分可能虚高居首
          </span>
        ) : (
          <span>
            当前已过滤{' '}
            <b className="font-semibold text-coral-600">
              &lt; {threshold.toLocaleString('zh-CN')}
            </b>{' '}
            人冷门片{' '}
            <b className="font-semibold tabular-nums text-coral-600">
              {formatInteger(thresholdFilteredCount)} 部
            </b>
          </span>
        )}
        {!isUnfiltered && thresholdCandidateCount !== null ? (
          <span className="text-ink-500">
            有效候选 <b className="font-semibold tabular-nums text-ink-900">{formatInteger(thresholdCandidateCount)}</b> 部
          </span>
        ) : null}
        {!isFullPool && classicMatchedCount > 0 ? (
          <span className="text-ink-500">
中文维表主库 {formatInteger(classicMatchedCount)} 部有真实评分
            {classicExcludedCount > 0 ? ` · 本池剔除 ${formatInteger(classicExcludedCount)} 部` : ''}
          </span>
        ) : null}
        {isFullPool ? (
          <span className="text-ink-500">
            全库 <b className="font-semibold tabular-nums text-ink-900">{formatInteger(fullPoolTotal)}</b> 部日志池
          </span>
        ) : null}
      </div>

      {items.length === 0 ? (
        <div className="flex h-32 items-center justify-center text-sm text-ink-500">
          {isFullPool
            ? `全库日志池在评分人数 >= ${threshold.toLocaleString('zh-CN')} 阈值下没有满足条件的影片，请降低阈值`
            : threshold > 1
              ? `当前筛选下没有评分人数 >= ${threshold.toLocaleString('zh-CN')} 的影片，可尝试降低阈值或切换「不过滤」`
              : '当前筛选无影片数据'}
        </div>
      ) : (
        <ol className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {items.map((item) => {
            const rank = item.rank;
            const isTop3 = rank <= 3;
            const isActive = activeKey !== '' && activeKey === item.key;
            return (
              <li key={`${item.dimension}-${item.key}`} className="h-full">
                <button
                  type="button"
                  onClick={() => onSelectItem(item)}
                  className={`group flex h-full w-full flex-col rounded-xl border p-2.5 text-left transition-all hover:-translate-y-0.5 hover:shadow-md ${
                    rank === 1
                      ? 'border-ink-900/15 bg-gradient-to-br from-ink-900 to-slate-700 text-white'
                      : isActive
                        ? 'border-coral-500/70 bg-red-50/50'
                        : 'border-slate-200 bg-white hover:border-coral-500/40'
                  }`}
                  title={
                    item.dimension === 'movie'
                      ? `查看《${item.label}》详情`
                      : `点击按「${item.label}」联动全局筛选`
                  }
                >
                  <div className="flex items-start gap-2">
                    <PosterCover
                      src={item.representative.posterUrl}
                      title={item.representative.title}
                      platform={item.representative.platform}
                      size="xs"
                      className="!h-14 !w-10 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start gap-1.5">
                        <span
                          className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold tabular-nums ${
                            rank === 1
                              ? 'bg-coral-500 text-white'
                              : isTop3
                                ? 'bg-ink-900 text-white'
                                : 'bg-slate-100 text-ink-600'
                          }`}
                        >
                          {rank}
                        </span>
                        <span
                          className={`min-w-0 truncate text-[12px] font-semibold leading-4 ${
                            rank === 1 ? 'text-white' : 'text-ink-900'
                          }`}
                        >
                          {item.label}
                        </span>
                      </div>
                      <p
                        className={`mt-1 line-clamp-2 break-words text-[10px] leading-[14px] ${
                          rank === 1 ? 'text-slate-300' : 'text-ink-500'
                        }`}
                        title={item.sublabel}
                      >
                        {item.sublabel}
                      </p>
                    </div>
                  </div>
                  <div
                    className={`mt-2 flex items-baseline justify-between gap-1 border-t pt-1.5 ${
                      rank === 1 ? 'border-white/15' : 'border-slate-100'
                    }`}
                  >
                    <span
                      className={`flex items-baseline gap-1 text-[10px] ${
                        rank === 1 ? 'text-slate-300' : 'text-ink-500'
                      }`}
                    >
                      <b
                        className={`text-base font-bold tabular-nums ${
                          rank === 1 ? 'text-coral-400' : 'text-coral-500'
                        }`}
                      >
                        {item.avgRating.toFixed(2)}
                      </b>
                      <span>分</span>
                    </span>
                    <span
                      className={`truncate text-[10px] ${
                        rank === 1 ? 'text-slate-300' : 'text-ink-500'
                      }`}
                      title={`${item.ratingCount.toLocaleString('zh-CN')} 人评分`}
                    >
                      {formatRatingPeople(item.ratingCount)}
                    </span>
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default TopRatingBoard;
