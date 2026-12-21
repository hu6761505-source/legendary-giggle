import {
  AlertTriangle,
  Database,
  Download,
  Link2,
  RefreshCw,
  RotateCcw,
  Settings2,
  Share2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DataSourceMode } from '../../types/movie';
import { SharePopover } from './SharePopover';
import { BrandLogo } from '../common/BrandLogo';
import { formatBeijingFromMs, formatBeijingFull, formatBeijingShort } from '../../utils/analytics';

interface HeaderProps {
  sourceMode: DataSourceMode;
  sourceUrl: string | null;
  movieCount: number;
  syncAt: string | null;
  fetchedAt?: number | null;
  fallbackReason?: string;
  remoteUrl: string;
  refreshing: boolean;
  onRefresh: () => void;
  onApplyRemote: (url: string) => void;
  onClearRemote: () => void;
  onRestoreDefault: () => void;
  onImportFile: (file: File) => void;
  onOpenAi: () => void;
  onExportExcel: () => void;
}

function formatMoment(iso?: string | null): string {
  return formatBeijingShort(iso);
}

const BADGE_STYLES: Record<DataSourceMode, { dot: string; text: string; label: string }> = {
  remote: { dot: 'bg-emerald-500', text: 'text-ink-700', label: '远程数据' },
  'local-fallback': { dot: 'bg-amber-500', text: 'text-amber-700', label: '已降级' },
  'local-default': { dot: 'bg-slate-400', text: 'text-ink-700', label: '内置演示数据' },
  'custom-file': { dot: 'bg-sky-500', text: 'text-ink-700', label: '自定义文件' },
};

const REMOTE_URL_HISTORY_KEY = 'movie-insight.remote_url_history';
const MAX_HISTORY = 5;

const PRESET_SOURCES: Array<{ label: string; url: string; hint?: string }> = [
  {
    label: 'GitHub Raw 模板',
    url: 'https://raw.githubusercontent.com/<owner>/<repo>@main/data/movies.json',
    hint: '把 <owner>/<repo>/<branch> 换成你自己的仓库',
  },
  {
    label: 'jsDelivr CDN 模板',
    url: 'https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/data/movies.json',
    hint: 'GitHub 的国内加速镜像，支持 @版本号',
  },
  {
    label: 'Gitee 镜像模板',
    url: 'https://gitee.com/<owner>/<repo>/raw/main/data/movies.json',
    hint: '国内访问友好的代码托管',
  },
  {
    label: 'Trae 静态数据站',
    url: 'https://<site-id>.traesite.cn/data/movies.json',
    hint: '用 Trae 部署功能发布数据站后填入',
  },
];

interface ConnectionTest {
  status: 'idle' | 'loading' | 'ok' | 'warn' | 'error';
  message: string;
  recordCount?: number;
}

function RemoteSourcePopover({
  open,
  initialUrl,
  onClose,
  onApply,
  onClear,
}: {
  open: boolean;
  initialUrl: string;
  onClose: () => void;
  onApply: (url: string) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState(initialUrl);
  const [history, setHistory] = useState<string[]>([]);
  const [test, setTest] = useState<ConnectionTest>({ status: 'idle', message: '' });
  const [showPresets, setShowPresets] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(initialUrl);
      setTest({ status: 'idle', message: '' });
      try {
        const raw = localStorage.getItem(REMOTE_URL_HISTORY_KEY);
        setHistory(raw ? JSON.parse(raw) : []);
      } catch {
        setHistory([]);
      }
    }
  }, [open, initialUrl]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const trimmed = draft.trim();
  const invalid = trimmed !== '' && !/^https?:\/\//i.test(trimmed);

  const runTest = async (url: string) => {
    if (!url || invalid) return;
    setTest({ status: 'loading', message: '正在拉取并校验数据契约…' });
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(url, { signal: controller.signal, method: 'GET' });
      clearTimeout(timer);
      if (!resp.ok) {
        setTest({ status: 'error', message: `HTTP ${resp.status} 无法获取` });
        return;
      }
      const data = await resp.json();
      if (!Array.isArray(data)) {
        setTest({ status: 'error', message: '响应不是 JSON 数组（应为 movies.json）' });
        return;
      }
      const required = ['id', 'title', 'director', 'platform', 'category', 'reviewCount'];
      const first = data[0] as Record<string, unknown> | undefined;
      let missing = 0;
      for (const field of required) {
        if (!first || !(field in first)) missing++;
      }
      if (missing > 0) {
        setTest({
          status: 'warn',
          message: `契约字段缺失 ${missing} 个（${required.filter((f) => !first || !(f in first)).join('、')}），可能无法完整渲染`,
          recordCount: data.length,
        });
      } else {
        setTest({
          status: 'ok',
          message: `连通成功 · 共 ${data.length} 条数据 · 契约完整`,
          recordCount: data.length,
        });
      }
    } catch (err) {
      if ((err as DOMException).name === 'AbortError') {
        setTest({ status: 'error', message: '请求超时（>8s），检查网络或 URL 是否可达' });
      } else if (err instanceof TypeError) {
        setTest({ status: 'error', message: 'CORS 或网络错误：目标站点需允许跨域访问' });
      } else {
        setTest({ status: 'error', message: `错误：${(err as Error).message}` });
      }
    }
  };

  const apply = () => {
    const url = trimmed;
    // 保存历史
    try {
      const raw = localStorage.getItem(REMOTE_URL_HISTORY_KEY);
      const old: string[] = raw ? JSON.parse(raw) : [];
      const updated = [url, ...old.filter((u) => u !== url)].slice(0, MAX_HISTORY);
      localStorage.setItem(REMOTE_URL_HISTORY_KEY, JSON.stringify(updated));
    } catch {
      /* ignore */
    }
    onApply(url);
    onClose();
  };

  const testDot =
    test.status === 'ok'
      ? 'bg-emerald-500'
      : test.status === 'warn'
        ? 'bg-amber-500'
        : test.status === 'error'
          ? 'bg-rose-500'
          : test.status === 'loading'
            ? 'bg-sky-400 animate-pulse'
            : 'bg-slate-300';

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="远程源配置"
      className="absolute right-0 top-full z-40 mt-1.5 w-[min(94vw,440px)] animate-pop-in rounded-xl border border-slate-200 bg-white p-3 shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-1 text-xs font-semibold text-ink-900">
            <Link2 size={12} className="text-coral-500" />
            远程电影数据源
          </p>
          <p className="mt-0.5 text-[10px] leading-4 text-ink-500">
            留空则优先使用同域数据，失败时降级到内置样本；配置保存在浏览器本地。支持 GitHub / jsDelivr / Gitee / OSS 直链。
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭远程源配置"
          className="rounded p-1 text-ink-500 hover:bg-slate-100 hover:text-ink-900"
        >
          <X size={13} />
        </button>
      </div>

      {/* URL 输入 */}
      <input
        type="url"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setTest({ status: 'idle', message: '' });
        }}
        placeholder="https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/data/movies.json"
        className="field mt-2 py-1.5 text-[11px]"
        aria-label="远程 movies.json 地址"
      />
      {invalid ? (
        <p className="mt-1 text-[10px] text-coral-500">仅支持 http:// 或 https:// 的直链地址</p>
      ) : null}

      <p className="mt-1.5 rounded bg-slate-50 px-2 py-1 text-[10px] leading-4 text-ink-500">
        站内数据为默认来源；此处地址仅在点击「应用」后于当前标签页生效，刷新页面不会自动接管。
      </p>

      {/* 连通性测试 */}
      {test.status !== 'idle' ? (
        <p
          className={`mt-1.5 rounded px-2 py-1 text-[10px] leading-4 ${
            test.status === 'ok'
              ? 'bg-emerald-50 text-emerald-700'
              : test.status === 'warn'
                ? 'bg-amber-50 text-amber-700'
                : test.status === 'error'
                  ? 'bg-rose-50 text-rose-700'
                  : 'bg-slate-50 text-ink-500'
          }`}
        >
          <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle ${testDot}`} />
          {test.message}
        </p>
      ) : null}

      {/* 预设 / 历史 */}
      <div className="mt-2">
        <button
          type="button"
          onClick={() => setShowPresets((v) => !v)}
          className="text-[10px] text-coral-600 hover:underline"
        >
          {showPresets ? '▾ 收起预设与历史' : '▸ 展开预设模板与历史'}
        </button>

        {showPresets ? (
          <div className="mt-1.5 space-y-2 rounded-lg bg-slate-50 p-2">
            <div>
              <p className="text-[10px] font-semibold text-ink-700">预设模板</p>
              <ul className="mt-1 space-y-1">
                {PRESET_SOURCES.map((p) => (
                  <li key={p.label}>
                    <button
                      type="button"
                      onClick={() => setDraft(p.url)}
                      className="flex w-full items-start justify-between gap-2 rounded px-1.5 py-1 text-left hover:bg-white"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-medium text-ink-800">{p.label}</p>
                        <p className="truncate text-[9px] text-ink-500">{p.url}</p>
                      </div>
                      <span className="shrink-0 text-[9px] text-coral-500">填入</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {history.length > 0 ? (
              <div className="border-t border-slate-200 pt-2">
                <p className="text-[10px] font-semibold text-ink-700">历史记录</p>
                <ul className="mt-1 space-y-1">
                  {history.map((h) => (
                    <li key={h}>
                      <button
                        type="button"
                        onClick={() => setDraft(h)}
                        className="block w-full truncate rounded px-1.5 py-1 text-left text-[10px] text-ink-600 hover:bg-white"
                        title={h}
                      >
                        {h}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 操作栏 */}
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onClear();
            onClose();
          }}
          className="btn px-2 py-1 text-[11px]"
        >
          <RotateCcw size={11} />
          清空
        </button>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={invalid || !trimmed}
            onClick={() => runTest(trimmed)}
            className="btn px-2 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {test.status === 'loading' ? (
              <span className="inline-block h-2 w-2 animate-spin rounded-full border-2 border-coral-500 border-t-transparent" />
            ) : (
              <RefreshCw size={11} />
            )}
            测试连通
          </button>
          <button
            type="button"
            disabled={invalid || !trimmed}
            onClick={apply}
            className="btn-primary px-2.5 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Link2 size={11} />
            应用
          </button>
        </div>
      </div>

      <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[10px] leading-4 text-amber-700">
        目标站点需允许跨域（CORS）；dataset_meta.json 按同目录自动推导。建议数据发布后 24h 内可访问。
      </p>
    </div>
  );
}

export function Header({
  sourceMode,
  sourceUrl,
  movieCount,
  syncAt,
  fallbackReason,
  remoteUrl,
  refreshing,
  onRefresh,
  onApplyRemote,
  onClearRemote,
  onRestoreDefault,
  onImportFile,
  onOpenAi,
  onExportExcel,
  fetchedAt,
}: HeaderProps) {
  const [configOpen, setConfigOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches,
  );
  const badge = BADGE_STYLES[sourceMode];

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const query = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(query.matches);
    onChange();
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const statusTitle = [
    `数据生成时间（北京时间）：${formatBeijingFull(syncAt)}`,
    fetchedAt ? `页面本次拉取时间（北京时间）：${formatBeijingFromMs(fetchedAt)}` : '',
    fallbackReason ?? '',
    sourceUrl ?? '',
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur">
      {/* 桌面端单行紧凑吸顶：Logo+标题 / 状态胶囊 / 操作按钮，高约 60px */}
      <div className="mx-auto hidden h-[60px] w-full max-w-[1480px] items-center gap-3 px-6 lg:flex">
        <div className="flex shrink-0 items-center gap-2.5">
          <BrandLogo className="h-8 w-8 shadow-sm transition-transform duration-200 hover:scale-105" />
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold leading-tight text-ink-900">
              电影评分平均分 TOP 10
            </h1>
            <p className="hidden truncate text-[10px] leading-tight text-ink-500 xl:block">
              高分佳作数据可视化平台 · Movie Rating Analytics
            </p>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-center">
          <div className="relative max-w-full">
            <span
              className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] font-medium ${badge.text}`}
              title={statusTitle}
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${badge.dot}`} />
              <Database size={11} className="shrink-0 text-ink-300" />
              <span className="shrink-0">{badge.label}</span>
              <span className="shrink-0 text-ink-500">· {movieCount} 部</span>
              <span className="shrink-0 text-slate-300">·</span>
              <span className="shrink-0 text-[10px] text-ink-500">
                北京时间 {formatMoment(syncAt)}
              </span>

              {sourceMode === 'remote' || sourceMode === 'local-fallback' ? (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshing}
                  aria-label="重新拉取远程数据"
                  title="刷新远程数据"
                  className="rounded p-0.5 text-emerald-600 transition-colors hover:bg-emerald-50 disabled:opacity-60"
                >
                  <RefreshCw size={11} className={refreshing ? 'animate-spin' : ''} />
                </button>
              ) : null}

              {sourceMode === 'custom-file' ? (
                <button
                  type="button"
                  onClick={onRestoreDefault}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-sky-700 transition-colors hover:bg-sky-50"
                >
                  <RotateCcw size={10} />
                  恢复默认
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => setConfigOpen((prev) => !prev)}
                aria-label="配置远程数据源"
                aria-expanded={configOpen}
                title="远程源配置"
                className={`rounded p-0.5 transition-colors ${
                  configOpen ? 'text-ink-900' : 'text-ink-500 hover:text-ink-900'
                }`}
              >
                <Settings2 size={12} />
              </button>
              <button
                type="button"
                onClick={() => setShareOpen((prev) => !prev)}
                aria-label="分享看板（生成二维码）"
                aria-expanded={shareOpen}
                title="分享 / 二维码"
                className={`rounded p-0.5 transition-colors ${
                  shareOpen ? 'text-ink-900' : 'text-ink-500 hover:text-ink-900'
                }`}
              >
                <Share2 size={12} />
              </button>

              {sourceMode === 'local-fallback' ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-amber-700">
                  <AlertTriangle size={11} />
                  已切换内置数据
                </span>
              ) : null}
            </span>

            {isDesktop && configOpen ? (
              <RemoteSourcePopover
                open={configOpen}
                initialUrl={remoteUrl}
                onClose={() => setConfigOpen(false)}
                onApply={onApplyRemote}
                onClear={onClearRemote}
              />
            ) : null}
            {isDesktop && shareOpen ? (
              <SharePopover open={shareOpen} onClose={() => setShareOpen(false)} />
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <label
            className="btn relative h-8 cursor-pointer overflow-hidden px-3 py-1.5 text-xs"
            title="导入 CSV / JSON / 4 列 TSV 评分日志"
          >
            <Upload size={13} />
            <span>导入数据</span>
            <input
              type="file"
              accept=".csv,.json,.tsv,.txt,text/csv,text/tab-separated-values,application/json,text/plain,*/*"
              aria-label="选择要导入的 CSV、JSON 或 4 列 TSV 评分日志文件"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onImportFile(file);
                event.target.value = '';
              }}
            />
          </label>

          <button
            type="button"
            onClick={onExportExcel}
            className="btn h-8 px-3 py-1.5 text-xs"
            title="导出当前 TOP 10、筛选明细与计算摘要（Excel 工作簿）"
            aria-label="导出 Excel"
          >
            <Download size={13} />
            导出 Excel
          </button>

          <button
            type="button"
            onClick={onOpenAi}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-coral-500 px-3 text-xs font-medium text-white shadow-sm transition-all hover:bg-coral-400 active:scale-[0.98]"
            aria-label="打开 AI 趋势简报"
            title="AI 趋势简报"
          >
            <Sparkles size={14} />
            AI 趋势简报
          </button>
        </div>
      </div>

      {/* 手机端 / 平板端保留原有双行折叠 */}
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-2 px-3 py-2.5 sm:px-6 sm:py-3 lg:hidden">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo className="h-9 w-9 shadow-sm transition-transform duration-200 hover:scale-105 sm:h-10 sm:w-10" />
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold leading-tight text-ink-900 sm:text-base">
                电影评分平均分 TOP 10
              </h1>
              <p className="hidden truncate text-[11px] text-ink-500 sm:block">
                高分佳作数据可视化平台 · Movie Rating Analytics
              </p>
            </div>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/*
              移动端 / 微信 X5 内核会拦截「隐藏 input + ref.click()」的间接触发，
              因此改用 label 包裹 + 透明原生 file input 覆盖整个按钮区域，
              让手指触摸直接命中原生文件选择控件。
            */}
            <label
              className="btn relative cursor-pointer overflow-hidden px-2.5 sm:px-3"
              title="导入 CSV / JSON / 4 列 TSV 评分日志"
            >
              <Upload size={14} />
              <span className="hidden sm:inline">导入数据</span>
              <input
                type="file"
                accept=".csv,.json,.tsv,.txt,text/csv,text/tab-separated-values,application/json,text/plain,*/*"
                aria-label="选择要导入的 CSV、JSON 或 4 列 TSV 评分日志文件"
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) onImportFile(file);
                  // 重置以支持连续导入同名文件
                  event.target.value = '';
                }}
              />
            </label>

            <button
              type="button"
              onClick={onOpenAi}
              className="inline-flex items-center gap-1.5 rounded-lg bg-coral-500 px-2.5 py-2 text-sm font-medium text-white shadow-sm transition-all hover:bg-coral-400 active:scale-[0.98] sm:px-3"
              aria-label="打开 AI 趋势简报"
              title="AI 趋势简报"
            >
              <Sparkles size={15} />
              <span className="hidden sm:inline">AI 趋势简报</span>
            </button>
          </div>
        </div>

        <div className="relative flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium ${badge.text}`}
            title={[
              `数据生成时间（北京时间）：${formatBeijingFull(syncAt)}`,
              fetchedAt ? `页面本次拉取时间（北京时间）：${formatBeijingFromMs(fetchedAt)}` : '',
              fallbackReason ?? '',
              sourceUrl ?? '',
            ]
              .filter(Boolean)
              .join('\n')}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${badge.dot}`} />
            <Database size={11} className="shrink-0 text-ink-300" />
            <span className="shrink-0">{badge.label}</span>
            <span className="shrink-0 text-ink-500">· {movieCount} 部</span>

            {sourceMode === 'remote' ? (
              <>
                <span className="truncate text-[10px] text-emerald-600/80">
                  数据 {formatMoment(syncAt)}
                </span>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshing}
                  aria-label="重新拉取远程数据"
                  className="rounded p-0.5 text-emerald-600 transition-colors hover:bg-emerald-50 disabled:opacity-60"
                >
                  <RefreshCw size={11} className={refreshing ? 'animate-spin' : ''} />
                </button>
              </>
            ) : null}

            {sourceMode === 'local-fallback' ? (
              <>
                <span className="max-w-[150px] truncate text-[10px] text-amber-700 sm:max-w-[280px]">
                  {fallbackReason ?? '远程不可用'}
                </span>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshing}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-amber-700 transition-colors hover:bg-amber-50 disabled:opacity-60"
                >
                  <RefreshCw size={10} className={refreshing ? 'animate-spin' : ''} />
                  重试
                </button>
              </>
            ) : null}

            {sourceMode === 'custom-file' ? (
              <button
                type="button"
                onClick={onRestoreDefault}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-sky-700 transition-colors hover:bg-sky-50"
              >
                <RotateCcw size={10} />
                恢复默认
              </button>
            ) : null}
          </span>

          <button
            type="button"
            onClick={() => setConfigOpen((prev) => !prev)}
            aria-label="配置远程数据源"
            aria-expanded={configOpen}
            title="远程源配置"
            className={`rounded-full border border-slate-200 bg-white p-1.5 transition-colors ${
              configOpen ? 'text-ink-900' : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            <Settings2 size={12} />
          </button>

          <button
            type="button"
            onClick={() => setShareOpen((prev) => !prev)}
            aria-label="分享看板（生成二维码）"
            aria-expanded={shareOpen}
            title="分享 / 二维码"
            className={`rounded-full border border-slate-200 bg-white p-1.5 transition-colors ${
              shareOpen ? 'text-ink-900' : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            <Share2 size={12} />
          </button>

          {sourceMode === 'local-fallback' ? (
            <span className="inline-flex items-center gap-1 text-[10px] text-amber-700">
              <AlertTriangle size={11} />
              已自动切换内置数据
            </span>
          ) : null}

          {!isDesktop ? (
            <>
              <RemoteSourcePopover
                open={configOpen}
                initialUrl={remoteUrl}
                onClose={() => setConfigOpen(false)}
                onApply={onApplyRemote}
                onClear={onClearRemote}
              />
              <SharePopover open={shareOpen} onClose={() => setShareOpen(false)} />
            </>
          ) : null}
        </div>
      </div>
    </header>
  );
}

export default Header;
