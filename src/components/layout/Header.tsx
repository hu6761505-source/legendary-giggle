import {
  AlertTriangle,
  BarChart3,
  Database,
  FileDown,
  Link2,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DataSourceMode } from '../../types/novel';

interface HeaderProps {
  sourceMode: DataSourceMode;
  sourceUrl: string | null;
  novelCount: number;
  syncAt: string | null;
  fallbackReason?: string;
  remoteUrl: string;
  refreshing: boolean;
  onRefresh: () => void;
  onApplyRemote: (url: string) => void;
  onClearRemote: () => void;
  onRestoreDefault: () => void;
  onImportFile: (file: File) => void;
  onDownloadTemplate: () => void;
  onOpenAi: () => void;
}

function formatMoment(iso?: string | null): string {
  if (!iso) return '未知';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const BADGE_STYLES: Record<DataSourceMode, { dot: string; text: string; label: string }> = {
  remote: { dot: 'bg-emerald-500', text: 'text-ink-700', label: '远程数据' },
  'local-fallback': { dot: 'bg-amber-500', text: 'text-amber-700', label: '已降级' },
  'local-default': { dot: 'bg-slate-400', text: 'text-ink-700', label: '内置演示数据' },
  'custom-file': { dot: 'bg-sky-500', text: 'text-ink-700', label: '自定义文件' },
};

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
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) setDraft(initialUrl);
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

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="远程源配置"
      className="absolute right-0 top-full z-40 mt-1.5 w-[min(92vw,400px)] animate-pop-in rounded-xl border border-slate-200 bg-white p-3 shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-1 text-xs font-semibold text-ink-900">
            <Link2 size={12} className="text-coral-500" />
            远程源配置
          </p>
          <p className="mt-0.5 text-[10px] leading-4 text-ink-500">
            留空则使用内置数据；配置保存在浏览器本地，优先级高于环境变量。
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

      <input
        type="url"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="https://cdn.jsdelivr.net/gh/<owner>/<repo>@main/data_pipeline/exported/novels.json"
        className="field mt-2 py-1.5 text-[11px]"
        aria-label="远程 novels.json 地址"
      />
      {invalid ? (
        <p className="mt-1 text-[10px] text-coral-500">仅支持 http:// 或 https:// 的直链地址</p>
      ) : null}

      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onClear();
            onClose();
          }}
          className="btn px-2 py-1 text-[11px]"
        >
          <RotateCcw size={11} />
          清空配置
        </button>
        <button
          type="button"
          disabled={invalid}
          onClick={() => {
            onApply(trimmed);
            onClose();
          }}
          className="btn-primary px-2.5 py-1 text-[11px] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RefreshCw size={11} />
          测试并应用
        </button>
      </div>

      <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[10px] leading-4 text-amber-700">
        支持 GitHub Raw / jsDelivr / OSS 直链，目标需允许跨域（CORS）；dataset_meta.json 与
        snapshot_diff.json 默认按同目录自动推导。
      </p>
    </div>
  );
}

export function Header({
  sourceMode,
  sourceUrl,
  novelCount,
  syncAt,
  fallbackReason,
  remoteUrl,
  refreshing,
  onRefresh,
  onApplyRemote,
  onClearRemote,
  onRestoreDefault,
  onImportFile,
  onDownloadTemplate,
  onOpenAi,
}: HeaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const badge = BADGE_STYLES[sourceMode];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-canvas/85 backdrop-blur-md">
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-2 px-3 py-2.5 sm:px-6 sm:py-3">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-white shadow-sm">
              <BarChart3 size={18} />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold leading-tight text-ink-900 sm:text-base">
                网文数据洞察
              </h1>
              <p className="hidden truncate text-[11px] text-ink-500 sm:block">
                网络小说数据可视化系统 · Web Novel Analytics
              </p>
            </div>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="btn px-2.5 sm:px-3"
              title="导入 CSV / JSON"
            >
              <Upload size={14} />
              <span className="hidden sm:inline">导入数据</span>
            </button>

            <button
              type="button"
              onClick={onDownloadTemplate}
              className="btn hidden px-3 lg:inline-flex"
              title="下载 CSV 模板"
            >
              <FileDown size={14} />
              下载 CSV 模板
            </button>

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
            title={fallbackReason ?? sourceUrl ?? '内置演示数据'}
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${badge.dot}`} />
            <Database size={11} className="shrink-0 text-ink-300" />
            <span className="shrink-0">{badge.label}</span>
            <span className="shrink-0 text-ink-500">· {novelCount} 本</span>

            {sourceMode === 'remote' ? (
              <>
                <span className="hidden text-[10px] text-emerald-600/80 sm:inline">
                  同步 {formatMoment(syncAt)}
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

          {sourceMode === 'local-fallback' ? (
            <span className="inline-flex items-center gap-1 text-[10px] text-amber-700">
              <AlertTriangle size={11} />
              已自动切换内置数据
            </span>
          ) : null}

          <RemoteSourcePopover
            open={configOpen}
            initialUrl={remoteUrl}
            onClose={() => setConfigOpen(false)}
            onApply={onApplyRemote}
            onClear={onClearRemote}
          />
        </div>

        <input
          ref={inputRef}
          type="file"
          accept=".json,.csv,application/json,text/csv"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onImportFile(file);
            event.target.value = '';
          }}
        />
      </div>
    </header>
  );
}

export default Header;
