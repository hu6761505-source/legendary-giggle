import builtinMoviesRaw from '../data/fallback_movies.json';
import type { DatasetMeta, Movie, MovieLoadResult, SnapshotDiff, SnapshotDiffItem } from '../types/movie';
import { validateMoviePayload } from '../utils/fileImport';
import { sanitizeMovieTags } from '../utils/analytics';

/** 页面热配置的 localStorage key：优先级高于构建期环境变量。 */
export const REMOTE_URL_STORAGE_KEY = 'web_movie_remote_url';
export const DEFAULT_TIMEOUT_MS = 15000;
const MIN_TIMEOUT_MS = 1500;
const MAX_TIMEOUT_MS = 30000;

/**
 * 内置兜底数据：只打包约 100 条精简样本（src/data/fallback_movies.json），
 * 完整数据集改为运行时异步加载 public/data/movies.json，避免大 JSON 拖慢首屏。
 * 这里统一走一遍契约校验，顺带补齐省略的 movieUrl 并清洗 posterUrl。
 */
function normalizeBuiltin(raw: unknown): Movie[] {
  try {
    const outcome = validateMoviePayload(raw);
    if (outcome.movies.length > 0) return outcome.movies;
  } catch {
    // 校验异常时退回原始数据，保证页面始终有内容
  }
  return (raw as Movie[]) ?? [];
}

const BUILTIN_NOVELS = normalizeBuiltin(builtinMoviesRaw);
const BUILTIN_META = synthesizeMeta(BUILTIN_NOVELS);

type EnvMap = Record<string, string | boolean | undefined>;

function envString(key: string): string {
  const value = (import.meta.env as unknown as EnvMap)[key];
  return typeof value === 'string' ? value.trim() : '';
}

function clampTimeout(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(value)));
}

export function getEnvRemoteUrl(): string {
  return envString('VITE_REMOTE_NOVELS_URL');
}

export function getEnvMetaUrl(): string {
  return envString('VITE_REMOTE_META_URL');
}

/** 只读取用户在页面上热配置的地址（localStorage）。 */
export function getStoredRemoteUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(REMOTE_URL_STORAGE_KEY);
      if (stored && stored.trim()) return stored.trim();
    } catch {
      // localStorage 不可用时视为未配置
    }
  }
  return '';
}

/** 仅在当前标签页会话内生效的标记：自定义数据源需要显式应用才会启用。 */
export const REMOTE_URL_SESSION_KEY = 'web_movie_remote_active';

/** 页面热配置地址优先于构建期环境变量；实际数据候选顺序见 loadMovies。 */
export function getRemoteUrl(): string {
  return getStoredRemoteUrl() || getEnvRemoteUrl();
}

/** 自定义数据源是否在本次会话中被显式启用。 */
export function isRemoteUrlActive(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(REMOTE_URL_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 实际参与加载的自定义地址：
 * 站内数据始终优先，历史配置只有在本会话点击「应用」后才接管，避免旧地址长期覆盖线上数据。
 */
export function getActiveRemoteUrl(): string {
  return isRemoteUrlActive() ? getStoredRemoteUrl() : '';
}

/**
 * 同域完整数据集地址：public/data/movies.json 构建后位于站点 /data/ 下。
 * 返回绝对 URL，便于复用 isRemoteUrl / deriveSiblingUrl 的现有实现。
 */
export function getSameOriginDataUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const base = (import.meta.env.BASE_URL as string | undefined) ?? '/';
    return new URL(`${base}data/movies.json`, window.location.origin).href;
  } catch {
    return '';
  }
}

/** 官方分享链接只展示站内数据集，避免微信沿用自身保存的旧远程地址。 */
export function isOfficialShareRequest(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('source') === 'official';
}

/** 保存页面热配置；返回归一化后的地址。 */
export function saveRemoteUrl(url: string): string {
  const normalized = url.trim();
  if (typeof window !== 'undefined') {
    try {
      if (normalized) {
        window.localStorage.setItem(REMOTE_URL_STORAGE_KEY, normalized);
        window.sessionStorage.setItem(REMOTE_URL_SESSION_KEY, '1');
      } else {
        window.localStorage.removeItem(REMOTE_URL_STORAGE_KEY);
        window.sessionStorage.removeItem(REMOTE_URL_SESSION_KEY);
      }
    } catch {
      // 隐私模式下写入失败时忽略，仅本次会话生效
    }
  }
  return normalized;
}

export function clearRemoteUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(REMOTE_URL_STORAGE_KEY);
    window.sessionStorage.removeItem(REMOTE_URL_SESSION_KEY);
  } catch {
    // 忽略写入异常
  }
}

/** 仅允许 http / https 的远程地址。 */
export function isRemoteUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 基于 movies.json 同目录推导 dataset_meta.json / snapshot_diff.json 地址。 */
export function deriveSiblingUrl(moviesUrl: string, filename: string): string {
  try {
    const url = new URL(moviesUrl);
    url.pathname = url.pathname.replace(/[^/]*$/, filename);
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

function withCacheBuster(url: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}t=${Date.now()}`;
}

interface FetchedJson {
  data: unknown;
  /** 响应头 Last-Modified（毫秒），用于远端缺少 dataset_meta.json 时推导数据生成时间 */
  lastModified: number | null;
}

function parseLastModified(response: Response): number | null {
  const header = response.headers.get('Last-Modified');
  if (!header) return null;
  const parsed = Date.parse(header);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchJson(url: string, timeoutMs: number): Promise<FetchedJson> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 每次都附加防缓存参数并禁用浏览器缓存，杜绝 CDN / WebView 复用旧 JSON。
    const response = await fetch(withCacheBuster(url), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
      mode: 'cors',
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const lastModified = parseLastModified(response);
    const text = (await response.text()).replace(/^\uFEFF/, '');
    if (text.trimStart().startsWith('<')) {
      throw new Error('返回内容为 HTML 页面（可能是错误页或跨域拦截）');
    }
    try {
      return { data: JSON.parse(text), lastModified };
    } catch {
      throw new Error('响应内容不是合法 JSON');
    }
  } finally {
    window.clearTimeout(timer);
  }
}

function errorText(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return '请求超时';
  if (error instanceof Error) {
    if (error.name === 'AbortError') return '请求超时';
    if (error instanceof TypeError) return '网络异常或跨域被拦截';
    return error.message;
  }
  return '未知错误';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function validateMeta(value: unknown): DatasetMeta | null {
  if (!isRecord(value)) return null;
  const { generatedAt, totalRecords, sources } = value;
  if (typeof generatedAt !== 'string' || typeof totalRecords !== 'number') return null;
  if (!Array.isArray(sources)) return null;
  const parsed = sources.filter(
    (item): item is { sourceId: string; count: number } =>
      isRecord(item) && typeof item.sourceId === 'string' && typeof item.count === 'number',
  );
  if (parsed.length !== sources.length) return null;
  return { generatedAt, totalRecords, sources: parsed };
}

function validateDiffItem(value: unknown): SnapshotDiffItem | null {
  if (!isRecord(value)) return null;
  const numberFields = [
    'currentReviewCount',
    'previousReviewCount',
    'deltaReviewCount',
    'deltaPercent',
    'rankDelta',
  ] as const;
  if (numberFields.some((field) => asNumber(value[field]) === null)) return null;
  if (typeof value.id !== 'string' || typeof value.title !== 'string' || typeof value.director !== 'string') {
    return null;
  }
  const changeType = value.changeType;
  if (changeType !== 'new_entry' && changeType !== 'surging' && changeType !== 'dropped') return null;

  return {
    id: value.id,
    title: value.title,
    director: value.director,
    platform: String(value.platform ?? ''),
    regionGroup: String(value.regionGroup ?? ''),
    category: String(value.category ?? ''),
    changeType,
    currentReviewCount: Number(value.currentReviewCount),
    previousReviewCount: Number(value.previousReviewCount),
    deltaReviewCount: Number(value.deltaReviewCount),
    deltaPercent: Number(value.deltaPercent),
    currentRank: asNumber(value.currentRank),
    previousRank: asNumber(value.previousRank),
    rankDelta: Number(value.rankDelta),
    posterUrl: typeof value.posterUrl === 'string' && value.posterUrl ? value.posterUrl : undefined,
  } as SnapshotDiffItem;
}

function validateSnapshot(value: unknown): SnapshotDiff | null {
  if (!isRecord(value)) return null;
  if (typeof value.hasBaseline !== 'boolean' || typeof value.currentAt !== 'string') return null;
  if (value.baselineAt !== null && typeof value.baselineAt !== 'string') return null;
  if (!isRecord(value.summary)) return null;
  const summary = value.summary;
  if (
    asNumber(summary.newCount) === null ||
    asNumber(summary.surgingCount) === null ||
    asNumber(summary.droppedCount) === null ||
    asNumber(summary.retainedCount) === null
  ) {
    return null;
  }
  const arrays = [value.newEntries, value.surging, value.dropped];
  if (arrays.some((list) => !Array.isArray(list))) return null;

  const parseList = (list: unknown[]): SnapshotDiffItem[] =>
    list.map(validateDiffItem).filter((item): item is SnapshotDiffItem => item !== null);

  return {
    hasBaseline: value.hasBaseline,
    baselineAt: value.baselineAt as string | null,
    currentAt: value.currentAt,
    summary: {
      newCount: Number(summary.newCount),
      surgingCount: Number(summary.surgingCount),
      droppedCount: Number(summary.droppedCount),
      retainedCount: Number(summary.retainedCount),
    },
    newEntries: parseList(value.newEntries as unknown[]),
    surging: parseList(value.surging as unknown[]),
    dropped: parseList(value.dropped as unknown[]),
  };
}

function synthesizeMeta(movies: Movie[], generatedAt = ''): DatasetMeta {
  const counts = new Map<string, number>();
  for (const movie of movies) {
    counts.set(movie.platform, (counts.get(movie.platform) ?? 0) + 1);
  }
  return {
    generatedAt,
    totalRecords: movies.length,
    sources: Array.from(counts.entries())
      .map(([sourceId, count]) => ({ sourceId, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/** 内置演示数据（构建期打包，零网络依赖，作为永久兜底）。 */
export function loadLocalDataset(): MovieLoadResult {
  return {
    movies: BUILTIN_NOVELS,
    meta: BUILTIN_META,
    snapshotDiff: null,
    sourceMode: 'local-default',
    sourceUrl: null,
    loadedAt: Date.now(),
  };
}

function fallbackResult(sourceUrl: string, fallbackReason: string): MovieLoadResult {
  return {
    movies: BUILTIN_NOVELS,
    meta: BUILTIN_META,
    snapshotDiff: null,
    sourceMode: 'local-fallback',
    sourceUrl,
    loadedAt: Date.now(),
    fallbackReason,
  };
}

export interface LoadMoviesOptions {
  /** 保留字段：当前所有请求均强制绕过缓存，传入与否行为一致 */
  forceRefresh?: boolean;
  /** 请求超时（毫秒），默认 15000ms；移动网络下载 MB 级 JSON 需要更宽裕的窗口 */
  timeoutMs?: number;
}

/** 拉取并校验单个候选地址，附带同目录的元信息与异动快照。 */
async function fetchDataset(
  url: string,
  timeoutMs: number,
): Promise<MovieLoadResult> {
  const payload = await fetchJson(url, timeoutMs);
  const outcome = validateMoviePayload(payload.data);
  if (outcome.total === 0) {
    throw new Error('movies.json 为空或顶层不是数组');
  }
  if (outcome.movies.length === 0) {
    throw new Error('数据未通过字段契约校验');
  }

  const movies = outcome.movies.map((movie) => ({
    ...movie,
    tags: sanitizeMovieTags(movie.tags),
  }));

  const metaUrl = getEnvMetaUrl() || deriveSiblingUrl(url, 'dataset_meta.json');
  const snapshotUrl = deriveSiblingUrl(url, 'snapshot_diff.json');

  let meta: DatasetMeta | null = null;
  try {
    meta = metaUrl ? validateMeta((await fetchJson(metaUrl, timeoutMs)).data) : null;
  } catch {
    meta = null;
  }

  let snapshotDiff: SnapshotDiff | null = null;
  try {
    snapshotDiff = snapshotUrl
      ? validateSnapshot((await fetchJson(snapshotUrl, timeoutMs)).data)
      : null;
  } catch {
    snapshotDiff = null;
  }

  // 远端缺少 dataset_meta.json 时，用 movies.json 的 Last-Modified 推导数据生成时间；
  // 两者都没有则留空，绝不回退到本地写死的旧时间。
  const fallbackGeneratedAt = payload.lastModified
    ? new Date(payload.lastModified).toISOString()
    : '';

  return {
    movies,
    meta: meta ?? synthesizeMeta(movies, fallbackGeneratedAt),
    snapshotDiff,
    sourceMode: 'remote',
    sourceUrl: url,
    loadedAt: Date.now(),
  };
}

/**
 * 数据加载优先级（逐级回退，任一成功即返回）：
 * 1) 官方分享链接（source=official）强制使用同域数据；
 * 2) 部会话中显式「应用」过的自定义地址（历史配置不再自动接管）；
 * 3) 同域 /data/movies.json —— 默认路径，完整数据不再打进 JS 主包；
 * 4) 构建期 VITE_REMOTE_NOVELS_URL；
 * 5) 全部失败时回退到内置的约 100 条精简样本，并附带中文原因。
 */
export async function loadMovies(options: LoadMoviesOptions = {}): Promise<MovieLoadResult> {
  const timeoutMs = clampTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const stored = isOfficialShareRequest() ? '' : getActiveRemoteUrl();

  const candidates = stored
    ? [stored]
    : [...new Set([getSameOriginDataUrl(), getEnvRemoteUrl()].filter(Boolean))];

  if (candidates.length === 0) return loadLocalDataset();

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return fallbackResult(candidates[0], '当前设备处于离线状态，已回退到内置精简数据');
  }

  let lastError = '';
  for (const url of candidates) {
    if (!isRemoteUrl(url)) {
      lastError = '数据地址不是合法的 http/https 链接';
      continue;
    }
    try {
      return await fetchDataset(url, timeoutMs);
    } catch (error) {
      lastError = errorText(error);
    }
  }

  return fallbackResult(
    candidates[0],
    `在线数据不可用（${lastError || '未知原因'}），已自动降级到内置精简数据`,
  );
}

export const movieService = {
  loadMovies,
  loadLocalDataset,
  getRemoteUrl,
  saveRemoteUrl,
  clearRemoteUrl,
  isRemoteUrl,
  deriveSiblingUrl,
  builtinMovies: BUILTIN_NOVELS,
  builtinMeta: BUILTIN_META,
  builtinSnapshot: null,
};

export default movieService;
