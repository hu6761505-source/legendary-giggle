import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  Clock3,
  MinusCircle,
  PlusCircle,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  DataSourceMode,
  FilterState,
  Novel,
  SnapshotDiff,
  SnapshotDiffItem,
} from '../../types/novel';
import type { ToastType } from '../common/Toast';
import { BookCover } from '../common/BookCover';
import { formatBeijingMinute, formatReading } from '../../utils/analytics';

type DiffTab = 'new' | 'surging' | 'dropped';

interface SnapshotDiffPanelProps {
  snapshot: SnapshotDiff | null;
  allNovels: Novel[];
  sourceMode: DataSourceMode;
  filters: FilterState;
  isMobile: boolean;
  onSelectNovel: (novel: Novel) => void;
  onToast: (type: ToastType, title: string, description?: string) => void;
}

const TABS: Array<{
  key: DiffTab;
  label: string;
  icon: typeof PlusCircle;
  accent: string;
}> = [
  { key: 'new', label: '新上榜', icon: PlusCircle, accent: 'text-emerald-600' },
  { key: 'surging', label: '热度飙升', icon: TrendingUp, accent: 'text-coral-500' },
  { key: 'dropped', label: '掉出榜单', icon: TrendingDown, accent: 'text-ink-500' },
];

const MOBILE_PREVIEW_COUNT = 5;
const DESKTOP_PREVIEW_COUNT = 8;

/** MM-DD HH:mm（北京时间） */
function minuteLabel(iso: string | null): string {
  return formatBeijingMinute(iso);
}

/** 同热度时按总榜名次升序、评分降序、书名升序，杜绝名次倒挂。 */
function compareDiffItems(
  a: SnapshotDiffItem,
  b: SnapshotDiffItem,
  novelMap: Map<string, Novel>,
): number {
  const heatOf = (item: SnapshotDiffItem): number =>
    item.changeType === 'dropped' ? item.previousReadingCount : item.currentReadingCount;
  const heatDelta = heatOf(b) - heatOf(a);
  if (heatDelta !== 0) return heatDelta;

  const rankOf = (item: SnapshotDiffItem): number =>
    (item.changeType === 'dropped' ? item.previousRank : item.currentRank) ?? Number.MAX_SAFE_INTEGER;
  const rankDelta = rankOf(a) - rankOf(b);
  if (rankDelta !== 0) return rankDelta;

  const ratingDelta = (novelMap.get(b.id)?.rating ?? 0) - (novelMap.get(a.id)?.rating ?? 0);
  if (ratingDelta !== 0) return ratingDelta;

  return a.title.localeCompare(b.title, 'zh-CN');
}

/** 分榜位次徽章：前三名分级配色，其余为克制的中性底色。 */
function rankBadgeClass(index: number): string {
  if (index === 1) return 'bg-red-500 text-white shadow-xs';
  if (index === 2) return 'bg-slate-900 text-white';
  if (index === 3) return 'bg-amber-600 text-white';
  return 'bg-slate-100 text-slate-600 border border-slate-200/80';
}

function RankDelta({ value }: { value: number }) {
  if (!value) return null;
  const up = value > 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
        up ? 'bg-red-50 text-coral-500' : 'bg-slate-100 text-ink-500'
      }`}
    >
      <Icon size={10} />
      {Math.abs(value)}名
    </span>
  );
}

function DiffRow({
  item,
  novel,
  position,
  onActivate,
}: {
  item: SnapshotDiffItem;
  novel: Novel | undefined;
  position: number;
  onActivate: (item: SnapshotDiffItem, novel: Novel | undefined) => void;
}) {
  const isDropped = item.changeType === 'dropped';
  const clickable = !isDropped && Boolean(novel);
  const totalRank = isDropped ? item.previousRank : item.currentRank;

  return (
    <li>
      <button
        type="button"
        onClick={() => onActivate(item, novel)}
        className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
          clickable ? 'hover:bg-slate-50' : isDropped ? 'hover:bg-slate-50/60' : 'cursor-default'
        }`}
      >
        <span
          className={`inline-flex h-7 min-w-[28px] shrink-0 items-center justify-center rounded-lg px-1.5 text-xs font-semibold tabular-nums ${rankBadgeClass(position)}`}
          title={`分榜第 ${position} 位${totalRank ? ` · 全库总榜第 ${totalRank} 名` : ''}`}
        >
          {position}
        </span>

        <BookCover
          src={item.coverUrl ?? novel?.coverUrl}
          title={item.title}
          platform={item.platform}
          size="xs"
        />

        <span className="min-w-0 flex-1">
          <span
            className={`block truncate text-[13px] font-medium ${
              isDropped ? 'text-ink-500' : 'text-ink-900'
            }`}
          >
            {item.title}
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-ink-500">
            {item.author} · {item.platform} · {item.category}
          </span>
        </span>

        <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          <span className="flex items-center gap-1">
            {item.changeType === 'new_entry' ? (
              <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-600">
                新上榜
              </span>
            ) : item.changeType === 'surging' ? (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-coral-500">
                <ArrowUpRight size={10} />+{item.deltaPercent.toFixed(1)}%
              </span>
            ) : (
              <span className="text-[10px] font-medium text-coral-500">已掉榜</span>
            )}
            {item.changeType === 'surging' ? <RankDelta value={item.rankDelta} /> : null}
          </span>
          <span className="text-[10px] tabular-nums text-ink-500">
            {isDropped
              ? `上期 ${formatReading(item.previousReadingCount)} 在读`
              : `${formatReading(item.currentReadingCount)} 在读 · +${formatReading(
                  item.deltaReadingCount,
                )}`}
          </span>
          {totalRank ? (
            <span className="rounded-full bg-slate-50 px-1.5 py-0.5 text-[10px] tabular-nums text-ink-400">
              总榜 #{totalRank.toLocaleString('zh-CN')}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

export function SnapshotDiffPanel({
  snapshot,
  allNovels,
  sourceMode,
  filters,
  isMobile,
  onSelectNovel,
  onToast,
}: SnapshotDiffPanelProps) {
  const [tab, setTab] = useState<DiffTab>('surging');
  const [open, setOpen] = useState(true);
  const [expanded, setExpanded] = useState(false);

  const novelMap = useMemo(() => new Map(allNovels.map((novel) => [novel.id, novel])), [allNovels]);

  /** 严格联动 FilterBar：平台 / 频道 / 题材直接匹配；状态需回查本期在榜作品。 */
  const lists = useMemo(() => {
    const match = (item: SnapshotDiffItem): boolean => {
      if (filters.platform !== 'all' && item.platform !== filters.platform) return false;
      if (filters.channel !== 'all' && item.channel !== filters.channel) return false;
      if (filters.category !== 'all' && item.category !== filters.category) return false;
      if (filters.status !== 'all') {
        const novel = novelMap.get(item.id);
        if (!novel || novel.status !== filters.status) return false;
      }
      return true;
    };

    return {
      new: [...(snapshot?.newEntries.filter(match) ?? [])].sort((a, b) =>
        compareDiffItems(a, b, novelMap),
      ),
      surging: [...(snapshot?.surging.filter(match) ?? [])].sort((a, b) =>
        compareDiffItems(a, b, novelMap),
      ),
      dropped: [...(snapshot?.dropped.filter(match) ?? [])].sort((a, b) =>
        compareDiffItems(a, b, novelMap),
      ),
    };
  }, [snapshot, filters, novelMap]);

  const counts: Record<DiffTab, number> = {
    new: lists.new.length,
    surging: lists.surging.length,
    dropped: lists.dropped.length,
  };

  const unavailable = !snapshot || !snapshot.hasBaseline || sourceMode === 'custom-file';
  const items = tab === 'new' ? lists.new : tab === 'surging' ? lists.surging : lists.dropped;
  const previewCount = isMobile ? MOBILE_PREVIEW_COUNT : DESKTOP_PREVIEW_COUNT;
  const visibleItems = expanded ? items : items.slice(0, previewCount);

  const activate = (item: SnapshotDiffItem, novel: Novel | undefined) => {
    if (item.changeType === 'dropped') {
      onToast(
        'info',
        `《${item.title}》已掉出当前榜单`,
        '该书不在本期在榜明细中，无法展开五维深度分析。',
      );
      return;
    }
    if (novel) {
      onSelectNovel(novel);
      return;
    }
    onToast('warning', `《${item.title}》不在当前数据集`, '可能已被最新快照替换，可刷新后重试。');
  };

  return (
    <section className="panel p-4 sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="flex min-w-0 items-start gap-1.5 text-left"
        >
          <RefreshCw size={14} className="mt-0.5 shrink-0 text-coral-500" />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-ink-900 sm:text-[15px]">
              榜单异动追踪
              <ChevronDown
                size={14}
                className={`text-ink-300 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
              />
            </span>
            <span className="mt-0.5 block text-[11px] text-ink-500 sm:text-xs">
              {unavailable
                ? '暂无历史对比基线'
                : `对比基线：${minuteLabel(snapshot.baselineAt)} 至 ${minuteLabel(snapshot.currentAt)}`}
            </span>
          </span>
        </button>

        {!unavailable ? (
          <div className="hidden flex-wrap items-center gap-1.5 text-[11px] sm:flex">
            <span className="rounded-full bg-emerald-50 px-2 py-1 font-medium text-emerald-700">
              新上榜 {snapshot.summary.newCount}
            </span>
            <span className="rounded-full bg-red-50 px-2 py-1 font-medium text-coral-500">
              飙升 {snapshot.summary.surgingCount}
            </span>
            <span className="rounded-full bg-slate-100 px-2 py-1 font-medium text-ink-700">
              掉榜 {snapshot.summary.droppedCount}
            </span>
          </div>
        ) : null}
      </header>

      {!open ? null : unavailable ? (
        <div className="mt-3 flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-200 py-8 text-center">
          <Clock3 size={18} className="text-ink-300" />
          <p className="text-sm font-medium text-ink-700">暂无历史对比基线</p>
          <p className="max-w-md text-xs leading-5 text-ink-500">
            {sourceMode === 'custom-file'
              ? '当前为自定义文件导入模式，历史快照无法与导入数据对齐。'
              : '数据管道首次运行尚未生成上期快照，下次同步后即可看到新上榜、热度飙升与掉榜作品。'}
          </p>
        </div>
      ) : (
        <>
          <div className="mt-3 flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            {TABS.map((entry) => {
              const Icon = entry.icon;
              const active = tab === entry.key;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => {
                    setTab(entry.key);
                    setExpanded(false);
                  }}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors sm:text-xs ${
                    active ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
                  }`}
                >
                  <Icon size={13} className={active ? entry.accent : ''} />
                  {entry.label} ({counts[entry.key]})
                </button>
              );
            })}
          </div>

          {visibleItems.length === 0 ? (
            <div className="mt-3 flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-slate-200 py-8 text-center">
              <MinusCircle size={18} className="text-ink-300" />
              <p className="text-sm text-ink-500">当前筛选下暂无该类型异动</p>
            </div>
          ) : (
            <ul
              className={`scroll-thin mt-2 divide-y divide-slate-50 ${
                expanded ? 'max-h-[520px] overflow-y-auto pr-1' : ''
              }`}
            >
              {visibleItems.map((item, index) => (
                <DiffRow
                  key={`${item.changeType}-${item.id}`}
                  item={item}
                  novel={novelMap.get(item.id)}
                  position={index + 1}
                  onActivate={activate}
                />
              ))}
            </ul>
          )}

          {items.length > previewCount ? (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="mt-2 w-full rounded-lg border border-slate-200 bg-white py-1.5 text-[11px] font-medium text-ink-700 hover:bg-slate-50"
            >
              {expanded ? `收起（仅显示前 ${previewCount} 条）` : `展开全部 ${items.length} 条`}
            </button>
          ) : null}

          <p className="mt-2 border-t border-dashed border-slate-100 pt-2 text-[10px] leading-4 text-ink-300">
            位次为当前分榜连续序号；在读相同按全库总榜名次、评分与书名二级排序；列表严格联动上方筛选条件。
          </p>
        </>
      )}
    </section>
  );
}

export default SnapshotDiffPanel;
