import { ChevronDown, Filter, RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FilterState, MetricKey, MonthRange } from '../../types/movie';
import { METRIC_OPTIONS, REGION_GROUPS, STATUSES } from '../../types/movie';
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
  /** 数据集上映年月区间 */
  monthBounds: MonthRange;
  monthRange: MonthRange;
  onMonthRangeChange: (range: MonthRange) => void;
}

const FILTER_LABELS: Record<keyof FilterState, string> = {
  platform: '平台',
  regionGroup: '制片大区',
  category: '类型',
  status: '状态',
  country: '国家/地区',
  director: '导演',
};

const SECTION_ANCHORS: Array<{ id: string; label: string }> = [
  { id: 'top10', label: 'TOP10' },
  { id: 'pipeline', label: '大数据引擎' },
  { id: 'diff', label: '异动' },
  { id: 'trend', label: '趋势' },
  { id: 'rating', label: '口碑' },
  { id: 'detail', label: '明细' },
];

const INLINE_SELECT_CLASS =
  'relative flex h-8 min-w-0 flex-1 items-center rounded-lg border border-slate-200 bg-white pl-2 pr-6 transition-colors hover:border-slate-300 focus-within:border-ink-700 focus-within:ring-2 focus-within:ring-ink-900/10';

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

  const scrollToSection = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const resetDisabled = activeCount === 0 && !rangeActive;

  const renderInlineSelect = (
    prefix: string,
    value: string,
    onChangeValue: (value: string) => void,
    allLabel: string,
    options: string[],
  ) => (
    <label className={INLINE_SELECT_CLASS}>
      <span className="shrink-0 whitespace-nowrap text-[10px] font-medium text-ink-500">
        {prefix}：
      </span>
      <select
        aria-label={prefix}
        value={value}
        onChange={(event) => onChangeValue(event.target.value)}
        className="h-full min-w-0 flex-1 cursor-pointer appearance-none truncate bg-transparent text-[11px] font-medium text-ink-900 outline-none"
      >
        <option value="all">{allLabel}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
      <ChevronDown
        size={12}
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-ink-400"
      />
    </label>
  );

  const activeChipNodes =
    activeEntries.length > 0 || rangeActive ? (
      <>
        {activeEntries.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => onChange({ [key]: 'all' } as Partial<FilterState>)}
            className="chip border-ink-900/10 bg-ink-900/[0.04] !py-0.5 text-[10px] text-ink-700 hover:border-coral-500/40 hover:bg-red-50 hover:text-coral-500"
          >
            {FILTER_LABELS[key]}：{String(filters[key])}
            <X size={10} />
          </button>
        ))}
        {rangeActive ? (
          <button
            type="button"
            onClick={() => onMonthRangeChange({ ...monthBounds })}
            className="chip border-ink-900/10 bg-ink-900/[0.04] !py-0.5 text-[10px] text-ink-700 hover:border-coral-500/40 hover:bg-red-50 hover:text-coral-500"
          >
            时间段：{monthRange.from} 至 {monthRange.to}
            <X size={10} />
          </button>
        ) : null}
      </>
    ) : null;

  return (
    <section className="panel p-4 lg:p-5">
      {/* ================= 桌面端：对齐紧凑 2 行筛选区 ================= */}
      <div className="hidden lg:block">
        {/* 第 1 行：核心度量分段切换 + 4 个内嵌前缀下拉框 + 命中数 / 重置 */}
        <div className="flex items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="text-[11px] font-medium text-ink-500">核心度量</span>
            <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              {METRIC_OPTIONS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onMetricChange(item.key)}
                  aria-pressed={metric === item.key}
                  className={`whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    metric === item.key
                      ? 'bg-white text-ink-900 shadow-sm'
                      : 'text-ink-500 hover:text-ink-700'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {renderInlineSelect(
              '平台',
              filters.platform,
              (value) => onChange({ platform: value as FilterState['platform'] }),
              '全部平台',
              platforms,
            )}
            {renderInlineSelect(
              '大区',
              filters.regionGroup,
              (value) => onChange({ regionGroup: value as FilterState['regionGroup'] }),
              '全部大区',
              [...REGION_GROUPS],
            )}
            {renderInlineSelect(
              '类型',
              filters.category,
              (value) => onChange({ category: value as FilterState['category'] }),
              '全部类型',
              categories,
            )}
            {renderInlineSelect(
              '状态',
              filters.status,
              (value) => onChange({ status: value as FilterState['status'] }),
              '全部状态',
              [...STATUSES],
            )}
          </div>

          <span className="shrink-0 whitespace-nowrap text-[11px] text-ink-500">
            命中 <b className="font-semibold text-ink-900">{matched}</b> / {total} 部
          </span>
          <button
            type="button"
            onClick={onReset}
            disabled={resetDisabled}
            className="btn h-8 shrink-0 px-2.5 py-1.5 text-[11px]"
          >
            <RotateCcw size={12} />
            重置
          </button>
        </div>

        {/* 第 2 行：时间段 + 预设 | 已激活 Chips + 区域快捷锚点 */}
        <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-dashed border-slate-200 pt-2.5">
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="shrink-0 text-[11px] font-medium text-ink-500">时间段</span>
            <label className="flex items-center gap-1 text-[11px] text-ink-500">
              <span className="sr-only">开始月份</span>
              <select
                className="field-sm !h-7 !w-auto py-0 pr-6 text-[11px]"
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
                className="field-sm !h-7 !w-auto py-0 pr-6 text-[11px]"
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
            <div className="ml-0.5 flex items-center gap-1">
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

          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1.5">
            {activeChipNodes}
            <nav
              aria-label="区域快捷锚点"
              className="flex shrink-0 items-center gap-0.5 rounded-full border border-slate-200 bg-slate-50 px-1 py-0.5"
            >
              {SECTION_ANCHORS.map((anchor) => (
                <button
                  key={anchor.id}
                  type="button"
                  onClick={() => scrollToSection(anchor.id)}
                  className="rounded-full px-1.5 py-0.5 text-[10px] font-medium text-ink-500 transition-colors hover:bg-white hover:text-ink-900"
                >
                  {anchor.label}
                </button>
              ))}
            </nav>
          </div>
        </div>
      </div>

      {/* ================= 手机端 / 平板端：保留原有折叠筛选 ================= */}
      <div className="lg:hidden">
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
        </div>

        <div className="mt-2 flex items-center gap-2">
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
            disabled={resetDisabled}
            className="btn shrink-0 px-2 py-1.5 text-xs"
          >
            <RotateCcw size={12} />
            重置
          </button>
        </div>

        <div
          id="filter-panel"
          className={`mt-2 grid grid-cols-2 gap-2 sm:gap-3 ${
            expanded ? 'grid' : 'hidden'
          }`}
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
            <span className="mb-1 block text-[11px] font-medium text-ink-500">制片大区</span>
            <select
              className={fieldClass}
              value={filters.regionGroup}
              onChange={(event) => onChange({ regionGroup: event.target.value as FilterState['regionGroup'] })}
            >
              <option value="all">全部制片大区</option>
              {REGION_GROUPS.map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-ink-500">类型</span>
            <select
              className={fieldClass}
              value={filters.category}
              onChange={(event) => onChange({ category: event.target.value as FilterState['category'] })}
            >
              <option value="all">全部类型</option>
              {categories.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-ink-500">上映状态</span>
            <select
              className={fieldClass}
              value={filters.status}
              onChange={(event) => onChange({ status: event.target.value as FilterState['status'] })}
            >
              <option value="all">全部状态</option>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div
          className={`mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-dashed border-slate-200 pt-3 ${
            expanded ? '' : 'hidden'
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

        {activeEntries.length > 0 || rangeActive ? (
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
      </div>
    </section>
  );
}

/** 由数据区间展开可选月份（升序）。 */
export default FilterBar;
