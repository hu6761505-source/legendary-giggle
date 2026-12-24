import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  Cpu,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiAuthType,
  AiBriefingMessage,
  AiConfig,
  AiConnectionTestResult,
  AiProviderPresetId,
  AiProtocol,
  AiWebSource,
  FilterState,
  Movie,
  SnapshotDiff,
} from '../../types/movie';
import type { MrPipelineMeta } from '../../types/mr';
import type { ToastType } from '../common/Toast';
import {
  DEFAULT_AI_CONFIG,
  PROMPT_SUGGESTIONS,
  answerLocalQuestion,
  buildBriefingMarkdown,
  buildLocalBriefing,
  buildMessages,
  clearAiConfig,
  loadAiConfig,
  saveAiConfig,
  streamChatCompletion,
  type BriefingInput,
  type BriefingSection,
} from '../../utils/aiAnalyst';
import {
  AI_AUTH_OPTIONS,
  AI_PROTOCOL_OPTIONS,
  AI_PROVIDER_PRESETS,
  applyPresetConfig,
  fetchAvailableModels,
  getPreset,
  getPresetName,
  getWebSearchSupport,
  isAiReady,
  isWebSearchActive,
  jsonObjectError,
  loadCachedModels,
  loadPresetDrafts,
  savePresetDraft,
  testAiConnection,
} from '../../services/aiProvider';
import { describeScope } from '../../utils/analytics';

interface AiBriefingDrawerProps {
  open: boolean;
  onClose: () => void;
  filtered: Movie[];
  all: Movie[];
  filters: FilterState;
  snapshot: SnapshotDiff | null;
  mrMeta?: MrPipelineMeta | null;
  /** 顶部 TOP 10 当前阈值，用于简报中的阈值稳定性分析 */
  topThreshold?: number;
  isMobile: boolean;
  onToast: (type: ToastType, title: string, description?: string) => void;
}

const TYPING_TICK = 30;
const CHARS_PER_TICK = 2;

/** 模型缓存时间戳格式化（MM-DD HH:mm），用于面板提示。 */
function formatCacheTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

let messageSeed = 0;
function nextMessageId(): string {
  messageSeed += 1;
  return `msg_${Date.now()}_${messageSeed}`;
}

function renderInline(text: string, keyPrefix: string) {
  const tokens = text.split(/(\*\*[^*]+\*\*|==[^=]+==|`[^`]+`)/g).filter((token) => token !== '');
  return tokens.map((token, index) => {
    const key = `${keyPrefix}_${index}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      return (
        <strong key={key} className="font-semibold text-ink-900">
          {token.slice(2, -2)}
        </strong>
      );
    }
    if (token.startsWith('==') && token.endsWith('==')) {
      return (
        <mark
          key={key}
          className="rounded bg-amber-50 px-1 py-0.5 font-medium text-amber-900 ring-1 ring-inset ring-amber-100"
        >
          {token.slice(2, -2)}
        </mark>
      );
    }
    if (token.startsWith('`') && token.endsWith('`')) {
      return (
        <code
          key={key}
          className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-ink-700"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    return <span key={key}>{token}</span>;
  });
}

function MarkdownLite({ content }: { content: string }) {
  const lines = content.split('\n');

  return (
    <div className="space-y-1.5 text-[13px] leading-6 text-ink-700">
      {lines.map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return null;
        if (trimmed.startsWith('- ')) {
          return (
            <div key={index} className="flex gap-2">
              <span className="mt-2.5 h-1 w-1 shrink-0 rounded-full bg-ink-300" />
              <span className="flex-1">{renderInline(trimmed.slice(2), `l${index}`)}</span>
            </div>
          );
        }
        if (trimmed.startsWith('### ')) {
          return (
            <p key={index} className="pt-1 text-xs font-semibold text-ink-900">
              {trimmed.slice(4)}
            </p>
          );
        }
        return (
          <p key={index} className="break-words">
            {renderInline(trimmed, `p${index}`)}
          </p>
        );
      })}
    </div>
  );
}

function SourceChips({ sources }: { sources: AiWebSource[] }) {
  if (sources.length === 0) return null;
  return (
    <div className="mt-2 min-w-0 border-t border-dashed border-slate-200 pt-2">
      <p className="mb-1 text-[10px] font-medium text-ink-500">参考来源</p>
      <div className="flex flex-wrap gap-1">
        {sources.map((source, index) => (
          <a
            key={`${source.url}_${index}`}
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-ink-600 transition-colors hover:border-ink-900/20 hover:text-ink-900"
            title={source.url}
          >
            <span className="shrink-0 text-ink-300">{index + 1}</span>
            <span className="max-w-[190px] truncate">{source.title}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

function WebBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
      <Globe size={10} />
      已联网检索
    </span>
  );
}

export function AiBriefingDrawer({
  open,
  onClose,
  filtered,
  all,
  filters,
  snapshot,
  mrMeta = null,
  topThreshold,
  isMobile,
  onToast,
}: AiBriefingDrawerProps) {
  const [config, setConfig] = useState<AiConfig>(() => loadAiConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiConnectionTestResult | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [pullingModels, setPullingModels] = useState(false);
  const [modelsFetchedAt, setModelsFetchedAt] = useState<number | null>(null);
  const [modelsFromCache, setModelsFromCache] = useState(false);
  const [sections, setSections] = useState<BriefingSection[] | null>(null);
  const [typed, setTyped] = useState<string[]>([]);
  const [typing, setTyping] = useState(false);
  const [remoteText, setRemoteText] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generatedScope, setGeneratedScope] = useState('');
  const [messages, setMessages] = useState<AiBriefingMessage[]>([]);
  const [input, setInput] = useState('');
  const [chatting, setChatting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [remoteSources, setRemoteSources] = useState<AiWebSource[]>([]);
  const [webUsed, setWebUsed] = useState(false);
  const [webNotice, setWebNotice] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const testAbortRef = useRef<AbortController | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const activePreset = useMemo(() => getPreset(config.presetId), [config.presetId]);
  const presetName = useMemo(() => getPresetName(config.presetId), [config.presetId]);
  const usingRemote = isAiReady(config);
  const webSupport = useMemo(() => getWebSearchSupport(config), [config.presetId, config.protocol]);
  const webActive = isWebSearchActive(config);
  const keyOptional = config.authType === 'none' || !activePreset.requiresApiKey;
  const headersError = useMemo(
    () => jsonObjectError(config.customHeadersJson, '自定义请求头 JSON'),
    [config.customHeadersJson],
  );
  const bodyError = useMemo(
    () => jsonObjectError(config.customBodyJson, '自定义 Body 参数 JSON'),
    [config.customBodyJson],
  );
  const filteredModels = useMemo(() => {
    const keyword = modelQuery.trim().toLowerCase();
    const list = keyword ? models.filter((name) => name.toLowerCase().includes(keyword)) : models;
    return list.slice(0, 80);
  }, [models, modelQuery]);

  const scopeLabel = useMemo(
    () => describeScope(filters, filtered.length),
    [filters, filtered.length],
  );

  const briefingInput: BriefingInput = useMemo(
    () => ({ filtered, all, filters, snapshot, mrMeta, topThreshold }),
    [filtered, all, filters, snapshot, mrMeta, topThreshold],
  );

  const stopTyping = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setTyping(false);
  }, []);

  const startLocalTyping = useCallback(
    (list: BriefingSection[], scope: string) => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setSections(list);
      setGeneratedScope(scope);
      setRemoteText(null);
      setTyped(list.map(() => ''));
      setTyping(true);
      setGenerating(false);

      let sectionIndex = 0;
      let charIndex = 0;

      timerRef.current = window.setInterval(() => {
        if (sectionIndex >= list.length) {
          if (timerRef.current !== null) window.clearInterval(timerRef.current);
          timerRef.current = null;
          setTyping(false);
          return;
        }
        const content = list[sectionIndex].content;
        charIndex = Math.min(content.length, charIndex + CHARS_PER_TICK);
        const partial = content.slice(0, charIndex);
        const currentSection = sectionIndex;
        setTyped((prev) => {
          const next = [...prev];
          next[currentSection] = partial;
          return next;
        });
        if (charIndex >= content.length) {
          sectionIndex += 1;
          charIndex = 0;
        }
      }, TYPING_TICK);
    },
    [],
  );

  const skipTyping = useCallback(() => {
    if (!sections) return;
    stopTyping();
    setTyped(sections.map((section) => section.content));
  }, [sections, stopTyping]);

  const generate = useCallback(async () => {
    abortRef.current?.abort();
    stopTyping();
    setMessages([]);
    setRemoteText(null);
    setRemoteSources([]);
    setWebNotice(null);
    setWebUsed(false);

    const inputSnapshot = briefingInput;
    const scope = describeScope(inputSnapshot.filters, inputSnapshot.filtered.length);

    if (usingRemote) {
      setSections(null);
      setGeneratedScope(scope);
      setGenerating(true);
      setRemoteText('');
      const useWeb = webActive;
      setWebUsed(useWeb);
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamChatCompletion({
          config,
          messages: buildMessages(inputSnapshot, undefined, useWeb),
          signal: controller.signal,
          webSearch: useWeb,
          onSources: (sources) => setRemoteSources(sources),
          onNotice: (message) => {
            setWebNotice(message);
            setWebUsed(false);
            onToast('info', '已自动降级为标准推理', message);
          },
          onDelta: (delta) => setRemoteText((prev) => `${prev ?? ''}${delta}`),
        });
      } catch (error) {
        if (!controller.signal.aborted) {
          onToast(
            'error',
            '模型调用失败，已自动降级',
            error instanceof Error ? error.message : '请检查 Base URL / Key 后重试',
          );
          startLocalTyping(buildLocalBriefing(inputSnapshot), scope);
        }
      } finally {
        setGenerating(false);
      }
      return;
    }

    startLocalTyping(buildLocalBriefing(inputSnapshot), scope);
  }, [briefingInput, config, usingRemote, webActive, onToast, startLocalTyping, stopTyping]);

  useEffect(() => {
    if (open && sections === null && remoteText === null && !generating) {
      void generate();
    }
  }, [open, sections, remoteText, generating, generate]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setTyping(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      abortRef.current?.abort();
      testAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (chatting) {
      chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, chatting]);

  /** 顶栏统一入口：复制整份简报 Markdown。 */
  const handleCopyAll = async () => {
    const markdown =
      remoteText !== null && remoteText !== ''
        ? `### 模型生成简报\n\n${remoteText}`
        : sections
          ? buildBriefingMarkdown(sections)
          : '';
    if (!markdown) {
      onToast('info', '暂无可复制内容', '请等待简报生成完成');
      return;
    }
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      onToast('success', '已复制全文', '整份 Markdown 已写入剪贴板');
    } catch {
      onToast('error', '复制失败', '当前浏览器不支持剪贴板写入');
    }
  };

  const sendQuestion = async (raw: string) => {
    const question = raw.trim();
    if (!question || chatting) return;

    setInput('');
    setMessages((prev) => [
      ...prev,
      { id: nextMessageId(), role: 'user', content: question, createdAt: Date.now() },
    ]);

    const useRemote = usingRemote;

    if (!useRemote) {
      const answer = answerLocalQuestion(question, briefingInput);
      setMessages((prev) => [
        ...prev,
        { id: nextMessageId(), role: 'assistant', content: answer, createdAt: Date.now() },
      ]);
      return;
    }

    const useWeb = usingRemote && webActive;
    const answerId = nextMessageId();
    setChatting(true);
    setMessages((prev) => [
      ...prev,
      {
        id: answerId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        webSearch: useWeb,
      },
    ]);

    try {
      await streamChatCompletion({
        config,
        messages: buildMessages(briefingInput, question, useWeb),
        webSearch: useWeb,
        onSources: (sources) =>
          setMessages((prev) =>
            prev.map((message) => (message.id === answerId ? { ...message, sources } : message)),
          ),
        onNotice: (message) => {
          setMessages((prev) =>
            prev.map((item) => (item.id === answerId ? { ...item, webSearch: false } : item)),
          );
          onToast('info', '已自动降级为标准推理', message);
        },
        onDelta: (delta) =>
          setMessages((prev) =>
            prev.map((message) =>
              message.id === answerId ? { ...message, content: message.content + delta } : message,
            ),
          ),
      });
    } catch (error) {
      onToast(
        'error',
        '追问失败，已用本地引擎回答',
        error instanceof Error ? error.message : undefined,
      );
      const local = answerLocalQuestion(question, briefingInput);
      setMessages((prev) =>
        prev.map((message) =>
          message.id === answerId ? { ...message, content: local } : message,
        ),
      );
    } finally {
      setChatting(false);
    }
  };

  const persistConfig = () => {
    saveAiConfig(config);
    onToast(
      'success',
      config.enabled ? '已保存 AI 接口配置' : '已保存设置',
      config.enabled
        ? `后续简报将调用 ${presetName} · ${config.model || '（未填模型）'}`
        : '未启用外部 API 时将使用本地规则引擎',
    );
  };

  const resetConfig = () => {
    clearAiConfig();
    setConfig({ ...DEFAULT_AI_CONFIG });
    setTestResult(null);
    setModels([]);
    setModelsOpen(false);
    setModelQuery('');
    setModelsFetchedAt(null);
    setModelsFromCache(false);
    onToast('info', '已清空 AI 配置', '密钥、暂存输入与模型缓存均已清除');
  };

  /** 切换服务商：先按 presetId 暂存当前输入，再回填目标预设的默认值。 */
  const handlePresetChange = (presetId: AiProviderPresetId) => {
    savePresetDraft(
      config.presetId,
      { apiKey: config.apiKey, model: config.model, baseUrl: config.baseUrl },
      config.persistMode,
    );
    const draft = loadPresetDrafts(config.persistMode)[presetId];
    setConfig((prev) => applyPresetConfig(prev, presetId, draft));
    setTestResult(null);
    setModels([]);
    setModelsOpen(false);
    setModelQuery('');
    setModelsFetchedAt(null);
    setModelsFromCache(false);
  };

  /** 用当前表单参数（未保存）直接测试连通性。 */
  const runTest = async () => {
    if (testing) return;
    const controller = new AbortController();
    testAbortRef.current = controller;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testAiConnection(config, controller.signal);
      setTestResult(result);
      if (result.ok) {
        onToast('success', '连通测试通过', `${result.latencyMs}ms · ${result.modelEcho ?? ''}`);
      } else if (!controller.signal.aborted) {
        onToast('error', '连通测试失败', result.message);
      }
    } finally {
      setTesting(false);
      testAbortRef.current = null;
    }
  };

  const cancelTest = () => {
    testAbortRef.current?.abort();
  };

  /** 拉取模型：默认命中 24 小时本地缓存，force=true 时强制重新请求。 */
  const pullModels = async (force = false) => {
    if (pullingModels) return;
    setPullingModels(true);
    try {
      const result = await fetchAvailableModels(config, { force });
      setModels(result.models);
      setModelsFetchedAt(result.fetchedAt);
      setModelsFromCache(result.fromCache);
      setModelsOpen(true);
      setModelQuery('');
      onToast(
        'success',
        result.fromCache ? '已读取模型缓存' : '已拉取模型列表',
        `${result.models.length} 个模型${result.fromCache ? ` · 缓存于 ${formatCacheTime(result.fetchedAt)}` : ''}`,
      );
    } catch (error) {
      const cached = loadCachedModels(config);
      if (cached && cached.models.length > 0) {
        setModels(cached.models);
        setModelsFetchedAt(cached.fetchedAt);
        setModelsFromCache(true);
        setModelsOpen(true);
        onToast(
          'warning',
          '网络拉取失败，已显示本地缓存',
          `${cached.models.length} 个模型 · 缓存于 ${formatCacheTime(cached.fetchedAt)}`,
        );
      } else {
        onToast(
          'error',
          '无法自动拉取模型',
          error instanceof Error ? error.message : '请手动填写 Model 名称',
        );
      }
    } finally {
      setPullingModels(false);
    }
  };

  /** Base URL 变更后，旧缓存键失效，清空已展示的模型列表。 */
  const handleBaseUrlChange = (value: string) => {
    setConfig((prev) => ({ ...prev, baseUrl: value }));
    setModels([]);
    setModelsFetchedAt(null);
    setModelsFromCache(false);
    setModelsOpen(false);
  };

  if (!open) return null;

  const stale = Boolean(generatedScope) && generatedScope !== scopeLabel;

  return (
    <div className="fixed inset-0 z-[60] flex justify-end">
      <div
        className="absolute inset-0 animate-fade-in bg-ink-900/40 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside
        className={`relative z-10 flex h-full w-full flex-col bg-white shadow-2xl animate-drawer-in sm:w-[440px] lg:w-[460px] ${
          isMobile ? 'w-full' : ''
        }`}
        role="dialog"
        aria-modal="true"
        aria-label="AI 电影趋势简报"
      >
        <header className="shrink-0 border-b border-slate-100 px-4 py-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
                <span className="rounded-md bg-red-50 p-1 text-coral-500">
                  <Sparkles size={13} />
                </span>
                AI 电影趋势简报
              </h2>
              <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-ink-500">
                {usingRemote ? (
                  <>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                    <span className="min-w-0 truncate">已接入：{presetName} · {config.model}</span>
                  </>
                ) : config.enabled ? (
                  <>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                    <span className="min-w-0 truncate">接口未配置完整，暂用本地规则引擎</span>
                  </>
                ) : (
                  '本地智能规则引擎 · 无需 API Key'
                )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCopyAll()}
                className="rounded-md p-1.5 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
                aria-label="复制全文"
                title="复制全文 Markdown"
              >
                {copied ? <Check size={15} className="text-emerald-600" /> : <Copy size={15} />}
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] transition-colors ${
                  settingsOpen
                    ? 'border-ink-900/20 bg-slate-100 text-ink-900'
                    : usingRemote
                      ? 'border-emerald-200 bg-emerald-50/60 text-emerald-700 hover:bg-emerald-50'
                      : 'border-slate-200 bg-white text-ink-500 hover:bg-slate-50'
                }`}
                aria-label="模型配置"
                title={
                  usingRemote
                    ? `已接入 ${presetName}，点击调整模型配置`
                    : '未接入外部模型，当前使用本地规则引擎；点击可配置 12 家服务商'
                }
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    usingRemote ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                />
                <Settings2 size={12} />
                <span className="whitespace-nowrap">模型配置</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1.5 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
                aria-label="关闭侧边栏"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-ink-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              基于当前筛选：{scopeLabel}
            </span>
          </div>

          {settingsOpen ? (
            <div className="mt-2.5 min-w-0 animate-fade-in rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1 text-[11px] font-medium text-ink-700">
                  <KeyRound size={12} />
                  AI 接口配置
                </p>
                <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-ink-500">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-ink-900"
                    checked={config.enabled}
                    onChange={(event) => setConfig((prev) => ({ ...prev, enabled: event.target.checked }))}
                  />
                  启用外部 API
                </label>
              </div>

              <div className="mt-2 min-w-0 space-y-2">
                <label className="block min-w-0">
                  <span className="mb-0.5 block text-[10px] text-ink-500">服务商预设</span>
                  <select
                    className="field field-sm w-full"
                    value={config.presetId}
                    onChange={(event) => handlePresetChange(event.target.value as AiProviderPresetId)}
                  >
                    {AI_PROVIDER_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.name}
                      </option>
                    ))}
                  </select>
                </label>

                {activePreset.hint ? (
                  <p className="break-words rounded bg-white/80 px-2 py-1 text-[10px] leading-4 text-ink-500">
                    {activePreset.hint}
                  </p>
                ) : null}

                <label className="block min-w-0">
                  <span className="mb-0.5 block text-[10px] text-ink-500">Base URL</span>
                  <input
                    className="field field-sm w-full"
                    spellCheck={false}
                    placeholder={activePreset.baseUrl || 'https://your-host/v1'}
                    value={config.baseUrl}
                    onChange={(event) => handleBaseUrlChange(event.target.value)}
                  />
                </label>

                <div className="min-w-0">
                  <span className="mb-0.5 block text-[10px] text-ink-500">Model</span>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <input
                      className="field field-sm min-w-0 flex-1"
                      spellCheck={false}
                      placeholder="如 deepseek-chat / gpt-4o-mini"
                      value={config.model}
                      onChange={(event) => setConfig((prev) => ({ ...prev, model: event.target.value }))}
                    />
                    <button
                      type="button"
                      onClick={() => void pullModels()}
                      disabled={pullingModels}
                      className="btn h-8 shrink-0 px-2.5 py-0 text-[11px]"
                      title="从平台拉取可用模型列表"
                    >
                      {pullingModels ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <RefreshCw size={11} />
                      )}
                      拉取模型
                    </button>
                  </div>

                  {activePreset.recommendedModels.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {activePreset.recommendedModels.map((name) => (
                        <button
                          key={name}
                          type="button"
                          onClick={() => setConfig((prev) => ({ ...prev, model: name }))}
                          title={name}
                          className={`max-w-full truncate rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
                            config.model === name
                              ? 'border-coral-500 bg-red-50 text-coral-500'
                              : 'border-slate-200 bg-white text-ink-500 hover:bg-slate-50'
                          }`}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {modelsOpen ? (
                    <div className="mt-1.5 min-w-0 rounded-md border border-slate-200 bg-white p-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <input
                          className="field field-sm h-7 min-w-0 flex-1 text-[11px]"
                          placeholder="筛选模型名"
                          value={modelQuery}
                          onChange={(event) => setModelQuery(event.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => setModelsOpen(false)}
                          className="shrink-0 rounded p-1 text-ink-500 hover:bg-slate-100"
                          aria-label="收起模型列表"
                        >
                          <X size={11} />
                        </button>
                      </div>
                      <div className="scroll-thin mt-1 max-h-32 overflow-y-auto">
                        {filteredModels.length === 0 ? (
                          <p className="px-1 py-1.5 text-[10px] text-ink-500">无匹配模型</p>
                        ) : (
                          filteredModels.map((name) => (
                            <button
                              key={name}
                              type="button"
                              onClick={() => {
                                setConfig((prev) => ({ ...prev, model: name }));
                                setModelsOpen(false);
                              }}
                              className="block w-full truncate rounded px-1.5 py-1 text-left text-[11px] text-ink-700 hover:bg-slate-100"
                              title={name}
                            >
                              {name}
                            </button>
                          ))
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
                        <p className="text-[10px] leading-4 text-ink-300">
                          共 {models.length} 个 · 最多展示 80 个
                          {modelsFromCache && modelsFetchedAt
                            ? ` · 缓存于 ${formatCacheTime(modelsFetchedAt)}`
                            : ''}
                        </p>
                        <button
                          type="button"
                          onClick={() => void pullModels(true)}
                          disabled={pullingModels}
                          className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-ink-500 transition-colors hover:text-ink-900 disabled:opacity-50"
                        >
                          {pullingModels ? (
                            <Loader2 size={9} className="animate-spin" />
                          ) : (
                            <RefreshCw size={9} />
                          )}
                          重新拉取
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>

                <div className="min-w-0">
                  <span className="mb-0.5 block text-[10px] text-ink-500">API Key</span>
                  <div className="relative min-w-0">
                    <input
                      className="field field-sm w-full pr-14"
                      type={showKey ? 'text' : 'password'}
                      placeholder={keyOptional ? '当前预设免填 Key' : 'sk-...'}
                      value={config.apiKey}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => setConfig((prev) => ({ ...prev, apiKey: event.target.value }))}
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((prev) => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[10px] text-ink-500 hover:bg-white"
                    >
                      {showKey ? '隐藏' : '显示'}
                    </button>
                  </div>
                  {keyOptional ? (
                    <p className="mt-0.5 text-[10px] text-emerald-600">
                      当前预设免填 Key（本地模型或免鉴权服务）
                    </p>
                  ) : null}
                </div>

                <div className="min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1.5">
                  <label className="flex cursor-pointer items-center justify-between gap-2">
                    <span className="flex items-center gap-1 text-[11px] text-ink-700">
                      <Globe size={12} className={webActive ? 'text-emerald-600' : 'text-ink-400'} />
                      启用实时联网搜索
                    </span>
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-emerald-600"
                      checked={Boolean(config.enableWebSearch)}
                      disabled={!usingRemote}
                      onChange={(event) =>
                        setConfig((prev) => ({ ...prev, enableWebSearch: event.target.checked }))
                      }
                    />
                  </label>
                  <p
                    className={`mt-1 break-words text-[10px] leading-4 ${
                      webSupport.supported ? 'text-emerald-600' : 'text-amber-600'
                    }`}
                  >
                    {webSupport.supported
                      ? `当前服务商（${presetName}）原生支持联网搜索（${webSupport.label}），已自动匹配接口参数${
                          usingRemote ? '' : '；填写 API Key 后可开启'
                        }`
                      : '当前接口暂不支持一键原生联网；可切换至通义千问 / 智谱 GLM / OpenRouter / Gemini / Perplexity，或在高级设置中自定义请求体'}
                  </p>
                  {!webSupport.supported ? (
                    <button
                      type="button"
                      onClick={() => handlePresetChange('openrouter-online')}
                      className="mt-1 inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700 transition-colors hover:bg-amber-100"
                    >
                      <Globe size={10} />
                      一键切换到 OpenRouter 联网（deepseek-chat:online）
                    </button>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-ink-700"
                >
                  <span className="flex items-center gap-1">
                    <Settings2 size={11} />
                    高级与自定义设置
                  </span>
                  <ChevronDown
                    size={11}
                    className={advancedOpen ? 'rotate-180 transition-transform' : 'transition-transform'}
                  />
                </button>

                {advancedOpen ? (
                  <div className="min-w-0 space-y-2 rounded-md border border-slate-200 bg-white p-2">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="block min-w-0">
                        <span className="mb-0.5 block text-[10px] text-ink-500">接口协议</span>
                        <select
                          className="field field-sm w-full"
                          value={config.protocol}
                          onChange={(event) =>
                            setConfig((prev) => ({ ...prev, protocol: event.target.value as AiProtocol }))
                          }
                        >
                          {AI_PROTOCOL_OPTIONS.map((item) => (
                            <option key={item.value} value={item.value}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block min-w-0">
                        <span className="mb-0.5 block text-[10px] text-ink-500">鉴权方式</span>
                        <select
                          className="field field-sm w-full"
                          value={config.authType}
                          onChange={(event) =>
                            setConfig((prev) => ({ ...prev, authType: event.target.value as AiAuthType }))
                          }
                        >
                          {AI_AUTH_OPTIONS.map((item) => (
                            <option key={item.value} value={item.value}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {config.authType === 'custom-header' ? (
                      <label className="block min-w-0">
                        <span className="mb-0.5 block text-[10px] text-ink-500">自定义鉴权头名称</span>
                        <input
                          className="field field-sm w-full"
                          placeholder="如 Api-Key / X-Token"
                          value={config.customAuthHeaderName ?? ''}
                          onChange={(event) =>
                            setConfig((prev) => ({ ...prev, customAuthHeaderName: event.target.value }))
                          }
                        />
                      </label>
                    ) : null}

                    <label className="block min-w-0">
                      <span className="mb-0.5 block text-[10px] text-ink-500">自定义 Endpoint 路径（选填）</span>
                      <input
                        className="field field-sm w-full"
                        spellCheck={false}
                        placeholder="如 /v1/chat/completions"
                        value={config.customEndpointPath ?? ''}
                        onChange={(event) =>
                          setConfig((prev) => ({ ...prev, customEndpointPath: event.target.value }))
                        }
                      />
                    </label>

                    {config.protocol === 'custom-http' ? (
                      <label className="block min-w-0">
                        <span className="mb-0.5 block text-[10px] text-ink-500">响应提取路径</span>
                        <input
                          className="field field-sm w-full"
                          spellCheck={false}
                          placeholder="如 data.reply 或 choices.0.message.content"
                          value={config.responseJsonPath ?? ''}
                          onChange={(event) =>
                            setConfig((prev) => ({ ...prev, responseJsonPath: event.target.value }))
                          }
                        />
                      </label>
                    ) : null}

                    <label className="block min-w-0">
                      <span className="mb-0.5 block text-[10px] text-ink-500">CORS 代理前缀（选填）</span>
                      <input
                        className="field field-sm w-full"
                        spellCheck={false}
                        placeholder="如 https://your-proxy/ ，支持 {url} 占位符"
                        value={config.corsProxyUrl ?? ''}
                        onChange={(event) => setConfig((prev) => ({ ...prev, corsProxyUrl: event.target.value }))}
                      />
                    </label>

                    <label className="block min-w-0">
                      <span className="mb-0.5 block text-[10px] text-ink-500">自定义请求头 JSON</span>
                      <textarea
                        rows={2}
                        spellCheck={false}
                        className={`field field-sm w-full font-mono text-[11px] ${
                          headersError ? 'border-red-400' : ''
                        }`}
                        placeholder='{"HTTP-Referer":"https://example.com"}'
                        value={config.customHeadersJson ?? ''}
                        onChange={(event) =>
                          setConfig((prev) => ({ ...prev, customHeadersJson: event.target.value }))
                        }
                      />
                    </label>
                    {headersError ? (
                      <p className="break-words text-[10px] leading-4 text-red-500">{headersError}</p>
                    ) : null}

                    <label className="block min-w-0">
                      <span className="mb-0.5 block text-[10px] text-ink-500">自定义 Body 参数 JSON</span>
                      <textarea
                        rows={2}
                        spellCheck={false}
                        className={`field field-sm w-full font-mono text-[11px] ${
                          bodyError ? 'border-red-400' : ''
                        }`}
                        placeholder='{"top_p":0.9,"max_tokens":1024}'
                        value={config.customBodyJson ?? ''}
                        onChange={(event) =>
                          setConfig((prev) => ({ ...prev, customBodyJson: event.target.value }))
                        }
                      />
                    </label>
                    {bodyError ? (
                      <p className="break-words text-[10px] leading-4 text-red-500">{bodyError}</p>
                    ) : null}

                    <div className="min-w-0">
                      <div className="mb-0.5 flex items-center justify-between text-[10px] text-ink-500">
                        <span>Temperature</span>
                        <span className="font-mono text-ink-700">{config.temperature.toFixed(1)}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.1}
                        value={config.temperature}
                        onChange={(event) =>
                          setConfig((prev) => ({ ...prev, temperature: Number(event.target.value) }))
                        }
                        className="w-full accent-ink-900"
                      />
                    </div>

                    <div className="min-w-0">
                      <span className="mb-1 block text-[10px] text-ink-500">存储方式</span>
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => setConfig((prev) => ({ ...prev, persistMode: 'session' }))}
                          className={`rounded-md border px-2 py-1 text-[10px] transition-colors ${
                            config.persistMode === 'session'
                              ? 'border-ink-900 bg-ink-900 text-white'
                              : 'border-slate-200 bg-white text-ink-500 hover:bg-slate-50'
                          }`}
                        >
                          仅当前会话
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfig((prev) => ({ ...prev, persistMode: 'local' }))}
                          className={`rounded-md border px-2 py-1 text-[10px] transition-colors ${
                            config.persistMode === 'local'
                              ? 'border-ink-900 bg-ink-900 text-white'
                              : 'border-slate-200 bg-white text-ink-500 hover:bg-slate-50'
                          }`}
                        >
                          部机记住
                        </button>
                      </div>
                      <p className="mt-1 text-[10px] leading-4 text-ink-300">
                        {config.persistMode === 'local'
                          ? '写入 localStorage，关闭浏览器后仍保留'
                          : '写入 sessionStorage，关闭页面自动清空'}
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void runTest()}
                  disabled={testing}
                  className="btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                >
                  {testing ? <Loader2 size={11} className="animate-spin" /> : <Zap size={11} />}
                  {testing ? '测试中…' : '测试连通'}
                </button>
                {testing ? (
                  <button type="button" onClick={cancelTest} className="btn px-2 py-1 text-[11px]">
                    取消
                  </button>
                ) : null}
                <button type="button" onClick={persistConfig} className="btn px-2.5 py-1 text-[11px]">
                  保存
                </button>
                <button
                  type="button"
                  onClick={resetConfig}
                  className="btn px-2 py-1 text-[11px]"
                  title="清空配置与密钥"
                >
                  <Trash2 size={11} />
                </button>
              </div>

              {testResult ? (
                <div
                  className={`mt-2 min-w-0 rounded-md border px-2 py-1.5 ${
                    testResult.ok
                      ? 'border-emerald-200 bg-emerald-50'
                      : testResult.errorType === 'cors_or_network' || testResult.errorType === 'timeout'
                        ? 'border-amber-200 bg-amber-50'
                        : 'border-red-200 bg-red-50'
                  }`}
                >
                  <div
                    className={`flex flex-wrap items-center gap-1 text-[11px] font-medium ${
                      testResult.ok ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {testResult.ok ? <Check size={12} /> : <AlertCircle size={12} />}
                    <span>
                      {testResult.ok ? '连通成功' : '连通失败'}
                      {testResult.statusCode ? ` · HTTP ${testResult.statusCode}` : ''}
                      {testResult.latencyMs ? ` · ${testResult.latencyMs}ms` : ''}
                    </span>
                  </div>
                  <p className="mt-1 break-words text-[10px] leading-4 text-ink-700">{testResult.message}</p>
                  {testResult.modelEcho ? (
                    <p className="mt-0.5 break-words text-[10px] leading-4 text-ink-500">
                      模型响应：{testResult.modelEcho}
                    </p>
                  ) : null}
                  {testResult.suggestion ? (
                    <p className="mt-0.5 break-words text-[10px] leading-4 text-ink-500">
                      建议：{testResult.suggestion}
                    </p>
                  ) : null}
                  {testResult.resolvedUrl ? (
                    <p className="mt-0.5 break-all text-[10px] leading-4 text-ink-300">
                      实际地址：{testResult.resolvedUrl}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <p className="mt-1.5 text-[10px] leading-4 text-ink-500">
                密钥仅保存在当前浏览器本地存储（
                {config.persistMode === 'local' ? 'localStorage' : 'sessionStorage'}），不会上传至项目服务器，也不会写入源码。
              </p>
            </div>
          ) : null}
        </header>

        <div className="scroll-thin flex-1 overflow-y-auto px-4 py-3" ref={chatScrollRef}>
          {stale ? (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2">
              <span className="text-[11px] leading-4 text-amber-800">
                筛选条件已变化，当前简报与图表可能不同步
              </span>
              <button
                type="button"
                onClick={() => void generate()}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-500 px-2 py-1 text-[11px] font-medium text-white hover:bg-amber-600"
              >
                <RefreshCw size={11} />
                重新生成
              </button>
            </div>
          ) : null}

          {generating ? (
            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex items-center gap-2 text-xs text-ink-700">
                <Loader2 size={14} className="animate-spin" />
                正在调用模型生成简报…
              </div>
              <div className="h-2.5 w-full animate-pulse rounded bg-slate-100" />
              <div className="h-2.5 w-5/6 animate-pulse rounded bg-slate-100" />
              <div className="h-2.5 w-2/3 animate-pulse rounded bg-slate-100" />
            </div>
          ) : null}

          {remoteText !== null && remoteText !== '' ? (
            <article className="mb-3 animate-rise-in rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-900">
                  <Cpu size={12} className="text-ink-500" />
                  模型生成简报
                </span>
                {webUsed ? <WebBadge /> : null}
              </div>
              <MarkdownLite content={remoteText} />
              {webNotice ? (
                <p className="mt-2 flex items-start gap-1 text-[10px] leading-4 text-amber-600">
                  <AlertCircle size={10} className="mt-0.5 shrink-0" />
                  {webNotice}
                </p>
              ) : null}
              <SourceChips sources={remoteSources} />
            </article>
          ) : null}

          {sections?.map((section, index) => {
            const content = typed[index] ?? '';
            const isCurrent = typing && content.length < section.content.length;
            return (
              <article
                key={section.id}
                className="mb-3 animate-rise-in rounded-xl border border-slate-200 bg-white p-3.5"
              >
                <div className="mb-2 min-w-0">
                  <h3 className="break-words text-xs font-semibold text-ink-900">{section.title}</h3>
                </div>
                {content ? (
                  <MarkdownLite content={content} />
                ) : (
                  <div className="space-y-1.5 py-1">
                    <div className="h-2.5 w-4/5 animate-pulse rounded bg-slate-100" />
                    <div className="h-2.5 w-3/5 animate-pulse rounded bg-slate-100" />
                  </div>
                )}
                {isCurrent ? (
                  <span className="animate-blink text-coral-500">▍</span>
                ) : null}
              </article>
            );
          })}

          {sections && sections.length > 0 && !typing ? (
            <p className="mb-3 flex items-center gap-1 text-[10px] text-ink-300">
              <AlertCircle size={10} />
              简报由本地确定性规则基于当前筛选数据生成，仅供分析参考。
            </p>
          ) : null}

          {messages.length > 0 ? (
            <div className="mt-4 space-y-2 border-t border-dashed border-slate-200 pt-3">
              <p className="text-[10px] font-medium uppercase tracking-wide text-ink-500">追问记录</p>
              {messages.map((message) => (
                <div
                  key={message.id}
                  className={`animate-rise-in rounded-xl p-2.5 ${
                    message.role === 'user'
                      ? 'ml-6 bg-ink-900 text-white'
                      : 'mr-2 border border-slate-200 bg-slate-50/80'
                  }`}
                >
                  {message.role === 'user' ? (
                    <p className="text-[12px] leading-5">{message.content}</p>
                  ) : message.content ? (
                    <div className="min-w-0">
                      {message.webSearch ? (
                        <div className="mb-1">
                          <WebBadge />
                        </div>
                      ) : null}
                      <MarkdownLite content={message.content} />
                      <SourceChips sources={message.sources ?? []} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 py-1 text-[11px] text-ink-500">
                      <Loader2 size={12} className="animate-spin" />
                      正在思考…
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : null}

          {sections && sections.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-ink-500">
              当前筛选无命中影片，请放宽条件后重新生成。
            </div>
          ) : null}
        </div>

        <footer className="shrink-0 border-t border-slate-100 px-4 py-3">
          {typing ? (
            <button
              type="button"
              onClick={skipTyping}
              className="mb-2 inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-ink-500 hover:bg-slate-50"
            >
              <Square size={10} />
              跳过动画
            </button>
          ) : null}

          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setConfig((prev) => ({ ...prev, enableWebSearch: !prev.enableWebSearch }))
              }
              disabled={!usingRemote || !webSupport.supported}
              title={
                !usingRemote
                  ? '请先在右上角「模型配置」接入外部 API Key 后使用联网搜索'
                  : !webSupport.supported
                    ? '当前服务商不支持原生联网，可切换至通义千问 / 智谱 GLM / OpenRouter / Gemini / Perplexity'
                    : '一键开启或关闭本次追问的联网检索'
              }
              aria-pressed={webActive}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                webActive
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                  : 'border-slate-200 bg-white text-ink-500 hover:bg-slate-50'
              } disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <Globe size={11} />
              联网搜索
              {webActive ? <span className="font-medium">已开启</span> : null}
            </button>
            <span className="hidden h-3 w-px bg-slate-200 sm:block" />
            {PROMPT_SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                disabled={chatting}
                onClick={() => void sendQuestion(suggestion)}
                className="chip bg-white text-[11px] text-ink-700 transition-colors hover:border-ink-900/20 hover:bg-slate-50 disabled:opacity-50"
              >
                {suggestion}
              </button>
            ))}
          </div>

          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void sendQuestion(input);
            }}
          >
            <input
              className="field py-2 text-xs"
              placeholder="继续追问，例如：过滤阈值调到 1000 后 TOP 10 有何变化？"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              disabled={chatting}
            />
            <button
              type="submit"
              disabled={!input.trim() || chatting}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-white transition-colors hover:bg-ink-700 disabled:bg-slate-200 disabled:text-slate-400"
              aria-label="发送追问"
            >
              {chatting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            </button>
          </form>
          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-ink-300 hover:text-ink-500 sm:hidden"
          >
            <ChevronDown size={10} className={settingsOpen ? 'rotate-180' : ''} />
            模型配置
          </button>
        </footer>
      </aside>
    </div>
  );
}

export default AiBriefingDrawer;
