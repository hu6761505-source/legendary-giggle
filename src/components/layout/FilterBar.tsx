import { ChevronDown, Filter, RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FilterState, MetricKey, MonthRange } from '../../types/novel';
import { METRIC_OPTIONS } from '../../types/novel';
import { MONTH_PRESETS, listMonths, presetMonthRange } from '../../utils/analytics';

interface FilterBarProps {
  filters: FilterState;
  platforms: string[];
  categories: string[];
  matched: number;
  total: number;
  onChange: (patch: Partial<FilterState>) => void;
  onReset: () => void;
  metric: MetricKey;
  onMetricChange: (metric: MetricKey) => void;
  /** 数据集上架月份区间 */
  monthBounds: MonthRange;
  monthRange: MonthRange;
  onMonthRangeChange: (range: MonthRange) => void;
}

const FILTER_LABELS: Record<keyof FilterState, string> = {
  platform: '平台',
  channel: '频道',
  category: '题材',
  status: '状态',
  region: '地域',
};

export function FilterBar({
  filters,
  platforms,
  categories,
  matched,
  total,
  onChange,
  onReset,
  metric,
  onMetricChange,
  monthBounds,
  monthRange,
  onMonthRangeChange,
}: FilterBarProps) {
  const [expanded, setExpanded] = useState(false);

  const activeEntries = (Object.keys(filters) as Array<keyof FilterState>).filter(
    (key) => filters[key] !== 'all',
  );
  const activeCount = activeEntries.length;

  const monthOptions = listMonths(monthBounds.from, monthBounds.to);
  const rangeActive = monthRange.from !== monthBounds.from || monthRange.to !== monthBounds.to;
  const activePreset =
    MONTH_PRESETS.find((preset) => {
      const range = presetMonthRange(preset.key, monthBounds);
      return range.from === monthRange.from && range.to === monthRange.to;
    })?.key ?? null;

  // 桌面端始终展开；移动端在筛选变化后保持用户当前的展开状态。
  useEffect(() => {
    if (activeCount > 0 && window.innerWidth < 1024) {
      setExpanded(true);
    }
  }, [activeCount]);

  const fieldClass = 'field py-1.5 text-[13px] sm:py-2 sm:text-sm';

  const applyRange = (next: Partial<MonthRange>) => {
    const from = next.from ?? monthRange.from;
    const to = next.to ?? monthRange.to;
    // 结束月份不得早于开始月份，自动纠正而不是报错
    if (from > to) {
      if (next.from !== undefined) onMonthRangeChange({ from, to: from });
      else onMonthRangeChange({ from: to, to });
      return;
    }
    onMonthRangeChange({ from, to });
  };

  return (
    <section className="panel mb-3 p-3 sm:p-4">
      {/* 核心度量切换：KPI / 柱 / 折线 / 地图 / 明细同步 */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-ink-500">
          <span className="hidden sm:inline">核心度量</span>
          <span className="sm:hidden">度量</span>
        </span>
        <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {METRIC_OPTIONS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onMetricChange(item.key)}
              aria-pressed={metric === item.key}
              className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors sm:text-xs ${
                metric === item.key
                  ? 'bg-white text-ink-900 shadow-sm'
                  : 'text-ink-500 hover:text-ink-700'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="hidden text-[11px] text-ink-300 lg:inline">
          切换后 KPI / 柱状图 / 折线图 / 中国地图 / 明细表同步切换口径
        </span>
      </div>

      {/* 移动端折叠头：筛选条件按钮 + 已选角标 + 重置 */}
      <div className="mt-2 flex items-center gap-2 lg:hidden">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls="filter-panel"
          className="btn flex-1 justify-between px-2.5 py-1.5 text-xs"
        >
          <span className="inline-flex items-center gap-1.5">
            <Filter size={13} />
            筛选条件
          </span>
          <span className="inline-flex items-center gap-1.5">
            {activeCount > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-coral-500 px-1 text-[10px] font-semibold leading-none text-white">
                {activeCount}
              </span>
            ) : null}
            <ChevronDown
              size={13}
              className={`transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
            />
          </span>
        </button>
        <span className="shrink-0 text-[11px] text-ink-500">
          命中 <span className="font-semibold text-ink-900">{matched}</span>/{total}
        </span>
        <button
          type="button"
          onClick={onReset}
          disabled={activeCount === 0 && !rangeActive}
          className="btn shrink-0 px-2 py-1.5 text-xs"
        >
          <RotateCcw size={12} />
          重置
        </button>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
        <div className="hidden items-center gap-1.5 pb-2 pr-1 text-xs font-medium text-ink-500 lg:flex">
          <Filter size={13} />
          多维筛选
        </div>

        <div
          id="filter-panel"
          className={`mt-2 grid grid-cols-2 gap-2 sm:gap-3 lg:mt-0 lg:flex-1 lg:grid-cols-4 ${
            expanded ? 'grid' : 'hidden'
          } lg:grid`}
        >
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-ink-500">平台</span>
            <select
              className={fieldClass}
              value={filters.platform}
              onChange={(event) => onChange({ platform: event.target.value as FilterState['platform'] })}
            >
              <option value="all">全部平台</option>
              {platforms.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-ink-500">频道</span>
            <select
              className={fieldClass}
              value={filters.channel}
              onChange={(event) => onChange({ channel: event.target.value as FilterState['channel'] })}
            >
              <option value="all">全部频道</option>
              <option value="男频">男频</option>
              <option value="女频">女频</option>
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-ink-500">题材</span>
            <select
              className={fieldClass}
              value={filters.category}
              onChange={(event) => onChange({ category: event.target.value as FilterState['category'] })}
            >
              <option value="all">全部题材</option>
              {categories.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-ink-500">连载状态</span>
            <select
              className={fieldClass}
              value={filters.status}
              onChange={(event) => onChange({ status: event.target.value as FilterState['status'] })}
            >
              <option value="all">全部状态</option>
              <option value="连载中">连载中</option>
              <option value="已完结">已完结</option>
            </select>
          </label>
        </div>

        <div className="hidden items-center justify-between gap-2 lg:flex lg:pb-0.5">
          <span className="text-xs text-ink-500">
            命中 <span className="font-semibold text-ink-900">{matched}</span> / {total} 本
          </span>
          <button
            type="button"
            onClick={onReset}
            disabled={activeCount === 0 && !rangeActive}
            className="btn px-2.5 py-1.5 text-xs"
          >
            <RotateCcw size={13} />
            重置筛选
          </button>
        </div>
      </div>

      {/* 时间段选择：起止月份 + 快捷预设 */}
      <div
        className={`mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-dashed border-slate-200 pt-3 ${
          expanded ? '' : 'hidden lg:flex'
        }`}
      >
        <span className="shrink-0 text-[11px] font-medium text-ink-500">时间段</span>
        <label className="flex items-center gap-1 text-[11px] text-ink-500">
          <span className="sr-only">开始月份</span>
          <select
            className="field w-auto py-1 pr-6 text-[11px] sm:text-xs"
            value={monthRange.from}
            onChange={(event) => applyRange({ from: event.target.value })}
          >
            {monthOptions.map((month) => (
              <option key={month} value={month}>
                {month}
              </option>
            ))}
          </select>
        </label>
        <span className="text-[11px] text-ink-300">至</span>
        <label className="flex items-center gap-1 text-[11px] text-ink-500">
          <span className="sr-only">结束月份</span>
          <select
            className="field w-auto py-1 pr-6 text-[11px] sm:text-xs"
            value={monthRange.to}
            onChange={(event) => applyRange({ to: event.target.value })}
          >
            {monthOptions.map((month) => (
              <option key={month} value={month}>
                {month}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-1">
          {MONTH_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => onMonthRangeChange(presetMonthRange(preset.key, monthBounds))}
              aria-pressed={activePreset === preset.key}
              className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                activePreset === preset.key
                  ? 'border-ink-900/15 bg-ink-900/[0.06] text-ink-900'
                  : 'border-slate-200 bg-white text-ink-500 hover:text-ink-700'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {activeCount > 0 || rangeActive ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-dashed border-slate-200 pt-3">
          <span className="text-[11px] text-ink-500">当前激活筛选条件</span>
          {activeEntries.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => onChange({ [key]: 'all' } as Partial<FilterState>)}
              className="chip border-ink-900/10 bg-ink-900/[0.04] text-ink-700 hover:border-coral-500/40 hover:bg-red-50 hover:text-coral-500"
            >
              {FILTER_LABELS[key]}：{String(filters[key])}
              <X size={11} />
            </button>
          ))}
          {rangeActive ? (
            <button
              type="button"
              onClick={() => onMonthRangeChange({ ...monthBounds })}
              className="chip border-ink-900/10 bg-ink-900/[0.04] text-ink-700 hover:border-coral-500/40 hover:bg-red-50 hover:text-coral-500"
            >
              时间段：{monthRange.from} 至 {monthRange.to}
              <X size={11} />
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** 由数据区间展开可选月份（升序）。 */
export default FilterBar;
