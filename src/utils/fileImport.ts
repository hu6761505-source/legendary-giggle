import type {
  Category,
  Channel,
  ImportResult,
  Novel,
  NovelStatus,
  Platform,
  SortKey,
} from '../types/novel';
import {
  buildBookUrl,
  defaultRegion,
  ensureBookUrl,
  estimateMonthlyTickets,
  estimateSubscriptions,
  normalizeProvince,
} from './derive';

export const CSV_HEADERS: Array<keyof Novel> = [
  'id',
  'title',
  'author',
  'platform',
  'channel',
  'category',
  'tags',
  'wordCount',
  'status',
  'rating',
  'readingCount',
  'publishMonth',
  'subscriptions',
  'monthlyTickets',
  'region',
  'bookUrl',
  'coverUrl',
];

const HEADER_ALIASES: Record<string, keyof Novel> = {
  id: 'id',
  novelid: 'id',
  novel_id: 'id',
  编号: 'id',
  书籍id: 'id',
  title: 'title',
  name: 'title',
  书名: 'title',
  作品名: 'title',
  author: 'author',
  writer: 'author',
  作者: 'author',
  platform: 'platform',
  平台: 'platform',
  来源: 'platform',
  来源平台: 'platform',
  channel: 'channel',
  频道: 'channel',
  分类频道: 'channel',
  category: 'category',
  genre: 'category',
  题材: 'category',
  分类: 'category',
  类型: 'category',
  tags: 'tags',
  tag: 'tags',
  标签: 'tags',
  wordcount: 'wordCount',
  word_count: 'wordCount',
  字数: 'wordCount',
  '字数(万字)': 'wordCount',
  万字: 'wordCount',
  status: 'status',
  状态: 'status',
  连载状态: 'status',
  rating: 'rating',
  score: 'rating',
  评分: 'rating',
  得分: 'rating',
  readingcount: 'readingCount',
  reading_count: 'readingCount',
  在读人数: 'readingCount',
  热度: 'readingCount',
  阅读量: 'readingCount',
  publishmonth: 'publishMonth',
  publish_month: 'publishMonth',
  上架月份: 'publishMonth',
  上架时间: 'publishMonth',
  月份: 'publishMonth',
  subscriptions: 'subscriptions',
  subscribers: 'subscriptions',
  订阅: 'subscriptions',
  订阅人数: 'subscriptions',
  订阅数: 'subscriptions',
  monthlytickets: 'monthlyTickets',
  tickets: 'monthlyTickets',
  月票: 'monthlyTickets',
  月票数: 'monthlyTickets',
  region: 'region',
  province: 'region',
  area: 'region',
  地域: 'region',
  省份: 'region',
  地区: 'region',
  所属地域: 'region',
  受众地域: 'region',
  bookurl: 'bookUrl',
  booklink: 'bookUrl',
  url: 'bookUrl',
  link: 'bookUrl',
  链接: 'bookUrl',
  作品链接: 'bookUrl',
  详情页: 'bookUrl',
  coverurl: 'coverUrl',
  cover: 'coverUrl',
  coverimg: 'coverUrl',
  image: 'coverUrl',
  imageurl: 'coverUrl',
  封面: 'coverUrl',
  封面链接: 'coverUrl',
  封面图: 'coverUrl',
  书封: 'coverUrl',
};

const CATEGORY_ALIASES: Record<string, Category> = {
  玄幻: '玄幻',
  仙侠: '玄幻',
  奇幻: '玄幻',
  都市: '都市脑洞',
  都市脑洞: '都市脑洞',
  脑洞: '都市脑洞',
  都市异能: '都市脑洞',
  末世: '末世科幻',
  科幻: '末世科幻',
  末世科幻: '末世科幻',
  悬疑: '悬疑灵异',
  灵异: '悬疑灵异',
  悬疑灵异: '悬疑灵异',
  惊悚: '悬疑灵异',
  无限流: '无限流',
  无限: '无限流',
  古言: '古言',
  古代言情: '古言',
  宫斗: '古言',
  轻小说: '轻小说',
  二次元: '轻小说',
  历史: '历史架空',
  历史架空: '历史架空',
  架空历史: '历史架空',
  其他: '其他',
};

const CHANNEL_ALIASES: Record<string, Channel> = {
  男频: '男频',
  男生: '男频',
  男: '男频',
  male: '男频',
  女频: '女频',
  女生: '女频',
  女: '女频',
  female: '女频',
};

const STATUS_ALIASES: Record<string, NovelStatus> = {
  连载中: '连载中',
  连载: '连载中',
  未完: '连载中',
  未完本: '连载中',
  ongoing: '连载中',
  已完结: '已完结',
  完结: '已完结',
  完本: '已完结',
  已完本: '已完结',
  finished: '已完结',
  completed: '已完结',
};

/** 稳定的短哈希 ID：FNV-1a 32bit over UTF-8（与 Python 端算法一致）。 */
export function stableNovelId(platform: string, title: string, author: string): string {
  const bytes = new TextEncoder().encode(`${platform}|${title}|${author}`);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `nv_${hash.toString(36)}`;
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
  return tags;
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

function resolveHeader(rawHeader: string): keyof Novel | null {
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
  novel?: Novel;
  error?: string;
}

function coerceNovel(raw: Record<string, unknown>): CoerceOutcome {
  const title = cleanTitle(textOf(raw.title));
  if (!title) return { error: '缺少书名 title' };

  const author = textOf(raw.author).replace(/\s+/g, '');
  if (!author) return { error: `《${title}》缺少作者 author` };

  const platform = textOf(raw.platform);
  if (!platform) return { error: `《${title}》缺少平台 platform` };

  const channelRaw = textOf(raw.channel);
  const channel = CHANNEL_ALIASES[channelRaw] ?? CHANNEL_ALIASES[channelRaw.toLowerCase()];
  if (!channel) return { error: `《${title}》频道「${channelRaw || '空'}」无法识别` };

  const category = normalizeCategory(textOf(raw.category));

  const tags = parseTags(textOf(raw.tags));
  if (tags.length === 0) return { error: `《${title}》缺少有效标签 tags` };

  const wordCount = toNumber(raw.wordCount);
  if (wordCount === null) return { error: `《${title}》字数 wordCount 非数字` };
  if (wordCount < 5 || wordCount > 300) {
    return { error: `《${title}》字数 ${wordCount} 万字超出 5-300 范围` };
  }

  const rating = toNumber(raw.rating);
  if (rating === null) return { error: `《${title}》评分 rating 非数字` };
  if (rating < 6.5 || rating > 9.8) {
    return { error: `《${title}》评分 ${rating} 超出 6.5-9.8 范围` };
  }

  const readingCount = toNumber(raw.readingCount);
  if (readingCount === null) return { error: `《${title}》在读人数 readingCount 非数字` };
  if (readingCount < 5000 || readingCount > 1200000) {
    return { error: `《${title}》在读人数 ${Math.round(readingCount)} 超出 5,000-1,200,000 范围` };
  }

  const statusRaw = textOf(raw.status);
  const status = STATUS_ALIASES[statusRaw] ?? STATUS_ALIASES[statusRaw.toLowerCase()];
  if (!status) return { error: `《${title}》状态「${statusRaw || '空'}」无法识别` };

  const publishMonth = textOf(raw.publishMonth);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(publishMonth)) {
    return { error: `《${title}》上架月份「${publishMonth || '空'}」需为 YYYY-MM` };
  }

  const providedId = textOf(raw.id);
  const id = providedId || stableNovelId(platform, title, author);

  // ---- 新增字段兼容层：旧版 12 字段数据按确定性规则补齐，绝不报错 ----
  const seed = `${title}|${author}`;
  const subscriptionsRaw = toNumber(raw.subscriptions);
  const ticketsRaw = toNumber(raw.monthlyTickets);

  return {
    novel: {
      id,
      title,
      author,
      platform: platform as Platform,
      channel,
      category,
      tags,
      wordCount: Math.round(wordCount * 10) / 10,
      status,
      rating: Math.round(rating * 10) / 10,
      readingCount: Math.round(readingCount),
      publishMonth,
      subscriptions:
        subscriptionsRaw === null
          ? estimateSubscriptions(readingCount, rating, seed)
          : Math.min(350_000, Math.max(1_000, Math.round(subscriptionsRaw))),
      monthlyTickets:
        ticketsRaw === null
          ? estimateMonthlyTickets(readingCount, rating, category, seed)
          : Math.min(180_000, Math.max(500, Math.round(ticketsRaw))),
      region: normalizeProvince(textOf(raw.region)) ?? defaultRegion(seed),
      bookUrl: ensureBookUrl(textOf(raw.bookUrl), platform, title),
      coverUrl: sanitizeCoverUrl(textOf(raw.coverUrl)),
    },
  };
}

interface RowSet {
  headers: Array<keyof Novel | null>;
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
  const novels: Novel[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const { raw, line } of records) {
    const outcome = coerceNovel(raw);
    if (!outcome.novel) {
      skipped += 1;
      if (errors.length < 30) errors.push(`第 ${line} 行：${outcome.error}`);
      continue;
    }
    if (seen.has(outcome.novel.id)) {
      skipped += 1;
      if (errors.length < 30) errors.push(`第 ${line} 行：《${outcome.novel.title}》ID 重复，已跳过`);
      continue;
    }
    seen.add(outcome.novel.id);
    novels.push(outcome.novel);
  }

  if (errors.length === 30 && skipped > 30) {
    errors.push(`……其余 ${skipped - 30} 条脏数据已安全跳过`);
  }

  return {
    novels,
    total: records.length,
    imported: novels.length,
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
      novels: [],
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
      novels: [],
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
      ? ((payload as { novels?: unknown; data?: unknown }).novels ??
        (payload as { data?: unknown }).data)
      : null;

  if (!Array.isArray(list)) {
    return {
      novels: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['JSON 顶层需为数组，或包含 novels / data 数组字段'],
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

/** 封面链接清洗：补全协议、剔除占位图与 data URI，非法值返回 undefined */
export function sanitizeCoverUrl(value: string): string | undefined {
  let url = value.trim();
  if (!url) return undefined;
  if (/^data:image/i.test(url)) return undefined;
  if (/default|no_cover|placeholder/i.test(url)) return undefined;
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

export async function importNovelFile(file: File): Promise<ImportResult> {
  const name = file.name.toLowerCase();
  let text: string;
  try {
    text = await readFileText(file);
  } catch {
    return {
      novels: [],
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
      novels: [],
      total: 0,
      imported: 0,
      skipped: 0,
      errors: ['文件内容为空，请选择包含数据的 CSV / JSON 文件'],
      sourceName: file.name,
      format: 'csv',
    };
  }

  if (name.endsWith('.json')) return importFromJson(text, file.name);
  if (name.endsWith('.csv') || name.endsWith('.txt')) return importFromCsv(text, file.name);

  return {
    novels: [],
    total: 0,
    imported: 0,
    skipped: 0,
    errors: ['仅支持 .json / .csv 格式文件'],
    sourceName: file.name,
    format: 'csv',
  };
}

export interface NovelPayloadValidation {
  novels: Novel[];
  invalid: number;
  total: number;
}

/**
 * 远程 / 内置 JSON 载荷的强 Schema 校验：
 * 复用导入器的字段转换与数值范围校验，逐条过滤脏数据并统计非法条数，
 * 可有效拦截 HTML 错误页、空数组与脏结构，避免看板白屏。
 */
export function validateNovelPayload(payload: unknown): NovelPayloadValidation {
  const list: unknown[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
      ? (() => {
          const record = payload as { novels?: unknown; data?: unknown };
          if (Array.isArray(record.novels)) return record.novels;
          if (Array.isArray(record.data)) return record.data;
          return [];
        })()
      : [];

  const novels: Novel[] = [];
  const seen = new Set<string>();
  let invalid = 0;

  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      invalid += 1;
      continue;
    }
    const outcome = coerceNovel(entry as Record<string, unknown>);
    if (!outcome.novel || seen.has(outcome.novel.id)) {
      invalid += 1;
      continue;
    }
    seen.add(outcome.novel.id);
    novels.push(outcome.novel);
  }

  return { novels, invalid, total: list.length };
}

/* --------------------------- CSV 模板下载 --------------------------- */

const SAMPLE_NOVELS: Novel[] = [
  {
    id: stableNovelId('番茄小说', '星海拾荒者', '荒原信使'),
    title: '星海拾荒者',
    author: '荒原信使',
    platform: '番茄小说',
    channel: '男频',
    category: '末世科幻',
    tags: ['末世', '生存', '群像'],
    wordCount: 128.6,
    status: '连载中',
    rating: 8.7,
    readingCount: 386000,
    publishMonth: '2026-01',
    subscriptions: 68400,
    monthlyTickets: 32500,
    region: '广东省',
    bookUrl: buildBookUrl('番茄小说', '星海拾荒者'),
  },
  {
    id: stableNovelId('晋江文学城', '长安食肆手札', '市井烟火'),
    title: '长安食肆手札',
    author: '市井烟火',
    platform: '晋江文学城',
    channel: '女频',
    category: '古言',
    tags: ['古言', '美食', '治愈'],
    wordCount: 96.4,
    status: '已完结',
    rating: 9.1,
    readingCount: 254000,
    publishMonth: '2026-02',
    subscriptions: 41800,
    monthlyTickets: 18600,
    region: '江苏省',
    bookUrl: buildBookUrl('晋江文学城', '长安食肆手札'),
  },
  {
    id: stableNovelId('起点中文网', '我的系统只卖假货', '快乐星球'),
    title: '我的系统只卖假货',
    author: '快乐星球',
    platform: '起点中文网',
    channel: '男频',
    category: '都市脑洞',
    tags: ['系统', '搞笑', '脑洞'],
    wordCount: 210.3,
    status: '连载中',
    rating: 8.4,
    readingCount: 712000,
    publishMonth: '2026-03',
    subscriptions: 148000,
    monthlyTickets: 76200,
    region: '北京市',
    bookUrl: buildBookUrl('起点中文网', '我的系统只卖假货'),
  },
];

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function toCsv(novels: Novel[]): string {
  const header = CSV_HEADERS.join(',');
  const lines = novels.map((novel) =>
    CSV_HEADERS.map((field) => {
      const value = field === 'tags' ? novel.tags.join('|') : String(novel[field] ?? '');
      return escapeCsvCell(value);
    }).join(','),
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}

export function downloadCsvTemplate(): void {
  downloadTextFile('novels_template.csv', toCsv(SAMPLE_NOVELS), 'text/csv;charset=utf-8');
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
