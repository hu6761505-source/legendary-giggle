import type { FilterState, MetricKey, MonthRange, Novel, NovelStatus, Platform } from '../types/novel';
import { normalizeProvince } from './derive';

/* ------------------------------------------------------------------ */
/* 通用聚合工具                                                        */
/* ------------------------------------------------------------------ */

export const CATEGORY_COLORS = [
  '#0f172a',
  '#334155',
  '#64748b',
  '#94a3b8',
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#0e7490',
  '#7c3aed',
];

const mean = (values: number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;

const round1 = (value: number): number => Math.round(value * 10) / 10;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const INVALID_TAG_PATTERN = /缺少|未知|暂无|热门|推荐|精品|爽文|完本|连载/;
const INVALID_TAG_VALUES = new Set(['网文', '其他', '小说']);

export const BEIJING_TIME_ZONE = 'Asia/Shanghai';

function beijingParts(iso: string): Record<string, string> | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: BEIJING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return parts;
}

/** 北京时间 MM/DD HH:mm，用于顶栏数据时间展示。 */
export function formatBeijingShort(iso?: string | null): string {
  if (!iso) return '—';
  const parts = beijingParts(iso);
  if (!parts) return iso;
  return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

/** 北京时间 MM-DD HH:mm，用于异动基线与拉取时间的紧凑描述。 */
export function formatBeijingMinute(iso?: string | null): string {
  if (!iso) return '—';
  const parts = beijingParts(iso);
  if (!parts) return iso;
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** 北京时间 YYYY-MM-DD HH:mm:ss，用于 Tooltip 精确说明。 */
export function formatBeijingFull(iso?: string | null): string {
  if (!iso) return '—';
  const parts = beijingParts(iso);
  if (!parts) return iso;
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 毫秒时间戳 → 北京时间 YYYY-MM-DD HH:mm:ss。 */
export function formatBeijingFromMs(ms: number): string {
  return formatBeijingFull(new Date(ms).toISOString());
}

/** 清除采集告警与营销占位词，并对单书标签稳定去重。 */
export function sanitizeNovelTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const rawTag of tags) {
    const tag = rawTag.trim();
    if (!tag || INVALID_TAG_VALUES.has(tag) || INVALID_TAG_PATTERN.test(tag) || seen.has(tag)) continue;
    seen.add(tag);
    cleaned.push(tag);
  }
  return cleaned;
}

export function formatReading(value: number): string {
  if (value >= 10000) return `${round1(value / 10000)}万`;
  return String(Math.round(value));
}

/** 核心度量取数（热度 / 订阅人数 / 月票数）。 */
export function metricOf(novel: Novel, metric: MetricKey): number {
  return novel[metric];
}

/** 度量数值展示：统一使用「万」缩写，与表格 / Tooltip 口径一致。 */
export function formatMetric(value: number, _metric: MetricKey = 'readingCount'): string {
  return formatReading(value);
}

export function metricUnit(metric: MetricKey): string {
  return metric === 'monthlyTickets' ? '票' : '人';
}

export function formatPercent(value: number, digits = 1): string {
  return `${value.toFixed(digits)}%`;
}

export function formatMonthLabel(month: string): string {
  const parts = month.split('-');
  if (parts.length !== 2) return month;
  return `${parts[0].slice(2)}-${parts[1]}`;
}

export function monthLabelCN(month: string): string {
  const parts = month.split('-');
  if (parts.length !== 2) return month;
  return `${Number(parts[1])}月`;
}

/* ------------------------------------------------------------------ */
/* 筛选                                                                */
/* ------------------------------------------------------------------ */

export const ALL_FILTERS: FilterState = {
  platform: 'all',
  channel: 'all',
  category: 'all',
  status: 'all',
  region: 'all',
};

export function countActiveFilters(filters: FilterState): number {
  return (Object.keys(filters) as Array<keyof FilterState>).filter((key) => filters[key] !== 'all')
    .length;
}

export function filterNovels(novels: Novel[], filters: FilterState): Novel[] {
  return novels.filter((novel) => {
    if (filters.platform !== 'all' && novel.platform !== filters.platform) return false;
    if (filters.channel !== 'all' && novel.channel !== filters.channel) return false;
    if (filters.category !== 'all' && novel.category !== filters.category) return false;
    if (filters.status !== 'all' && novel.status !== filters.status) return false;
    if (filters.region !== 'all' && normalizeProvince(novel.region) !== filters.region) return false;
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* KPI                                                                 */
/* ------------------------------------------------------------------ */

export interface TopCategoryInfo {
  name: string;
  count: number;
  avgReading: number;
  avgSubscriptions: number;
  avgMonthlyTickets: number;
  share: number;
}

export interface KpiSummary {
  total: number;
  totalAll: number;
  share: number;
  avgRating: number;
  avgWordCount: number;
  totalReading: number;
  totalSubscriptions: number;
  totalMonthlyTickets: number;
  finishRate: number;
  topCategory: TopCategoryInfo | null;
}

export function computeKpis(filtered: Novel[], all: Novel[]): KpiSummary {
  const stats = computeCategoryStats(filtered);
  const top = [...stats].sort((a, b) => b.count - a.count)[0];
  const sum = (key: MetricKey) => filtered.reduce((total, novel) => total + novel[key], 0);

  return {
    total: filtered.length,
    totalAll: all.length,
    share: all.length === 0 ? 0 : round1((filtered.length / all.length) * 100),
    avgRating: round1(mean(filtered.map((n) => n.rating))),
    avgWordCount: round1(mean(filtered.map((n) => n.wordCount))),
    totalReading: sum('readingCount'),
    totalSubscriptions: sum('subscriptions'),
    totalMonthlyTickets: sum('monthlyTickets'),
    finishRate:
      filtered.length === 0
        ? 0
        : round1((filtered.filter((n) => n.status === '已完结').length / filtered.length) * 100),
    topCategory: top
      ? {
          name: top.category,
          count: top.count,
          avgReading: top.avgReading,
          avgSubscriptions: top.avgSubscriptions,
          avgMonthlyTickets: top.avgMonthlyTickets,
          share: top.share,
        }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/* 图表 1：题材热度排行                                                */
/* ------------------------------------------------------------------ */

export interface CategoryStat {
  category: string;
  count: number;
  avgReading: number;
  avgSubscriptions: number;
  avgMonthlyTickets: number;
  totalReading: number;
  totalSubscriptions: number;
  totalMonthlyTickets: number;
  avgRating: number;
  finishedRate: number;
  share: number;
}

export function computeCategoryStats(novels: Novel[]): CategoryStat[] {
  const buckets = new Map<string, Novel[]>();
  for (const novel of novels) {
    const list = buckets.get(novel.category);
    if (list) list.push(novel);
    else buckets.set(novel.category, [novel]);
  }

  const total = novels.length || 1;

  return Array.from(buckets.entries())
    .map(([category, list]) => ({
      category,
      count: list.length,
      avgReading: Math.round(mean(list.map((n) => n.readingCount))),
      avgSubscriptions: Math.round(mean(list.map((n) => n.subscriptions))),
      avgMonthlyTickets: Math.round(mean(list.map((n) => n.monthlyTickets))),
      totalReading: list.reduce((sum, n) => sum + n.readingCount, 0),
      totalSubscriptions: list.reduce((sum, n) => sum + n.subscriptions, 0),
      totalMonthlyTickets: list.reduce((sum, n) => sum + n.monthlyTickets, 0),
      avgRating: round1(mean(list.map((n) => n.rating))),
      finishedRate: round1((list.filter((n) => n.status === '已完结').length / list.length) * 100),
      share: round1((list.length / total) * 100),
    }))
    .sort((a, b) => b.count - a.count);
}

/** 题材维度按当前度量聚合（柱状图使用）。 */
export function categoryMetricValue(stat: CategoryStat, metric: MetricKey): number {
  if (metric === 'subscriptions') return stat.totalSubscriptions;
  if (metric === 'monthlyTickets') return stat.totalMonthlyTickets;
  return stat.totalReading;
}

/* ------------------------------------------------------------------ */
/* 图表 2：字数 × 评分气泡散点                                          */
/* ------------------------------------------------------------------ */

export interface ScatterPoint {
  id: string;
  title: string;
  author: string;
  category: string;
  platform: string;
  status: NovelStatus;
  tags: string[];
  wordCount: number;
  rating: number;
  readingCount: number;
}

export interface ScatterSeries {
  ongoing: ScatterPoint[];
  finished: ScatterPoint[];
}

export function computeScatterData(novels: Novel[]): ScatterSeries {
  const toPoint = (novel: Novel): ScatterPoint => ({
    id: novel.id,
    title: novel.title,
    author: novel.author,
    category: novel.category,
    platform: novel.platform,
    status: novel.status,
    tags: sanitizeNovelTags(novel.tags),
    wordCount: novel.wordCount,
    rating: novel.rating,
    readingCount: novel.readingCount,
  });

  return {
    ongoing: novels.filter((n) => n.status === '连载中').map(toPoint),
    finished: novels.filter((n) => n.status === '已完结').map(toPoint),
  };
}

/* ------------------------------------------------------------------ */
/* 图表 2b：字数 × 评分相关性统计（皮尔逊 r / 回归线 / 自适应坐标轴）    */
/* ------------------------------------------------------------------ */

/** 字数分段（单位：万字），null 表示无上界。 */
const WORD_BUCKETS: Array<{ label: string; min: number; max: number | null }> = [
  { label: '<50万', min: 0, max: 50 },
  { label: '50-100万', min: 50, max: 100 },
  { label: '100-150万', min: 100, max: 150 },
  { label: '150-200万', min: 150, max: 200 },
  { label: '200-250万', min: 200, max: 250 },
  { label: '250万+', min: 250, max: null },
];

export interface WordRatingBucket {
  label: string;
  min: number;
  max: number | null;
  /** 该字数段作品数 */
  count: number;
  /** 该字数段平均评分 */
  avgRating: number;
  /** 该字数段平均热度 */
  avgReading: number;
}

export interface WordRatingCorrelation {
  /** 参与统计的样本数 */
  sampleSize: number;
  /** 皮尔逊相关系数，保留 2 位；样本不足或方差为 0 时为 null */
  pearson: number | null;
  /** 中文强弱结论 */
  strength: string;
  /** 最小二乘回归线端点（已按 Y 轴范围裁剪） */
  trend: { from: [number, number]; to: [number, number] } | null;
  avgWordCount: number;
  avgRating: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  /** 字数分段均值，仅保留有样本的档位 */
  buckets: WordRatingBucket[];
}

/** 根据相关系数给出中文强弱结论。 */
export function describeCorrelation(r: number): string {
  const abs = Math.abs(r);
  const positive = r >= 0;
  if (abs < 0.15) return '无明显线性相关';
  if (abs < 0.35) return positive ? '弱正相关' : '弱负相关';
  if (abs < 0.6) return positive ? '中等正相关' : '中等负相关';
  return positive ? '强正相关' : '强负相关';
}

export function computeWordRatingCorrelation(novels: Novel[]): WordRatingCorrelation {
  const points: Array<{ x: number; y: number; reading: number }> = [];
  for (const novel of novels) {
    if (!Number.isFinite(novel.wordCount) || !Number.isFinite(novel.rating)) continue;
    points.push({ x: novel.wordCount, y: novel.rating, reading: novel.readingCount });
  }

  const sampleSize = points.length;

  let rawXMin = 0;
  let rawXMax = 0;
  let rawYMin = 0;
  let rawYMax = 0;
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    if (i === 0) {
      rawXMin = rawXMax = point.x;
      rawYMin = rawYMax = point.y;
      continue;
    }
    if (point.x < rawXMin) rawXMin = point.x;
    if (point.x > rawXMax) rawXMax = point.x;
    if (point.y < rawYMin) rawYMin = point.y;
    if (point.y > rawYMax) rawYMax = point.y;
  }

  // 兜底范围（无数据时），有数据时按实际最值 + 呼吸边距自适应收紧
  let xMin = 0;
  let xMax = 300;
  let yMin = 6;
  let yMax = 10;

  if (sampleSize > 0) {
    const xPad = Math.max((rawXMax - rawXMin) * 0.09, 8);
    xMin = Math.max(0, Math.floor((rawXMin - xPad) * 10) / 10);
    xMax = Math.ceil((rawXMax + xPad) * 10) / 10;
    if (xMax - xMin < 10) xMax = xMin + 10;

    yMin = Math.max(0, Math.floor((rawYMin - 0.15) * 2) / 2);
    yMax = Math.min(10, Math.ceil((rawYMax + 0.15) * 2) / 2);
    if (yMax - yMin < 0.5) yMax = Math.min(10, yMin + 0.5);
  }

  const avgWordCount = mean(points.map((p) => p.x));
  const avgRating = mean(points.map((p) => p.y));

  let pearson: number | null = null;
  let trend: WordRatingCorrelation['trend'] = null;

  if (sampleSize >= 2) {
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (const point of points) {
      const dx = point.x - avgWordCount;
      const dy = point.y - avgRating;
      sxy += dx * dy;
      sxx += dx * dx;
      syy += dy * dy;
    }
    const denom = Math.sqrt(sxx * syy);
    if (sxx > 0 && syy > 0 && denom > 0) {
      const raw = clamp(sxy / denom, -1, 1);
      pearson = Math.round(raw * 100) / 100;
      if (Object.is(pearson, -0)) pearson = 0;

      const slope = sxy / sxx;
      const intercept = avgRating - slope * avgWordCount;
      trend = {
        from: [xMin, clamp(slope * xMin + intercept, yMin, yMax)] as [number, number],
        to: [xMax, clamp(slope * xMax + intercept, yMin, yMax)] as [number, number],
      };
    }
  }

  const buckets = WORD_BUCKETS.map((bucket) => {
    const inBucket = points.filter(
      (point) => point.x >= bucket.min && (bucket.max === null || point.x < bucket.max),
    );
    return {
      label: bucket.label,
      min: bucket.min,
      max: bucket.max,
      count: inBucket.length,
      avgRating: round1(mean(inBucket.map((point) => point.y))),
      avgReading: Math.round(mean(inBucket.map((point) => point.reading))),
    };
  }).filter((bucket) => bucket.count > 0);

  return {
    sampleSize,
    pearson,
    strength: pearson === null ? '样本不足，无法判断' : describeCorrelation(pearson),
    trend,
    avgWordCount: round1(avgWordCount),
    avgRating: round1(avgRating),
    xMin,
    xMax,
    yMin,
    yMax,
    buckets,
  };
}

/* ------------------------------------------------------------------ */
/* 图表 3：近 12 个月上架与热度趋势                                     */
/* ------------------------------------------------------------------ */

export interface MonthlyPoint {
  month: string;
  label: string;
  newCount: number;
  avgReading: number;
  avgSubscriptions: number;
  avgMonthlyTickets: number;
  totalSubscriptions: number;
  totalMonthlyTickets: number;
  avgRating: number;
}

/**
 * 月度趋势：
 * - 传入 `range` 时严格按用户选择的时间段（含端点）逐月展开，空月份补 0；
 * - 未传时以数据中的最新月份为终点，向前回溯 12 个月。
 */
export function computeMonthlyTrend(novels: Novel[], range?: MonthRange | null): MonthlyPoint[] {
  if (range && range.from && range.to) {
    if (novels.length === 0 && monthsBetween(range.from, range.to) <= 0) return [];
    return buildMonthlySeries(novels, listMonths(range.from, range.to));
  }

  if (novels.length === 0) return [];

  const months = novels
    .map((n) => n.publishMonth)
    .filter((m) => /^\d{4}-\d{2}$/.test(m))
    .sort();

  const anchor = months.length > 0 ? months[months.length - 1] : currentMonth();
  return buildMonthlySeries(novels, trailingMonths(anchor, 12));
}

function buildMonthlySeries(novels: Novel[], keys: string[]): MonthlyPoint[] {
  const buckets = new Map<string, Novel[]>();
  for (const novel of novels) {
    const list = buckets.get(novel.publishMonth);
    if (list) list.push(novel);
    else buckets.set(novel.publishMonth, [novel]);
  }

  return keys.map((month) => {
    const list = buckets.get(month) ?? [];
    return {
      month,
      label: formatMonthLabel(month),
      newCount: list.length,
      avgReading: Math.round(mean(list.map((n) => n.readingCount))),
      avgSubscriptions: Math.round(mean(list.map((n) => n.subscriptions))),
      avgMonthlyTickets: Math.round(mean(list.map((n) => n.monthlyTickets))),
      totalSubscriptions: list.reduce((sum, n) => sum + n.subscriptions, 0),
      totalMonthlyTickets: list.reduce((sum, n) => sum + n.monthlyTickets, 0),
      avgRating: round1(mean(list.map((n) => n.rating))),
    };
  });
}

/* ------------------------------------------------------------------ */
/* 时间段工具                                                          */
/* ------------------------------------------------------------------ */

export function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** 数据集上架月份区间（用于生成时间段选择器选项）。 */
export function datasetMonthBounds(novels: Novel[]): MonthRange {
  const months = novels
    .map((n) => n.publishMonth)
    .filter((m) => /^\d{4}-\d{2}$/.test(m))
    .sort();
  if (months.length === 0) {
    const now = currentMonth();
    return { from: now, to: now };
  }
  return { from: months[0], to: months[months.length - 1] };
}

/** 计算两个月份之间的月数差（to - from，可为负）。 */
export function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split('-').map(Number);
  const [toYear, toMonth] = to.split('-').map(Number);
  if ([fromYear, fromMonth, toYear, toMonth].some((value) => !Number.isFinite(value))) return 0;
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}

/** 月份偏移，offset 可为负。 */
export function shiftMonth(month: string, offset: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const date = new Date(year, monthNumber - 1 + offset, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** 展开 [from, to] 之间的全部月份（含端点）。 */
export function listMonths(from: string, to: string): string[] {
  const span = monthsBetween(from, to);
  if (span < 0) return [from];
  return Array.from({ length: span + 1 }, (_, index) => shiftMonth(from, index));
}

/**
 * 时间段预设：全部 / 近 3 / 6 / 12 个月。
 * 锚点取数据集最新上架月份，保证演示时始终有数据。
 */
export type MonthPresetKey = 'all' | '3m' | '6m' | '12m';

export const MONTH_PRESETS: Array<{ key: MonthPresetKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: '3m', label: '近 3 个月' },
  { key: '6m', label: '近 6 个月' },
  { key: '12m', label: '近 12 个月' },
];

export function presetMonthRange(preset: MonthPresetKey, bounds: MonthRange): MonthRange {
  if (preset === 'all') return { ...bounds };
  const span = preset === '3m' ? 3 : preset === '6m' ? 6 : 12;
  const from = shiftMonth(bounds.to, -(span - 1));
  return { from: from < bounds.from ? bounds.from : from, to: bounds.to };
}

function trailingMonths(anchor: string, count: number): string[] {
  const [year, month] = anchor.split('-').map(Number);
  const keys: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const date = new Date(year, month - 1 - offset, 1);
    keys.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

/* ------------------------------------------------------------------ */
/* 中国地图：省级行政区聚合                                            */
/* ------------------------------------------------------------------ */

export interface RegionStat {
  /** 省级行政区规范全称 */
  name: string;
  count: number;
  totalReading: number;
  totalSubscriptions: number;
  totalMonthlyTickets: number;
  /** 当前度量下的代表作品 */
  topNovel: { title: string; author: string; value: number } | null;
}

export function computeRegionStats(novels: Novel[], metric: MetricKey): RegionStat[] {
  const buckets = new Map<string, Novel[]>();
  for (const novel of novels) {
    const name = normalizeProvince(novel.region);
    if (!name) continue;
    const list = buckets.get(name);
    if (list) list.push(novel);
    else buckets.set(name, [novel]);
  }

  return Array.from(buckets.entries()).map(([name, list]) => {
    const top = [...list].sort((a, b) => b[metric] - a[metric])[0];
    return {
      name,
      count: list.length,
      totalReading: list.reduce((sum, n) => sum + n.readingCount, 0),
      totalSubscriptions: list.reduce((sum, n) => sum + n.subscriptions, 0),
      totalMonthlyTickets: list.reduce((sum, n) => sum + n.monthlyTickets, 0),
      topNovel: top ? { title: top.title, author: top.author, value: top[metric] } : null,
    };
  });
}

export function regionMetricValue(stat: RegionStat, metric: MetricKey): number {
  if (metric === 'subscriptions') return stat.totalSubscriptions;
  if (metric === 'monthlyTickets') return stat.totalMonthlyTickets;
  return stat.totalReading;
}

/* ------------------------------------------------------------------ */
/* 环形饼图：题材 / 频道 / 连载状态占比                                  */
/* ------------------------------------------------------------------ */

export type ShareDimension = 'category' | 'channel' | 'status';

export const SHARE_DIMENSIONS: Array<{ key: ShareDimension; label: string }> = [
  { key: 'category', label: '题材占比' },
  { key: 'channel', label: '频道占比' },
  { key: 'status', label: '连载状态占比' },
];

export interface ShareSlice {
  name: string;
  count: number;
  share: number;
  totalReading: number;
  totalSubscriptions: number;
  totalMonthlyTickets: number;
}

export function computeShareStats(novels: Novel[], dimension: ShareDimension): ShareSlice[] {
  const buckets = new Map<string, Novel[]>();
  for (const novel of novels) {
    const key =
      dimension === 'category' ? novel.category : dimension === 'channel' ? novel.channel : novel.status;
    const list = buckets.get(key);
    if (list) list.push(novel);
    else buckets.set(key, [novel]);
  }

  const total = novels.length || 1;

  return Array.from(buckets.entries())
    .map(([name, list]) => ({
      name,
      count: list.length,
      share: round1((list.length / total) * 100),
      totalReading: list.reduce((sum, n) => sum + n.readingCount, 0),
      totalSubscriptions: list.reduce((sum, n) => sum + n.subscriptions, 0),
      totalMonthlyTickets: list.reduce((sum, n) => sum + n.monthlyTickets, 0),
    }))
    .sort((a, b) => b.count - a.count);
}

/* ------------------------------------------------------------------ */
/* 图表 4：高频标签 TOP N                                              */
/* ------------------------------------------------------------------ */

export interface TagStat {
  name: string;
  value: number;
  share: number;
  avgRating: number;
  avgReading: number;
}

export function computeTagFrequency(novels: Novel[], limit = 15): TagStat[] {
  const buckets = new Map<string, Novel[]>();
  for (const novel of novels) {
    for (const tag of sanitizeNovelTags(novel.tags)) {
      const list = buckets.get(tag);
      if (list) list.push(novel);
      else buckets.set(tag, [novel]);
    }
  }

  const total = novels.length || 1;

  return Array.from(buckets.entries())
    .map(([name, list]) => ({
      name,
      value: list.length,
      share: round1((list.length / total) * 100),
      avgRating: round1(mean(list.map((n) => n.rating))),
      avgReading: Math.round(mean(list.map((n) => n.readingCount))),
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    .slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 图表 5：平台连载 / 完结结构                                          */
/* ------------------------------------------------------------------ */

export interface PlatformStat {
  platform: Platform;
  total: number;
  ongoing: number;
  finished: number;
  finishedRate: number;
  share: number;
  avgRating: number;
}

export function computePlatformStructure(novels: Novel[]): PlatformStat[] {
  const buckets = new Map<string, Novel[]>();
  for (const novel of novels) {
    const list = buckets.get(novel.platform);
    if (list) list.push(novel);
    else buckets.set(novel.platform, [novel]);
  }

  const total = novels.length || 1;

  return Array.from(buckets.entries())
    .map(([platform, list]) => {
      const finished = list.filter((n) => n.status === '已完结').length;
      return {
        platform,
        total: list.length,
        ongoing: list.length - finished,
        finished,
        finishedRate: round1((finished / list.length) * 100),
        share: round1((list.length / total) * 100),
        avgRating: round1(mean(list.map((n) => n.rating))),
      };
    })
    .sort((a, b) => b.total - a.total);
}

/* ------------------------------------------------------------------ */
/* 单本五维雷达图                                                      */
/* ------------------------------------------------------------------ */

export const RADAR_DIMENSIONS = ['口碑评分', '读者热度', '字数体量', '标签热门度', '同类排名'];

export interface RadarMetrics {
  dimensions: string[];
  self: number[];
  peer: number[];
  peerLabel: string;
  /** 原始指标，供弹窗展示 */
  raw: {
    rating: number;
    readingCount: number;
    wordCount: number;
    tagScore: number;
    categoryRank: number;
    categorySize: number;
  };
}

interface RadarContext {
  ratingMin: number;
  ratingMax: number;
  wordMin: number;
  wordMax: number;
  heatMin: number;
  heatMax: number;
  tagMin: number;
  tagMax: number;
  tagCounts: Map<string, number>;
  byCategory: Map<string, Novel[]>;
}

const HEAT = (value: number): number => Math.log10(Math.max(1, value));

function normalize(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  if (max - min < 1e-9) return 60;
  return clamp(Math.round(((value - min) / (max - min)) * 100), 2, 100);
}

function tagScoreOf(novel: Novel, tagCounts: Map<string, number>): number {
  if (novel.tags.length === 0) return 0;
  return mean(novel.tags.map((tag) => tagCounts.get(tag) ?? 0));
}

function buildRadarContext(all: Novel[]): RadarContext {
  const ratings = all.map((n) => n.rating);
  const words = all.map((n) => n.wordCount);
  const heats = all.map((n) => HEAT(n.readingCount));
  const tagCounts = new Map<string, number>();
  for (const novel of all) {
    for (const tag of novel.tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  const tagScores = all.map((n) => tagScoreOf(n, tagCounts));
  const byCategory = new Map<string, Novel[]>();
  for (const novel of all) {
    const list = byCategory.get(novel.category);
    if (list) list.push(novel);
    else byCategory.set(novel.category, [novel]);
  }

  return {
    ratingMin: Math.min(...ratings),
    ratingMax: Math.max(...ratings),
    wordMin: Math.min(...words),
    wordMax: Math.max(...words),
    heatMin: Math.min(...heats),
    heatMax: Math.max(...heats),
    tagMin: Math.min(...tagScores),
    tagMax: Math.max(...tagScores),
    tagCounts,
    byCategory,
  };
}

function categoryRank(novel: Novel, peers: Novel[]): { percentile: number; size: number } {
  const score = (n: Novel) => n.rating * HEAT(n.readingCount);
  const selfScore = score(novel);
  if (peers.length <= 1) return { percentile: 60, size: peers.length };
  const lower = peers.filter((n) => score(n) < selfScore).length;
  return { percentile: clamp(Math.round((lower / (peers.length - 1)) * 100), 2, 100), size: peers.length };
}

function metricsOf(novel: Novel, ctx: RadarContext): number[] {
  const peers = ctx.byCategory.get(novel.category) ?? [novel];
  return [
    normalize(novel.rating, ctx.ratingMin, ctx.ratingMax),
    normalize(HEAT(novel.readingCount), ctx.heatMin, ctx.heatMax),
    normalize(novel.wordCount, ctx.wordMin, ctx.wordMax),
    normalize(tagScoreOf(novel, ctx.tagCounts), ctx.tagMin, ctx.tagMax),
    categoryRank(novel, peers).percentile,
  ];
}

/**
 * 五维标准化（0-100）：
 * 1) 口碑评分：全量相对位置；2) 读者热度：log10 后归一化，避免头部爆款压扁腰部；
 * 3) 字数体量：全量区间；4) 标签热门度：本书标签平均出现频次归一化；
 * 5) 同类排名：同题材内按 评分 × log10(热度) 的百分位。
 */
export function computeNovelRadarMetrics(novel: Novel, allNovels: Novel[]): RadarMetrics {
  const dataset = allNovels.length > 0 ? allNovels : [novel];
  const ctx = buildRadarContext(dataset);
  const peers = (ctx.byCategory.get(novel.category) ?? [novel]).filter((n) => n.id !== novel.id);
  const peerPool = peers.length > 0 ? peers : [novel];

  const self = metricsOf(novel, ctx);
  const peerMatrix = peerPool.map((peer) => metricsOf(peer, ctx));
  const peer = [0, 1, 2, 3, 4].map((index) =>
    Math.round(mean(peerMatrix.map((row) => row[index]))),
  );
  const rankInfo = categoryRank(novel, ctx.byCategory.get(novel.category) ?? [novel]);

  return {
    dimensions: RADAR_DIMENSIONS,
    self,
    peer,
    peerLabel: peers.length > 0 ? `${novel.category}均值` : '全量基准',
    raw: {
      rating: novel.rating,
      readingCount: novel.readingCount,
      wordCount: novel.wordCount,
      tagScore: round1(tagScoreOf(novel, ctx.tagCounts)),
      categoryRank: rankInfo.percentile,
      categorySize: rankInfo.size,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 吸量效率指数与黑马识别                                              */
/* ------------------------------------------------------------------ */

/**
 * 单本吸量效率指数（Efficiency Index）：
 * 每万字在读人数（人/万字）= 在读人数 ÷ 字数（万字），四舍五入取整。
 */
export function computeEfficiencyIndex(novel: Novel): number {
  return Math.round(novel.readingCount / Math.max(novel.wordCount, 1));
}

export interface EfficiencyMetric {
  novel: Novel;
  /** 每万字在读人数（人/万字） */
  efficiency: number;
  /** 同题材平均效率 */
  categoryAvgEfficiency: number;
  /** 相对同题材均值的增幅百分比，正数表示高于均值 */
  relativeDelta: number;
  /** 字数 ≤ 60 万字且效率位于同题材前 20% 的「新书黑马」 */
  isBreakoutHit: boolean;
  /** 同题材内效率排名（1 = 最高） */
  categoryRank: number;
  categorySize: number;
}

/**
 * 批量计算效率指标：
 * - 同题材平均效率作为对照基准；
 * - 「新书黑马」= 字数 ≤ 60 万，且效率进入同题材前 20%（向上取整）。
 */
export function computeEfficiencyMetrics(novels: Novel[]): Map<string, EfficiencyMetric> {
  const byCategory = new Map<string, Novel[]>();
  for (const novel of novels) {
    const list = byCategory.get(novel.category);
    if (list) list.push(novel);
    else byCategory.set(novel.category, [novel]);
  }

  const metrics = new Map<string, EfficiencyMetric>();

  for (const list of byCategory.values()) {
    const efficiencies = list.map((novel) => computeEfficiencyIndex(novel));
    const avg = mean(efficiencies);
    const sorted = [...efficiencies].sort((a, b) => b - a);
    const topCount = Math.max(1, Math.ceil(sorted.length * 0.2));
    const threshold = sorted[topCount - 1] ?? 0;
    const ranked = [...list].sort(
      (a, b) => computeEfficiencyIndex(b) - computeEfficiencyIndex(a),
    );

    ranked.forEach((novel, index) => {
      const efficiency = computeEfficiencyIndex(novel);
      metrics.set(novel.id, {
        novel,
        efficiency,
        categoryAvgEfficiency: Math.round(avg),
        relativeDelta: avg === 0 ? 0 : round1(((efficiency - avg) / avg) * 100),
        isBreakoutHit: novel.wordCount <= 60 && efficiency >= threshold,
        categoryRank: index + 1,
        categorySize: list.length,
      });
    });
  }

  return metrics;
}

/**
 * 吸量效率 TOP N 黑马作品：
 * 优先取命中「新书黑马」的作品，不足时用效率领先作品补齐（isBreakoutHit 标记真实命中）。
 */
export function topBreakoutHits(novels: Novel[], limit = 3): EfficiencyMetric[] {
  const all = Array.from(computeEfficiencyMetrics(novels).values());
  const hits = all
    .filter((metric) => metric.isBreakoutHit)
    .sort((a, b) => b.efficiency - a.efficiency || b.relativeDelta - a.relativeDelta);
  if (hits.length >= limit) return hits.slice(0, limit);
  const fillers = all
    .filter((metric) => !metric.isBreakoutHit)
    .sort((a, b) => b.efficiency - a.efficiency);
  return [...hits, ...fillers].slice(0, limit);
}

export function formatEfficiency(value: number): string {
  return Math.round(value).toLocaleString('zh-CN');
}

/* ------------------------------------------------------------------ */
/* 市场洞察摘要（供 KPI / AI 简报共用）                                 */
/* ------------------------------------------------------------------ */

export interface CategoryOpportunity {
  name: string;
  count: number;
  share: number;
  avgRating: number;
  gap: number;
}

export interface TagPairOpportunity {
  tags: [string, string];
  count: number;
  avgReading: number;
  avgRating: number;
}

export interface MarketInsight {
  scopeCount: number;
  allCount: number;
  avgRating: number;
  benchmarkRating: number;
  avgWordCount: number;
  finishRate: number;
  topCategory: TopCategoryInfo | null;
  topPlatform: { name: string; count: number; share: number } | null;
  categoryStats: CategoryStat[];
  blueOcean: CategoryOpportunity[];
  redOcean: CategoryOpportunity[];
  tagPairs: TagPairOpportunity[];
  tagOpportunities: Array<{ name: string; count: number; avgRating: number; share: number }>;
  highRatedBand: { label: string; avgWordCount: number; count: number; finishedRate: number };
  finishedVsOngoing: { finishedAvgWord: number; ongoingAvgWord: number };
}

/**
 * 纯函数市场洞察：蓝海题材、红海题材、高热标签组合、高分作品字数区间。
 * 不依赖任何网络或模型，完全由当前筛选结果确定性推导。
 */
export function computeMarketInsight(filtered: Novel[], all: Novel[]): MarketInsight {
  const categoryStats = computeCategoryStats(filtered);
  const platformStats = computePlatformStructure(filtered);
  const avgRating = round1(mean(filtered.map((n) => n.rating)));
  const benchmarkRating = round1(mean(all.map((n) => n.rating)));
  const categoryCount = Math.max(1, categoryStats.length);
  const fairShare = 100 / categoryCount;

  const opportunities: CategoryOpportunity[] = categoryStats
    .filter((stat) => stat.count >= 2)
    .map((stat) => ({
      name: stat.category,
      count: stat.count,
      share: stat.share,
      avgRating: stat.avgRating,
      gap: round1(stat.avgRating - benchmarkRating),
    }));

  const blueOcean = opportunities
    .filter((item) => item.avgRating > benchmarkRating && item.share < fairShare)
    .sort((a, b) => b.gap - a.gap)
    .slice(0, 3);

  const redOcean = opportunities
    .filter((item) => item.share >= fairShare || item.gap < 0)
    .sort((a, b) => b.share - a.share || a.gap - b.gap)
    .slice(0, 3);

  // 标签共现组合：统计同一本书内两两标签的组合次数
  const pairMap = new Map<string, Novel[]>();
  for (const novel of filtered) {
    const tags = Array.from(new Set(novel.tags.filter(Boolean))).sort();
    for (let i = 0; i < tags.length; i += 1) {
      for (let j = i + 1; j < tags.length; j += 1) {
        const key = `${tags[i]}||${tags[j]}`;
        const list = pairMap.get(key);
        if (list) list.push(novel);
        else pairMap.set(key, [novel]);
      }
    }
  }

  const tagPairs: TagPairOpportunity[] = Array.from(pairMap.entries())
    .map(([key, list]) => {
      const [first, second] = key.split('||');
      return {
        tags: [first, second] as [string, string],
        count: list.length,
        avgReading: Math.round(mean(list.map((n) => n.readingCount))),
        avgRating: round1(mean(list.map((n) => n.rating))),
      };
    })
    .filter((pair) => pair.count >= 2)
    .sort((a, b) => b.avgReading - a.avgReading || b.count - a.count)
    .slice(0, 3);

  const tagOpportunities = computeTagFrequency(filtered, 40)
    .filter((tag) => tag.value >= 2 && tag.value <= 5 && tag.avgRating >= benchmarkRating)
    .sort((a, b) => b.avgRating - a.avgRating)
    .slice(0, 3)
    .map((tag) => ({ name: tag.name, count: tag.value, avgRating: tag.avgRating, share: tag.share }));

  const highRated = filtered.filter((n) => n.rating >= Math.max(benchmarkRating, 8));
  const highRatedBandSource = highRated.length >= 3 ? highRated : filtered;
  const bandWords = highRatedBandSource.map((n) => n.wordCount).sort((a, b) => a - b);
  const lowIdx = Math.floor(bandWords.length * 0.25);
  const highIdx = Math.min(bandWords.length - 1, Math.floor(bandWords.length * 0.75));
  const band = {
    label:
      bandWords.length === 0
        ? '暂无样本'
        : `${bandWords[lowIdx] ?? 0} - ${bandWords[highIdx] ?? 0} 万字`,
    avgWordCount: round1(mean(highRatedBandSource.map((n) => n.wordCount))),
    count: highRatedBandSource.length,
    finishedRate:
      highRatedBandSource.length === 0
        ? 0
        : round1(
            (highRatedBandSource.filter((n) => n.status === '已完结').length /
              highRatedBandSource.length) *
              100,
          ),
  };

  return {
    scopeCount: filtered.length,
    allCount: all.length,
    avgRating,
    benchmarkRating,
    avgWordCount: round1(mean(filtered.map((n) => n.wordCount))),
    finishRate:
      filtered.length === 0
        ? 0
        : round1((filtered.filter((n) => n.status === '已完结').length / filtered.length) * 100),
    topCategory: categoryStats[0]
      ? {
          name: categoryStats[0].category,
          count: categoryStats[0].count,
          avgReading: categoryStats[0].avgReading,
          avgSubscriptions: categoryStats[0].avgSubscriptions,
          avgMonthlyTickets: categoryStats[0].avgMonthlyTickets,
          share: categoryStats[0].share,
        }
      : null,
    topPlatform: platformStats[0]
      ? { name: platformStats[0].platform, count: platformStats[0].total, share: platformStats[0].share }
      : null,
    categoryStats,
    blueOcean,
    redOcean,
    tagPairs,
    tagOpportunities,
    highRatedBand: band,
    finishedVsOngoing: {
      finishedAvgWord: round1(
        mean(filtered.filter((n) => n.status === '已完结').map((n) => n.wordCount)),
      ),
      ongoingAvgWord: round1(
        mean(filtered.filter((n) => n.status === '连载中').map((n) => n.wordCount)),
      ),
    },
  };
}

/** 生成筛选作用域的自然语言标签，例如「番茄小说 · 男频 · 共 28 本作品」。 */
export function describeScope(filters: FilterState, count: number): string {
  const parts: string[] = [];
  if (filters.platform !== 'all') parts.push(filters.platform as string);
  if (filters.channel !== 'all') parts.push(filters.channel as string);
  if (filters.category !== 'all') parts.push(filters.category as string);
  if (filters.status !== 'all') parts.push(filters.status as string);
  if (filters.region !== 'all') parts.push(filters.region as string);
  if (parts.length === 0) parts.push('全量数据');
  return `${parts.join(' · ')} · 共 ${count} 本作品`;
}

/** 供图表 / 表格使用的空状态判定 */
export function isEmptyDataset(novels: Novel[]): boolean {
  return novels.length === 0;
}

/** 类别枚举 → 有序数组（用于下拉框） */
export function distinctValues<T extends string>(values: T[]): T[] {
  return Array.from(new Set(values));
}
