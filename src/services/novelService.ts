import builtinNovelsRaw from '../data/novels.json';
import builtinMetaRaw from '../data/dataset_meta.json';
import builtinSnapshotRaw from '../data/snapshot_diff.json';
import type { DatasetMeta, Novel, NovelLoadResult, SnapshotDiff, SnapshotDiffItem } from '../types/novel';
import { validateNovelPayload } from '../utils/fileImport';

/** 页面热配置的 localStorage key：优先级高于构建期环境变量。 */
export const REMOTE_URL_STORAGE_KEY = 'web_novel_remote_url';
export const DEFAULT_TIMEOUT_MS = 6000;
const MIN_TIMEOUT_MS = 1500;
const MAX_TIMEOUT_MS = 30000;

const BUILTIN_NOVELS = builtinNovelsRaw as unknown as Novel[];
const BUILTIN_META = builtinMetaRaw as unknown as DatasetMeta;
const BUILTIN_SNAPSHOT = builtinSnapshotRaw as unknown as SnapshotDiff;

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

/**
 * 远程地址读取优先级：
 * localStorage(web_novel_remote_url) -> import.meta.env.VITE_REMOTE_NOVELS_URL -> 空（内置数据）。
 */
export function getRemoteUrl(): string {
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(REMOTE_URL_STORAGE_KEY);
      if (stored && stored.trim()) return stored.trim();
    } catch {
      // localStorage 不可用时静默回退到环境变量
    }
  }
  return getEnvRemoteUrl();
}

/** 保存页面热配置；返回归一化后的地址。 */
export function saveRemoteUrl(url: string): string {
  const normalized = url.trim();
  if (typeof window !== 'undefined') {
    try {
      if (normalized) window.localStorage.setItem(REMOTE_URL_STORAGE_KEY, normalized);
      else window.localStorage.removeItem(REMOTE_URL_STORAGE_KEY);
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

/** 基于 novels.json 同目录推导 dataset_meta.json / snapshot_diff.json 地址。 */
export function deriveSiblingUrl(novelsUrl: string, filename: string): string {
  try {
    const url = new URL(novelsUrl);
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
  return `${url}${separator}_t=${Date.now()}`;
}

async function fetchJson(url: string, timeoutMs: number, forceRefresh: boolean): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(forceRefresh ? withCacheBuster(url) : url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: forceRefresh ? 'no-store' : 'default',
      mode: 'cors',
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const text = (await response.text()).replace(/^\uFEFF/, '');
    if (text.trimStart().startsWith('<')) {
      throw new Error('返回内容为 HTML 页面（可能是错误页或跨域拦截）');
    }
    try {
      return JSON.parse(text);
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
    'currentReadingCount',
    'previousReadingCount',
    'deltaReadingCount',
    'deltaPercent',
    'rankDelta',
  ] as const;
  if (numberFields.some((field) => asNumber(value[field]) === null)) return null;
  if (typeof value.id !== 'string' || typeof value.title !== 'string' || typeof value.author !== 'string') {
    return null;
  }
  const changeType = value.changeType;
  if (changeType !== 'new_entry' && changeType !== 'surging' && changeType !== 'dropped') return null;

  return {
    id: value.id,
    title: value.title,
    author: value.author,
    platform: String(value.platform ?? ''),
    channel: String(value.channel ?? ''),
    category: String(value.category ?? ''),
    changeType,
    currentReadingCount: Number(value.currentReadingCount),
    previousReadingCount: Number(value.previousReadingCount),
    deltaReadingCount: Number(value.deltaReadingCount),
    deltaPercent: Number(value.deltaPercent),
    currentRank: asNumber(value.currentRank),
    previousRank: asNumber(value.previousRank),
    rankDelta: Number(value.rankDelta),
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

function synthesizeMeta(novels: Novel[]): DatasetMeta {
  const counts = new Map<string, number>();
  for (const novel of novels) {
    counts.set(novel.platform, (counts.get(novel.platform) ?? 0) + 1);
  }
  return {
    generatedAt: new Date().toISOString(),
    totalRecords: novels.length,
    sources: Array.from(counts.entries())
      .map(([sourceId, count]) => ({ sourceId, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/** 内置演示数据（构建期打包，零网络依赖，作为永久兜底）。 */
export function loadLocalDataset(): NovelLoadResult {
  return {
    novels: BUILTIN_NOVELS,
    meta: BUILTIN_META,
    snapshotDiff: BUILTIN_SNAPSHOT,
    sourceMode: 'local-default',
    sourceUrl: null,
    loadedAt: Date.now(),
  };
}

function fallbackResult(sourceUrl: string, fallbackReason: string): NovelLoadResult {
  return {
    novels: BUILTIN_NOVELS,
    meta: BUILTIN_META,
    snapshotDiff: BUILTIN_SNAPSHOT,
    sourceMode: 'local-fallback',
    sourceUrl,
    loadedAt: Date.now(),
    fallbackReason,
  };
}

export interface LoadNovelsOptions {
  /** 跳过缓存并重新拉取（附带时间戳参数，规避 CDN 缓存） */
  forceRefresh?: boolean;
  /** 请求超时（毫秒），默认 6000ms */
  timeoutMs?: number;
}

/**
 * 远程动态拉取 + 自动降级：
 * 1) 未配置地址时直接返回内置数据（不发任何网络请求）；
 * 2) 仅 http/https 合法地址可发起请求，离线环境立即短路降级；
 * 3) AbortController 超时熔断，novels.json 走强 Schema 校验；
 * 4) 元信息与异动快照独立非阻塞拉取，失败不影响主数据；
 * 5) 任意主数据异常均无缝降级到内置数据并附带中文原因。
 */
export async function loadNovels(options: LoadNovelsOptions = {}): Promise<NovelLoadResult> {
  const url = getRemoteUrl();
  const timeoutMs = clampTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const forceRefresh = options.forceRefresh === true;

  if (!url) return loadLocalDataset();

  if (!isRemoteUrl(url)) {
    return fallbackResult(url, '远程地址不是合法的 http/https 链接，已回退到内置演示数据');
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return fallbackResult(url, '当前设备处于离线状态，已回退到内置演示数据');
  }

  try {
    const outcome = validateNovelPayload(await fetchJson(url, timeoutMs, forceRefresh));
    if (outcome.total === 0) {
      throw new Error('远程 novels.json 为空或顶层不是数组');
    }
    if (outcome.novels.length === 0) {
      throw new Error('远程数据未通过 12 字段契约校验');
    }

    const metaUrl = getEnvMetaUrl() || deriveSiblingUrl(url, 'dataset_meta.json');
    const snapshotUrl = deriveSiblingUrl(url, 'snapshot_diff.json');

    let meta: DatasetMeta | null = null;
    try {
      meta = metaUrl ? validateMeta(await fetchJson(metaUrl, timeoutMs, forceRefresh)) : null;
    } catch {
      meta = null;
    }

    let snapshotDiff: SnapshotDiff | null = null;
    try {
      snapshotDiff = snapshotUrl
        ? validateSnapshot(await fetchJson(snapshotUrl, timeoutMs, forceRefresh))
        : null;
    } catch {
      snapshotDiff = null;
    }

    return {
      novels: outcome.novels,
      meta: meta ?? synthesizeMeta(outcome.novels),
      snapshotDiff,
      sourceMode: 'remote',
      sourceUrl: url,
      loadedAt: Date.now(),
    };
  } catch (error) {
    return fallbackResult(url, `远程数据不可用（${errorText(error)}），已自动降级到内置数据`);
  }
}

export const novelService = {
  loadNovels,
  loadLocalDataset,
  getRemoteUrl,
  saveRemoteUrl,
  clearRemoteUrl,
  isRemoteUrl,
  deriveSiblingUrl,
  builtinNovels: BUILTIN_NOVELS,
  builtinMeta: BUILTIN_META,
  builtinSnapshot: BUILTIN_SNAPSHOT,
};

export default novelService;
