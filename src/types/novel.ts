/**
 * 统一数据契约（前后端唯一事实来源）。
 * 前端导入器、内置数据集与 Python `scraper/models.py` 必须严格共享同一字段集合。
 */

/** 主流平台；开放扩展以兼容其他公开榜单 / 第三方数据集来源名。 */
export type Platform =
  | '番茄'
  | '番茄小说'
  | '起点中文网'
  | '晋江文学城'
  | '七猫免费小说'
  | '纵横中文网'
  | 'SF轻小说'
  | (string & {});

export type Channel = '男频' | '女频';

export type Category =
  | '玄幻'
  | '都市脑洞'
  | '末世科幻'
  | '悬疑灵异'
  | '无限流'
  | '古言'
  | '轻小说'
  | '历史架空'
  | '其他';

export type NovelStatus = '连载中' | '已完结';

/** 16 个核心字段 + 可选封面，严禁对核心字段增删或改名。 */
export interface Novel {
  id: string;
  title: string;
  author: string;
  platform: Platform;
  channel: Channel;
  category: Category;
  tags: string[];
  /** 单位：万字，保留 1 位小数 */
  wordCount: number;
  status: NovelStatus;
  /** 保留 1 位小数 */
  rating: number;
  /** 在读人数 / 热度整数 */
  readingCount: number;
  /** YYYY-MM */
  publishMonth: string;
  /** 订阅人数（起点站内订阅口径），1000 - 5000000 */
  subscriptions: number;
  /** 月票数（月度月票口径），500 - 2000000 */
  monthlyTickets: number;
  /** 热门受众 / 作者所属省级行政区规范全称，如「广东省」 */
  region: string;
  /**
   * 作品外链（平台官网搜索 / 详情页），保证可直接打开。
   * 数据文件中允许省略以压缩体积，由 novelService 按 platform + title 自动补齐。
   */
  bookUrl: string;
  /** 真实书籍封面缩略图；缺失或加载失败时由 <BookCover /> 渲染排版书封兜底 */
  coverUrl?: string;
}

/** 全局核心度量维度：KPI / 柱状图 / 折线图 / 地图 / 明细表同步切换。 */
export type MetricKey = 'readingCount' | 'subscriptions' | 'monthlyTickets';

export interface MetricOption {
  key: MetricKey;
  label: string;
  short: string;
  unit: string;
}

export const METRIC_OPTIONS: MetricOption[] = [
  { key: 'readingCount', label: '综合热度', short: '热度', unit: '人' },
  { key: 'subscriptions', label: '订阅人数', short: '订阅', unit: '人' },
  { key: 'monthlyTickets', label: '月票数', short: '月票', unit: '票' },
];

/** 时间段筛选（含端点，YYYY-MM）。 */
export interface MonthRange {
  from: string;
  to: string;
}

/**
 * 平台展示优先级顺序（仅用于排序；筛选项最终以 novels.json 中实际出现的平台为准）。
 * 未列出的平台会自动追加在末尾，因此新增数据源无需改动此处即可显示。
 */
export const PLATFORMS: Platform[] = [
  '番茄',
  '起点中文网',
  '晋江文学城',
  '七猫免费小说',
  '纵横中文网',
  'SF轻小说',
];

export const CHANNELS: Channel[] = ['男频', '女频'];

export const CATEGORIES: Category[] = [
  '玄幻',
  '都市脑洞',
  '末世科幻',
  '悬疑灵异',
  '无限流',
  '古言',
  '轻小说',
  '历史架空',
  '其他',
];

export const STATUSES: NovelStatus[] = ['连载中', '已完结'];

/** 全局筛选状态；'all' 表示不限。 */
export interface FilterState {
  platform: Platform | 'all';
  channel: Channel | 'all';
  category: Category | 'all';
  status: NovelStatus | 'all';
  /** 省级行政区规范全称；'all' 表示全国 */
  region: string | 'all';
}

export type SortKey =
  | 'rating'
  | 'readingCount'
  | 'subscriptions'
  | 'monthlyTickets'
  | 'wordCount'
  | 'efficiency';

export interface SortConfig {
  key: SortKey;
  order: 'asc' | 'desc';
}

export interface ImportResult {
  novels: Novel[];
  /** 文件内有效数据行数 */
  total: number;
  imported: number;
  skipped: number;
  errors: string[];
  sourceName: string;
  format: 'csv' | 'json';
}

export interface AiBriefingMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  /** 简报卡片标题（仅 assistant 的结构化简报卡片使用） */
  sectionTitle?: string;
}

/** AI 接口协议族：OpenAI 兼容 / Gemini 原生 / Anthropic 原生 / 通用自定义 HTTP。 */
export type AiProtocol = 'openai' | 'gemini' | 'anthropic' | 'custom-http';

/** 鉴权注入方式。 */
export type AiAuthType =
  | 'bearer'
  | 'x-api-key'
  | 'x-goog-api-key'
  | 'query-key'
  | 'custom-header'
  | 'none';

/** 内置服务商预设标识。 */
export type AiProviderPresetId =
  | 'deepseek'
  | 'siliconflow'
  | 'qwen'
  | 'zhipu'
  | 'moonshot'
  | 'doubao'
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'openrouter'
  | 'ollama'
  | 'custom';

/** 密钥持久化位置：仅当前会话 / 本机长期记住。 */
export type AiPersistMode = 'session' | 'local';

export interface AiConfig {
  /** 是否启用外部 API（关闭时使用本地智能规则引擎） */
  enabled: boolean;
  /** 当前服务商预设，用于回填默认协议与地址 */
  presetId: AiProviderPresetId;
  protocol: AiProtocol;
  /** 服务根地址，如 https://api.deepseek.com/v1 */
  baseUrl: string;
  model: string;
  apiKey: string;
  authType: AiAuthType;
  /** authType === 'custom-header' 时生效，如 "Api-Key" */
  customAuthHeaderName?: string;
  /** 可选：覆写默认推理路径，如 "/v1/chat/completions" */
  customEndpointPath?: string;
  /** 可选：前端跨域代理前缀，留空则浏览器直连 */
  corsProxyUrl?: string;
  /** 可选：JSON 对象格式的额外请求头 */
  customHeadersJson?: string;
  /** 可选：JSON 对象格式的额外请求体参数（如 max_tokens、top_p） */
  customBodyJson?: string;
  /** 仅 custom-http 协议生效：返回 JSON 中文本节点的路径，如 "data.reply" */
  responseJsonPath?: string;
  /** 采样温度，0.0 - 1.0 */
  temperature: number;
  persistMode: AiPersistMode;
}

/** 连通性测试的错误归类，对应中文排错建议。 */
export type AiErrorType =
  | 'invalid_config'
  | 'cors_or_network'
  | 'auth'
  | 'not_found'
  | 'rate_limit'
  | 'timeout'
  | 'bad_request'
  | 'server'
  | 'unknown';

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  statusCode?: number;
  resolvedUrl: string;
  modelEcho?: string;
  errorType?: AiErrorType;
  message: string;
  suggestion?: string;
}

/* ------------------------------------------------------------------ */
/* 数据集元信息契约（dataset_meta.json）                                */
/* ------------------------------------------------------------------ */

export interface DatasetSourceCount {
  sourceId: string;
  count: number;
}

export interface DatasetMeta {
  /** ISO 8601 时间戳 */
  generatedAt: string;
  totalRecords: number;
  sources: DatasetSourceCount[];
}

/* ------------------------------------------------------------------ */
/* 两期快照差分契约（snapshot_diff.json）                               */
/* ------------------------------------------------------------------ */

export type SnapshotChangeType = 'new_entry' | 'surging' | 'dropped';

export interface SnapshotDiffItem {
  id: string;
  title: string;
  author: string;
  platform: Platform;
  channel: Channel;
  category: Category;
  changeType: SnapshotChangeType;
  currentReadingCount: number;
  previousReadingCount: number;
  deltaReadingCount: number;
  /** 环比变化百分比，保留 1 位小数 */
  deltaPercent: number;
  /** 本期名次；掉榜作品为 null */
  currentRank: number | null;
  /** 上期名次；新增作品为 null */
  previousRank: number | null;
  /** 正数表示排名上升（名次数字变小） */
  rankDelta: number;
  /** 封面缩略图；为空时由面板按 id 从当前 novels 映射表回填 */
  coverUrl?: string;
}

export interface SnapshotDiffSummary {
  newCount: number;
  surgingCount: number;
  droppedCount: number;
  retainedCount: number;
}

export interface SnapshotDiff {
  /** 首次运行无历史基线时为 false */
  hasBaseline: boolean;
  /** 上期快照 ISO 时间戳 */
  baselineAt: string | null;
  /** 本期快照 ISO 时间戳 */
  currentAt: string;
  summary: SnapshotDiffSummary;
  newEntries: SnapshotDiffItem[];
  surging: SnapshotDiffItem[];
  dropped: SnapshotDiffItem[];
}

/* ------------------------------------------------------------------ */
/* 数据源与加载结果                                                    */
/* ------------------------------------------------------------------ */

/**
 * remote = 远程 JSON；local-fallback = 远程失败后降级；local-default = 内置演示数据；
 * custom-file = 用户本地导入文件。
 */
export type DataSourceMode = 'remote' | 'local-fallback' | 'local-default' | 'custom-file';

export interface NovelLoadResult {
  novels: Novel[];
  meta: DatasetMeta | null;
  snapshotDiff: SnapshotDiff | null;
  sourceMode: DataSourceMode;
  /** 实际生效的远程地址；内置 / 导入模式为 null */
  sourceUrl: string | null;
  loadedAt: number;
  /** 降级原因（中文），仅 local-fallback 模式存在 */
  fallbackReason?: string;
}

/** 字段中文名，用于导入器错误提示与表格表头。 */
export const NOVEL_FIELD_LABELS: Record<keyof Novel, string> = {
  id: 'ID',
  coverUrl: '封面链接',
  title: '书名',
  author: '作者',
  platform: '平台',
  channel: '频道',
  category: '题材',
  tags: '标签',
  wordCount: '字数(万字)',
  status: '状态',
  rating: '评分',
  readingCount: '在读人数',
  publishMonth: '上架月份',
  subscriptions: '订阅人数',
  monthlyTickets: '月票数',
  region: '所属地域',
  bookUrl: '作品链接',
};
