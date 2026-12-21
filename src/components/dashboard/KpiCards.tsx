import { Flame, Library, Star, Users } from 'lucide-react';
import type { KpiSummary } from '../../utils/analytics';
import { formatPercent, formatReviewCount } from '../../utils/analytics';

interface KpiCardsProps {
  kpis: KpiSummary;
}

export function KpiCards({ kpis }: KpiCardsProps) {
  const avgReviewsPerMovie = kpis.total === 0 ? 0 : kpis.totalReviewCount / kpis.total;
  const topCategory = kpis.topCategory;

  const cards = [
    {
      label: '收录影片总数',
      value: kpis.total.toLocaleString('zh-CN'),
      unit: '部',
      sub: `覆盖全量 ${formatPercent(kpis.share)}（共 ${kpis.totalAll.toLocaleString('zh-CN')} 部）`,
      icon: Library,
      accent: 'bg-ink-900/5 text-ink-900',
    },
    {
      label: '平均评分',
      value: kpis.avgRating.toFixed(1),
      unit: '分',
      sub: `>= 8.5 高分佳作占比 ${formatPercent(kpis.highRatingRate)}`,
      icon: Star,
      accent: 'bg-amber-50 text-amber-600',
    },
    {
      label: '累计评价人数',
      value: formatReviewCount(kpis.totalReviewCount),
      unit: '人',
      sub: `篇均评价人数 ${formatReviewCount(avgReviewsPerMovie)} 人`,
      icon: Users,
      accent: 'bg-red-50 text-coral-500',
    },
    {
      label: '当前最热类型',
      value: topCategory?.name ?? '—',
      unit: '',
      sub: topCategory
        ? `${topCategory.count} 部 · 均分 ${topCategory.avgRating.toFixed(1)}`
        : '暂无匹配数据',
      icon: Flame,
      accent: 'bg-red-50 text-coral-500',
      isText: true,
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {cards.map((card) => {
        const Icon = card.icon;
        return (
          <article
            key={card.label}
            className="panel group relative overflow-hidden p-4 transition-shadow hover:shadow-md lg:p-5"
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
