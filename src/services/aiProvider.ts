/**
 * 多协议 AI 接口适配层。
 *
 * 统一支持四类协议：
 *  - openai      ：OpenAI 兼容 /chat/completions（DeepSeek、硅基流动、通义、智谱、Kimi、豆包、OpenRouter、Ollama 等）
 *  - gemini      ：Google Gemini 原生 generateContent / streamGenerateContent
 *  - anthropic   ：Anthropic Claude 原生 /messages
 *  - custom-http ：完全自定义的中转站 / 私有接口，按 responseJsonPath 提取文本
 *
 * 所有请求都只在前端发起，密钥不经过任何项目服务端。
 */
import type {
  AiAuthType,
  AiConfig,
  AiConnectionTestResult,
  AiPersistMode,
  AiProtocol,
  AiProviderPresetId,
  AiWebSource,
} from '../types/movie';

/* ------------------------------------------------------------------ */
/* 预设与选项                                                          */
/* ------------------------------------------------------------------ */

export interface AiProviderPreset {
  id: AiProviderPresetId;
  name: string;
  protocol: AiProtocol;
  authType: AiAuthType;
  baseUrl: string;
  recommendedModels: string[];
  requiresApiKey: boolean;
  /** 面板上的补充提示（如推理接入点、代理建议） */
  hint?: string;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek 深度求索',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://api.deepseek.com/v1',
    recommendedModels: ['deepseek-chat', 'deepseek-reasoner'],
    requiresApiKey: true,
    hint: '国内可直连，无需代理',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://api.siliconflow.cn/v1',
    recommendedModels: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
    requiresApiKey: true,
    hint: '模型名区分大小写，含斜杠的厂商前缀需完整填写',
  },
  {
    id: 'qwen',
    name: '通义千问 DashScope',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    recommendedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    requiresApiKey: true,
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    recommendedModels: ['glm-4-flash', 'glm-4-plus'],
    requiresApiKey: true,
  },
  {
    id: 'moonshot',
    name: 'Kimi（Moonshot）',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://api.moonshot.cn/v1',
    recommendedModels: ['moonshot-v1-8k', 'moonshot-v1-32k'],
    requiresApiKey: true,
  },
  {
    id: 'doubao',
    name: '豆包 / 火山方舟',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    recommendedModels: ['doubao-1-5-pro-32k-250115'],
    requiresApiKey: true,
    hint: 'Model 需填写你创建的推理接入点 ID（ep-xxxx）',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://api.openai.com/v1',
    recommendedModels: ['gpt-4o-mini', 'gpt-4o'],
    requiresApiKey: true,
    hint: '浏览器直连需要可访问的网络环境，否则请填写代理地址',
  },
  {
    id: 'gemini',
    name: 'Google Gemini（原生协议）',
    protocol: 'gemini',
    authType: 'x-goog-api-key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    recommendedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    requiresApiKey: true,
    hint: '使用 AI Studio 的 API Key，走原生 generateContent 协议',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude（原生协议）',
    protocol: 'anthropic',
    authType: 'x-api-key',
    baseUrl: 'https://api.anthropic.com/v1',
    recommendedModels: ['claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest'],
    requiresApiKey: true,
    hint: '已自动附加 anthropic-version 与浏览器直连允许头',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter 聚合',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://openrouter.ai/api/v1',
    recommendedModels: ['openai/gpt-4o-mini', 'google/gemini-2.5-flash', 'anthropic/claude-3.5-sonnet'],
    requiresApiKey: true,
    hint: '一个 Key 可路由多家模型，模型名带厂商前缀',
  },
  {
    id: 'openrouter-online',
    name: 'OpenRouter 联网检索',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://openrouter.ai/api/v1',
    recommendedModels: [
      'deepseek/deepseek-chat:online',
      'google/gemini-2.5-flash:online',
      'perplexity/sonar',
    ],
    requiresApiKey: true,
    hint: '模型名带 :online 后缀时由 OpenRouter 在服务端先联网检索再回答；不带后缀的模型不联网',
  },
  {
    id: 'perplexity',
    name: 'Perplexity（天生联网）',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: 'https://api.perplexity.ai',
    recommendedModels: ['sonar', 'sonar-pro'],
    requiresApiKey: true,
    hint: 'Perplexity 每次回答都会自动联网检索，无需额外参数，返回结果自带 citations 引用',
  },
  {
    id: 'ollama',
    name: '本地 Ollama / LM Studio',
    protocol: 'openai',
    authType: 'none',
    baseUrl: 'http://localhost:11434/v1',
    recommendedModels: ['qwen2.5:7b', 'llama3.1:8b'],
    requiresApiKey: false,
    hint: '本地模型免 Key；需先启动服务并允许跨域访问',
  },
  {
    id: 'custom',
    name: '完全自定义（中转站 / 私有接口）',
    protocol: 'openai',
    authType: 'bearer',
    baseUrl: '',
    recommendedModels: [],
    requiresApiKey: true,
    hint: '可自由切换协议、鉴权方式与全部高级参数',
  },
];

export const PRESET_MAP: Record<AiProviderPresetId, AiProviderPreset> = AI_PROVIDER_PRESETS.reduce(
  (acc, preset) => {
    acc[preset.id] = preset;
    return acc;
  },
  {} as Record<AiProviderPresetId, AiProviderPreset>,
);

export const AI_PROTOCOL_OPTIONS: { value: AiProtocol; label: string }[] = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'gemini', label: 'Gemini 原生' },
  { value: 'anthropic', label: 'Anthropic 原生' },
  { value: 'custom-http', label: '通用自定义 HTTP' },
];

export const AI_AUTH_OPTIONS: { value: AiAuthType; label: string }[] = [
  { value: 'bearer', label: 'Bearer（Directorization 头）' },
  { value: 'x-api-key', label: 'x-api-key 头' },
  { value: 'x-goog-api-key', label: 'x-goog-api-key 头' },
  { value: 'query-key', label: 'Query 参数 ?key=' },
  { value: 'custom-header', label: '自定义请求头' },
  { value: 'none', label: '无鉴权' },
];

export function getPreset(presetId: AiProviderPresetId): AiProviderPreset {
  return PRESET_MAP[presetId] ?? PRESET_MAP.custom;
}

export function getPresetName(presetId: AiProviderPresetId): string {
  return getPreset(presetId).name;
}

/* ------------------------------------------------------------------ */
/* 配置构造 / 迁移 / 就绪判断                                           */
/* ------------------------------------------------------------------ */

export const AI_CONFIG_STORAGE_KEY = 'movie-insight.ai-config';
const AI_DRAFT_STORAGE_KEY = 'movie-insight.ai-drafts';

export const DEFAULT_TEMPERATURE = 0.4;

export function createAiConfig(presetId: AiProviderPresetId = 'openai'): AiConfig {
  const preset = getPreset(presetId);
  return {
    enabled: false,
    presetId: preset.id,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    model: preset.recommendedModels[0] ?? '',
    apiKey: '',
    authType: preset.authType,
    customAuthHeaderName: '',
    customEndpointPath: '',
    corsProxyUrl: '',
    customHeadersJson: '',
    customBodyJson: '',
    responseJsonPath: '',
    temperature: DEFAULT_TEMPERATURE,
    persistMode: 'session',
    enableWebSearch: false,
  };
}

export const DEFAULT_AI_CONFIG: AiConfig = createAiConfig('openai');

export interface AiPresetDraft {
  apiKey: string;
  model: string;
  baseUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

const PROTOCOLS: readonly AiProtocol[] = ['openai', 'gemini', 'anthropic', 'custom-http'];
const AUTH_TYPES: readonly AiAuthType[] = [
  'bearer',
  'x-api-key',
  'x-goog-api-key',
  'query-key',
  'custom-header',
  'none',
];
const PRESET_IDS: readonly AiProviderPresetId[] = [
  'deepseek',
  'siliconflow',
  'qwen',
  'zhipu',
  'moonshot',
  'doubao',
  'openai',
  'gemini',
  'anthropic',
  'openrouter',
  'openrouter-online',
  'perplexity',
  'ollama',
  'custom',
];
const PERSIST_MODES: readonly AiPersistMode[] = ['session', 'local'];

/** 兼容旧版 `{ enabled, baseUrl, model, apiKey }` 结构并补齐全部新字段。 */
export function normalizeAiConfig(raw: unknown): AiConfig {
  if (!isRecord(raw)) return { ...DEFAULT_AI_CONFIG };
  // 旧版只有 { enabled, baseUrl, model, apiKey }，缺失 presetId 时按「完全自定义」迁移
  const presetId = asEnum(raw.presetId, PRESET_IDS, 'custom');
  const preset = getPreset(presetId);
  const temperatureRaw = typeof raw.temperature === 'number' ? raw.temperature : DEFAULT_TEMPERATURE;
  return {
    enabled: Boolean(raw.enabled),
    presetId,
    protocol: asEnum(raw.protocol, PROTOCOLS, preset.protocol),
    baseUrl: asString(raw.baseUrl) || preset.baseUrl,
    model: asString(raw.model),
    apiKey: asString(raw.apiKey),
    authType: asEnum(raw.authType, AUTH_TYPES, preset.authType),
    customAuthHeaderName: asString(raw.customAuthHeaderName),
    customEndpointPath: asString(raw.customEndpointPath),
    corsProxyUrl: asString(raw.corsProxyUrl),
    customHeadersJson: asString(raw.customHeadersJson),
    customBodyJson: asString(raw.customBodyJson),
    responseJsonPath: asString(raw.responseJsonPath),
    temperature: Math.min(1, Math.max(0, Number.isFinite(temperatureRaw) ? temperatureRaw : DEFAULT_TEMPERATURE)),
    persistMode: asEnum(raw.persistMode, PERSIST_MODES, 'session'),
    enableWebSearch: Boolean(raw.enableWebSearch),
  };
}

/** 该配置是否足以发起真实调用（本地免 Key 预设只看 model）。 */
export function isAiReady(config: AiConfig): boolean {
  if (!config.enabled) return false;
  if (!config.model.trim()) return false;
  if (config.authType === 'none') return true;
  return Boolean(config.apiKey.trim());
}

/** 切换预设：回填协议 / 鉴权 / 地址，并恢复该预设此前填过的 Key 与 Model。 */
export function applyPresetConfig(
  previous: AiConfig,
  presetId: AiProviderPresetId,
  draft?: AiPresetDraft,
): AiConfig {
  const preset = getPreset(presetId);
  return {
    ...previous,
    presetId: preset.id,
    protocol: preset.protocol,
    authType: preset.authType,
    baseUrl: draft?.baseUrl?.trim() ? draft.baseUrl : preset.baseUrl,
    model: draft?.model?.trim() ? draft.model : (preset.recommendedModels[0] ?? ''),
    apiKey: draft?.apiKey ?? '',
    customEndpointPath: '',
    responseJsonPath: '',
  };
}

/* ------------------------------------------------------------------ */
/* 预设草稿缓存（按服务商独立暂存，切换不丢输入）                        */
/* ------------------------------------------------------------------ */

function draftStorage(mode: AiPersistMode): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return mode === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadPresetDrafts(mode: AiPersistMode = 'session'): Partial<Record<AiProviderPresetId, AiPresetDraft>> {
  const storage = draftStorage(mode);
  if (!storage) return {};
  try {
    const raw = storage.getItem(AI_DRAFT_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const result: Partial<Record<AiProviderPresetId, AiPresetDraft>> = {};
    for (const id of PRESET_IDS) {
      const item = parsed[id];
      if (isRecord(item)) {
        result[id] = {
          apiKey: asString(item.apiKey),
          model: asString(item.model),
          baseUrl: asString(item.baseUrl),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function savePresetDraft(
  presetId: AiProviderPresetId,
  draft: AiPresetDraft,
  mode: AiPersistMode = 'session',
): void {
  const storage = draftStorage(mode);
  if (!storage) return;
  const current = loadPresetDrafts(mode);
  current[presetId] = draft;
  try {
    storage.setItem(AI_DRAFT_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // 存储不可用时静默忽略，仅本次会话生效
  }
}

export function clearPresetDrafts(): void {
  for (const mode of PERSIST_MODES) {
    try {
      draftStorage(mode)?.removeItem(AI_DRAFT_STORAGE_KEY);
    } catch {
      // 忽略
    }
  }
}

/* ------------------------------------------------------------------ */
/* 联网搜索能力识别与参数注入                                            */
/* ------------------------------------------------------------------ */

export type AiWebSearchMode = 'dashscope' | 'zhipu' | 'openrouter' | 'gemini' | 'perplexity' | 'none';

export interface AiWebSearchSupport {
  supported: boolean;
  mode: AiWebSearchMode;
  label: string;
}

/** 识别当前服务商是否原生支持「一键联网搜索」，以及注入方式。 */
export function getWebSearchSupport(config: AiConfig): AiWebSearchSupport {
  if (config.presetId === 'perplexity') {
    return { supported: true, mode: 'perplexity', label: 'Perplexity 天生联网' };
  }
  if (config.presetId === 'gemini' || config.protocol === 'gemini') {
    return { supported: true, mode: 'gemini', label: 'Gemini Google 搜索接地' };
  }
  if (config.presetId === 'qwen') {
    return { supported: true, mode: 'dashscope', label: '通义千问 enable_search' };
  }
  if (config.presetId === 'zhipu') {
    return { supported: true, mode: 'zhipu', label: '智谱 GLM web_search 工具' };
  }
  if (config.presetId === 'openrouter' || config.presetId === 'openrouter-online') {
    return { supported: true, mode: 'openrouter', label: 'OpenRouter :online 联网模型' };
  }
  return { supported: false, mode: 'none', label: '当前服务商暂不支持一键原生联网' };
}

/** 该配置是否会在本次请求中真正启用联网搜索。 */
export function isWebSearchActive(config: AiConfig): boolean {
  if (!config.enableWebSearch) return false;
  if (!isAiReady(config)) return false;
  return getWebSearchSupport(config).supported;
}

/* ------------------------------------------------------------------ */
/* 请求构建                                                            */
/* ------------------------------------------------------------------ */

export class AiConfigError extends Error {
  suggestion?: string;

  constructor(message: string, suggestion?: string) {
    super(message);
    this.name = 'AiConfigError';
    this.suggestion = suggestion;
  }
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface BuildRequestOptions {
  stream?: boolean;
  maxTokens?: number;
  /** 是否注入联网搜索参数（默认取 config.enableWebSearch） */
  webSearch?: boolean;
}

export interface BuiltAiRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  /** 本次请求是否注入了联网参数 */
  webSearchApplied: boolean;
  webSearchMode: AiWebSearchMode;
}

const trimSlashes = (value: string): string => value.trim().replace(/\/+$/, '');

function ensureHttpUrl(value: string): string {
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new AiConfigError(
      'Base URL 格式不正确：必须以 http:// 或 https:// 开头',
      '例如 https://api.deepseek.com/v1 ；本地模型可填 http://localhost:11434/v1',
    );
  }
  return trimSlashes(trimmed);
}

/** 解析 JSON 对象字符串；空串视为未填写。 */
export function parseJsonObject(text: string | undefined, fieldLabel: string): Record<string, unknown> {
  const raw = (text ?? '').trim();
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : '语法错误';
    throw new AiConfigError(`${fieldLabel} 不是合法 JSON（${detail}）`, '请检查引号、逗号与括号是否配对');
  }
  if (!isRecord(parsed)) {
    throw new AiConfigError(`${fieldLabel} 必须是 JSON 对象（{...}）`, '数组或纯文本无法作为参数注入');
  }
  return parsed;
}

/** 轻量 JSON 校验：返回错误文案，合法时返回 null（用于表单实时提示）。 */
export function jsonObjectError(text: string | undefined, fieldLabel: string): string | null {
  try {
    parseJsonObject(text, fieldLabel);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : `${fieldLabel} 格式错误`;
  }
}

function joinUrl(base: string, path: string): string {
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${trimSlashes(base)}${suffix}`;
}

function applyProxy(url: string, proxy: string | undefined): string {
  const prefix = (proxy ?? '').trim();
  if (!prefix) return url;
  if (prefix.includes('{url}')) return prefix.replace('{url}', url);
  return `${trimSlashes(prefix)}/${url}`;
}

function buildAuthHeaders(config: AiConfig): Record<string, string> {
  const headers: Record<string, string> = {};
  const key = config.apiKey.trim();
  if (config.authType === 'none' || !key) return headers;
  switch (config.authType) {
    case 'bearer':
      headers.Authorization = `Bearer ${key}`;
      break;
    case 'x-api-key':
      headers['x-api-key'] = key;
      break;
    case 'x-goog-api-key':
      headers['x-goog-api-key'] = key;
      break;
    case 'custom-header':
      headers[(config.customAuthHeaderName ?? '').trim() || 'X-Api-Key'] = key;
      break;
    case 'query-key':
    default:
      break;
  }
  return headers;
}

function withQueryKey(url: string, config: AiConfig): string {
  if (config.authType !== 'query-key') return url;
  const key = config.apiKey.trim();
  if (!key) return url;
  return `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
}

function toGeminiBody(
  config: AiConfig,
  messages: AiChatMessage[],
  maxTokens: number,
): Record<string, unknown> {
  const systemText = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n');
  const contents = messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: message.content }],
    }));
  const body: Record<string, unknown> = {
    contents,
    generationConfig: { temperature: config.temperature, maxOutputTokens: maxTokens },
  };
  if (systemText) body.systemInstruction = { parts: [{ text: systemText }] };
  return body;
}

function toAnthropicBody(
  config: AiConfig,
  messages: AiChatMessage[],
  maxTokens: number,
  stream: boolean,
): Record<string, unknown> {
  const systemText = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n');
  const body: Record<string, unknown> = {
    model: config.model.trim(),
    max_tokens: maxTokens,
    temperature: config.temperature,
    stream,
    messages: messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({ role: message.role, content: message.content })),
  };
  if (systemText) body.system = systemText;
  return body;
}

function toOpenAiBody(
  config: AiConfig,
  messages: AiChatMessage[],
  maxTokens: number,
  stream: boolean,
): Record<string, unknown> {
  return {
    model: config.model.trim(),
    messages: messages.map((message) => ({ role: message.role, content: message.content })),
    temperature: config.temperature,
    max_tokens: maxTokens,
    stream,
  };
}

/**
 * 组装最终请求：智能拼接路径、注入鉴权与自定义头、合并自定义 Body、可选代理包装。
 * 配置非法时抛出 {@link AiConfigError}，便于上层给出精确中文提示。
 */
export function buildAiRequest(
  config: AiConfig,
  messages: AiChatMessage[],
  options: BuildRequestOptions = {},
): BuiltAiRequest {  const model = config.model.trim();
  if (!model) {
    throw new AiConfigError('未填写 Model 名称', '可在「拉取模型」中选择，或手动填写平台文档中的模型 ID');
  }
  const preset = getPreset(config.presetId);
  if (preset.requiresApiKey && config.authType !== 'none' && !config.apiKey.trim()) {
    throw new AiConfigError(
      `未填写 API Key（${preset.name} 需要鉴权）`,
      '请到平台控制台创建 Key；本地 Ollama 等免鉴权服务可将鉴权方式改为「无鉴权」',
    );
  }
  const base = ensureHttpUrl(config.baseUrl);
  const stream = Boolean(options.stream);
  const maxTokens = Math.max(16, Math.min(4096, options.maxTokens ?? 1024));
  const customHeaders = parseJsonObject(config.customHeadersJson, '自定义请求头 JSON');
  const customBody = parseJsonObject(config.customBodyJson, '自定义 Body 参数 JSON');
  const customPath = (config.customEndpointPath ?? '').trim();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...buildAuthHeaders(config),
  };
  if (config.protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  }
  for (const [name, value] of Object.entries(customHeaders)) {
    headers[name] = typeof value === 'string' ? value : String(value);
  }

  let url: string;
  let body: Record<string, unknown>;

  if (customPath) {
    // 显式覆写路径时，四种协议都直接使用「base + 自定义路径」
    const alreadyIncluded = trimSlashes(base).endsWith(trimSlashes(customPath));
    url = alreadyIncluded ? trimSlashes(base) : joinUrl(base, customPath);
    if (config.protocol === 'anthropic') {
      body = toAnthropicBody(config, messages, maxTokens, stream);
    } else if (config.protocol === 'gemini') {
      body = toGeminiBody(config, messages, maxTokens);
    } else if (config.protocol === 'custom-http') {
      body = { ...toOpenAiBody(config, messages, maxTokens, false), stream: false };
    } else {
      body = toOpenAiBody(config, messages, maxTokens, stream);
    }
  } else if (config.protocol === 'gemini') {
    url = joinUrl(
      base,
      `models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
    );
    body = toGeminiBody(config, messages, maxTokens);
  } else if (config.protocol === 'anthropic') {
    url = trimSlashes(base).endsWith('/messages') ? trimSlashes(base) : joinUrl(base, '/messages');
    body = toAnthropicBody(config, messages, maxTokens, stream);
  } else if (config.protocol === 'custom-http') {
    url = trimSlashes(base).endsWith('/chat/completions')
      ? trimSlashes(base)
      : trimSlashes(base).endsWith('/completions')
        ? trimSlashes(base)
        : joinUrl(base, '/chat/completions');
    body = { ...toOpenAiBody(config, messages, maxTokens, false), stream: false };
  } else {
    url = trimSlashes(base).endsWith('/chat/completions')
      ? trimSlashes(base)
      : joinUrl(base, '/chat/completions');
    body = toOpenAiBody(config, messages, maxTokens, stream);
  }

  for (const [name, value] of Object.entries(customBody)) {
    if (name === 'stream') continue;
    body[name] = value;
  }

  // 联网搜索：仅对原生支持的服务商注入，避免给不支持的接口塞非法字段导致 400
  const wantWebSearch = options.webSearch ?? config.enableWebSearch === true;
  const support = getWebSearchSupport(config);
  let webSearchApplied = false;
  if (wantWebSearch && support.supported) {
    webSearchApplied = true;
    switch (support.mode) {
      case 'dashscope':
        if (body.enable_search === undefined) body.enable_search = true;
        break;
      case 'zhipu':
        if (body.tools === undefined) {
          body.tools = [{ type: 'web_search', web_search: { enable: true, search_result: true } }];
        }
        break;
      case 'openrouter': {
        const current = typeof body.model === 'string' ? body.model : model;
        if (!current.endsWith(':online')) body.model = `${current}:online`;
        break;
      }
      case 'gemini':
        if (body.tools === undefined) body.tools = [{ google_search: {} }];
        break;
      case 'perplexity':
      default:
        // Perplexity 本身自带联网，保持标准请求体
        break;
    }
  }

  url = withQueryKey(url, config);
  url = applyProxy(url, config.corsProxyUrl);

  return { url, headers, body, webSearchApplied, webSearchMode: support.mode };
}

/* ------------------------------------------------------------------ */
/* 响应解析                                                            */
/* ------------------------------------------------------------------ */

/** 按点号（支持数组下标）从 JSON 中取值，如 "choices.0.message.content"。 */
export function getByPath(source: unknown, path: string): string {
  if (!path.trim()) return '';
  let cursor: unknown = source;
  for (const rawSegment of path.split('.')) {
    const segment = rawSegment.trim();
    if (!segment) continue;
    if (Array.isArray(cursor)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return '';
      cursor = cursor[index];
      continue;
    }
    if (isRecord(cursor)) {
      cursor = cursor[segment];
      continue;
    }
    return '';
  }
  if (typeof cursor === 'string') return cursor;
  if (typeof cursor === 'number' || typeof cursor === 'boolean') return String(cursor);
  return '';
}

function firstTextByPaths(source: unknown, paths: string[]): string {
  for (const path of paths) {
    const value = getByPath(source, path);
    if (value.trim()) return value;
  }
  return '';
}

function geminiPartsText(candidate: unknown): string {
  if (!isRecord(candidate)) return '';
  const content = candidate.content;
  if (!isRecord(content)) return '';
  const parts = content.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
    .join('');
}

/** 非流式 JSON 响应中提取回复文本。 */
export function extractResponseText(payload: unknown, config: AiConfig): string {
  const explicit = (config.responseJsonPath ?? '').trim();
  if (explicit) {
    const value = getByPath(payload, explicit);
    if (value.trim()) return value;
  }
  const common = [
    'choices.0.message.content',
    'choices.0.delta.content',
    'output_text',
    'data.reply',
    'data.content',
    'data.text',
    'reply',
    'answer',
    'content',
    'text',
    'message',
    'result.text',
  ];
  if (config.protocol === 'gemini') {
    if (isRecord(payload)) {
      const candidates = payload.candidates;
      if (Array.isArray(candidates) && candidates.length > 0) {
        const text = geminiPartsText(candidates[0]);
        if (text.trim()) return text;
      }
    }
    return firstTextByPaths(payload, common);
  }
  if (config.protocol === 'anthropic') {
    if (isRecord(payload)) {
      const blocks = payload.content;
      if (Array.isArray(blocks)) {
        const text = blocks
          .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
          .join('');
        if (text.trim()) return text;
      }
    }
    return firstTextByPaths(payload, common);
  }
  return firstTextByPaths(payload, common);
}

function extractSseDelta(payload: string, protocol: AiProtocol): string {  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return '';
  }
  if (!isRecord(parsed)) return '';
  if (protocol === 'gemini') {
    const candidates = parsed.candidates;
    if (!Array.isArray(candidates) || candidates.length === 0) return '';
    return geminiPartsText(candidates[0]);
  }
  if (protocol === 'anthropic') {
    if (parsed.type === 'content_block_delta' && isRecord(parsed.delta)) {
      return typeof parsed.delta.text === 'string' ? parsed.delta.text : '';
    }
    if (parsed.type === 'content_block_start' && isRecord(parsed.content_block)) {
      return typeof parsed.content_block.text === 'string' ? parsed.content_block.text : '';
    }
    return '';
  }
  const choices = parsed.choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const choice = choices[0];
  if (!isRecord(choice)) return '';
  if (isRecord(choice.delta) && typeof choice.delta.content === 'string') return choice.delta.content;
  if (isRecord(choice.message) && typeof choice.message.content === 'string') return choice.message.content;
  return '';
}

/* ------------------------------------------------------------------ */
/* 联网引用（Citations）解析                                            */
/* ------------------------------------------------------------------ */

/** 兼容 Gemini / Perplexity / 智谱 / 通义 的联网引用结构，统一归一化并去重。 */
export function extractWebSources(payload: unknown): AiWebSource[] {
  const collected: AiWebSource[] = [];
  const push = (title: unknown, url: unknown) => {
    const link = typeof url === 'string' ? url.trim() : '';
    if (!/^https?:\/\//i.test(link)) return;
    const name = typeof title === 'string' && title.trim() ? title.trim() : link;
    collected.push({ title: name, url: link });
  };

  if (!isRecord(payload)) return [];

  // Gemini：candidates[0].groundingMetadata.groundingChunks[].web
  const candidates = payload.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const first = candidates[0];
    if (isRecord(first) && isRecord(first.groundingMetadata)) {
      const chunks = first.groundingMetadata.groundingChunks;
      if (Array.isArray(chunks)) {
        for (const chunk of chunks) {
          if (isRecord(chunk) && isRecord(chunk.web)) push(chunk.web.title, chunk.web.uri);
        }
      }
    }
  }

  // Perplexity：citations[] 或 search_results[]
  if (Array.isArray(payload.citations)) {
    for (const item of payload.citations) {
      if (typeof item === 'string') push(item, item);
      else if (isRecord(item)) push(item.title, item.url);
    }
  }
  if (Array.isArray(payload.search_results)) {
    for (const item of payload.search_results) {
      if (isRecord(item)) push(item.title, item.url ?? item.link);
    }
  }

  // 智谱 GLM：web_search[]
  if (Array.isArray(payload.web_search)) {
    for (const item of payload.web_search) {
      if (isRecord(item)) push(item.title, item.link ?? item.url);
    }
  }

  // 通义千问：search_info.search_results[]
  if (isRecord(payload.search_info) && Array.isArray(payload.search_info.search_results)) {
    for (const item of payload.search_info.search_results) {
      if (isRecord(item)) push(item.title, item.url ?? item.link);
    }
  }

  const seen = new Set<string>();
  const result: AiWebSource[] = [];
  for (const item of collected) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    result.push(item);
    if (result.length >= 6) break;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* 调用：流式 / 非流式自适应                                            */
/* ------------------------------------------------------------------ */

export interface AiCompletionOptions {
  onToken?: (delta: string) => void;
  signal?: AbortSignal;
  maxTokens?: number;
  /** 本次请求是否注入联网参数（默认取 config.enableWebSearch） */
  webSearch?: boolean;
  /** 解析到联网引用时回调 */
  onSources?: (sources: AiWebSource[]) => void;
  /** 联网参数被上游拒绝后的降级提示 */
  onNotice?: (message: string) => void;
}

async function readServerError(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return '';
    try {
      const parsed: unknown = JSON.parse(text);
      const nested = firstTextByPaths(parsed, ['error.message', 'message', 'error', 'detail', 'msg']);
      return (nested || text).slice(0, 200);
    } catch {
      return text.slice(0, 200);
    }
  } catch {
    return '';
  }
}

function statusHint(status: number, detail: string): string {
  const tail = detail ? `（服务端返回：${detail}）` : '';
  if (status === 401 || status === 403) {
    return `鉴权失败，请检查 API Key 是否有效、权限是否开启或余额是否充足${tail}`;
  }
  if (status === 404) {
    return `接口路径或模型不存在，请核对 Base URL（是否漏写 /v1）与 Model 名称${tail}`;
  }
  if (status === 400 || status === 422) {
    return `请求参数不被目标接口接受，请检查协议类型、Model 名称或自定义 Body 参数${tail}`;
  }
  if (status === 429) {
    return `触发限流或额度耗尽，请稍后重试或检查账户配额${tail}`;
  }
  if (status >= 500) {
    return `模型服务端暂时异常，请稍后再试${tail}`;
  }
  return `接口返回 HTTP ${status}${tail}`;
}

export class AiRequestError extends Error {
  statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'AiRequestError';
    this.statusCode = statusCode;
  }
}

async function consumeSse(
  response: Response,
  protocol: AiProtocol,
  onToken?: (delta: string) => void,
  onSources?: (sources: AiWebSource[]) => void,
): Promise<string> {
  if (!response.body) throw new AiRequestError('当前浏览器不支持流式响应读取');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';
  const seenUrls = new Set<string>();
  const collected: AiWebSource[] = [];
  const flush = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    const delta = extractSseDelta(payload, protocol);
    if (delta) {
      full += delta;
      onToken?.(delta);
    }
    if (onSources) {
      try {
        for (const source of extractWebSources(JSON.parse(payload))) {
          if (seenUrls.has(source.url) || collected.length >= 6) continue;
          seenUrls.add(source.url);
          collected.push(source);
        }
      } catch {
        // 单个 SSE 分片不是合法 JSON 时忽略，不影响正文
      }
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) flush(line);
  }
  if (buffer) flush(buffer);
  if (collected.length > 0) onSources?.(collected);
  return full;
}

/**
 * 统一调用入口：SSE 增量回调；若目标返回 JSON 则自动降级为整包解析。
 * 开启联网后被上游 400/422 拒绝时自动剥离联网参数重试一次。
 * 失败抛出异常（含中文原因），由调用方回退本地规则引擎。
 */
export async function streamAiCompletion(
  config: AiConfig,
  messages: AiChatMessage[],
  options: AiCompletionOptions = {},
): Promise<string> {
  const wantsStream = config.protocol !== 'custom-http';
  const maxTokens = options.maxTokens ?? 1200;
  const wantWebSearch = options.webSearch ?? config.enableWebSearch === true;

  const send = (webSearch: boolean) => {
    const request = buildAiRequest(config, messages, { stream: wantsStream, maxTokens, webSearch });
    return fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: options.signal,
      mode: 'cors',
    }).then((response) => ({ request, response }));
  };

  let { request, response } = await send(wantWebSearch);

  // 联网参数可能不被具体模型支持：400/422 时剥离参数重试一次，绝不中断简报
  if (!response.ok && request.webSearchApplied && (response.status === 400 || response.status === 422)) {
    options.onNotice?.('当前模型未支持联网参数，已自动降级为标准推理');
    const retried = await send(false);
    request = retried.request;
    response = retried.response;
  }

  if (!response.ok) {
    const detail = await readServerError(response);
    throw new AiRequestError(statusHint(response.status, detail), response.status);
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json') || config.protocol === 'custom-http') {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    const text = payload === null ? '' : extractResponseText(payload, config);
    if (!text.trim()) {
      throw new AiRequestError(
        '响应中没有取到文本内容，请检查「响应提取路径」是否与返回结构一致',
      );
    }
    const sources = payload === null ? [] : extractWebSources(payload);
    if (sources.length > 0) options.onSources?.(sources);
    options.onToken?.(text);
    return text;
  }

  const text = await consumeSse(response, config.protocol, options.onToken, options.onSources);
  if (!text.trim()) {
    throw new AiRequestError('模型返回内容为空，请更换 Model 或稍后重试');
  }
  return text;
}

/* ------------------------------------------------------------------ */
/* 连通性测试                                                          */
/* ------------------------------------------------------------------ */

export const AI_TEST_TIMEOUT_MS = 12000;

function classifyStatus(
  status: number,
  detail: string,
): { errorType: NonNullable<AiConnectionTestResult['errorType']>; message: string; suggestion: string } {
  const errorType: NonNullable<AiConnectionTestResult['errorType']> =
    status === 401 || status === 403
      ? 'auth'
      : status === 404
        ? 'not_found'
        : status === 400 || status === 422
          ? 'bad_request'
          : status === 429
            ? 'rate_limit'
            : status >= 500
              ? 'server'
              : 'unknown';
  return { errorType, message: statusHint(status, ''), suggestion: statusHint(status, detail) };
}

function buildFailure(
  partial: Omit<AiConnectionTestResult, 'ok' | 'message'>,
  message: string,
): AiConnectionTestResult {
  return { ok: false, message, ...partial };
}

/** 用当前表单参数发起极简真实推理，一次性验证地址 / 跨域 / 鉴权 / 模型。 */
export async function testAiConnection(
  config: AiConfig,
  signal?: AbortSignal,
): Promise<AiConnectionTestResult> {
  let request: BuiltAiRequest;
  try {
    request = buildAiRequest(config, [{ role: 'user', content: 'Reply OK' }], {
      stream: false,
      maxTokens: 16,
    });
  } catch (error) {
    const configError = error instanceof AiConfigError ? error : null;
    return buildFailure(
      {
        latencyMs: 0,
        resolvedUrl: '',
        errorType: 'invalid_config',
        suggestion: configError?.suggestion ?? '请补全必填项后重试',
      },
      configError?.message ?? '配置不完整，无法发起请求',
    );
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AI_TEST_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  signal?.addEventListener('abort', onOuterAbort);

  const startedAt = performance.now();
  try {
    const response = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: controller.signal,
      mode: 'cors',
    });
    const latencyMs = Math.round(performance.now() - startedAt);

    if (!response.ok) {
      const detail = await readServerError(response);
      const classified = classifyStatus(response.status, detail);
      return {
        ok: false,
        latencyMs,
        statusCode: response.status,
        resolvedUrl: request.url,
        errorType: classified.errorType,
        message: classified.message,
        suggestion: classified.suggestion,
      };
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    const text = payload === null ? '' : extractResponseText(payload, config).trim();
    let modelEcho = '';
    if (isRecord(payload) && typeof payload.model === 'string' && payload.model.trim()) {
      modelEcho = payload.model;
    } else if (text) {
      modelEcho = text.slice(0, 60);
    } else {
      modelEcho = '（响应为空）';
    }

    return {
      ok: true,
      latencyMs,
      statusCode: response.status,
      resolvedUrl: request.url,
      modelEcho,
      message: `连通成功 · 延迟 ${latencyMs}ms · 模型响应正常`,
    };
  } catch (error) {
    const latencyMs = Math.round(performance.now() - startedAt);
    if (signal?.aborted) {
      return buildFailure(
        { latencyMs, resolvedUrl: request.url, errorType: 'unknown', suggestion: '已手动取消本次测试' },
        '测试已取消',
      );
    }
    if (timedOut) {
      return buildFailure(
        {
          latencyMs,
          resolvedUrl: request.url,
          errorType: 'timeout',
          suggestion: '请检查网络连接、代理设置，或更换可直连的服务节点',
        },
        `请求超时（>${AI_TEST_TIMEOUT_MS / 1000}s）`,
      );
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'AbortError') {
      return buildFailure(
        { latencyMs, resolvedUrl: request.url, errorType: 'timeout', suggestion: '请重试或检查网络' },
        '请求被中断',
      );
    }
    if (error instanceof TypeError) {
      const isLocal = /localhost|127\.0\.0\.1/i.test(request.url);
      return buildFailure(
        {
          latencyMs,
          resolvedUrl: request.url,
          errorType: 'cors_or_network',
          suggestion: isLocal
            ? '本地服务需先启动（如 ollama serve），并允许跨域访问（OLLAMA_ORIGINS=*）'
            : '请检查地址是否正确，或改用支持浏览器直连的服务（如 DeepSeek、硅基流动、通义千问、OpenRouter），或在高级设置中填写 CORS 代理地址',
        },
        '网络不可达或被浏览器跨域（CORS）拦截',
      );
    }
    return buildFailure(
      {
        latencyMs,
        resolvedUrl: request.url,
        errorType: 'unknown',
        suggestion: '请打开浏览器控制台查看详细报错',
      },
      error instanceof Error ? error.message : '未知错误',
    );
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

/* ------------------------------------------------------------------ */
/* 在线拉取模型列表                                                     */
/* ------------------------------------------------------------------ */

function authHeadersForList(config: AiConfig): Record<string, string> {
  const headers: Record<string, string> = { ...buildAuthHeaders(config) };
  for (const [name, value] of Object.entries(
    parseJsonObject(config.customHeadersJson, '自定义请求头 JSON'),
  )) {
    headers[name] = typeof value === 'string' ? value : String(value);
  }
  return headers;
}

function parseModelList(payload: unknown): string[] {
  const ids: string[] = [];
  if (isRecord(payload)) {
    const data = payload.data;
    if (Array.isArray(data)) {
      for (const item of data) {
        if (isRecord(item) && typeof item.id === 'string') ids.push(item.id);
        else if (typeof item === 'string') ids.push(item);
      }
    }
    const models = payload.models;
    if (Array.isArray(models)) {
      for (const item of models) {
        if (isRecord(item)) {
          const name = typeof item.name === 'string' ? item.name : '';
          if (name) ids.push(name.replace(/^models\//, ''));
        } else if (typeof item === 'string') {
          ids.push(item.replace(/^models\//, ''));
        }
      }
    }
  }
  return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
}

/* ------------------------------------------------------------------ */
/* 模型列表本地缓存                                                     */
/* ------------------------------------------------------------------ */

const AI_MODEL_CACHE_KEY = 'movie-insight.ai-model-cache';
/** 缓存有效期：24 小时；过期后仍可作为网络失败时的兜底展示。 */
export const AI_MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const AI_MODEL_CACHE_LIMIT = 500;

interface ModelCacheEntry {
  models: string[];
  fetchedAt: number;
}

type ModelCache = Record<string, ModelCacheEntry>;

export interface CachedModelList {
  models: string[];
  fetchedAt: number;
  /** 是否仍在有效期内 */
  fresh: boolean;
}

/** 缓存键包含预设与 Base URL：换平台或换地址后各自独立，不会串味。 */
function modelCacheKey(config: AiConfig): string {
  return `${config.presetId}::${trimSlashes(config.baseUrl).toLowerCase()}`;
}

function readModelCache(): ModelCache {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(AI_MODEL_CACHE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const result: ModelCache = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!isRecord(value) || !Array.isArray(value.models)) continue;
      const models = value.models.filter((item): item is string => typeof item === 'string');
      const fetchedAt = typeof value.fetchedAt === 'number' ? value.fetchedAt : 0;
      if (models.length > 0) result[key] = { models, fetchedAt };
    }
    return result;
  } catch {
    return {};
  }
}

function writeModelCache(config: AiConfig, models: string[]): void {
  if (typeof window === 'undefined' || models.length === 0) return;
  const cache = readModelCache();
  cache[modelCacheKey(config)] = {
    models: models.slice(0, AI_MODEL_CACHE_LIMIT),
    fetchedAt: Date.now(),
  };
  try {
    window.localStorage.setItem(AI_MODEL_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // 存储写满或不可用时忽略，本次会话仍可直接使用返回值
  }
}

/** 读取某份配置对应的模型缓存；无缓存返回 null。 */
export function loadCachedModels(config: AiConfig): CachedModelList | null {
  const entry = readModelCache()[modelCacheKey(config)];
  if (!entry) return null;
  return {
    models: entry.models,
    fetchedAt: entry.fetchedAt,
    fresh: Date.now() - entry.fetchedAt < AI_MODEL_CACHE_TTL_MS,
  };
}

export function clearModelCache(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(AI_MODEL_CACHE_KEY);
  } catch {
    // 忽略
  }
}

export interface AvailableModelsResult {
  models: string[];
  /** 本次结果是否直接来自本地缓存 */
  fromCache: boolean;
  fetchedAt: number;
}

export interface FetchModelsOptions {
  signal?: AbortSignal;
  /** 跳过缓存，强制重新请求 */
  force?: boolean;
}

/** 拉取可用模型列表（默认 24 小时内复用本地缓存）；失败抛出中文提示。 */
export async function fetchAvailableModels(
  config: AiConfig,
  options: FetchModelsOptions = {},
): Promise<AvailableModelsResult> {
  const cached = loadCachedModels(config);
  if (!options.force && cached?.fresh) {
    return { models: cached.models, fromCache: true, fetchedAt: cached.fetchedAt };
  }

  const base = ensureHttpUrl(config.baseUrl);
  if (config.protocol === 'anthropic') {
    throw new AiConfigError(
      '该平台不支持自动拉取模型列表，请直接手动输入 Model 名称',
      'Claude 模型名可填 claude-3-5-sonnet-latest 等',
    );
  }
  if (config.authType !== 'none' && !config.apiKey.trim()) {
    throw new AiConfigError('拉取模型列表需要 API Key', '请先填写 Key，或改为「无鉴权」');
  }
  const headers = authHeadersForList(config);
  const paths = config.protocol === 'gemini' ? ['/models'] : ['/models', '/v1/models'];
  let lastError: unknown = null;

  for (const path of paths) {
    const url = applyProxy(withQueryKey(joinUrl(base, path), config), config.corsProxyUrl);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers,
        signal: options.signal,
        mode: 'cors',
      });
      if (!response.ok) {
        lastError = new AiRequestError(statusHint(response.status, ''), response.status);
        continue;
      }
      const payload: unknown = await response.json();
      const models = parseModelList(payload);
      if (models.length > 0) {
        writeModelCache(config, models);
        return { models, fromCache: false, fetchedAt: Date.now() };
      }
      lastError = new AiConfigError('接口未返回可用模型列表');
    } catch (error) {
      lastError = error;
      if (error instanceof AiConfigError || error instanceof AiRequestError) break;
    }
  }

  if (lastError instanceof AiConfigError) throw lastError;
  if (lastError instanceof AiRequestError) {
    throw new AiConfigError(`拉取失败：${lastError.message}`, '该平台可能未开放 /models 接口，请手动填写 Model');
  }
  throw new AiConfigError(
    '该平台不支持自动拉取模型列表，请直接手动输入 Model 名称',
    '也可能是浏览器跨域被拦截，可尝试填写 CORS 代理地址',
  );
}
