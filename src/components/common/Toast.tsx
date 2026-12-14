import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useEffect } from 'react';

export type ToastType = 'success' | 'warning' | 'error' | 'info';

export interface ToastItem {
  id: number;
  type: ToastType;
  title: string;
  description?: string;
}

interface ToastStackProps {
  items: ToastItem[];
  onDismiss: (id: number) => void;
}

const ICONS = {
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertTriangle,
  info: Info,
} as const;

const ACCENTS: Record<ToastType, string> = {
  success: 'text-emerald-600 bg-emerald-50',
  warning: 'text-amber-600 bg-amber-50',
  error: 'text-coral-500 bg-red-50',
  info: 'text-ink-700 bg-slate-100',
};

const AUTO_DISMISS_MS: Record<ToastType, number> = {
  success: 4000,
  warning: 5000,
  error: 5000,
  info: 4000,
};

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(item.id), AUTO_DISMISS_MS[item.type]);
    return () => window.clearTimeout(timer);
  }, [item.id, item.type, onDismiss]);

  const Icon = ICONS[item.type];

  return (
    <div
      role="status"
      className="pointer-events-auto flex w-[min(92vw,360px)] animate-rise-in items-start gap-3 rounded-xl border border-slate-200/80 bg-white p-3 shadow-lg"
    >
      <span className={`mt-0.5 rounded-md p-1 ${ACCENTS[item.type]}`}>
        <Icon size={15} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink-900">{item.title}</p>
        {item.description ? (
          <p className="mt-0.5 break-words text-xs leading-5 text-ink-500">{item.description}</p>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="关闭提示"
        onClick={() => onDismiss(item.id)}
        className="rounded p-1 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
      >
        <X size={14} />
      </button>
    </div>
  );
}

export function ToastStack({ items, onDismiss }: ToastStackProps) {
  if (items.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[70] flex flex-col items-end gap-2 px-3 sm:right-4 sm:left-auto sm:top-4 sm:px-0">
      {items.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

export default ToastStack;
