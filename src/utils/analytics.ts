import type { FilterState, MetricKey, MonthRange, Movie, MovieStatus, Platform } from '../types/movie';
import { normalizeCountry } from './derive';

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

const INVALID_TAG_PATTERN = /缺少|未知|暂无|热门|推荐|高分|必看|榜单|精品/;
const INVALID_TAG_VALUES = new Set(['电影', '影片', '影视', '其他', '经典']);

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

/** 毫秒时间戳 → 北京时间 MM/DD HH:mm:ss，用于顶栏实时同步时间。 */
export function formatBeijingClock(ms?: number | null): string {
  if (!ms) return '—';
  const parts = beijingParts(new Date(ms).toISOString());
  if (!parts) return '—';
  return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 毫秒时间戳 → 北京时间 HH:mm:ss，用于 Toast 文案。 */
export function formatBeijingTimeOnly(ms?: number | null): string {
  if (!ms) return '—';
  const parts = beijingParts(new Date(ms).toISOString());
  if (!parts) return '—';
  return `${parts.hour}:${parts.minute}:${parts.second}`;
}

/** 北京时间 YYYY-MM-DD HH:mm，数据生成时间的精确说明。 */
export function formatBeijingMinuteFull(iso?: string | null): string {
  if (!iso) return '—';
  const parts = beijingParts(iso);
  if (!parts) return '—';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** 清除采集告警与营销占位词，并对单片标签稳定去重。 */
export function sanitizeMovieTags(tags: readonly string[]): string[] {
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

/** 统一人数格式化：>= 1 亿自动转「亿」（如 8.10亿 / 6.68亿，整数刻度 1亿 / 2亿），>= 1 万转「万」。 */
export function formatReviewCount(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 100_000_000) {
    const yi = value / 100_000_000;
    if (Number.isInteger(yi)) return `${yi}亿`;
    return `${yi.toFixed(2)}亿`;
  }
  if (value >= 10000) return `${round1(value / 10000)}万`;
  return String(Math.round(value));
}

/**
 * 票房格式化（原始单位：万元）：
 * >= 10000 万元显示「亿」（如 220000 -> 22.0亿），否则千分位「万」（如 3000 -> 3,000万）。
 */
export function formatBoxOffice(wan: number): string {
  if (!Number.isFinite(wan)) return '—';
  if (wan >= 10000) return `${(wan / 10000).toFixed(1)}亿`;
  return `${Math.round(wan).toLocaleString('zh-CN')}万`;
}

/** 核心度量取数（平均评分 / 评价人数）。 */
export function metricOf(movie: Movie, metric: MetricKey): number {
  if (metric === 'avgRating') return movie.rating;
  return movie.reviewCount;
}

/** 度量数值展示：评价人数使用「万」缩写，平均评分保留 1 位小数。 */
export function formatMetric(value: number, metric: MetricKey = 'reviewCount'): string {
  if (metric === 'avgRating') return value.toFixed(1);
  return formatReviewCount(value);
}

export function metricUnit(metric: MetricKey): string {
  return metric === 'avgRating' ? '分' : '人';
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
  regionGroup: 'all',
  category: 'all',
  status: 'all',
  country: 'all',
  director: 'all',
};

export function countActiveFilters(filters: FilterState): number {
  return (Object.keys(filters) as Array<keyof FilterState>).filter((key) => filters[key] !== 'all')
    .length;
}

export function filterMovies(movies: Movie[], filters: FilterState): Movie[] {
  return movies.filter((movie) => {
    if (filters.platform !== 'all' && movie.platform !== filters.platform) return false;
    if (filters.regionGroup !== 'all' && movie.regionGroup !== filters.regionGroup) return false;
    if (filters.category !== 'all' && movie.category !== filters.category) return false;
    if (filters.status !== 'all' && movie.status !== filters.status) return false;
    if (filters.country !== 'all' && normalizeCountry(movie.country) !== filters.country) return false;
    if (filters.director !== 'all' && movie.director !== filters.director) return false;
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* KPI                                                                 */
/* ------------------------------------------------------------------ */

export interface TopCategoryInfo {
  name: string;
  count: number;
  avgRating: number;
  avgReviewCount: number;
  avgWishCount: number;
  avgBoxOffice: number;
  share: number;
}

export interface KpiSummary {
  total: number;
  totalAll: number;
  share: number;
  avgRating: number;
  avgDuration: number;
  totalReviewCount: number;
  totalWishCount: number;
  totalBoxOffice: number;
  finishRate: number;
  /** >= 8.5 高分佳作在当前作用域中的占比（%） */
  highRatingRate: number;
  topCategory: TopCategoryInfo | null;
}

export function computeKpis(filtered: Movie[], all: Movie[]): KpiSummary {
  const stats = computeCategoryStats(filtered);
  const top = [...stats].sort((a, b) => b.count - a.count)[0];
  const sum = (key: 'reviewCount' | 'wishCount' | 'boxOffice') =>
    filtered.reduce((total, movie) => total + movie[key], 0);

  return {
    total: filtered.length,
    totalAll: all.length,
    share: all.length === 0 ? 0 : round1((filtered.length / all.length) * 100),
    avgRating: round1(mean(filtered.map((n) => n.rating))),
    avgDuration: round1(mean(filtered.map((n) => n.duration))),
    totalReviewCount: sum('reviewCount'),
    totalWishCount: sum('wishCount'),
    totalBoxOffice: sum('boxOffice'),
    finishRate:
      filtered.length === 0
        ? 0
        : round1((filtered.filter((n) => n.status === '经典佳作').length / filtered.length) * 100),
    highRatingRate:
      filtered.length === 0
        ? 0
        : round1((filtered.filter((n) => n.rating >= 8.5).length / filtered.length) * 100),
    topCategory: top
      ? {
          name: top.category,
          count: top.count,
          avgRating: top.avgRating,
          avgReviewCount: top.avgReviewCount,
          avgWishCount: top.avgWishCount,
          avgBoxOffice: top.avgBoxOffice,
          share: top.share,
        }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/* 图表 1：类型热度排行                                                */
/* ------------------------------------------------------------------ */

export interface CategoryStat {
  category: string;
  count: number;
  avgReviewCount: number;
  avgWishCount: number;
  avgBoxOffice: number;
  totalReviewCount: number;
  totalWishCount: number;
  totalBoxOffice: number;
  avgRating: number;
  finishedRate: number;
  share: number;
}

export function computeCategoryStats(movies: Movie[]): CategoryStat[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    const list = buckets.get(movie.category);
    if (list) list.push(movie);
    else buckets.set(movie.category, [movie]);
  }

  const total = movies.length || 1;

  return Array.from(buckets.entries())
    .map(([category, list]) => ({
      category,
      count: list.length,
      avgReviewCount: Math.round(mean(list.map((n) => n.reviewCount))),
      avgWishCount: Math.round(mean(list.map((n) => n.wishCount))),
      avgBoxOffice: Math.round(mean(list.map((n) => n.boxOffice))),
      totalReviewCount: list.reduce((sum, n) => sum + n.reviewCount, 0),
      totalWishCount: list.reduce((sum, n) => sum + n.wishCount, 0),
      totalBoxOffice: list.reduce((sum, n) => sum + n.boxOffice, 0),
      avgRating: round1(mean(list.map((n) => n.rating))),
      finishedRate: round1((list.filter((n) => n.status === '经典佳作').length / list.length) * 100),
      share: round1((list.length / total) * 100),
    }))
    .sort((a, b) => b.count - a.count);
}

/** 类型维度按当前度量聚合（柱状图使用）。 */
export function categoryMetricValue(stat: CategoryStat, metric: MetricKey): number {
  if (metric === 'avgRating') return stat.avgRating;
  return stat.totalReviewCount;
}

/* ------------------------------------------------------------------ */
/* 图表 2：片长 × 评分气泡散点                                          */
/* ------------------------------------------------------------------ */

export interface ScatterPoint {
  id: string;
  title: string;
  director: string;
  category: string;
  platform: string;
  status: MovieStatus;
  tags: string[];
  duration: number;
  rating: number;
  reviewCount: number;
}

export interface ScatterSeries {
  ongoing: ScatterPoint[];
  finished: ScatterPoint[];
}

export function computeScatterData(movies: Movie[]): ScatterSeries {
  const toPoint = (movie: Movie): ScatterPoint => ({
    id: movie.id,
    title: movie.title,
    director: movie.director,
    category: movie.category,
    platform: movie.platform,
    status: movie.status,
    tags: sanitizeMovieTags(movie.tags),
    duration: movie.duration,
    rating: movie.rating,
    reviewCount: movie.reviewCount,
  });

  return {
    ongoing: movies.filter((n) => n.status === '院线热映').map(toPoint),
    finished: movies.filter((n) => n.status === '经典佳作').map(toPoint),
  };
}

/**
 * 移动端大数据散点分层抽样：按片长（30 分钟）与评分（0.5 分）分层，
 * 每层优先保留评价人数更高的代表点，再在层间轮转抽取至 maxPoints。
 * 仅用于散点图层展示，皮尔逊 r / 回归线 / 四象限均值仍使用全量筛选集。
 */
export function sampleScatterSeries(series: ScatterSeries, maxPoints = 1200): ScatterSeries {
  const all = [...series.ongoing, ...series.finished];
  if (all.length <= maxPoints) return series;

  const buckets = new Map<string, ScatterPoint[]>();
  for (const point of all) {
    const ratingBin = Math.round(clamp(point.rating, 0, 10) * 2);
    const durationBin = Math.floor(clamp(point.duration, 0, 360) / 30);
    const key = `${point.status}|${durationBin}|${ratingBin}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(point);
    else buckets.set(key, [point]);
  }

  const queues = Array.from(buckets.values()).map((bucket) =>
    bucket.sort(
      (a, b) =>
        b.reviewCount - a.reviewCount ||
        b.rating - a.rating ||
        a.id.localeCompare(b.id),
    ),
  );
  queues.sort((a, b) => b.length - a.length);

  const picked: ScatterPoint[] = [];
  let cursor = 0;
  while (picked.length < maxPoints && queues.length > 0) {
    let progressed = false;
    for (let i = 0; i < queues.length && picked.length < maxPoints; i += 1) {
      const queue = queues[(i + cursor) % queues.length];
      if (queue.length > 0) {
        picked.push(queue.shift() as ScatterPoint);
        progressed = true;
      }
    }
    cursor = (cursor + 1) % queues.length;
    const active = queues.filter((queue) => queue.length > 0);
    if (active.length !== queues.length) {
      queues.splice(0, queues.length, ...active);
      if (queues.length === 0) break;
    }
    if (!progressed) break;
  }

  return {
    ongoing: picked.filter((point) => point.status === '院线热映'),
    finished: picked.filter((point) => point.status === '经典佳作'),
  };
}

/* ------------------------------------------------------------------ */
/* 图表 2b：片长 × 评分相关性统计（皮尔逊 r / 回归线 / 自适应坐标轴）    */
/* ------------------------------------------------------------------ */

/** 片长分段（单位：分钟），null 表示无上界。 */
const DURATION_BUCKETS: Array<{ label: string; min: number; max: number | null }> = [
  { label: '<90分', min: 0, max: 90 },
  { label: '90-110分', min: 90, max: 110 },
  { label: '110-130分', min: 110, max: 130 },
  { label: '130-150分', min: 130, max: 150 },
  { label: '150-180分', min: 150, max: 180 },
  { label: '180分+', min: 180, max: null },
];

export interface DurationRatingBucket {
  label: string;
  min: number;
  max: number | null;
  /** 该片长段影片数 */
  count: number;
  /** 该片长段平均评分 */
  avgRating: number;
  /** 该片长段平均评价 */
  avgReviewCount: number;
}

export interface DurationRatingCorrelation {
  /** 参与统计的样本数 */
  sampleSize: number;
  /** 皮尔逊相关系数，保留 2 位；样本不足或方差为 0 时为 null */
  pearson: number | null;
  /** 中文强弱结论 */
  strength: string;
  /** 最小二乘回归线端点（已按 Y 轴范围裁剪） */
  trend: { from: [number, number]; to: [number, number] } | null;
  avgDuration: number;
  avgRating: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  /** 片长分段均值，仅保留有样本的档位 */
  buckets: DurationRatingBucket[];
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

export function computeDurationRatingCorrelation(movies: Movie[]): DurationRatingCorrelation {
  const points: Array<{ x: number; y: number; review: number }> = [];
  for (const movie of movies) {
    if (!Number.isFinite(movie.duration) || !Number.isFinite(movie.rating)) continue;
    points.push({ x: movie.duration, y: movie.rating, review: movie.reviewCount });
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

  // 片长轴按 10 分钟取整，兼容 IMDb 真实片长（40-360 分钟）；评分轴覆盖真实低分长尾
  let xMin = 30;
  let xMax = 260;
  let yMin = 6;
  let yMax = 10;

  if (sampleSize > 0) {
    xMin = Math.max(20, Math.floor(rawXMin / 10) * 10);
    xMax = Math.min(380, Math.ceil(rawXMax / 10) * 10);
    if (xMax - xMin < 60) {
      xMin = 30;
      xMax = 260;
    }

    yMin = Math.max(0, Math.min(6, Math.floor(rawYMin * 10) / 10));
    yMax = Math.min(10, Math.max(9, Math.ceil((rawYMax + 0.1) * 10) / 10));
  }

  const avgDuration = mean(points.map((p) => p.x));
  const avgRating = mean(points.map((p) => p.y));

  let pearson: number | null = null;
  let trend: DurationRatingCorrelation['trend'] = null;

  if (sampleSize >= 2) {
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (const point of points) {
      const dx = point.x - avgDuration;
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
      const intercept = avgRating - slope * avgDuration;
      trend = {
        from: [xMin, clamp(slope * xMin + intercept, yMin, yMax)] as [number, number],
        to: [xMax, clamp(slope * xMax + intercept, yMin, yMax)] as [number, number],
      };
    }
  }

  const buckets = DURATION_BUCKETS.map((bucket) => {
    const inBucket = points.filter(
      (point) => point.x >= bucket.min && (bucket.max === null || point.x < bucket.max),
    );
    return {
      label: bucket.label,
      min: bucket.min,
      max: bucket.max,
      count: inBucket.length,
      avgRating: round1(mean(inBucket.map((point) => point.y))),
      avgReviewCount: Math.round(mean(inBucket.map((point) => point.review))),
    };
  }).filter((bucket) => bucket.count > 0);

  return {
    sampleSize,
    pearson,
    strength: pearson === null ? '样本不足，无法判断' : describeCorrelation(pearson),
    trend,
    avgDuration: round1(avgDuration),
    avgRating: round1(avgRating),
    xMin,
    xMax,
    yMin,
    yMax,
    buckets,
  };
}

/* ------------------------------------------------------------------ */
/* 图表 3：近 12 个月上映与热度趋势                                     */
/* ------------------------------------------------------------------ */

export interface MonthlyPoint {
  month: string;
  label: string;
  newCount: number;
  avgReviewCount: number;
  avgWishCount: number;
  avgBoxOffice: number;
  totalWishCount: number;
  totalBoxOffice: number;
  avgRating: number;
}

/**
 * 月度趋势：
 * - 传入 `range` 时严格按用户选择的时间段（含端点）逐月展开，空月份补 0；
 * - 未传时以数据中的最新月份为终点，向前回溯 12 个月。
 */
export function computeMonthlyTrend(movies: Movie[], range?: MonthRange | null): MonthlyPoint[] {
  if (range && range.from && range.to) {
    if (movies.length === 0 && monthsBetween(range.from, range.to) <= 0) return [];
    const months = listMonths(range.from, range.to);
    // 电影数据跨越多十年，区间过长时按年份聚合，避免横轴出现数百个月份
    if (months.length > 36) {
      return buildYearlySeries(movies, Number(range.from.slice(0, 4)), Number(range.to.slice(0, 4)));
    }
    return buildMonthlySeries(movies, months);
  }

  if (movies.length === 0) return [];

  const months = movies
    .map((n) => n.releaseMonth)
    .filter((m) => /^\d{4}-\d{2}$/.test(m))
    .sort();

  const anchor = months.length > 0 ? months[months.length - 1] : currentMonth();
  return buildMonthlySeries(movies, trailingMonths(anchor, 12));
}

function aggregatePoint(key: string, label: string, list: Movie[]): MonthlyPoint {
  return {
    month: key,
    label,
    newCount: list.length,
    avgReviewCount: Math.round(mean(list.map((n) => n.reviewCount))),
    avgWishCount: Math.round(mean(list.map((n) => n.wishCount))),
    avgBoxOffice: Math.round(mean(list.map((n) => n.boxOffice))),
    totalWishCount: list.reduce((sum, n) => sum + n.wishCount, 0),
    totalBoxOffice: list.reduce((sum, n) => sum + n.boxOffice, 0),
    avgRating: round1(mean(list.map((n) => n.rating))),
  };
}

function buildMonthlySeries(movies: Movie[], keys: string[]): MonthlyPoint[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    const list = buckets.get(movie.releaseMonth);
    if (list) list.push(movie);
    else buckets.set(movie.releaseMonth, [movie]);
  }

  return keys.map((month) =>
    aggregatePoint(month, formatMonthLabel(month), buckets.get(month) ?? []),
  );
}

function buildYearlySeries(movies: Movie[], fromYear: number, toYear: number): MonthlyPoint[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    const year = movie.releaseMonth.slice(0, 4);
    const list = buckets.get(year);
    if (list) list.push(movie);
    else buckets.set(year, [movie]);
  }
  const start = Math.min(fromYear, toYear);
  const end = Math.max(fromYear, toYear);
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const year = String(start + index);
    return aggregatePoint(year, year, buckets.get(year) ?? []);
  });
}

/* ------------------------------------------------------------------ */
/* 时间段工具                                                          */
/* ------------------------------------------------------------------ */

export function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** 数据集上映年月区间（用于生成时间段选择器选项）。 */
export function datasetMonthBounds(movies: Movie[]): MonthRange {
  const months = movies
    .map((n) => n.releaseMonth)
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
 * 时间段预设：全部 / 2010年后 / 2000年后 / 经典老片（2000 年前）。
 */
export type MonthPresetKey = 'all' | 'post2010' | 'post2000' | 'classic';

export const MONTH_PRESETS: Array<{ key: MonthPresetKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'post2010', label: '2010年后' },
  { key: 'post2000', label: '2000年后' },
  { key: 'classic', label: '经典老片' },
];

export function presetMonthRange(preset: MonthPresetKey, bounds: MonthRange): MonthRange {
  if (preset === 'all') return { ...bounds };
  if (preset === 'classic') {
    const to = bounds.to < '1999-12' ? bounds.to : '1999-12';
    return { from: bounds.from, to: to < bounds.from ? bounds.from : to };
  }
  const start = preset === 'post2010' ? '2010-01' : '2000-01';
  const from = bounds.from > start ? bounds.from : start;
  return { from: from > bounds.to ? bounds.to : from, to: bounds.to };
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
/* 制片国家 / 地区聚合                                                 */
/* ------------------------------------------------------------------ */

export interface CountryStat {
  /** 制片国家 / 地区规范中文名 */
  name: string;
  count: number;
  avgRating: number;
  totalReviewCount: number;
  totalWishCount: number;
  totalBoxOffice: number;
  /** 代表影片 TOP 1（按评价人数选取） */
  topMovie: { title: string; director: string; value: number } | null;
}

export function computeCountryStats(movies: Movie[]): CountryStat[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    const name = normalizeCountry(movie.country);
    if (!name) continue;
    const list = buckets.get(name);
    if (list) list.push(movie);
    else buckets.set(name, [movie]);
  }

  return Array.from(buckets.entries()).map(([name, list]) => {
    const top = [...list].sort((a, b) => b.reviewCount - a.reviewCount || b.rating - a.rating)[0];
    return {
      name,
      count: list.length,
      avgRating: Math.round(mean(list.map((n) => n.rating)) * 100) / 100,
      totalReviewCount: list.reduce((sum, n) => sum + n.reviewCount, 0),
      totalWishCount: list.reduce((sum, n) => sum + n.wishCount, 0),
      totalBoxOffice: list.reduce((sum, n) => sum + n.boxOffice, 0),
      topMovie: top ? { title: top.title, director: top.director, value: top.reviewCount } : null,
    };
  });
}

export function countryMetricValue(
  stat: CountryStat,
  metric: MetricKey | 'count',
): number {
  if (metric === 'count') return stat.count;
  if (metric === 'avgRating') return stat.avgRating;
  return stat.totalReviewCount;
}

/* ------------------------------------------------------------------ */
/* 环形饼图：类型 / 制片大区占比                                            */
/* ------------------------------------------------------------------ */

export type ShareDimension = 'category' | 'regionGroup';

export const SHARE_DIMENSIONS: Array<{ key: ShareDimension; label: string }> = [
  { key: 'category', label: '类型占比' },
  { key: 'regionGroup', label: '制片大区占比' },
];

export interface ShareSlice {
  name: string;
  count: number;
  share: number;
  totalReviewCount: number;
}

export function computeShareStats(movies: Movie[], dimension: ShareDimension): ShareSlice[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    const key = dimension === 'category' ? movie.category : movie.regionGroup;
    const list = buckets.get(key);
    if (list) list.push(movie);
    else buckets.set(key, [movie]);
  }

  const total = movies.length || 1;

  return Array.from(buckets.entries())
    .map(([name, list]) => ({
      name,
      count: list.length,
      share: round1((list.length / total) * 100),
      totalReviewCount: list.reduce((sum, n) => sum + n.reviewCount, 0),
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
  avgReviewCount: number;
}

export function computeTagFrequency(movies: Movie[], limit = 15): TagStat[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    for (const tag of sanitizeMovieTags(movie.tags)) {
      const list = buckets.get(tag);
      if (list) list.push(movie);
      else buckets.set(tag, [movie]);
    }
  }

  const total = movies.length || 1;

  return Array.from(buckets.entries())
    .map(([name, list]) => ({
      name,
      value: list.length,
      share: round1((list.length / total) * 100),
      avgRating: round1(mean(list.map((n) => n.rating))),
      avgReviewCount: Math.round(mean(list.map((n) => n.reviewCount))),
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    .slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* 图表 5：平台经典佳作 / 院线热映结构                                   */
/* ------------------------------------------------------------------ */

export interface PlatformStat {
  platform: Platform;
  total: number;
  ongoing: number;
  finished: number;
  finishedRate: number;
  /** 评分分层：9.0+ / 8.0-8.9 / <8.0 */
  high: number;
  mid: number;
  low: number;
  share: number;
  avgRating: number;
}

export function computePlatformStructure(movies: Movie[]): PlatformStat[] {
  const buckets = new Map<string, Movie[]>();
  for (const movie of movies) {
    const list = buckets.get(movie.platform);
    if (list) list.push(movie);
    else buckets.set(movie.platform, [movie]);
  }

  const total = movies.length || 1;

  return Array.from(buckets.entries())
    .map(([platform, list]) => {
      const finished = list.filter((n) => n.status === '经典佳作').length;
      const high = list.filter((n) => n.rating >= 9).length;
      const mid = list.filter((n) => n.rating >= 8 && n.rating < 9).length;
      const low = list.length - high - mid;
      return {
        platform,
        total: list.length,
        ongoing: list.length - finished,
        finished,
        finishedRate: round1((finished / list.length) * 100),
        high,
        mid,
        low,
        share: round1((list.length / total) * 100),
        avgRating: round1(mean(list.map((n) => n.rating))),
      };
    })
    .sort((a, b) => b.total - a.total);
}

/* ------------------------------------------------------------------ */
/* 单片五维雷达图                                                      */
/* ------------------------------------------------------------------ */

export const RADAR_DIMENSIONS = ['口碑评分', '观众热度', '片长体量', '标签热门度', '同类排名'];

export interface RadarMetrics {
  dimensions: string[];
  self: number[];
  peer: number[];
  peerLabel: string;
  /** 原始指标，供弹窗展示 */
  raw: {
    rating: number;
    reviewCount: number;
    duration: number;
    tagScore: number;
    categoryRank: number;
    categorySize: number;
  };
}

interface RadarContext {
  ratingMin: number;
  ratingMax: number;
  durationMin: number;
  durationMax: number;
  heatMin: number;
  heatMax: number;
  tagMin: number;
  tagMax: number;
  tagCounts: Map<string, number>;
  byCategory: Map<string, Movie[]>;
}

const HEAT = (value: number): number => Math.log10(Math.max(1, value));

function normalize(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  if (max - min < 1e-9) return 60;
  return clamp(Math.round(((value - min) / (max - min)) * 100), 2, 100);
}

function tagScoreOf(movie: Movie, tagCounts: Map<string, number>): number {
  if (movie.tags.length === 0) return 0;
  return mean(movie.tags.map((tag) => tagCounts.get(tag) ?? 0));
}

function buildRadarContext(all: Movie[]): RadarContext {
  const ratings = all.map((n) => n.rating);
  const words = all.map((n) => n.duration);
  const heats = all.map((n) => HEAT(n.reviewCount));
  const tagCounts = new Map<string, number>();
  for (const movie of all) {
    for (const tag of movie.tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  const tagScores = all.map((n) => tagScoreOf(n, tagCounts));
  const byCategory = new Map<string, Movie[]>();
  for (const movie of all) {
    const list = byCategory.get(movie.category);
    if (list) list.push(movie);
    else byCategory.set(movie.category, [movie]);
  }

  return {
    ratingMin: Math.min(...ratings),
    ratingMax: Math.max(...ratings),
    durationMin: Math.min(...words),
    durationMax: Math.max(...words),
    heatMin: Math.min(...heats),
    heatMax: Math.max(...heats),
    tagMin: Math.min(...tagScores),
    tagMax: Math.max(...tagScores),
    tagCounts,
    byCategory,
  };
}

function categoryRank(movie: Movie, peers: Movie[]): { percentile: number; size: number } {
  const score = (n: Movie) => n.rating * HEAT(n.reviewCount);
  const selfScore = score(movie);
  if (peers.length <= 1) return { percentile: 60, size: peers.length };
  const lower = peers.filter((n) => score(n) < selfScore).length;
  return { percentile: clamp(Math.round((lower / (peers.length - 1)) * 100), 2, 100), size: peers.length };
}

function metricsOf(movie: Movie, ctx: RadarContext): number[] {
  const peers = ctx.byCategory.get(movie.category) ?? [movie];
  return [
    normalize(movie.rating, ctx.ratingMin, ctx.ratingMax),
    normalize(HEAT(movie.reviewCount), ctx.heatMin, ctx.heatMax),
    normalize(movie.duration, ctx.durationMin, ctx.durationMax),
    normalize(tagScoreOf(movie, ctx.tagCounts), ctx.tagMin, ctx.tagMax),
    categoryRank(movie, peers).percentile,
  ];
}

/**
 * 五维标准化（0-100）：
 * 1) 口碑评分：全量相对位置；2) 观众热度：log10 后归一化，避免头部爆款压扁腰部；
 * 3) 片长体量：全量区间；4) 标签热门度：该片标签平均出现频次归一化；
 * 5) 同类排名：同类型内按 评分 × log10(热度) 的百分位。
 */
export function computeMovieRadarMetrics(movie: Movie, allMovies: Movie[]): RadarMetrics {
  const dataset = allMovies.length > 0 ? allMovies : [movie];
  const ctx = buildRadarContext(dataset);
  const peers = (ctx.byCategory.get(movie.category) ?? [movie]).filter((n) => n.id !== movie.id);
  const peerPool = peers.length > 0 ? peers : [movie];

  const self = metricsOf(movie, ctx);
  const peerMatrix = peerPool.map((peer) => metricsOf(peer, ctx));
  const peer = [0, 1, 2, 3, 4].map((index) =>
    Math.round(mean(peerMatrix.map((row) => row[index]))),
  );
  const rankInfo = categoryRank(movie, ctx.byCategory.get(movie.category) ?? [movie]);

  return {
    dimensions: RADAR_DIMENSIONS,
    self,
    peer,
    peerLabel: peers.length > 0 ? `${movie.category}均值` : '全量基准',
    raw: {
      rating: movie.rating,
      reviewCount: movie.reviewCount,
      duration: movie.duration,
      tagScore: round1(tagScoreOf(movie, ctx.tagCounts)),
      categoryRank: rankInfo.percentile,
      categorySize: rankInfo.size,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 热度密度指数与黑马识别                                              */
/* ------------------------------------------------------------------ */

/**
 * 单片热度密度指数（Efficiency Index）：
 * 每 100 分钟评价人数 = 评价人数 ÷ 片长（分钟）× 100，四舍五入取整。
 */
export function computeEfficiencyIndex(movie: Movie): number {
  return Math.round((movie.reviewCount / Math.max(movie.duration, 1)) * 100);
}

export interface EfficiencyMetric {
  movie: Movie;
  /** 每 100 分钟评价人数 */
  efficiency: number;
  /** 同类型平均效率 */
  categoryAvgEfficiency: number;
  /** 相对同类型均值的增幅百分比，正数表示高于均值 */
  relativeDelta: number;
  /** 2020 年后上映且效率位于同类型前 20% 的「新锐黑马」 */
  isBreakoutHit: boolean;
  /** 同类型内效率排名（1 = 最高） */
  categoryRank: number;
  categorySize: number;
}

/**
 * 批量计算效率指标：
 * - 同类型平均效率作为对照基准；
 * - 「新锐黑马」= 2020 年及以后上映，且效率进入同类型前 20%（向上取整）。
 */
export function computeEfficiencyMetrics(movies: Movie[]): Map<string, EfficiencyMetric> {
  const byCategory = new Map<string, Movie[]>();
  for (const movie of movies) {
    const list = byCategory.get(movie.category);
    if (list) list.push(movie);
    else byCategory.set(movie.category, [movie]);
  }

  const metrics = new Map<string, EfficiencyMetric>();

  for (const list of byCategory.values()) {
    const efficiencies = list.map((movie) => computeEfficiencyIndex(movie));
    const avg = mean(efficiencies);
    const sorted = [...efficiencies].sort((a, b) => b - a);
    const topCount = Math.max(1, Math.ceil(sorted.length * 0.2));
    const threshold = sorted[topCount - 1] ?? 0;
    const ranked = [...list].sort(
      (a, b) => computeEfficiencyIndex(b) - computeEfficiencyIndex(a),
    );

    ranked.forEach((movie, index) => {
      const efficiency = computeEfficiencyIndex(movie);
      metrics.set(movie.id, {
        movie,
        efficiency,
        categoryAvgEfficiency: Math.round(avg),
        relativeDelta: avg === 0 ? 0 : round1(((efficiency - avg) / avg) * 100),
        isBreakoutHit: movie.releaseYear >= 2020 && efficiency >= threshold,
        categoryRank: index + 1,
        categorySize: list.length,
      });
    });
  }

  return metrics;
}

/**
 * 热度密度 TOP N 黑马影片：
 * 优先取命中「新锐黑马」的影片，不足时用效率领先影片补齐（isBreakoutHit 标记真实命中）。
 */
export function topBreakoutHits(movies: Movie[], limit = 3): EfficiencyMetric[] {
  const all = Array.from(computeEfficiencyMetrics(movies).values());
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
  avgReviewCount: number;
  avgRating: number;
}

export interface MarketInsight {
  scopeCount: number;
  allCount: number;
  avgRating: number;
  benchmarkRating: number;
  avgDuration: number;
  finishRate: number;
  topCategory: TopCategoryInfo | null;
  topPlatform: { name: string; count: number; share: number } | null;
  categoryStats: CategoryStat[];
  blueOcean: CategoryOpportunity[];
  redOcean: CategoryOpportunity[];
  tagPairs: TagPairOpportunity[];
  tagOpportunities: Array<{ name: string; count: number; avgRating: number; share: number }>;
  highRatedBand: { label: string; avgDuration: number; count: number; finishedRate: number };
  finishedVsOngoing: { finishedAvgWord: number; ongoingAvgWord: number };
}

/**
 * 纯函数市场洞察：蓝海类型、红海类型、高热标签组合、高分影片片长区间。
 * 不依赖任何网络或模型，完全由当前筛选结果确定性推导。
 */
export function computeMarketInsight(filtered: Movie[], all: Movie[]): MarketInsight {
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

  // 标签共现组合：统计同一部影片内两两标签的组合次数
  const pairMap = new Map<string, Movie[]>();
  for (const movie of filtered) {
    const tags = Array.from(new Set(movie.tags.filter(Boolean))).sort();
    for (let i = 0; i < tags.length; i += 1) {
      for (let j = i + 1; j < tags.length; j += 1) {
        const key = `${tags[i]}||${tags[j]}`;
        const list = pairMap.get(key);
        if (list) list.push(movie);
        else pairMap.set(key, [movie]);
      }
    }
  }

  const tagPairs: TagPairOpportunity[] = Array.from(pairMap.entries())
    .map(([key, list]) => {
      const [first, second] = key.split('||');
      return {
        tags: [first, second] as [string, string],
        count: list.length,
        avgReviewCount: Math.round(mean(list.map((n) => n.reviewCount))),
        avgRating: round1(mean(list.map((n) => n.rating))),
      };
    })
    .filter((pair) => pair.count >= 2)
    .sort((a, b) => b.avgReviewCount - a.avgReviewCount || b.count - a.count)
    .slice(0, 3);

  const tagOpportunities = computeTagFrequency(filtered, 40)
    .filter((tag) => tag.value >= 2 && tag.value <= 5 && tag.avgRating >= benchmarkRating)
    .sort((a, b) => b.avgRating - a.avgRating)
    .slice(0, 3)
    .map((tag) => ({ name: tag.name, count: tag.value, avgRating: tag.avgRating, share: tag.share }));

  const highRated = filtered.filter((n) => n.rating >= Math.max(benchmarkRating, 8));
  const highRatedBandSource = highRated.length >= 3 ? highRated : filtered;
  const bandWords = highRatedBandSource.map((n) => n.duration).sort((a, b) => a - b);
  const lowIdx = Math.floor(bandWords.length * 0.25);
  const highIdx = Math.min(bandWords.length - 1, Math.floor(bandWords.length * 0.75));
  const band = {
    label:
      bandWords.length === 0
        ? '暂无样本'
        : `${bandWords[lowIdx] ?? 0} - ${bandWords[highIdx] ?? 0} 分钟`,
    avgDuration: round1(mean(highRatedBandSource.map((n) => n.duration))),
    count: highRatedBandSource.length,
    finishedRate:
      highRatedBandSource.length === 0
        ? 0
        : round1(
            (highRatedBandSource.filter((n) => n.status === '经典佳作').length /
              highRatedBandSource.length) *
              100,
          ),
  };

  return {
    scopeCount: filtered.length,
    allCount: all.length,
    avgRating,
    benchmarkRating,
    avgDuration: round1(mean(filtered.map((n) => n.duration))),
    finishRate:
      filtered.length === 0
        ? 0
        : round1((filtered.filter((n) => n.status === '经典佳作').length / filtered.length) * 100),
    topCategory: categoryStats[0]
      ? {
          name: categoryStats[0].category,
          count: categoryStats[0].count,
          avgRating: categoryStats[0].avgRating,
          avgReviewCount: categoryStats[0].avgReviewCount,
          avgWishCount: categoryStats[0].avgWishCount,
          avgBoxOffice: categoryStats[0].avgBoxOffice,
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
        mean(filtered.filter((n) => n.status === '经典佳作').map((n) => n.duration)),
      ),
      ongoingAvgWord: round1(
        mean(filtered.filter((n) => n.status === '院线热映').map((n) => n.duration)),
      ),
    },
  };
}

/** 生成筛选作用域的自然语言标签，例如「豆瓣电影 · 华语 · 共 28 部影片」。 */
export function describeScope(filters: FilterState, count: number): string {
  const parts: string[] = [];
  if (filters.platform !== 'all') parts.push(filters.platform as string);
  if (filters.regionGroup !== 'all') parts.push(filters.regionGroup as string);
  if (filters.category !== 'all') parts.push(filters.category as string);
  if (filters.status !== 'all') parts.push(filters.status as string);
  if (filters.country !== 'all') parts.push(filters.country as string);
  if (filters.director !== 'all') parts.push(`导演：${filters.director}`);
  if (parts.length === 0) parts.push('全量数据');
  return `${parts.join(' · ')} · 共 ${count} 部影片`;
}

/** 供图表 / 表格使用的空状态判定 */
export function isEmptyDataset(movies: Movie[]): boolean {
  return movies.length === 0;
}

/** 类别枚举 → 有序数组（用于下拉框） */
export function distinctValues<T extends string>(values: T[]): T[] {
  return Array.from(new Set(values));
}

/* ------------------------------------------------------------------ */
/* 点题模块：电影评分平均分 TOP 10                                     */
/* ------------------------------------------------------------------ */

export interface TopRatedMovie {
  rank: number;
  movie: Movie;
}

/**
 * 评分平均分 TOP N：
 * 以综合评分降序排列，同分时评价人数更多者优先，保证名次稳定且可解释。
 */
export function computeTopRatedMovies(movies: Movie[], limit = 10): TopRatedMovie[] {
  return [...movies]
    .sort(
      (a, b) =>
        b.rating - a.rating ||
        b.reviewCount - a.reviewCount ||
        a.title.localeCompare(b.title, 'zh-Hans-CN'),
    )
    .slice(0, limit)
    .map((movie, index) => ({ rank: index + 1, movie }));
}

/* ------------------------------------------------------------------ */
/* 升级版 TOP 10：5 维度均分、最低评分人数过滤与真实评分日志口径         */
/* ------------------------------------------------------------------ */

export type TopBoardDimension = 'movie' | 'category' | 'director' | 'country' | 'decade';

export const TOP_BOARD_DIMENSIONS: Array<{ key: TopBoardDimension; label: string }> = [
  { key: 'movie', label: '单片 TOP 10' },
  { key: 'category', label: '类型均分 TOP 10' },
  { key: 'director', label: '导演均分 TOP 10' },
  { key: 'country', label: '国家均分 TOP 10' },
  { key: 'decade', label: '年代均分 TOP 10' },
];

export const MIN_REAL_RATING_COUNT = 10;

export interface TopBoardItem {
  rank: number;
  dimension: TopBoardDimension;
  /** 联动筛选键：单片为 movie.id，类型/导演/国家为名称，年代为 1990 等四位年份 */
  key: string;
  label: string;
  sublabel: string;
  /** 精确到 2 位小数的平均分 */
  avgRating: number;
  ratingCount: number;
  totalRating: number;
  movieCount: number;
  representative: Movie;
  isRealData: boolean;
}

interface RatingBasis {
  avg: number;
  count: number;
  sum: number;
}

function ratingBasisOf(movie: Movie, hasMrRatings: boolean, hasRealRatings: boolean): RatingBasis | null {
  if (hasMrRatings) {
    const count = Number.isFinite(movie.mrRatingCount) ? (movie.mrRatingCount as number) : 0;
    if (count > 0) {
      const sum =
        typeof movie.mrRatingSum === 'number' && Number.isFinite(movie.mrRatingSum)
          ? movie.mrRatingSum
          : (movie.mrAvgRating ?? 0) * count;
      if (Number.isFinite(sum) && sum > 0) return { avg: sum / count, count, sum };
    }
  }
  if (hasRealRatings) {
    const count = Number.isFinite(movie.realRatingCount) ? (movie.realRatingCount as number) : 0;
    if (count > 0) {
      const sum =
        typeof movie.realRatingSum === 'number' && Number.isFinite(movie.realRatingSum)
          ? movie.realRatingSum
          : (movie.realAvgRating ?? 0) * count;
      if (Number.isFinite(sum) && sum > 0) return { avg: sum / count, count, sum };
    }
  }
  if (!hasMrRatings && !hasRealRatings) {
    if (!Number.isFinite(movie.reviewCount) || movie.reviewCount <= 0) return null;
    return { avg: movie.rating, count: movie.reviewCount, sum: movie.rating * movie.reviewCount };
  }
  return null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 计算某一年代在数据集月份边界内的联动筛选区间；无交集时返回 null。 */
export function decadeRangeFor(decade: number, bounds: MonthRange): MonthRange | null {
  const from = `${decade}-01`;
  const to = `${decade + 9}-12`;
  const start = from < bounds.from ? bounds.from : from;
  const end = to > bounds.to ? bounds.to : to;
  if (start > end) return null;
  return { from: start, to: end };
}

function decadeLabel(year: number): string {
  return `${Math.floor(year / 10) * 10}年代`;
}

interface BoardMember {
  movie: Movie;
  basis: RatingBasis;
}

/**
 * 5 维度评分均分 TOP N：
 * - 优先使用 GroupLens 全量 MapReduce 回填的 mrAvgRating / mrRatingCount / mrRatingSum；
 *   其次兼容 real* 字段；若数据集完全没有真实评分字段（例如普通 CSV 导入），则退回综合评分；
 * - minCount 为最低评分人数阈值（1/10/100/1000/5000），传 null 时不过滤；
 * - 导演维度自动过滤作品数 < 2 部的分组，避免单片虚高；
 * - 所有维度按精确到 2 位小数的平均分降序、同分按评分人数降序排列。
 */
export function computeTopBoard(
  movies: Movie[],
  dimension: TopBoardDimension,
  minCount: number | null = MIN_REAL_RATING_COUNT,
  limit = 10,
): TopBoardItem[] {
  const hasMrRatings = movies.some(
    (movie) => typeof movie.mrRatingCount === 'number' && movie.mrRatingCount > 0,
  );
  const hasRealRatings =
    hasMrRatings ||
    movies.some((movie) => typeof movie.realRatingCount === 'number' && movie.realRatingCount > 0);
  const hasLiveRatings = hasMrRatings || hasRealRatings;

  const members: BoardMember[] = [];
  for (const movie of movies) {
    const basis = ratingBasisOf(movie, hasMrRatings, hasRealRatings);
    if (!basis) continue;
    if (minCount !== null && basis.count < minCount) continue;
    members.push({ movie, basis });
  }

  if (dimension === 'movie') {
    return members
      .map(({ movie, basis }) => ({
        rank: 0,
        dimension,
        key: movie.id,
        label: movie.title,
        sublabel: `${movie.director} · ${movie.releaseYear} · ${movie.category}`,
        avgRating: round2(basis.avg),
        ratingCount: basis.count,
        totalRating: round2(basis.sum),
        movieCount: 1,
        representative: movie,
        isRealData: hasLiveRatings,
      }))
      .sort(
        (a, b) =>
          b.avgRating - a.avgRating ||
          b.ratingCount - a.ratingCount ||
          a.label.localeCompare(b.label, 'zh-Hans-CN'),
      )
      .slice(0, limit)
      .map((item, index) => ({ ...item, rank: index + 1 }));
  }

  const buckets = new Map<string, { key: string; label: string; members: BoardMember[] }>();
  for (const member of members) {
    const { movie } = member;
    let key: string;
    let label: string;
    if (dimension === 'category') {
      key = movie.category;
      label = movie.category;
    } else if (dimension === 'director') {
      key = movie.director;
      label = movie.director;
    } else if (dimension === 'country') {
      key = normalizeCountry(movie.country) || '其他';
      label = key;
    } else {
      const decade = Math.floor((movie.releaseYear || Number(movie.releaseMonth.slice(0, 4)) || 0) / 10) * 10;
      key = String(decade);
      label = decadeLabel(decade);
    }
    const bucket = buckets.get(key);
    if (bucket) bucket.members.push(member);
    else buckets.set(key, { key, label, members: [member] });
  }

  const items: TopBoardItem[] = [];
  for (const bucket of buckets.values()) {
    if (dimension === 'director' && bucket.members.length < 2) continue;
    const totalCount = bucket.members.reduce((sum, item) => sum + item.basis.count, 0);
    const totalSum = bucket.members.reduce((sum, item) => sum + item.basis.sum, 0);
    if (totalCount <= 0) continue;
    const representative = [...bucket.members].sort(
      (a, b) => b.basis.count - a.basis.count || b.basis.avg - a.basis.avg,
    )[0].movie;
    const years = bucket.members.map((item) => item.movie.releaseYear).filter((year) => year > 0);
    const minYear = years.length > 0 ? Math.min(...years) : 0;
    const maxYear = years.length > 0 ? Math.max(...years) : 0;
    const sublabel =
      dimension === 'decade'
        ? `${bucket.members.length} 部作品 · ${minYear}-${maxYear}`
        : `${bucket.members.length} 部作品 · 代表《${representative.title}》`;
    items.push({
      rank: 0,
      dimension,
      key: bucket.key,
      label: bucket.label,
      sublabel,
      avgRating: round2(totalSum / totalCount),
      ratingCount: totalCount,
      totalRating: round2(totalSum),
      movieCount: bucket.members.length,
      representative,
      isRealData: hasLiveRatings,
    });
  }

  return items
    .sort(
      (a, b) =>
        b.avgRating - a.avgRating ||
        b.ratingCount - a.ratingCount ||
        a.label.localeCompare(b.label, 'zh-Hans-CN'),
    )
    .slice(0, limit)
    .map((item, index) => ({ ...item, rank: index + 1 }));
}
