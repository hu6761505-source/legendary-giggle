import type { Category, Movie, MovieStatus, Platform, RegionGroup } from '../types/movie';
import type {
  FrontendPipelineResult,
  MrCombinerSample,
  MrInputSample,
  MrMapSample,
  MrMovieStat,
  MrPipelineMeta,
} from '../types/mr';

export const LOG_MIN_RATING_COUNT = 10;
export const LOG_TOP_N = 10;

export interface ParsedRatingsLog {
  rows: MrInputSample[];
  realLogRows: number;
  invalidRows: number;
  errors: string[];
}

const round4 = (value: number): number => Math.round(value * 10000) / 10000;
const round1 = (value: number): number => Math.round(value * 10) / 10;

/**
 * 解析标准 4 列原始评分日志（无表头更佳）：
 * 用户ID \t 电影ID \t 评分(1-10) \t 评分时间
 * 非法行（列数不足、评分非 1-10 整数、关键字段为空）安全跳过并记录原因。
 */
export function parseRatingsLog(text: string): ParsedRatingsLog {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows: MrInputSample[] = [];
  const errors: string[] = [];
  let realLogRows = 0;
  let invalidRows = 0;
  let headerChecked = false;

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return;
    const parts = line.split('\t').map((part) => part.trim());
    if (!headerChecked) {
      headerChecked = true;
      const firstLower = parts.join(' ').toLowerCase();
      if (
        parts.length === 4 &&
        !/^\d+$/.test(parts[2]) &&
        /(user|用户|movie|电影|rating|评分)/.test(firstLower)
      ) {
        return;
      }
    }
    realLogRows += 1;
    if (parts.length !== 4) {
      invalidRows += 1;
      if (errors.length < 30) errors.push(`第 ${index + 1} 行：需为 4 列制表符分隔（用户ID\\t电影ID\\t评分\\t日期）`);
      return;
    }
    const [userId, movieId, ratingText, date] = parts;
    const rating = Number(ratingText);
    if (!userId || !movieId || !date) {
      invalidRows += 1;
      if (errors.length < 30) errors.push(`第 ${index + 1} 行：用户ID / 电影ID / 评分时间不能为空`);
      return;
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 10) {
      invalidRows += 1;
      if (errors.length < 30) errors.push(`第 ${index + 1} 行：评分「${ratingText}」非法（应为 1-10 整数）`);
      return;
    }
    rows.push({ userId, movieId, rating, date });
  });

  if (errors.length >= 30 && invalidRows > 30) {
    errors.push(`……其余 ${invalidRows - 30} 行脏数据已安全跳过`);
  }

  return { rows, realLogRows, invalidRows, errors };
}

function createPlaceholderMovie(stat: { movieId: string; avgRating: number; ratingCount: number; sumRating: number }): Movie {
  return {
    id: `log_${stat.movieId}`,
    title: stat.movieId,
    director: '未匹配维表',
    platform: 'TMDb' as Platform,
    regionGroup: '其他地区' as RegionGroup,
    category: '其他' as Category,
    tags: ['日志导入'],
    duration: 100,
    status: '经典佳作' as MovieStatus,
    rating: round1(stat.avgRating),
    reviewCount: stat.ratingCount,
    releaseMonth: '2020-01',
    releaseYear: 2020,
    wishCount: 0,
    boxOffice: 0,
    country: '其他',
    movieUrl: '',
    posterUrl: undefined,
    dimMovieId: stat.movieId,
    realRatingCount: stat.ratingCount,
    realAvgRating: stat.avgRating,
    realRatingSum: stat.sumRating,
    mrRatingCount: stat.ratingCount,
    mrAvgRating: stat.avgRating,
    mrRatingSum: stat.sumRating,
  };
}

/**
 * 前端等价的完整 Map -> Reduce -> Filter(<10) -> TOP 10 计算：
 * 读取 4 列原始评分日志，产出与 Python Hadoop Streaming 流水线同构的元数据，
 * 并按当前电影维表（dimMovieId / id）回填为可直接驱动全屏看板的 Movie 数组。
 */
export function runRatingsLogPipeline(
  text: string,
  sourceName: string,
  catalog: Movie[],
): FrontendPipelineResult {
  const parsed = parseRatingsLog(text);
  const rows = parsed.rows;

  // ---------------- Map：清洗并输出 (movie_id -> rating, 1) ----------------
  const mapSamples: MrMapSample[] = rows.slice(0, 8).map((row) => ({
    key: row.movieId,
    value: { rating: row.rating, count: 1 },
  }));
  const mapOutputPairs = rows.length;

  // ---------------- Sort + Combiner：按 movie_id 本地预聚合 ----------------
  const grouped = new Map<string, { sumRating: number; ratingCount: number }>();
  const ratingDistribution: Record<string, number> = {};
  const userIds = new Set<string>();
  const dates: string[] = [];
  for (const row of rows) {
    const current = grouped.get(row.movieId) ?? { sumRating: 0, ratingCount: 0 };
    current.sumRating += row.rating;
    current.ratingCount += 1;
    grouped.set(row.movieId, current);
    const key = String(row.rating);
    ratingDistribution[key] = (ratingDistribution[key] ?? 0) + 1;
    userIds.add(row.userId);
    dates.push(row.date);
  }
  const sortedMovieIds = Array.from(grouped.keys()).sort((a, b) => a.localeCompare(b));
  const combinerSamples: MrCombinerSample[] = sortedMovieIds.slice(0, 8).map((movieId) => {
    const value = grouped.get(movieId)!;
    return { key: movieId, value: { sumRating: value.sumRating, ratingCount: value.ratingCount } };
  });

  // ---------------- Reduce：精确平均分 ----------------
  const aggregatedStats = sortedMovieIds.map((movieId) => {
    const value = grouped.get(movieId)!;
    return {
      movieId,
      avgRating: round4(value.sumRating / value.ratingCount),
      ratingCount: value.ratingCount,
      sumRating: value.sumRating,
    };
  });

  const catalogByDim = new Map<string, Movie>();
  const catalogById = new Map<string, Movie>();
  for (const movie of catalog) {
    if (movie.dimMovieId) catalogByDim.set(movie.dimMovieId, movie);
    catalogById.set(movie.id, movie);
  }
  const findBase = (movieId: string): Movie | undefined =>
    catalogByDim.get(movieId) ?? catalogById.get(movieId);

  const enrich = (stat: {
    movieId: string;
    avgRating: number;
    ratingCount: number;
    sumRating: number;
    rank?: number | null;
  }): MrMovieStat => {
    const base = findBase(stat.movieId);
    return {
      rank: stat.rank ?? null,
      movieId: stat.movieId,
      sourceMovieId: base?.id ?? stat.movieId,
      title: base?.title ?? stat.movieId,
      director: base?.director ?? '未匹配维表',
      platform: base?.platform ?? 'TMDb',
      regionGroup: base?.regionGroup ?? '其他地区',
      category: base?.category ?? '其他',
      releaseYear: base?.releaseYear ?? null,
      country: base?.country ?? '其他',
      avgRating: stat.avgRating,
      ratingCount: stat.ratingCount,
      sumRating: stat.sumRating,
    };
  };

  const reduceSamples = aggregatedStats.slice(0, 8).map((stat) => enrich(stat));

  // ---------------- Filter(<10) ----------------
  const keptStats = aggregatedStats
    .filter((stat) => stat.ratingCount >= LOG_MIN_RATING_COUNT)
    .sort(
      (a, b) =>
        b.avgRating - a.avgRating ||
        b.ratingCount - a.ratingCount ||
        a.movieId.localeCompare(b.movieId),
    );
  const filteredStats = aggregatedStats
    .filter((stat) => stat.ratingCount < LOG_MIN_RATING_COUNT)
    .sort((a, b) => b.ratingCount - a.ratingCount || a.movieId.localeCompare(b.movieId));
  const top10Stats = keptStats.slice(0, LOG_TOP_N).map((stat, index) => ({ ...stat, rank: index + 1 }));
  const top10 = top10Stats.map((stat) => enrich(stat));

  const thresholds = [1, 10, 100, 1000, 5000].map((minCount) => {
    const candidates = aggregatedStats
      .filter((stat) => stat.ratingCount >= minCount)
      .sort(
        (a, b) =>
          b.avgRating - a.avgRating ||
          b.ratingCount - a.ratingCount ||
          a.movieId.localeCompare(b.movieId),
      );
    return {
      minCount,
      label: minCount === 1 ? '不过滤' : `>= ${minCount}`,
      filteredMovies: aggregatedStats.length - candidates.length,
      candidateMovies: candidates.length,
      top10: candidates.slice(0, LOG_TOP_N).map((stat, index) => enrich({ ...stat, rank: index + 1 })),
    };
  });

  // ---------------- 回填 Movie 维表（供全屏所有图表即时刷新） ----------------
  const movies: Movie[] = aggregatedStats.map((stat) => {
    const base = findBase(stat.movieId);
    const realFields = {
      dimMovieId: stat.movieId,
      realRatingCount: stat.ratingCount,
      realAvgRating: stat.avgRating,
      realRatingSum: stat.sumRating,
      mrRatingCount: stat.ratingCount,
      mrAvgRating: stat.avgRating,
      mrRatingSum: stat.sumRating,
    };
    if (base) {
      return {
        ...base,
        rating: round1(stat.avgRating),
        reviewCount: stat.ratingCount,
        ...realFields,
      };
    }
    return createPlaceholderMovie(stat);
  });

  const inputSamples = rows.slice(0, 8);
  const meta: MrPipelineMeta = {
    generatedAt: new Date().toISOString(),
    title: '电影评分平均分 TOP 10 · 前端等价 MapReduce 计算结果',
    sourceName,
    totalLogs: parsed.realLogRows,
    mapPairs: mapOutputPairs,
    totalMovies: aggregatedStats.length,
    algorithm: {
      minRatingCount: LOG_MIN_RATING_COUNT,
      topN: LOG_TOP_N,
      ratingScale: '1-10',
      thresholds: [1, 10, 100, 1000, 5000],
      sortRule: 'avg_rating DESC, rating_count DESC, movie_id ASC',
    },
    input: {
      file: sourceName,
      format: 'user_id\\tmovie_id\\trating\\tdate（4 列制表符日志）',
      realLogRows: parsed.realLogRows,
      validRows: rows.length,
      invalidRows: parsed.invalidRows,
      distinctUsers: userIds.size,
      distinctMovies: grouped.size,
      dateRange: {
        min: dates.length > 0 ? dates.reduce((a, b) => (a < b ? a : b)) : '',
        max: dates.length > 0 ? dates.reduce((a, b) => (a > b ? a : b)) : '',
      },
      channels: {
        customLog: {
          sourceName,
          rows: rows.length,
          processing: '浏览器端等价 Map -> Sort -> Combiner -> Reduce -> Filter(<10) -> TOP 10',
        },
      },
    },
    realLogRows: parsed.realLogRows,
    validRows: rows.length,
    mapOutputPairs,
    combinedPairs: aggregatedStats.length,
    aggregatedMovies: aggregatedStats.length,
    keptMovies: keptStats.length,
    filteredMoviesUnder10: filteredStats.length,
    filteredMoviesSampleNote:
      filteredStats.length <= 30
        ? undefined
        : `共剔除 ${filteredStats.length} 部评分人数 < 10 的电影，此处按平均分降序抽样展示前 30 条`,
    filteredMovies: filteredStats
      .slice()
      .sort(
        (a, b) =>
          b.avgRating - a.avgRating ||
          b.ratingCount - a.ratingCount ||
          a.movieId.localeCompare(b.movieId),
      )
      .slice(0, 30)
      .map((stat) => enrich(stat)),
    top10,
    thresholds,
    intermediateSamples: {
      input: inputSamples,
      map: mapSamples,
      combiner: combinerSamples,
      reduce: reduceSamples,
    },
    stages: {
      map: {
        description: '按 \\t 解析 4 列日志，清洗非法评分（非 1-10），以 movie_id 为 Key 输出 (rating, 1)',
        inputRecords: parsed.realLogRows,
        invalidSkipped: parsed.invalidRows,
        outputKeyValuePairs: mapOutputPairs,
        inputSamples,
        samples: mapSamples,
      },
      sort: {
        description: '按 movie_id 对 Map 输出做 Shuffle 排序',
        outputRecords: mapOutputPairs,
      },
      combiner: {
        description: 'Map 端本地按 movie_id 预聚合为 (sum_rating, count)',
        inputKeyValuePairs: mapOutputPairs,
        outputKeyValuePairs: aggregatedStats.length,
        compressionRatio: round4(aggregatedStats.length / Math.max(1, mapOutputPairs)),
        samples: combinerSamples,
      },
      reduce: {
        description: '汇总总分与总评分人数，计算精确平均分',
        aggregatedMovies: aggregatedStats.length,
        samples: reduceSamples,
      },
      filter: {
        description: '过滤评分人数 < 10 的冷门电影',
        threshold: LOG_MIN_RATING_COUNT,
        keptMovies: keptStats.length,
        filteredMovies: filteredStats.length,
        representativeFiltered: filteredStats.slice(0, 8).map((stat) => enrich(stat)),
      },
      top10: {
        description: '按平均分降序（同分按人数降序）取 TOP 10，并关联当前电影维表',
        items: top10,
      },
    },
    dimJoin: {
      dimMovies: catalog.length,
      factMovies: aggregatedStats.length,
      backfilledMovies: movies.length,
      top10Matched: top10.filter((item) => catalogByDim.has(item.movieId) || catalogById.has(item.movieId))
        .length,
      moviesJsonPaths: [],
      backfillFields: [
        'dimMovieId', 'realRatingCount', 'realAvgRating', 'realRatingSum',
        'mrRatingCount', 'mrAvgRating', 'mrRatingSum',
      ],
    },
    verification: {
      allTop10RatingCountAtLeast10: top10.every((item) => item.ratingCount >= LOG_MIN_RATING_COUNT),
      top10SortedDesc: top10.every(
        (item, index) =>
          index === 0 ||
          top10[index - 1].avgRating > item.avgRating ||
          (top10[index - 1].avgRating === item.avgRating &&
            top10[index - 1].ratingCount >= item.ratingCount),
      ),
      avgTimesCountEqualsSum: top10.every(
        (item) => Math.abs((item.sumRating / item.ratingCount) - item.avgRating) < 0.0001,
      ),
      ratingDistribution,
    },
  };

  return {
    meta,
    movies,
    realLogRows: parsed.realLogRows,
    invalidRows: parsed.invalidRows,
    aggregatedMovies: aggregatedStats.length,
    keptMovies: keptStats.length,
    filteredMoviesUnder10: filteredStats.length,
  };
}
