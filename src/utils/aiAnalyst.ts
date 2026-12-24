import type { AiConfig, FilterState, Movie } from '../types/movie';
import type { MrPipelineMeta } from '../types/mr';
import {
  AI_CONFIG_STORAGE_KEY,
  DEFAULT_AI_CONFIG,
  clearModelCache,
  clearPresetDrafts,
  normalizeAiConfig,
  streamAiCompletion,
} from '../services/aiProvider';
import {
  computeCategoryStats,
  computeCountryStats,
  computeKpis,
  computeMonthlyTrend,
  computePlatformStructure,
  describeScope,
  formatPercent,
  formatReviewCount,
} from './analytics';

/* ------------------------------------------------------------------ */
/* 结构定义                                                            */
/* ------------------------------------------------------------------ */

export interface BriefingSection {
  id: 'landscape' | 'pipeline' | 'opportunity' | 'advice';
  title: string;
  content: string;
}

export interface BriefingInput {
  filtered: Movie[];
  all: Movie[];
  filters: FilterState;
  /** MapReduce 真实流水线元数据（日志规模、阈值与过滤机制） */
  mrMeta?: MrPipelineMeta | null;
  /** 顶部 TOP 10 当前选用的最低评分人数阈值 */
  topThreshold?: number;
}

export interface PipelineSummary {
  dataset?: string;
  totalLogs: number;
  mapPairs: number;
  totalMovies: number;
  filteredMoviesUnder10: number;
  keptMovies: number;
  threshold: number;
  thresholds: Array<{
    minCount: number;
    filteredMovies: number;
    candidateMovies: number;
    top1: { title: string; avgRating: number; ratingCount: number } | null;
  }>;
  filteredHighRated: Array<{
    title: string;
    avgRating: number;
    ratingCount: number;
    category?: string;
  }>;
  top10Preview: Array<{
    rank: number;
    title: string;
    avgRating: number;
    ratingCount: number;
  }>;
}

function formatWan(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 10000000) {
    return `${(value / 10000).toLocaleString('zh-CN', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} 万`;
  }
  return Math.round(value).toLocaleString('zh-CN');
}

/** 汇总 MapReduce 流水线统计：日志规模、过滤剔除量、多档阈值与 TOP 10 预览。 */
export function summarizePipeline(meta?: MrPipelineMeta | null): PipelineSummary | null {
  if (!meta) return null;
  const threshold = meta.algorithm?.minRatingCount ?? 10;
  const totalLogs = meta.totalLogs ?? meta.realLogRows;
  const mapPairs = meta.mapPairs ?? meta.mapOutputPairs;
  const totalMovies = meta.totalMovies ?? meta.aggregatedMovies;
  const filtered = [...(meta.filteredMovies ?? [])].sort(
    (a, b) => b.avgRating - a.avgRating || b.ratingCount - a.ratingCount,
  );
  const filteredHighRated = filtered
    .filter((item) => item.avgRating >= 8)
    .slice(0, 5)
    .map((item) => ({
      title: item.title,
      avgRating: Math.round(item.avgRating * 100) / 100,
      ratingCount: item.ratingCount,
      category: item.category,
    }));
  const keptMovies = meta.keptMovies ?? Math.max(0, totalMovies - meta.filteredMoviesUnder10);
  const thresholds = meta.thresholds?.length
    ? meta.thresholds.map((item) => {
        const first = item.top10?.[0];
        return {
          minCount: item.minCount,
          filteredMovies: item.filteredMovies,
          candidateMovies: item.candidateMovies,
          top1: first
            ? {
                title: first.title,
                avgRating: Math.round(first.avgRating * 100) / 100,
                ratingCount: first.ratingCount,
              }
            : null,
        };
      })
    : [
        {
          minCount: threshold,
          filteredMovies: meta.filteredMoviesUnder10,
          candidateMovies: keptMovies,
          top1: meta.top10?.[0]
            ? {
                title: meta.top10[0].title,
                avgRating: Math.round(meta.top10[0].avgRating * 100) / 100,
                ratingCount: meta.top10[0].ratingCount,
              }
            : null,
        },
      ];
  return {
    dataset: meta.dataset,
    totalLogs,
    mapPairs,
    totalMovies,
    filteredMoviesUnder10: meta.filteredMoviesUnder10,
    keptMovies,
    threshold,
    thresholds,
    filteredHighRated,
    top10Preview: (meta.top10 ?? []).slice(0, 5).map((item, index) => ({
      rank: item.rank ?? index + 1,
      title: item.title,
      avgRating: Math.round(item.avgRating * 100) / 100,
      ratingCount: item.ratingCount,
    })),
  };
}

export interface AnalystSnapshot {
  scopeLabel: string;
  scopeCount: number;
  sections: BriefingSection[];
}

export const PROMPT_SUGGESTIONS = [
  '为什么必须过滤评分人数 < 10？',
  '高分冷门遗珠电影推荐',
  '各平台与制片国家口碑差异',
] as const;

export const UI_COPY = {
  title: 'AI 电影趋势简报',
  subtitle: '基于当前筛选数据的确定性分析，可切换为自建模型',
  emptyScope: '当前筛选没有命中影片，请放宽筛选条件后再生成简报。',
};

/* ------------------------------------------------------------------ */
/* 通用小工具                                                          */
/* ------------------------------------------------------------------ */

function bullet(lines: string[]): string {
  return lines.filter(Boolean).map((line) => `- ${line}`).join('\n');
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 关键数据内联高亮标记：`==8.1==` 渲染为柔和底色。 */
function hl(text: string | number): string {
  return `==${text}==`;
}

function hasActiveFilters(filters: FilterState): boolean {
  return (
    filters.platform !== 'all' ||
    filters.regionGroup !== 'all' ||
    filters.category !== 'all' ||
    filters.status !== 'all' ||
    filters.country !== 'all' ||
    filters.director !== 'all'
  );
}

interface HiddenGem {
  title: string;
  year: number | null;
  rating: number;
  reviewCount: number;
  category: string;
}

/** 高分低评遗珠：评分 >= 8.3 且评价人数位于当前样本中后段。 */
function pickHiddenGems(movies: Movie[], limit = 3): HiddenGem[] {
  if (movies.length === 0) return [];
  const sortedReviews = [...movies.map((movie) => movie.reviewCount)].sort((a, b) => a - b);
  const median = sortedReviews[Math.floor(sortedReviews.length / 2)] ?? 0;
  return movies
    .filter((movie) => movie.rating >= 8.3 && movie.reviewCount <= median)
    .sort((a, b) => b.rating - a.rating || a.reviewCount - b.reviewCount)
    .slice(0, limit)
    .map((movie) => ({
      title: movie.title,
      year: movie.releaseYear ?? null,
      rating: movie.rating,
      reviewCount: movie.reviewCount,
      category: movie.category,
    }));
}

/** 平台均衡度：最大平台占比与各平台均分差异。 */
function platformBalance(movies: Movie[]) {
  const stats = computePlatformStructure(movies);
  if (stats.length === 0) return null;
  const top = stats[0];
  const weakest = [...stats].sort((a, b) => a.share - b.share)[0];
  return {
    stats,
    top,
    weakest,
    maxShare: top.share,
    balanced: top.share <= 30,
    ratingGap: round1(
      Math.max(...stats.map((item) => item.avgRating)) -
        Math.min(...stats.map((item) => item.avgRating)),
    ),
  };
}

/* ------------------------------------------------------------------ */
/* 四大分析板块                                                        */
/* ------------------------------------------------------------------ */

function buildLandscape(input: BriefingInput): string {
  const kpis = computeKpis(input.filtered, input.all);
  const fullScope = !hasActiveFilters(input.filters);
  const lines: string[] = [];

  const highRated = input.filtered.filter((movie) => movie.rating >= 8.5).length;
  lines.push(
    `当前作用域共 ${hl(kpis.total.toLocaleString('zh-CN'))} 部影片，平均评分 ${hl(
      kpis.avgRating.toFixed(1),
    )}，其中 ≥8.5 分的高分佳作 ${hl(highRated.toLocaleString('zh-CN'))} 部（占 ${hl(
      formatPercent(kpis.highRatingRate),
    )}），累计评价 ${hl(formatReviewCount(kpis.totalReviewCount))} 条。`,
  );

  if (fullScope) {
    lines.push(
      `本简报基于全库数据直接展开：${kpis.total} 部影片覆盖六个公开平台，全库均分 ${hl(
        kpis.avgRating.toFixed(1),
      )} 即为所有对比的基准。`,
    );
  } else {
    const gap = round1(kpis.avgRating - mean(input.all.map((movie) => movie.rating)));
    lines.push(
      `当前筛选命中全库 ${hl(formatPercent(kpis.share))} 的影片，作用域均分 ${
        gap === 0
          ? '与全库基准持平'
          : `${gap > 0 ? '高于' : '低于'}全库基准 ${hl(`${gap > 0 ? '+' : ''}${gap.toFixed(1)}`)} 分`
      }。`,
    );
  }

  const balance = platformBalance(input.filtered);
  if (balance) {
    const ranked = balance.stats
      .slice(0, 3)
      .map((item) => `${item.platform} ${formatPercent(item.share)}`)
      .join('、');
    lines.push(
      balance.balanced
        ? `多源结构相对健康：最大平台 ${balance.top.platform} 仅占 ${hl(
            formatPercent(balance.maxShare),
          )}，前三为 ${ranked}，不存在单一平台压过其余来源的偏斜；各平台均分极差 ${hl(
            balance.ratingGap.toFixed(1),
          )} 分，评分口径基本可比。`
        : `多源结构偏斜明显：${balance.top.platform} 占到 ${hl(
            formatPercent(balance.maxShare),
          )}，建议在结论解读时留意该平台的评分习惯，其余平台（如 ${
            balance.weakest.platform
          }）仅作补充参考。`,
    );
  }

  const countries = computeCountryStats(input.filtered)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);
  if (countries.length > 0) {
    const total = Math.max(1, input.filtered.length);
    lines.push(
      `制片国家 / 地区以 ${countries
        .map(
          (item) =>
            `${item.name}（${formatPercent((item.count / total) * 100)} · 均分 ${item.avgRating.toFixed(
              1,
            )}）`,
        )
        .join('、')} 居前，前三合计占 ${formatPercent(
        (countries.reduce((sum, item) => sum + item.count, 0) / total) * 100,
      )}，其余国家 / 地区以长尾补充。`,
    );
  }

  return bullet(lines);
}

function buildPipelineSection(input: BriefingInput): string {
  const pipeline = summarizePipeline(input.mrMeta);
  if (!pipeline) {
    return bullet(['当前尚未加载 MapReduce 流水线元数据，无法评估评分人数过滤对推荐位质量的影响。']);
  }
  const selected = input.topThreshold ?? pipeline.threshold;
  const current = pipeline.thresholds.find((item) => item.minCount === selected);
  const base = pipeline.thresholds.find((item) => item.minCount === pipeline.threshold);
  const alpha = pipeline.top10Preview[0];
  const lines: string[] = [];

  lines.push(
    `${pipeline.dataset ? `${pipeline.dataset} ` : ''}全量真实日志 ${hl(
      pipeline.totalLogs.toLocaleString('zh-CN'),
    )} 行（约 ${formatWan(pipeline.totalLogs)} 条）经 Map 输出 ${hl(
      pipeline.mapPairs.toLocaleString('zh-CN'),
    )} 个 (movie_id → rating, 1) 键值对，Combiner 预聚合后由 Reduce 单遍累加出 ${hl(
      pipeline.totalMovies.toLocaleString('zh-CN'),
    )} 部影片的评分均值。`,
  );
  lines.push(
    `HAVING COUNT(*) >= ${pipeline.threshold} 与 Filter 算子共剔除 ${hl(
      pipeline.filteredMoviesUnder10.toLocaleString('zh-CN'),
    )} 部样本不足 ${pipeline.threshold} 人的影片，保留 ${hl(
      pipeline.keptMovies.toLocaleString('zh-CN'),
    )} 部进入 TOP 10 候选。这一步拦下的正是“2–3 人打 10 分”造成的均分虚高：这类影片在未过滤时均分可直接顶到 10.00，过滤后被彻底挡在榜单之外。`,
  );

  const topText = alpha
    ? `当前榜首为《${alpha.title}》${alpha.avgRating.toFixed(2)} 分（${alpha.ratingCount.toLocaleString(
        'zh-CN',
      )} 人评分），`
    : '';
  if (selected <= pipeline.threshold) {
    lines.push(
      `${topText}当前选用 ${hl(`≥${selected}`)} 人基线阈值，兼顾长尾覆盖与榜单可信度；${
        base ? `该档下有效候选 ${base.candidateMovies.toLocaleString('zh-CN')} 部` : ''
      }，适合作为默认展示口径。`,
    );
  } else if (current) {
    const strict = selected >= 1000;
    lines.push(
      `${topText}当前选用 ${hl(`≥${selected.toLocaleString('zh-CN')}`)} 人阈值，有效候选收缩到 ${hl(
        current.candidateMovies.toLocaleString('zh-CN'),
      )} 部${
        current.top1
          ? `，TOP 1 为《${current.top1.title}》${current.top1.avgRating.toFixed(2)} 分（${current.top1.ratingCount.toLocaleString(
              'zh-CN',
            )} 人）`
          : ''
      }。${
        strict
          ? '该档以千人为门槛，排序几乎只由影史经典主导，榜单极稳但会牺牲当代佳作。'
          : '该档把噪音样本进一步压低，榜单稳定性明显高于基线，同时仍保留一定新片空间。'
      }`,
    );
  } else {
    lines.push(`${topText}当前选用 ${hl(`≥${selected}`)} 人阈值，对应有效候选约 ${pipeline.keptMovies.toLocaleString('zh-CN')} 部。`);
  }

  return bullet(lines);
}

function buildOpportunitySection(input: BriefingInput): string {
  const kpis = computeKpis(input.filtered, input.all);
  const overall = kpis.avgRating;
  const categories = computeCategoryStats(input.filtered);
  const lines: string[] = [];

  const specialties = categories
    .filter((item) => item.share < 10 && item.avgRating > overall && item.count >= 2)
    .sort((a, b) => b.avgRating - a.avgRating || b.count - a.count)
    .slice(0, 2);
  const tails = [
    '样本不大但口碑扎实，适合做专题策展而不是首页大流量位。',
    '属于“小体量高口碑”，更适合放进榜单专题做长尾召回。',
  ];
  if (specialties.length > 0) {
    specialties.forEach((item, index) => {
      const gap = round1(item.avgRating - overall);
      lines.push(
        `**高口碑细分类型 · ${item.category}**：仅 ${hl(
          `${item.count} 部`,
        )}（占 ${formatPercent(item.share)}），平均分却有 ${hl(item.avgRating.toFixed(1))}，高出大盘 ${hl(
          `+${gap.toFixed(1)}`,
        )} 分——${tails[index] ?? '口碑验证有效，可小步放量。'}`,
      );
    });
  } else {
    lines.push(
      `**高口碑细分类型**：当前没有“占比低于 10% 且均分显著高于 ${overall.toFixed(
        1,
      )} 分”的类型，说明高分集中在主流类型内部，细分切口暂未形成口碑优势。`,
    );
  }

  const mainstream = categories[0];
  if (mainstream) {
    const gap = round1(mainstream.avgRating - overall);
    const verdict =
      gap >= 0.1
        ? `均分高出大盘 ${gap.toFixed(1)} 分，属于量质齐升，可作为首页主力盘`
        : gap <= -0.1
          ? `均分落后大盘 ${Math.abs(gap).toFixed(1)} 分，口碑分化，核心位只建议放其中 ≥8.5 分的头部单片`
          : '均分与大盘基本持平，走量可以但难靠类型本身拉口碑';
    lines.push(
      `**大众热门类型 · ${mainstream.category}**：${hl(
        `${mainstream.count} 部`,
      )}、占 ${hl(formatPercent(mainstream.share))}，平均分 ${hl(
        mainstream.avgRating.toFixed(1),
      )}（${verdict}）。`,
    );
  }

  const gems = pickHiddenGems(input.filtered, 3);
  if (gems.length > 0) {
    lines.push(
      `**高分低评遗珠 TOP 3**：${gems
        .map(
          (gem) =>
            `《${gem.title}》${gem.year ? `（${gem.year}）` : ''} ${hl(
              gem.rating.toFixed(1),
            )} 分 / ${hl(`${formatReviewCount(gem.reviewCount)}人`)}`,
        )
        .join('、')}——评分已在高分区，但评价人数落后于同分影片，属于典型“被淹没的佳作”。`,
    );
  } else {
    lines.push(
      `**高分低评遗珠**：当前样本中 8.3 分以上影片的评价人数都位于中前段，暂时没有明显被低估的冷门佳作。`,
    );
  }

  return bullet(lines);
}

function buildAdviceSection(input: BriefingInput): string {
  const pipeline = summarizePipeline(input.mrMeta);
  const balance = platformBalance(input.filtered);
  const kpis = computeKpis(input.filtered, input.all);
  const categories = computeCategoryStats(input.filtered);
  const specialty = categories
    .filter((item) => item.share < 10 && item.avgRating > kpis.avgRating && item.count >= 2)
    .sort((a, b) => b.avgRating - a.avgRating)[0];
  const lines: string[] = [];

  const strict = pipeline?.thresholds.find((item) => item.minCount === 1000);
  lines.push(
    `**阈值分层**：基础防刷分线保持 ${hl('≥10')}，用于全量榜单与长尾曝光；首页核心推荐位建议提到 ${hl(
      '≥1,000',
    )}${strict ? `（当前该档有效候选 ${strict.candidateMovies.toLocaleString('zh-CN')} 部）` : ''}，用样本量换榜单公信力；中间档 ≥100 作为专题页口径。`,
  );
  lines.push(
    specialty
      ? `**专题栏**：围绕 ${hl(specialty.category)} 这类“低占比高均分”类型开设口碑专题（样本 ${specialty.count} 部、均分 ${specialty.avgRating.toFixed(
          1,
        )}），放在二级推荐位做长尾分发，成本低且不易失手。`
      : `**专题栏**：当前类型均分差异不大，建议按“高分区（≥8.5）”而非按类型开专题，直接聚合全库高分单片。`,
  );
  if (balance) {
    const best = [...balance.stats].sort(
      (a, b) => b.high / Math.max(1, b.total) - a.high / Math.max(1, a.total),
    )[0];
    const most = balance.stats[0];
    lines.push(
      `**多源互补排期**：${hl(best.platform)} 的 9 分以上占比最高（${formatPercent(
        (best.high / Math.max(1, best.total)) * 100,
      )}），适合承担口碑位；${hl(most.platform)} 影片量最大（${most.total} 部），适合承担流量位，两者错位排期可同时兼顾曝光与口碑。`,
    );
  } else {
    lines.push('**多源互补排期**：当前样本平台数不足，建议先补齐多平台数据再评估排期差异。');
  }

  return bullet(lines);
}

function buildSnapshot(input: BriefingInput): AnalystSnapshot {
  return {
    scopeLabel: describeScope(input.filters, input.filtered.length),
    scopeCount: input.filtered.length,
    sections: [
      { id: 'landscape', title: '① 口碑大盘与多平台均衡格局', content: buildLandscape(input) },
      { id: 'pipeline', title: '② MapReduce / Hive 过滤机制与 TOP 10 质量洞察', content: buildPipelineSection(input) },
      { id: 'opportunity', title: '③ 高口碑细分类型与冷门高分遗珠', content: buildOpportunitySection(input) },
      { id: 'advice', title: '④ 「高分佳作」推荐位运营建议', content: buildAdviceSection(input) },
    ],
  };
}

export function buildLocalBriefing(input: BriefingInput): BriefingSection[] {
  if (input.filtered.length === 0) {
    return [
      {
        id: 'landscape',
        title: '暂无可用样本',
        content: bullet([UI_COPY.emptyScope]),
      },
    ];
  }
  return buildSnapshot(input).sections;
}

export function buildBriefingMarkdown(sections: BriefingSection[]): string {
  return sections.map((section) => `### ${section.title}\n\n${section.content}`).join('\n\n');
}

export function buildScopeLabel(input: BriefingInput): string {
  return describeScope(input.filters, input.filtered.length);
}

/* ------------------------------------------------------------------ */
/* 本地追问引擎（贴合 4,135 部影片 + 3,200 万日志流水线）               */
/* ------------------------------------------------------------------ */

function thresholdTable(pipeline: PipelineSummary): string {
  return pipeline.thresholds
    .map(
      (item) =>
        `${item.minCount === 1 ? '不过滤' : `≥${item.minCount.toLocaleString('zh-CN')}`}：剔除 ${item.filteredMovies.toLocaleString(
          'zh-CN',
        )} 部 / 候选 ${item.candidateMovies.toLocaleString('zh-CN')} 部${
          item.top1
            ? `（TOP 1《${item.top1.title}》${item.top1.avgRating.toFixed(2)} 分 / ${item.top1.ratingCount.toLocaleString(
                'zh-CN',
              )} 人）`
            : ''
        }`,
    )
    .join('；');
}

export function answerLocalQuestion(question: string, input: BriefingInput): string {
  const q = question.trim();
  if (!q) return '请先输入你想了解的问题。';
  if (input.filtered.length === 0) return UI_COPY.emptyScope;

  const kpis = computeKpis(input.filtered, input.all);

  if (/过滤|阈值|刷分|样本|mapreduce|hive|日志|评分人数/i.test(q)) {
    const pipeline = summarizePipeline(input.mrMeta);
    if (!pipeline) {
      return '当前尚未加载 MapReduce 流水线元数据，暂时无法说明日志规模与过滤机制。';
    }
    const selected = input.topThreshold ?? pipeline.threshold;
    const current = pipeline.thresholds.find((item) => item.minCount === selected);
    return [
      `**结论**：${pipeline.threshold} 人门槛用来挡住“极少数人刷满分”的虚高影片，是榜单可信度的底线。`,
      `**全库规模**：${pipeline.dataset ? `${pipeline.dataset} ` : ''}${pipeline.totalLogs.toLocaleString(
        'zh-CN',
      )} 行真实日志 → Map 输出 ${pipeline.mapPairs.toLocaleString('zh-CN')} 个键值对 → Reduce 聚合 ${pipeline.totalMovies.toLocaleString(
        'zh-CN',
      )} 部影片；其中 ${pipeline.filteredMoviesUnder10.toLocaleString('zh-CN')} 部因评分人数不足被 HAVING / Filter 剔除，保留 ${pipeline.keptMovies.toLocaleString(
        'zh-CN',
      )} 部。`,
      `**为什么不是 2–3 人**：均分只做除法，2 人打 10 分就能得到 10.00 分，会直接压过真实万人级评分的神作；${pipeline.threshold} 人门槛让均分具备统计意义。`,
      `**多档对比**：${thresholdTable(pipeline)}。`,
      current
        ? `**当前视图**：你选的是 ≥${selected.toLocaleString('zh-CN')} 档，有效候选 ${current.candidateMovies.toLocaleString(
            'zh-CN',
          )} 部${current.top1 ? `，TOP 1《${current.top1.title}》${current.top1.avgRating.toFixed(2)} 分` : ''}。`
        : `**当前视图**：基线 ≥${selected} 档对应有效候选 ${pipeline.keptMovies.toLocaleString('zh-CN')} 部。`,
    ].join('\n\n');
  }

  if (/遗珠|冷门|小众|宝藏|低评|被低估|推荐.*片|片.*推荐/i.test(q)) {
    const gems = pickHiddenGems(input.filtered, 3);
    if (gems.length === 0) {
      return `当前作用域（${kpis.total} 部，均分 ${kpis.avgRating.toFixed(
        1,
      )}）里 8.3 分以上影片的评价人数都处于中前段，暂时没有明显被低估的冷门佳作；可放宽筛选或切换到全量数据再看。`;
    }
    return [
      `**高分低评遗珠 TOP ${gems.length}**（评分 ≥8.3，评价人数处于当前样本中后段）：`,
      ...gems.map(
        (gem, index) =>
          `${index + 1}. 《${gem.title}》${gem.year ? `（${gem.year}）` : ''} · ${gem.category} —— ${gem.rating.toFixed(
            1,
          )} 分，仅 ${formatReviewCount(gem.reviewCount)}人评价`,
      ),
      `**怎么用**：这些影片评分已过高分线，缺的是曝光而非质量，适合放进“冷门高分”“影史遗珠”这类二级专题位；等评价人数爬升到千人量级后，再考虑是否进入核心推荐位。`,
      `**对比参考**：当前作用域平均分 ${kpis.avgRating.toFixed(1)}，≥8.5 分佳作占 ${formatPercent(kpis.highRatingRate)}，遗珠片正是拉高这一比例的低成本增量。`,
    ].join('\n\n');
  }

  if (/平台|国家|地区|大区|口碑差异|差异/i.test(q)) {
    const platforms = computePlatformStructure(input.filtered);
    const countries = computeCountryStats(input.filtered)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    const total = Math.max(1, input.filtered.length);
    const platformText = platforms
      .map(
        (item) =>
          `${item.platform}：${item.total} 部 · 占 ${formatPercent(item.share)} · 均分 ${item.avgRating.toFixed(
            1,
          )} · 9 分以上 ${formatPercent((item.high / Math.max(1, item.total)) * 100)}`,
      )
      .join('；');
    const countryText = countries
      .map(
        (item) =>
          `${item.name}：${item.count} 部（${formatPercent((item.count / total) * 100)}）· 均分 ${item.avgRating.toFixed(
            1,
          )}`,
      )
      .join('；');
    const ratingSpread =
      platforms.length > 1
        ? round1(
            Math.max(...platforms.map((item) => item.avgRating)) -
              Math.min(...platforms.map((item) => item.avgRating)),
          )
        : 0;
    return [
      `**平台口碑**：${platformText}。各平台均分极差 ${ratingSpread.toFixed(
        1,
      )} 分，${ratingSpread >= 0.5 ? '评分口径差异较明显，跨平台对比时建议按平台分别设榜' : '评分口径整体可比，跨平台合并排名可信度较高'}。`,
      `**制片国家 / 地区**：${countryText}。`,
      `**解读**：当前作用域均分 ${kpis.avgRating.toFixed(1)}、≥8.5 分佳作占 ${formatPercent(
        kpis.highRatingRate,
      )}；平台差异主要来自选片口味与评分习惯，国家差异则更多反映样本构成，做推荐位时应先看样本量再看均分。`,
    ].join('\n\n');
  }

  if (/类型|分类|细分|热门|题材/.test(q)) {
    const categories = computeCategoryStats(input.filtered).slice(0, 5);
    const ranking = categories
      .map(
        (item, index) =>
          `${index + 1}. ${item.category}：${item.count} 部 / 占 ${formatPercent(item.share)} / 均分 ${item.avgRating.toFixed(
            1,
          )}`,
      )
      .join('\n');
    return [
      `**类型结构 TOP5**（${describeScope(input.filters, input.filtered.length)}）：`,
      ranking,
      `**解读**：大盘均分 ${kpis.avgRating.toFixed(
        1,
      )}，优先关注“占比低于 10% 但均分高于大盘”的细分类型，它们口碑已验证、竞争又不拥挤。`,
    ].join('\n\n');
  }

  const pipeline = summarizePipeline(input.mrMeta);
  return [
    `**当前作用域**：${describeScope(input.filters, input.filtered.length)}。`,
    `平均评分 ${kpis.avgRating.toFixed(1)}，≥8.5 分佳作占 ${formatPercent(
      kpis.highRatingRate,
    )}，累计评价 ${formatReviewCount(kpis.totalReviewCount)} 条。`,
    pipeline
      ? `**数据底座**：${pipeline.totalLogs.toLocaleString('zh-CN')} 行日志经 MapReduce 聚合为 ${pipeline.totalMovies.toLocaleString(
          'zh-CN',
        )} 部影片，按 ≥${pipeline.threshold} 人过滤后保留 ${pipeline.keptMovies.toLocaleString('zh-CN')} 部。`
      : '',
    '可以继续问我：为什么必须过滤评分人数 < 10？/ 高分冷门遗珠电影推荐 / 各平台与制片国家口碑差异。',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* ------------------------------------------------------------------ */
/* 可选：外部 AI 接口配置（多协议适配见 services/aiProvider.ts）          */
/* ------------------------------------------------------------------ */

export { AI_CONFIG_STORAGE_KEY, DEFAULT_AI_CONFIG };

/** 读取已保存配置：优先 session，其次 local；旧结构自动迁移。 */
function readStoredConfig(): AiConfig | null {
  if (typeof window === 'undefined') return null;
  const stores: Storage[] = [];
  try {
    stores.push(window.sessionStorage);
  } catch {
    // sessionStorage 不可用（隐私模式）
  }
  try {
    stores.push(window.localStorage);
  } catch {
    // localStorage 不可用
  }
  for (const storage of stores) {
    try {
      const raw = storage.getItem(AI_CONFIG_STORAGE_KEY);
      if (raw) return normalizeAiConfig(JSON.parse(raw));
    } catch {
      // 解析失败继续尝试下一个存储
    }
  }
  return null;
}

export function loadAiConfig(): AiConfig {
  return readStoredConfig() ?? { ...DEFAULT_AI_CONFIG };
}

/** 按 persistMode 写入对应存储，并清理另一侧的同名键，避免读到过期配置。 */
export function saveAiConfig(config: AiConfig): void {
  if (typeof window === 'undefined') return;
  const payload = JSON.stringify(config);
  try {
    if (config.persistMode === 'local') {
      window.localStorage.setItem(AI_CONFIG_STORAGE_KEY, payload);
      window.sessionStorage.removeItem(AI_CONFIG_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(AI_CONFIG_STORAGE_KEY, payload);
      window.localStorage.removeItem(AI_CONFIG_STORAGE_KEY);
    }
  } catch {
    // 存储不可用时忽略，配置仅本次内存生效
  }
}

export function clearAiConfig(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(AI_CONFIG_STORAGE_KEY);
  } catch {
    // 忽略
  }
  try {
    window.localStorage.removeItem(AI_CONFIG_STORAGE_KEY);
  } catch {
    // 忽略
  }
  clearPresetDrafts();
  clearModelCache();
}

/** 精简聚合上下文：只发送统计摘要，不发送原始大数组，控制 Token 消耗。 */
export function buildCompactContext(input: BriefingInput): Record<string, unknown> {
  const kpis = computeKpis(input.filtered, input.all);
  const categories = computeCategoryStats(input.filtered)
    .slice(0, 8)
    .map((item) => ({
      name: item.category,
      count: item.count,
      share: item.share,
      avgRating: item.avgRating,
    }));
  const platforms = computePlatformStructure(input.filtered).map((item) => ({
    platform: item.platform,
    total: item.total,
    share: item.share,
    avgRating: item.avgRating,
    highRate: round1((item.high / Math.max(1, item.total)) * 100),
  }));
  const countries = computeCountryStats(input.filtered)
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)
    .map((item) => ({
      name: item.name,
      count: item.count,
      share: round1((item.count / Math.max(1, input.filtered.length)) * 100),
      avgRating: item.avgRating,
    }));
  const months = computeMonthlyTrend(input.filtered).map((item) => ({
    month: item.month,
    newCount: item.newCount,
    avgRating: item.avgRating,
  }));
  const pipeline = summarizePipeline(input.mrMeta);

  return {
    scope: describeScope(input.filters, input.filtered.length),
    isFullScope: !hasActiveFilters(input.filters),
    kpi: {
      total: kpis.total,
      totalAll: kpis.totalAll,
      share: kpis.share,
      avgRating: kpis.avgRating,
      highRatingRate: kpis.highRatingRate,
      totalReviewCount: kpis.totalReviewCount,
      topCategory: kpis.topCategory,
    },
    metadata: {
      dataset: pipeline?.dataset ?? null,
      movieVersions: input.all.length,
      totalLogs: pipeline?.totalLogs ?? null,
      aggregatedMovies: pipeline?.totalMovies ?? null,
      filteredMoviesUnder10: pipeline?.filteredMoviesUnder10 ?? null,
      keptMovies: pipeline?.keptMovies ?? null,
      currentThreshold: input.topThreshold ?? pipeline?.threshold ?? null,
      thresholds: pipeline?.thresholds ?? [],
      top10: pipeline?.top10Preview ?? [],
    },
    platforms,
    countries,
    categories,
    hiddenGems: pickHiddenGems(input.filtered, 3),
    months,
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function buildMessages(
  input: BriefingInput,
  question?: string,
  webSearch = false,
): ChatMessage[] {
  const context = JSON.stringify(buildCompactContext(input));
  const webSearchRule =
    '\n\n【联网检索已开启】请严格以提示词中给出的本地真实统计（当前筛选影片数、平均评分、TOP 10 与 MapReduce 3,200 万日志过滤后的结果）作为核心基准，' +
    '不得编造、篡改或外推任何本地数字；可以结合联网检索到的最新电影行业动态、近期高口碑热映影片与公开影评背景做补充解读，' +
    '但必须在表述中自然区分「本系统统计」与「最新公开资讯」，并注明资讯来源仅供参考、可能随时间变化。';
  const system: ChatMessage = {
    role: 'system',
    content:
      '你是电影口碑与大数据分析专家，服务于一个基于 4,135 部多平台影片与 3,200 万条 MovieLens 真实评分日志（MapReduce / Hive 聚合）的可视化大屏。' +
      '请基于给定的统计摘要，用简体中文输出结构化 Markdown，数字必须取自摘要，禁止编造；数据不足时直接说明。' +
      '分析固定围绕四个板块：① 口碑大盘与多平台均衡格局（影片数、平均分、≥8.5 分佳作率、累计评价量、平台占比与制片国家分布）；' +
      '② MapReduce / Hive 过滤机制与 TOP 10 质量洞察（日志规模、HAVING COUNT(*) >= 10 剔除的低样本虚高片、当前阈值下榜单稳定性）；' +
      '③ 高口碑细分类型与冷门高分遗珠（占比低于 10% 且均分高于大盘的细分类型、主流类型的量质关系、8.3 分以上但评价人数靠后的遗珠）；' +
      '④ 「高分佳作」推荐位运营建议（基础阈值、核心位更高阈值、专题栏与多平台互补排期）。' +
      '禁止使用“经典占比”“热度密度”“蓝海/红海”“供给不足”“同质化竞争”“爆款高频标签”“新人新片选题”等旧口径；' +
      '禁止写“平均评价 X 人评价”这类病句，人数一律写成“篇均评价 X 人”或“累计评价 X 条”。' +
      '当数据为全库时不要写“占全量 100%”或“与全量基准持平”，直接陈述规模与均分。' +
      (webSearch
        ? '你已开启联网检索能力。' + webSearchRule
        : '你只能看到摘要数据、无法联网：用户要求站外信息时说明局限，不要编造。'),
  };
  const user: ChatMessage = {
    role: 'user',
    content: question
      ? `统计摘要（JSON）：\n${context}\n\n请回答：${question}`
      : `统计摘要（JSON）：\n${context}\n\n请输出一份电影口碑与推荐位质量简报，包含四个板块：① 口碑大盘与多平台均衡格局 ② MapReduce / Hive 过滤机制与 TOP 10 质量洞察 ③ 高口碑细分类型与冷门高分遗珠 ④ 「高分佳作」推荐位运营建议。每个板块给出真实数字与差异化结论，不要复读同一句结论。`,
  };
  return [system, user];
}

export interface StreamOptions {
  config: AiConfig;
  messages: ChatMessage[];
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
  /** 本次请求是否注入联网参数（默认取 config.enableWebSearch） */
  webSearch?: boolean;
  onSources?: (sources: Array<{ title: string; url: string }>) => void;
  onNotice?: (message: string) => void;
}

/** 兼容旧调用签名：内部转交多协议适配层（OpenAI / Gemini / Anthropic / 自定义 HTTP）。 */
export async function streamChatCompletion({
  config,
  messages,
  onDelta,
  signal,
  webSearch,
  onSources,
  onNotice,
}: StreamOptions): Promise<string> {
  return streamAiCompletion(config, messages, {
    onToken: onDelta,
    signal,
    webSearch,
    onSources,
    onNotice,
  });
}
