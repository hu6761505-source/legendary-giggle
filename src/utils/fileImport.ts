import type {
  Category,
  ImportResult,
  Movie,
  MovieStatus,
  Platform,
  RegionGroup,
  SortKey,
} from '../types/movie';
import { sanitizeMovieTags } from './analytics';
import { runRatingsLogPipeline } from './mrEngine';
import type { FrontendPipelineResult } from '../types/mr';
import {
  defaultCountry,
  ensureMovieUrl,
  estimateBoxOffice,
  estimateWishCount,
  normalizeCountry,
} from './derive';

export const CSV_HEADERS: Array<keyof Movie> = [
  'id',
  'title',
  'director',
  'platform',
  'regionGroup',
  'category',
  'tags',
  'duration',
  'status',
  'rating',
  'reviewCount',
  'releaseMonth',
  'releaseYear',
  'wishCount',
  'boxOffice',
  'country',
  'movieUrl',
  'posterUrl',
];

const HEADER_ALIASES: Record<string, keyof Movie> = {
  id: 'id',
  movieid: 'id',
  movie_id: 'id',
  编号: 'id',
  影片id: 'id',
  title: 'title',
  name: 'title',
  片名: 'title',
  电影名: 'title',
  电影名称: 'title',
  director: 'director',
  writer: 'director',
  导演: 'director',
  platform: 'platform',
  平台: 'platform',
  来源: 'platform',
  来源平台: 'platform',
  regiongroup: 'regionGroup',
  region_group: 'regionGroup',
  制片大区: 'regionGroup',
  大区: 'regionGroup',
  category: 'category',
  genre: 'category',
  类型: 'category',
  主类型: 'category',
  分类: 'category',
  tags: 'tags',
  tag: 'tags',
  标签: 'tags',
  duration: 'duration',
  runtime: 'duration',
  片长: 'duration',
  '片长(分钟)': 'duration',
  时长: 'duration',
  status: 'status',
  状态: 'status',
  上映状态: 'status',
  rating: 'rating',
  score: 'rating',
  评分: 'rating',
  综合评分: 'rating',
  平均分: 'rating',
  reviewcount: 'reviewCount',
  review_count: 'reviewCount',
  评价人数: 'reviewCount',
  评分人数: 'reviewCount',
  热度: 'reviewCount',
  releasemonth: 'releaseMonth',
  release_month: 'releaseMonth',
  上映月份: 'releaseMonth',
  上映年月: 'releaseMonth',
  上映时间: 'releaseMonth',
  月份: 'releaseMonth',
  releaseyear: 'releaseYear',
  release_year: 'releaseYear',
  上映年份: 'releaseYear',
  年份: 'releaseYear',
  wishcount: 'wishCount',
  wish_count: 'wishCount',
  想看: 'wishCount',
  想看人数: 'wishCount',
  收藏人数: 'wishCount',
  boxoffice: 'boxOffice',
  box_office: 'boxOffice',
  票房: 'boxOffice',
  '票房(万元)': 'boxOffice',
  票房指数: 'boxOffice',
  country: 'country',
  area: 'country',
  region: 'country',
  国家: 'country',
  '国家/地区': 'country',
  制片国家: 'country',
  '制片国家/地区': 'country',
  制片地区: 'country',
  movieurl: 'movieUrl',
  movielink: 'movieUrl',
  url: 'movieUrl',
  link: 'movieUrl',
  链接: 'movieUrl',
  影片链接: 'movieUrl',
  详情页: 'movieUrl',
  posterurl: 'posterUrl',
  poster: 'posterUrl',
  coverurl: 'posterUrl',
  cover: 'posterUrl',
  coverimg: 'posterUrl',
  image: 'posterUrl',
  imageurl: 'posterUrl',
  海报: 'posterUrl',
  海报链接: 'posterUrl',
};

const CATEGORY_ALIASES: Record<string, Category> = {
  剧情: '剧情',
  科幻: '科幻',
  动作: '动作',
  动画: '动画',
  动漫: '动画',
  喜剧: '喜剧',
  悬疑: '悬疑',
  惊悚: '悬疑',
  犯罪: '犯罪',
  爱情: '爱情',
  奇幻: '奇幻',
  魔幻: '奇幻',
  战争: '战争',
  历史: '剧情',
  传记: '剧情',
  纪录片: '其他',
  其他: '其他',
};

const REGION_GROUP_ALIASES: Record<string, RegionGroup> = {
  华语: '华语',
  华语片: '华语',
  中国: '华语',
  欧美: '欧美',
  欧美片: '欧美',
  日韩: '日韩',
  日韩片: '日韩',
  其他地区: '其他地区',
  其他: '其他地区',
};

const STATUS_ALIASES: Record<string, MovieStatus> = {
  经典佳作: '经典佳作',
  经典: '经典佳作',
  佳作: '经典佳作',
  已上映: '经典佳作',
  classic: '经典佳作',
  院线热映: '院线热映',
  热映: '院线热映',
  在映: '院线热映',
  正在上映: '院线热映',
  showing: '院线热映',
};

/** 稳定的短哈希 ID：FNV-1a 32bit over UTF-8（与 Python 端算法一致）。 */
export function stableMovieId(platform: string, title: string, director: string): string {
  const bytes = new TextEncoder().encode(`${platform}|${title}|${director}`);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `mv_${hash.toString(36)}`;
}

export function cleanTitle(raw: string): string {
  return raw
    .replace(/[《》「」""]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTags(raw: string): string[] {
  if (!raw) return [];
  const normalized = raw.trim();
  const parts = normalized.includes('|')
    ? normalized.split('|')
    : normalized.split(/[,，;；、]/);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const tag = part.replace(/["'\s]/g, '').trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 4) break;
  }
  return sanitizeMovieTags(tags);
}

/**
 * RFC 4180 兼容的 CSV 解析：支持双引号包裹、引号内逗号 / 引号 / 换行，
 * 以及 `""` 转义，自动剥离 UTF-8 BOM，兼容 CRLF / LF。
 */
export function parseCsvRows(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];

    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char === '\r') {
      if (source[i + 1] === '\n') continue;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
}

function resolveHeader(rawHeader: string): keyof Movie | null {
  const cleaned = rawHeader.replace(/^\uFEFF/, '').replace(/[\s_\-()（）]/g, '').toLowerCase();
  return HEADER_ALIASES[cleaned] ?? HEADER_ALIASES[rawHeader.trim()] ?? null;
}

function normalizeCategory(value: string): Category {
  const key = value.trim();
  return CATEGORY_ALIASES[key] ?? CATEGORY_ALIASES[key.replace(/\s/g, '')] ?? '其他';
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[,，\s]/g, '').replace(/万$/, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join('|');
  return String(value).trim();
}

interface CoerceOutcome {
  movie?: Movie;
  error?: string;
}

function coerceMovie(raw: Record<string, unknown>): CoerceOutcome {
  const title = cleanTitle(textOf(raw.title));
  if (!title) return { error: '缺少片名 title' };

  const director = textOf(raw.director).replace(/\s+/g, ' ').trim();
  if (!director) return { error: `《${title}》缺少导演 director` };

  const platform = textOf(raw.platform);
  if (!platform) return { error: `《${title}》缺少平台 platform` };

  const regionGroupRaw = textOf(raw.regionGroup);
  const regionGroup =
    REGION_GROUP_ALIASES[regionGroupRaw] ?? REGION_GROUP_ALIASES[regionGroupRaw.toLowerCase()];
  if (!regionGroup) {
    return { error: `《${title}》制片大区「${regionGroupRaw || '空'}」无法识别（应为 华语/欧美/日韩/其他地区）` };
  }

  const category = normalizeCategory(textOf(raw.category));

  const tags = parseTags(textOf(raw.tags));
  if (tags.length === 0) return { error: `《${title}》缺少有效标签 tags` };

  const duration = toNumber(raw.duration);
  if (duration === null) return { error: `《${title}》片长 duration 非数字` };
  if (duration < 5 || duration > 400) {
    return { error: `《${title}》片长 ${duration} 分钟超出 5-400 范围` };
  }

  const rating = toNumber(raw.rating);
  if (rating === null) return { error: `《${title}》评分 rating 非数字` };
  if (rating < 0 || rating > 10) {
    return { error: `《${title}》评分 ${rating} 超出 0.0-10.0 范围` };
  }

  const reviewCount = toNumber(raw.reviewCount);
  if (reviewCount === null) return { error: `《${title}》评价人数 reviewCount 非数字` };
  if (reviewCount < 10 || reviewCount > 50_000_000) {
    return { error: `《${title}》评价人数 ${Math.round(reviewCount)} 超出 10-50,000,000 范围` };
  }

  const statusRaw = textOf(raw.status);
  const status = STATUS_ALIASES[statusRaw] ?? STATUS_ALIASES[statusRaw.toLowerCase()];
  if (!status) return { error: `《${title}》状态「${statusRaw || '空'}」无法识别（应为 经典佳作/院线热映）` };

  const releaseMonth = textOf(raw.releaseMonth);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(releaseMonth)) {
    return { error: `《${title}》上映年月「${releaseMonth || '空'}」需为 YYYY-MM` };
  }
  const releaseYearRaw = toNumber(raw.releaseYear);
  const releaseYear = releaseYearRaw === null ? Number(releaseMonth.slice(0, 4)) : Math.round(releaseYearRaw);

  const providedId = textOf(raw.id);
  const id = providedId || stableMovieId(platform, title, director);

  // ---- 可选字段兼容层：缺失时按确定性规则补齐，绝不报错 ----
  const seed = `${title}|${director}`;
  const wishCountRaw = toNumber(raw.wishCount);
  const boxOfficeRaw = toNumber(raw.boxOffice);
  const country = normalizeCountry(textOf(raw.country)) ?? defaultCountry(seed);

  return {
    movie: {
      id,
      title,
      director,
      platform: platform as Platform,
      regionGroup,
      category,
      tags,
      duration: Math.round(duration * 10) / 10,
      status,
      rating: Math.round(rating * 10) / 10,
      reviewCount: Math.round(reviewCount),
      releaseMonth,
      releaseYear,
      wishCount:
        wishCountRaw === null
          ? estimateWishCount(reviewCount, rating, seed)
          : Math.min(5_000_000, Math.max(100, Math.round(wishCountRaw))),
      boxOffice:
        boxOfficeRaw === null
          ? estimateBoxOffice(reviewCount, rating, category, seed)
          : Math.min(5_000_000, Math.max(10, Math.round(boxOfficeRaw))),
      country,
      movieUrl: ensureMovieUrl(textOf(raw.movieUrl), platform, title),
      posterUrl: sanitizePosterUrl(textOf(raw.posterUrl)),
      dimMovieId: textOf(raw.dimMovieId) || undefined,
      realRatingCount: toNumber(raw.realRatingCount) ?? undefined,
      realAvgRating: toNumber(raw.realAvgRating) ?? undefined,
      realRatingSum: toNumber(raw.realRatingSum) ?? undefined,
      mrRatingCount: toNumber(raw.mrRatingCount) ?? undefined,
      mrAvgRating: toNumber(raw.mrAvgRating) ?? undefined,
      mrRatingSum: toNumber(raw.mrRatingSum) ?? undefined,
    },
  };
}

interface RowSet {
  headers: Array<keyof Movie | null>;
  rows: string[][];
  lineOffset: number;
}

function extractRowsFromCsv(text: string): RowSet {
  const matrix = parseCsvRows(text);
  if (matrix.length === 0) {
    return { headers: [], rows: [], lineOffset: 0 };
  }
  const headers = matrix[0].map(resolveHeader);
  return { headers, rows: matrix.slice(1), lineOffset: 1 };
}

function buildImportResult(
  records: Array<{ raw: Record<string, unknown>; line: number }>,
  sourceName: string,
  format: 'csv' | 'json',
): ImportResult {
  const movies: Movie[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const { raw, line } of records) {
    const outcome = coerceMovie(raw);
    if (!outcome.movie) {
      skipped += 1;
      if (errors.length < 30) errors.push(`第 ${line} 行：${outcome.error}`);
      continue;
    }
    if (seen.has(outcome.movie.id)) {
      skipped += 1;
      if (errors.length < 30) errors.push(`第 ${line} 行：《${outcome.movie.title}》ID 重复，已跳过`);
      continue;
    }
    seen.add(outcome.movie.id);
    movies.push(outcome.movie);
  }

  if (errors.length === 30 && skipped > 30) {
    errors.push(`……其余 ${skipped - 30} 条脏数据已安全跳过`);
  }

  return {
    movies,
    total: records.length,
    imported: movies.length,
    skipped,
    errors,
    sourceName,
    format,
  };
}

export function importFromCsv(text: string, sourceName = 'custom.csv'): ImportResult {
  const { headers, rows, lineOffset } = extractRowsFromCsv(text);
  if (headers.length === 0 || headers.every((header) => header === null)) {
    return {
      movies: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['CSV 为空或表头不符合数据契约，请对照模板检查'],
      sourceName,
      format: 'csv',
    };
  }

  const records = rows.map((cells, index) => {
    const raw: Record<string, unknown> = {};
    headers.forEach((header, column) => {
      if (header) raw[header] = cells[column] ?? '';
    });
    return { raw, line: index + lineOffset + 1 };
  });

  return buildImportResult(records, sourceName, 'csv');
}

export function importFromJson(text: string, sourceName = 'custom.json'): ImportResult {
  let payload: unknown;
  try {
    payload = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return {
      movies: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['JSON 解析失败：文件不是合法 JSON'],
      sourceName,
      format: 'json',
    };
  }

  const list = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
      ? ((payload as { movies?: unknown; data?: unknown }).movies ??
        (payload as { data?: unknown }).data)
      : null;

  if (!Array.isArray(list)) {
    return {
      movies: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['JSON 顶层需为数组，或包含 movies / data 数组字段'],
      sourceName,
      format: 'json',
    };
  }

  const records = list.map((item, index) => {
    const source = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const raw: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
      const field = resolveHeader(key);
      if (field) raw[field] = value;
    }
    return { raw, line: index + 1 };
  });

  return buildImportResult(records, sourceName, 'json');
}

/** 海报链接清洗：补全协议、剔除占位图与 data URI，非法值返回 undefined */
export function sanitizePosterUrl(value: string): string | undefined {
  let url = value.trim();
  if (!url) return undefined;
  if (/^data:image/i.test(url)) return undefined;
  if (/default|no_cover|no_poster|placeholder|poster_placeholder/i.test(url)) return undefined;
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) return undefined;
  return url;
}

/**
 * 读取文件文本。部分手机浏览器 / 微信 X5 内核对 file.text() 支持不完整，
 * 返回空串或直接抛错，因此失败时降级为 FileReader。
 */
async function readFileText(file: File): Promise<string> {
  try {
    const text = await file.text();
    if (text && text.length > 0) return text;
    if (file.size === 0) return '';
  } catch {
    // 落入 FileReader 兜底
  }

  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'));
    reader.readAsText(file, 'utf-8');
  });
}

export async function importMovieFile(
  file: File,
  catalog: Movie[] = [],
): Promise<MovieFileImportResult> {
  const name = file.name.toLowerCase();
  let text: string;
  try {
    text = await readFileText(file);
  } catch {
    return {
      movies: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['文件读取失败，请检查文件是否损坏，或换个浏览器重试'],
      sourceName: file.name,
      format: 'csv',
    };
  }

  if (!text.trim()) {
    return {
      movies: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['文件内容为空，请选择包含数据的 CSV / JSON 文件'],
      sourceName: file.name,
      format: 'csv',
    };
  }

  if (name.endsWith('.json')) return importFromJson(text, file.name);

  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
  // 4 列 TSV 原始评分日志：.tsv 直接按日志解析；.txt 若首行恰为 4 列制表符分隔也按日志解析
  if (name.endsWith('.tsv')) return importFromRatingsLog(text, file.name, catalog);
  if (name.endsWith('.txt') && firstLine.split('\t').length === 4) {
    return importFromRatingsLog(text, file.name, catalog);
  }

  if (name.endsWith('.csv') || name.endsWith('.txt')) return importFromCsv(text, file.name);

  return {
    movies: [],
    total: 0,
    imported: 0,
    skipped: 0,
    errors: ['仅支持 .json / .csv / .tsv（4 列评分日志）格式文件'],
    sourceName: file.name,
    format: 'csv',
  };
}

export interface MovieFileImportResult extends ImportResult {
  /** 4 列原始评分日志导入时附带的前端等价 MapReduce 结果 */
  pipeline?: FrontendPipelineResult;
}

/**
 * 导入 4 列原始评分日志（用户ID\t电影ID\t评分\t评分时间）：
 * 执行等价 Map -> Reduce -> Filter(<10) -> TOP 10，并把聚合结果回填为当前数据集。
 */
export function importFromRatingsLog(
  text: string,
  sourceName: string,
  catalog: Movie[] = [],
): MovieFileImportResult {
  const pipeline = runRatingsLogPipeline(text, sourceName, catalog);
  if (pipeline.movies.length === 0) {
    return {
      movies: [],
      total: pipeline.realLogRows,
      imported: 0,
      skipped: pipeline.invalidRows || pipeline.realLogRows,
      errors: [
        '未解析到有效的 4 列评分日志，请确认每行格式为：用户ID\\t电影ID\\t评分(1-10)\\t评分时间(YYYY-MM-DD)',
      ],
      sourceName,
      format: 'tsv',
      pipeline,
    };
  }
  return {
    movies: pipeline.movies,
    total: pipeline.realLogRows,
    imported: pipeline.movies.length,
    skipped: pipeline.invalidRows,
    errors: [],
    sourceName,
    format: 'tsv',
    pipeline,
  };
}

export interface MoviePayloadValidation {
  movies: Movie[];
  invalid: number;
  total: number;
}

/**
 * 远程 / 内置 JSON 载荷的强 Schema 校验：
 * 复用导入器的字段转换与数值范围校验，逐条过滤脏数据并统计非法条数，
 * 可有效拦截 HTML 错误页、空数组与脏结构，避免看板白屏。
 */
export function validateMoviePayload(payload: unknown): MoviePayloadValidation {
  const list: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
      ? (() => {
          const record = payload as { movies?: unknown; data?: unknown };
          if (Array.isArray(record.movies)) return record.movies;
          if (Array.isArray(record.data)) return record.data;
          return [];
        })()
      : [];

  const movies: Movie[] = [];
  const seen = new Set<string>();
  let invalid = 0;

  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      invalid += 1;
      continue;
    }
    const outcome = coerceMovie(entry as Record<string, unknown>);
    if (!outcome.movie || seen.has(outcome.movie.id)) {
      invalid += 1;
      continue;
    }
    seen.add(outcome.movie.id);
    movies.push(outcome.movie);
  }

  return { movies, invalid, total: list.length };
}

/* --------------------------- CSV 导出 --------------------------- */

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function toCsv(movies: Movie[]): string {
  const header = CSV_HEADERS.join(',');
  const lines = movies.map((movie) =>
    CSV_HEADERS.map((field) => {
      const value = field === 'tags' ? movie.tags.join('|') : String(movie[field] ?? '');
      return escapeCsvCell(value);
    }).join(','),
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function downloadJson(filename: string, data: unknown): void {
  downloadTextFile(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
}

/** 供表格使用的默认排序 */
export const DEFAULT_SORT: { key: SortKey; order: 'asc' | 'desc' } = {
  key: 'rating',
  order: 'desc',
};
