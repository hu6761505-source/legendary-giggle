import { Flame, Library, Star, TrendingUp } from 'lucide-react';
import type { MetricKey } from '../../types/novel';
import { METRIC_OPTIONS } from '../../types/novel';
import type { KpiSummary } from '../../utils/analytics';
import { formatMetric, formatPercent, formatReading, metricUnit } from '../../utils/analytics';

interface KpiCardsProps {
  kpis: KpiSummary;
  metric: MetricKey;
}

export function KpiCards({ kpis, metric }: KpiCardsProps) {
  const metricOption = METRIC_OPTIONS.find((item) => item.key === metric) ?? METRIC_OPTIONS[0];
  const metricTotal =
    metric === 'subscriptions'
      ? kpis.totalSubscriptions
      : metric === 'monthlyTickets'
        ? kpis.totalMonthlyTickets
        : kpis.totalReading;
  const metricAvg = kpis.total === 0 ? 0 : metricTotal / kpis.total;
  const unit = metricUnit(metric);
  const topAvg =
    metric === 'subscriptions'
      ? kpis.topCategory?.avgSubscriptions
      : metric === 'monthlyTickets'
        ? kpis.topCategory?.avgMonthlyTickets
        : kpis.topCategory?.avgReading;

  const cards = [
    {
      label: '收录作品总数',
      value: kpis.total.toLocaleString('zh-CN'),
      unit: '本',
      sub: `覆盖全量 ${formatPercent(kpis.share)}（共 ${kpis.totalAll} 本）`,
      icon: Library,
      accent: 'bg-ink-900/5 text-ink-900',
    },
    {
      label: `${metricOption.label}总量`,
      value: formatMetric(metricTotal, metric),
      unit,
      sub: `平均 ${formatMetric(metricAvg, metric)} ${unit}/本 · 完结率 ${formatPercent(kpis.finishRate)}`,
      icon: TrendingUp,
      accent: 'bg-red-50 text-coral-500',
    },
    {
      label: '平均评分',
      value: kpis.avgRating.toFixed(1),
      unit: '分',
      sub: `平均字数 ${kpis.avgWordCount.toFixed(1)} 万字 · 总热度 ${formatReading(kpis.totalReading)}`,
      icon: Star,
      accent: 'bg-amber-50 text-amber-600',
    },
    {
      label: '当前最热题材',
      value: kpis.topCategory?.name ?? '—',
      unit: '',
      sub: kpis.topCategory
        ? `${kpis.topCategory.count} 本 · 均${metricOption.short} ${formatReading(topAvg ?? 0)}`
        : '暂无匹配数据',
      icon: Flame,
      accent: 'bg-red-50 text-coral-500',
      isText: true,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <article
            key={card.label}
            className="panel group relative overflow-hidden p-4 transition-shadow hover:shadow-md sm:p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="text-xs font-medium text-ink-500">{card.label}</p>
              <span className={`rounded-md p-1.5 ${card.accent}`}>
                <Icon size={15} />
              </span>
            </div>
            <p
              className={`mt-2 font-semibold tracking-tight text-ink-900 ${
                card.isText ? 'truncate text-xl sm:text-2xl' : 'text-2xl'
              }`}
            >
              {card.value}
              {card.unit ? (
                <span className="ml-1 text-xs font-normal text-ink-500">{card.unit}</span>
              ) : null}
            </p>
            <p className="mt-1.5 truncate text-[11px] text-ink-500" title={card.sub}>
              {card.sub}
            </p>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 scale-x-0 bg-gradient-to-r from-ink-900 via-ink-700 to-coral-500 transition-transform duration-300 group-hover:scale-x-100" />
          </article>
        );
      })}
    </div>
  );
}

export default KpiCards;
