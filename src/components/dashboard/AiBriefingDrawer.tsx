import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  Cpu,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiBriefingMessage, AiConfig, FilterState, Novel, SnapshotDiff } from '../../types/novel';
import type { ToastType } from '../common/Toast';
import {
  DEFAULT_AI_CONFIG,
  PROMPT_SUGGESTIONS,
  answerLocalQuestion,
  buildLocalBriefing,
  buildMessages,
  clearAiConfig,
  loadAiConfig,
  saveAiConfig,
  streamChatCompletion,
  type BriefingInput,
  type BriefingSection,
} from '../../utils/aiAnalyst';
import { describeScope } from '../../utils/analytics';

interface AiBriefingDrawerProps {
  open: boolean;
  onClose: () => void;
  filtered: Novel[];
  all: Novel[];
  filters: FilterState;
  snapshot: SnapshotDiff | null;
  isMobile: boolean;
  onToast: (type: ToastType, title: string, description?: string) => void;
}

const TYPING_TICK = 30;
const CHARS_PER_TICK = 2;

let messageSeed = 0;
function nextMessageId(): string {
  messageSeed += 1;
  return `msg_${Date.now()}_${messageSeed}`;
}

function renderInline(text: string, keyPrefix: string) {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((token) => token !== '');
  return tokens.map((token, index) => {
    const key = `${keyPrefix}_${index}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      return (
        <strong key={key} className="font-semibold text-ink-900">
          {token.slice(2, -2)}
        </strong>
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

export function AiBriefingDrawer({
  open,
  onClose,
  filtered,
  all,
  filters,
  snapshot,
  isMobile,
  onToast,
}: AiBriefingDrawerProps) {
  const [config, setConfig] = useState<AiConfig>(() => loadAiConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [sections, setSections] = useState<BriefingSection[] | null>(null);
  const [typed, setTyped] = useState<string[]>([]);
  const [typing, setTyping] = useState(false);
  const [remoteText, setRemoteText] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generatedScope, setGeneratedScope] = useState('');
  const [messages, setMessages] = useState<AiBriefingMessage[]>([]);
  const [input, setInput] = useState('');
  const [chatting, setChatting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const scopeLabel = useMemo(
    () => describeScope(filters, filtered.length),
    [filters, filtered.length],
  );

  const briefingInput: BriefingInput = useMemo(
    () => ({ filtered, all, filters, snapshot }),
    [filtered, all, filters, snapshot],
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

    const inputSnapshot = briefingInput;
    const scope = describeScope(inputSnapshot.filters, inputSnapshot.filtered.length);

    if (config.enabled && config.apiKey.trim() && config.model.trim()) {
      setSections(null);
      setGeneratedScope(scope);
      setGenerating(true);
      setRemoteText('');
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamChatCompletion({
          config,
          messages: buildMessages(inputSnapshot),
          signal: controller.signal,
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
  }, [briefingInput, config, onToast, startLocalTyping, stopTyping]);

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
    };
  }, []);

  useEffect(() => {
    if (chatting) {
      chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, chatting]);

  const handleCopy = async (id: string, title: string, content: string) => {
    try {
      await navigator.clipboard.writeText(`### ${title}\n\n${content}`);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
      onToast('success', '已复制 Markdown', '可直接粘贴到报告或文档中');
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

    const useRemote = config.enabled && config.apiKey.trim() && config.model.trim();

    if (!useRemote) {
      const answer = answerLocalQuestion(question, briefingInput);
      setMessages((prev) => [
        ...prev,
        { id: nextMessageId(), role: 'assistant', content: answer, createdAt: Date.now() },
      ]);
      return;
    }

    const answerId = nextMessageId();
    setChatting(true);
    setMessages((prev) => [
      ...prev,
      { id: answerId, role: 'assistant', content: '', createdAt: Date.now() },
    ]);

    try {
      await streamChatCompletion({
        config,
        messages: buildMessages(briefingInput, question),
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
      config.enabled ? '已启用自定义模型' : '已保存设置',
      config.enabled ? `后续简报将调用 ${config.model}` : '未启用模型时将使用本地规则引擎',
    );
  };

  const resetConfig = () => {
    clearAiConfig();
    setConfig(DEFAULT_AI_CONFIG);
    onToast('info', '已清除 API 配置', '密钥已从 sessionStorage 中移除');
  };

  if (!open) return null;

  const stale = Boolean(generatedScope) && generatedScope !== scopeLabel;
  const usingRemote = Boolean(config.enabled && config.apiKey.trim() && config.model.trim());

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
        aria-label="AI 题材趋势简报"
      >
        <header className="shrink-0 border-b border-slate-100 px-4 py-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
                <span className="rounded-md bg-red-50 p-1 text-coral-500">
                  <Sparkles size={13} />
                </span>
                AI 题材趋势简报
              </h2>
              <p className="mt-0.5 text-[11px] text-ink-500">
                {usingRemote ? `自定义模型 · ${config.model}` : '本地智能规则引擎 · 无需 API Key'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => setSettingsOpen((prev) => !prev)}
                className={`rounded-md p-1.5 transition-colors ${
                  settingsOpen ? 'bg-slate-100 text-ink-900' : 'text-ink-500 hover:bg-slate-100'
                }`}
                aria-label="API 设置"
                title="API 设置"
              >
                <Settings2 size={16} />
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
            <div className="mt-2.5 animate-fade-in rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1 text-[11px] font-medium text-ink-700">
                  <KeyRound size={12} />
                  OpenAI 兼容 API（可选）
                </p>
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-500">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-ink-900"
                    checked={config.enabled}
                    onChange={(event) => setConfig((prev) => ({ ...prev, enabled: event.target.checked }))}
                  />
                  启用
                </label>
              </div>
              <div className="mt-2 space-y-1.5">
                <input
                  className="field py-1.5 text-xs"
                  placeholder="Base URL，例如 https://api.openai.com/v1"
                  value={config.baseUrl}
                  onChange={(event) => setConfig((prev) => ({ ...prev, baseUrl: event.target.value }))}
                />
                <input
                  className="field py-1.5 text-xs"
                  placeholder="Model，例如 gpt-4o-mini"
                  value={config.model}
                  onChange={(event) => setConfig((prev) => ({ ...prev, model: event.target.value }))}
                />
                <div className="relative">
                  <input
                    className="field py-1.5 pr-14 text-xs"
                    type={showKey ? 'text' : 'password'}
                    placeholder="API Key"
                    value={config.apiKey}
                    autoComplete="off"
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
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="flex-1 text-[10px] leading-4 text-ink-500">
                  仅保存在本浏览器 sessionStorage，不会上传服务器，也绝不会写入代码。
                </p>
                <button type="button" onClick={persistConfig} className="btn-primary px-2.5 py-1 text-[11px]">
                  保存
                </button>
                <button
                  type="button"
                  onClick={resetConfig}
                  className="btn px-2 py-1 text-[11px]"
                  title="清除已保存的 Key"
                >
                  <Trash2 size={11} />
                </button>
              </div>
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
            <article className="mb-2.5 animate-rise-in rounded-xl border border-slate-200 bg-white p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-900">
                  <Cpu size={12} className="text-ink-500" />
                  模型生成简报
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy('remote', '模型生成简报', remoteText)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[10px] text-ink-500 hover:bg-slate-100 hover:text-ink-900"
                >
                  {copiedId === 'remote' ? <Check size={11} /> : <Copy size={11} />}
                  复制 Markdown
                </button>
              </div>
              <MarkdownLite content={remoteText} />
            </article>
          ) : null}

          {sections?.map((section, index) => {
            const content = typed[index] ?? '';
            const isCurrent = typing && content.length < section.content.length;
            return (
              <article
                key={section.id}
                className="mb-2.5 animate-rise-in rounded-xl border border-slate-200 bg-white p-3"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-ink-900">{section.title}</h3>
                  <button
                    type="button"
                    onClick={() => void handleCopy(section.id, section.title, section.content)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[10px] text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
                    title="复制 Markdown"
                  >
                    {copiedId === section.id ? <Check size={11} /> : <Copy size={11} />}
                    复制 Markdown
                  </button>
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
              简报由本地确定性规则基于当前筛选数据生成，仅供创作参考。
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
                    <MarkdownLite content={message.content} />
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
              当前筛选无命中作品，请放宽条件后重新生成。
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

          <div className="mb-2 flex flex-wrap gap-1.5">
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
              placeholder="继续追问，例如：哪个题材更适合新人开书？"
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
            API 设置
          </button>
        </footer>
      </aside>
    </div>
  );
}

export default AiBriefingDrawer;
