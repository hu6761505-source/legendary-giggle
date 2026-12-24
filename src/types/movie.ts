/**
 * 统一电影数据契约（前后端唯一事实来源）。
 * 前端导入器、内置数据集与 Python `scraper/models.py` 严格共享同一字段集合。
 */

/** 主流评分 / 票务平台；开放扩展以兼容其他公开榜单来源名。 */
export type Platform =
  | '豆瓣电影'
  | '猫眼电影'
  | '淘票票'
  | 'IMDb'
  | 'TMDb'
  | 'MovieLens'
  | (string & {});

/** 制片大区。 */
export type RegionGroup = '华语' | '欧美' | '日韩' | '其他地区';

export type Category =
  | '剧情'
  | '科幻'
  | '动作'
  | '动画'
  | '喜剧'
  | '悬疑'
  | '犯罪'
  | '爱情'
  | '奇幻'
  | '战争'
  | '其他';

export type MovieStatus = '经典佳作' | '院线热映';

/** 17 个核心字段 + 可选海报，核心字段严禁增删或改名。 */
export interface Movie {
  id: string;
  /** 电影名称 */
  title: string;
  /** 导演 */
  director: string;
  platform: Platform;
  /** 制片大区：华语 / 欧美 / 日韩 / 其他地区 */
  regionGroup: RegionGroup;
  category: Category;
  /** 风格 / 流派标签（严格去重，过滤噪音词） */
  tags: string[];
  /** 片长，单位：分钟，保留 1 位小数 */
  duration: number;
  status: MovieStatus;
  /** 综合评分（0.0 - 10.0，保留 1 位小数） */
  rating: number;
  /** 评价人数，保留真实梯度 */
  reviewCount: number;
  /** 上映年月 YYYY-MM */
  releaseMonth: string;
  /** 想看 / 收藏人数（替代原「订阅人数」） */
  wishCount: number;
  /** 票房 / 热度指数，单位：万元 */
  boxOffice: number;
  /** 上映年份，如 1994 */
  releaseYear: number;
  /** 制片国家 / 地区规范中文名，如「中国大陆」「美国」「日本」 */
  country: string;
  /**
   * 外部跳转链接（豆瓣电影详情 / 搜索页）。
   * 数据文件中允许省略以压缩体积，由 movieService 按 platform + title 自动补齐。
   */
  movieUrl: string;
  /** 真实电影海报链接；缺失或加载失败时由 <PosterCover /> 渲染排版海报兜底 */
  posterUrl?: string;
  /** 真实用户评分聚合（来自 bigdata MapReduce 管道回填，与精选数据集的评价人数口径独立） */
  dimMovieId?: string;
  realRatingCount?: number;
  realAvgRating?: number | null;
  realRatingSum?: number;
  /** GroupLens ml-32m 全量真实评分口径（与全网爬虫 reviewCount / rating 分离） */
  mrRatingCount?: number;
  mrAvgRating?: number | null;
  mrRatingSum?: number;
}

/** 全局核心度量维度：KPI / 柱状图 / 折线图 / 明细表同步切换。 */
export type MetricKey = 'avgRating' | 'reviewCount';

export interface MetricOption {
  key: MetricKey;
  label: string;
  short: string;
  unit: string;
}

export const METRIC_OPTIONS: MetricOption[] = [
  { key: 'avgRating', label: '平均评分', short: '评分', unit: '分' },
  { key: 'reviewCount', label: '评价人数', short: '评价', unit: '人' },
];

/** 时间段筛选（含端点，YYYY-MM）。 */
export interface MonthRange {
  from: string;
  to: string;
}

/**
 * 平台展示优先级顺序（仅用于排序；筛选项最终以 movies.json 中实际出现的平台为准）。
 * 未列出的平台会自动追加在末尾，因此新增数据源无需改动此处即可显示。
 */
export const PLATFORMS: Platform[] = [
  '豆瓣电影',
  'TMDb',
  'IMDb',
  '猫眼电影',
  '淘票票',
  'MovieLens',
];

export const REGION_GROUPS: RegionGroup[] = ['华语', '欧美', '日韩', '其他地区'];

export const CATEGORIES: Category[] = [
  '剧情',
  '科幻',
  '动作',
  '动画',
  '喜剧',
  '悬疑',
  '犯罪',
  '爱情',
  '奇幻',
  '战争',
  '其他',
];

export const STATUSES: MovieStatus[] = ['经典佳作', '院线热映'];

/** 全局筛选状态；'all' 表示不限。 */
export interface FilterState {
  platform: Platform | 'all';
  /** 制片大区 */
  regionGroup: RegionGroup | 'all';
  category: Category | 'all';
  status: MovieStatus | 'all';
  /** 制片国家 / 地区规范中文名；'all' 表示全球 */
  country: string | 'all';
  /** 导演精确筛选（由 TOP10 导演维度联动）；'all' 表示不限 */
  director: string | 'all';
}

export type SortKey =
  | 'rating'
  | 'reviewCount'
  | 'wishCount'
  | 'boxOffice'
  | 'duration'
  | 'efficiency';

export interface SortConfig {
  key: SortKey;
  order: 'asc' | 'desc';
}

export interface ImportResult {
  movies: Movie[];
  /** 文件内有效数据行数 */
  total: number;
  imported: number;
  skipped: number;
  errors: string[];
  sourceName: string;
  format: 'csv' | 'json' | 'tsv';
}

export interface AiBriefingMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  /** 简报卡片标题（仅 assistant 的结构化简报卡片使用） */
  sectionTitle?: string;
  /** 本次回答是否实际启用了联网检索 */
  webSearch?: boolean;
  /** 联网检索返回的参考来源（最多 6 条） */
  sources?: AiWebSource[];
}

/** 联网检索返回的参考来源。 */
export interface AiWebSource {
  title: string;
  url: string;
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
  | 'openrouter-online'
  | 'perplexity'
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
  /** 是否启用实时联网搜索（仅对原生支持的服务商注入参数） */
  enableWebSearch?: boolean;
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
  director: string;
  platform: Platform;
  regionGroup: RegionGroup;
  category: Category;
  changeType: SnapshotChangeType;
  currentReviewCount: number;
  previousReviewCount: number;
  deltaReviewCount: number;
  /** 环比变化百分比，保留 1 位小数 */
  deltaPercent: number;
  /** 本期名次；掉榜影片为 null */
  currentRank: number | null;
  /** 上期名次；新增影片为 null */
  previousRank: number | null;
  /** 正数表示排名上升（名次数字变小） */
  rankDelta: number;
  /** 海报缩略图；为空时由面板按 id 从当前 movies 映射表回填 */
  posterUrl?: string;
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

export interface MovieLoadResult {
  movies: Movie[];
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
export const MOVIE_FIELD_LABELS: Record<keyof Movie, string> = {
  id: 'ID',
  posterUrl: '海报链接',
  title: '片名',
  director: '导演',
  platform: '平台',
  regionGroup: '制片大区',
  category: '主类型',
  tags: '标签',
  duration: '片长(分钟)',
  status: '状态',
  rating: '评分',
  reviewCount: '评价人数',
  releaseMonth: '上映年月',
  releaseYear: '上映年份',
  wishCount: '想看人数',
  boxOffice: '票房(万元)',
  country: '制片国家/地区',
  movieUrl: '影片链接',
  dimMovieId: '电影维表编号',
  realRatingCount: '真实评分人数',
  realAvgRating: '真实平均分',
  realRatingSum: '真实评分总分',
  mrRatingCount: 'MR 全量评分人数',
  mrAvgRating: 'MR 全量平均分',
  mrRatingSum: 'MR 全量评分总分',
};
