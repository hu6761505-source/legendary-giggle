import type { Movie } from './movie';

/** MR 流水线产出的电影维度统计（含 Join 后的多平台电影维表字段）。 */
export interface MrMovieStat {
  rank?: number | null;
  movieId: string;
  sourceMovieId?: string;
  mlMovieId?: number | string;
  title: string;
  director?: string;
  platform?: string;
  regionGroup?: string;
  category?: string;
  releaseYear?: number | null;
  country?: string;
  posterUrl?: string;
  avgRating: number;
  ratingCount: number;
  sumRating: number;
}

/** 某一最低评分人数阈值下的全库过滤 / 候选 / TOP 10 统计。 */
export interface MrThresholdStat {
  minCount: number;
  label?: string;
  filteredMovies: number;
  candidateMovies: number;
  top10: MrMovieStat[];
}

export interface MrInputSample {
  userId: string;
  movieId: string;
  rating: number;
  date: string;
}

export interface MrMapSample {
  key: string;
  value: { rating: number; count: number };
}

export interface MrCombinerSample {
  key: string;
  value: { sumRating: number; ratingCount: number };
}

export interface MrPipelineMeta {
  generatedAt: string;
  title?: string;
  sourceName?: string;
  algorithm?: {
    minRatingCount: number;
    topN: number;
    ratingScale: string;
    sortRule: string;
    thresholds?: number[];
  };
  input?: {
    file?: string;
    format?: string;
    realLogRows?: number;
    validRows?: number;
    invalidRows?: number;
    distinctUsers?: number;
    distinctMovies?: number;
    dateRange?: { min: string; max: string };
    channels?: Record<string, unknown>;
  };
  dataset?: string;
  totalLogs?: number;
  mapPairs?: number;
  totalMovies?: number;
  realLogRows: number;
  validRows?: number;
  mapOutputPairs: number;
  combinedPairs?: number;
  aggregatedMovies: number;
  keptMovies?: number;
  filteredMoviesUnder10: number;
  filteredMoviesSampleNote?: string;
  filteredMovies: MrMovieStat[];
  top10: MrMovieStat[];
  thresholds?: MrThresholdStat[];
  samplePipeline?: {
    file?: string;
    realLogRows?: number;
    validRows?: number;
    invalidRows?: number;
    distinctUsers?: number;
    distinctMovies?: number;
    mapOutputPairs?: number;
    combinedPairs?: number;
    aggregatedMovies?: number;
    keptMovies?: number;
    filteredMoviesUnder10?: number;
    top10?: MrMovieStat[];
  };
  intermediateSamples?: {
    input?: MrInputSample[];
    map?: MrMapSample[];
    combiner?: MrCombinerSample[];
    reduce?: MrMovieStat[];
  };
  stages?: Record<string, unknown>;
  dimJoin?: {
    dimMovies?: number;
    factMovies?: number;
    backfilledMovies?: number;
    top10Matched?: number;
    moviesJsonPaths?: string[];
    backfillFields?: string[];
  };
  verification?: {
    allTop10RatingCountAtLeast10?: boolean;
    top10SortedDesc?: boolean;
    avgTimesCountEqualsSum?: boolean;
    ratingDistribution?: Record<string, number>;
  };
}

/** 前端导入 4 列原始评分日志后执行等价 MapReduce 的结果。 */
export interface FrontendPipelineResult {
  meta: MrPipelineMeta;
  movies: Movie[];
  realLogRows: number;
  invalidRows: number;
  aggregatedMovies: number;
  keptMovies: number;
  filteredMoviesUnder10: number;
}
