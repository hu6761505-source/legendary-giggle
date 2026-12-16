import { Check, Copy, Download, QrCode, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';

interface SharePopoverProps {
  open: boolean;
  onClose: () => void;
}

const LOCAL_HOST_PATTERN = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])$/i;
const TRIGGER_SELECTOR = 'button[aria-label="分享看板（生成二维码）"]';

function createOfficialShareUrl(): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.searchParams.set('source', 'official');
  // 微信会按完整 URL 缓存页面，版本参数确保新二维码打开最新构建。
  url.searchParams.set('v', Date.now().toString(36));
  return url.toString();
}

export function SharePopover({ open, onClose }: SharePopoverProps) {
  const [url, setUrl] = useState(createOfficialShareUrl);
  const [copied, setCopied] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setUrl(createOfficialShareUrl());
    setCopied(false);
  }, [open]);

  // 点击面板外部关闭。header 含 backdrop-blur，会成为 fixed 元素的包含块，
  // 因此不使用 fixed 遮罩，改为监听 document 上的指针事件。
  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(TRIGGER_SELECTOR)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const handleCopy = useCallback(async () => {
    if (!url.trim()) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('复制以下链接', url);
    }
  }, [url]);

  const handleDownload = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = 'novel-insight-qr.png';
    link.click();
  }, []);

  const trimmed = url.trim();

  // 提示跟随输入链接的主机名：填入线上地址后本地提示自动消失
  const isLocal = useMemo(() => {
    if (!trimmed) return false;
    try {
      return LOCAL_HOST_PATTERN.test(new URL(trimmed).hostname);
    } catch {
      return false;
    }
  }, [trimmed]);

  if (!open) return null;

  return (
    <>
      <div
        ref={panelRef}
        role="dialog"
        aria-label="分享看板"
        className="absolute right-0 top-full z-40 mt-2 w-[min(17rem,calc(100vw-2rem))] rounded-xl border border-slate-200 bg-white p-3.5 shadow-xl"
      >
        <div className="mb-2 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-900">
              <QrCode size={13} />
              扫码在手机上打开
            </p>
            <p className="mt-0.5 text-[10px] text-ink-500">用手机相机或微信「扫一扫」</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭分享"
            className="shrink-0 rounded p-0.5 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
          >
            <X size={13} />
          </button>
        </div>

        <div className="mx-auto w-[150px] rounded-lg border border-slate-200 bg-white p-2">
          {trimmed ? (
            <QRCodeCanvas
              value={trimmed}
              size={512}
              level="M"
              marginSize={2}
              ref={canvasRef}
              style={{ width: '100%', height: 'auto', display: 'block' }}
            />
          ) : (
            <div className="flex h-[134px] items-center justify-center text-[11px] text-ink-500">
              请输入链接
            </div>
          )}
        </div>

        {isLocal ? (
          <p className="mt-2 rounded-md bg-amber-50 px-2 py-1 text-[10px] leading-4 text-amber-700">
            当前是本地地址，手机无法直接访问。可改为线上站点地址后再分享。
          </p>
        ) : null}

        <label className="mt-2 block text-[10px] font-medium text-ink-500" htmlFor="share-url">
          分享链接
        </label>
        <input
          id="share-url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          spellCheck={false}
          placeholder="https://..."
          className="mt-1 w-full rounded-md border border-slate-200 px-2 py-1 text-[11px] text-ink-700 outline-none transition-colors focus:border-sky-400"
        />

        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            disabled={!trimmed}
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-ink-900 px-2 py-1.5 text-[11px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            {copied ? '已复制' : '复制链接'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={!trimmed}
            className="inline-flex items-center justify-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-ink-600 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <Download size={11} />
            下载
          </button>
        </div>
      </div>
    </>
  );
}

export default SharePopover;
