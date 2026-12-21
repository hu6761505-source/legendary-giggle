import { Filter, Trophy } from 'lucide-react';
import type { TopBoardDimension, TopBoardItem } from '../../utils/analytics';
import { TOP_BOARD_DIMENSIONS, formatReviewCount } from '../../utils/analytics';
import { PosterCover } from '../common/BookCover';

interface TopRatingBoardProps {
  items: TopBoardItem[];
  total: number;
  dimension: TopBoardDimension;
  onDimensionChange: (dimension: TopBoardDimension) => void;
  /** true = 仅统计评分人数 >= 10 的影片；false = 包含 < 10 人冷门片 */
  minCountFilter: boolean;
  onMinCountFilterChange: (enabled: boolean) => void;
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

/** 点题模块：电影评分平均分 TOP 10（5 维切换 + < 10 人过滤开关 + 点击联动筛选）。 */
export function TopRatingBoard({
  items,
  total,
  dimension,
  onDimensionChange,
  minCountFilter,
  onMinCountFilterChange,
  activeKey,
  onSelectItem,
  isRealData,
}: TopRatingBoardProps) {
  const currentDimension = TOP_BOARD_DIMENSIONS.find((item) => item.key === dimension);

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
            <p className="text-[11px] text-ink-500">
              {currentDimension?.label ?? '单片 TOP 10'} · {DIMENSION_SUBTITLE[dimension]} · 当前作用域共 {total} 部影片
            </p>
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

      {/* 维度切换胶囊 + 最低评分人数过滤开关 */}
      <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="scroll-thin -mx-0.5 flex items-center gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {TOP_BOARD_DIMENSIONS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onDimensionChange(item.key)}
              aria-pressed={dimension === item.key}
              className={`shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[10px] font-medium transition-colors sm:text-[11px] ${
                dimension === item.key
                  ? 'bg-white text-ink-900 shadow-sm'
                  : 'text-ink-500 hover:text-ink-700'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[10px] text-ink-500">
            <Filter size={11} />
            最低评分人数
          </span>
          <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => onMinCountFilterChange(true)}
              aria-pressed={minCountFilter}
              className={`rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                minCountFilter
                  ? 'bg-ink-900 text-white shadow-sm'
                  : 'text-ink-500 hover:text-ink-700'
              }`}
            >
              人数 ≥ 10（已过滤）
            </button>
            <button
              type="button"
              onClick={() => onMinCountFilterChange(false)}
              aria-pressed={!minCountFilter}
              className={`rounded px-2 py-1 text-[10px] font-medium transition-colors ${
                !minCountFilter
                  ? 'bg-coral-500 text-white shadow-sm'
                  : 'text-ink-500 hover:text-ink-700'
              }`}
            >
              不过滤（含 &lt; 10 人）
            </button>
          </div>
        </div>
      </div>

      {!minCountFilter ? (
        <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[10px] leading-4 text-amber-700">
          当前为「不过滤」口径：评分人数 &lt; 10 的冷门片也会进入榜单，仅 1-2 人打出的满分可能虚高居首，这正是 MapReduce
          中 HAVING COUNT(*) &gt;= 10 过滤算子的存在价值；默认口径已过滤该类影片。
        </p>
      ) : null}

      {items.length === 0 ? (
        <div className="flex h-32 items-center justify-center text-sm text-ink-500">
          {minCountFilter ? '当前筛选下没有评分人数 ≥ 10 的影片，可尝试切换「不过滤」' : '当前筛选无影片数据'}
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
                    >
                      {formatReviewCount(item.ratingCount)}人评分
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
