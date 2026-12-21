import { Download } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import type { EChartHandle } from './EChart';

interface ChartCardProps {
  title: string;
  subtitle?: string;
  /** 副标题排版覆盖：长文案在窄屏可换行，默认单行截断 */
  subtitleClassName?: string;
  actions?: ReactNode;
  chartRef: RefObject<EChartHandle>;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

function todayStamp(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** 统一图表容器：标题 / 副标题 / 操作槽位 / 高清 PNG 导出。 */
export function ChartCard({
  title,
  subtitle,
  subtitleClassName = 'truncate',
  actions,
  chartRef,
  children,
  className = '',
  bodyClassName = 'h-72',
}: ChartCardProps) {
  const handleExport = () => {
    const safeTitle = title.replace(/[\\/:*?"<>|]/g, '').trim();
    chartRef.current?.exportToPng(`${safeTitle}_${todayStamp()}.png`);
  };

  return (
    <section className={`panel flex flex-col p-4 lg:p-5 ${className}`}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-ink-900 sm:text-[15px]">{title}</h3>
          {subtitle ? (
            <p className={`mt-0.5 text-xs text-ink-500 ${subtitleClassName}`}>{subtitle}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {actions}
          <button
            type="button"
            onClick={handleExport}
            title="导出 PNG"
            aria-label={`导出 ${title} 为 PNG`}
            className="rounded-md p-1.5 text-ink-500 transition-colors hover:bg-slate-100 hover:text-ink-900"
          >
            <Download size={15} />
          </button>
        </div>
      </header>
      <div className={`relative ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export default ChartCard;
