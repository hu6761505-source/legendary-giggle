import type { AiConfig, FilterState, Movie, SnapshotDiff } from '../types/movie';
import type { MrMovieStat, MrPipelineMeta } from '../types/mr';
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
  computeKpis,
  computeMarketInsight,
  computeMonthlyTrend,
  computePlatformStructure,
  computeTagFrequency,
  describeScope,
  formatEfficiency,
  formatPercent,
  formatReviewCount,
  topBreakoutHits,
  type EfficiencyMetric,
  type MarketInsight,
} from './analytics';

/* ------------------------------------------------------------------ */
/* 结构定义                                                            */
/* ------------------------------------------------------------------ */

export interface BriefingSection {
  id: 'landscape' | 'opportunity' | 'wordcount' | 'advice' | 'pipeline';
  title: string;
  content: string;
}

export interface BriefingInput {
  filtered: Movie[];
  all: Movie[];
  filters: FilterState;
  snapshot: SnapshotDiff | null;
  /** MapReduce 真实流水线元数据（用于分析日志规模与 <10 过滤机制的影响） */
  mrMeta?: MrPipelineMeta | null;
}

export interface PipelineSummary {
  dataset?: string;
  totalLogs: number;
  mapPairs: number;
  totalMovies: number;
  realLogRows: number;
  mapOutputPairs: number;
  aggregatedMovies: number;
  keptMovies: number;
  filteredMoviesUnder10: number;
  threshold: number;
  filteredMoviesSampleNote?: string;
  filteredSampleCount: number;
  highRatedSampleCount: number;
  thresholds: Array<{
    minCount: number;
    filteredMovies: number;
    candidateMovies: number;
    top1: {
      title: string;
      avgRating: number;
      ratingCount: number;
    } | null;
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
    const text = (value / 10000).toLocaleString('zh-CN', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    return `${text} 万`;
  }
  return Math.round(value).toLocaleString('zh-CN');
}

/** 汇总 MapReduce 流水线中与推荐位质量相关的统计信息（含全库千万级日志与多档阈值）。 */
export function summarizePipeline(meta?: MrPipelineMeta | null): PipelineSummary | null {
  if (!meta) return null;
  const threshold = meta.algorithm?.minRatingCount ?? 10;
  const totalLogs = meta.totalLogs ?? meta.realLogRows;
  const mapPairs = meta.mapPairs ?? meta.mapOutputPairs;
  const totalMovies = meta.totalMovies ?? meta.aggregatedMovies;
  const filtered = [...(meta.filteredMovies ?? [])].sort(
    (a, b) => b.avgRating - a.avgRating || b.ratingCount - a.ratingCount,
  ) as MrMovieStat[];
  const highRatedFiltered = filtered.filter((item) => item.avgRating >= 8);
  const filteredHighRated = highRatedFiltered.slice(0, 5).map((item) => ({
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
    realLogRows: meta.realLogRows,
    mapOutputPairs: meta.mapOutputPairs,
    aggregatedMovies: meta.aggregatedMovies,
    keptMovies,
    filteredMoviesUnder10: meta.filteredMoviesUnder10,
    threshold,
    filteredMoviesSampleNote: meta.filteredMoviesSampleNote,
    filteredSampleCount: filtered.length,
    highRatedSampleCount: highRatedFiltered.length,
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
  insight: MarketInsight;
  sections: BriefingSection[];
}

export const PROMPT_SUGGESTIONS = [
  '高热度密度黑马拆解',
  '红海与蓝海类型对比',
  '爆款高频标签组合',
] as const;

export const UI_COPY = {
  title: 'AI 电影趋势简报',
  subtitle: '基于当前筛选数据的确定性分析，可切换为自建模型',
  emptyScope: '当前筛选没有命中影片，请放宽筛选条件后再生成简报。',
};

/* ------------------------------------------------------------------ */
/* 本地确定性规则引擎                                                  */
/* ------------------------------------------------------------------ */

function bullet(lines: string[]): string {
  return lines.filter(Boolean).map((line) => `- ${line}`).join('\n');
}

function buildLandscape(insight: MarketInsight): string {
  const top = insight.topCategory;
  const platform = insight.topPlatform;
  if (!top || !platform) return '当前筛选样本不足，暂无法评估市场格局。';

  const gap = Math.round((insight.avgRating - insight.benchmarkRating) * 10) / 10;
  const gapText =
    gap === 0
      ? '与全量基准持平'
      : gap > 0
        ? `高于全量基准 ${gap.toFixed(1)} 分`
        : `低于全量基准 ${Math.abs(gap).toFixed(1)} 分`;

  return bullet([
    `当前作用域共 **${insight.scopeCount}** 部影片（占全量 ${formatPercent(
      (insight.scopeCount / Math.max(1, insight.allCount)) * 100,
    )}），平均评分 **${insight.avgRating.toFixed(1)}**，${gapText}。`,
    `头部类型为 **${top.name}**，占比 **${formatPercent(top.share)}**，平均评价 ${formatReviewCount(
      top.avgReviewCount,
    )} 人评价，类型集中度${top.share >= 30 ? '偏高，头部效应明显' : '相对分散，长尾空间更足'}。`,
    `平台维度上 **${platform.name}** 贡献了 ${formatPercent(platform.share)} 的影片量（${
      platform.count
    } 部），是当前样本的主要来源。`,
    `整体经典占比 **${formatPercent(insight.finishRate)}**，${
      insight.finishRate >= 50
        ? '存量经典佳作占比更高，观众对“可反复重温”的高口碑影片需求更强。'
        : '院线热映影片仍占主流，新片曝光窗口更长、话题发酵更快。'
    }`,
  ]);
}

/** 当前筛选作用域内的飙升影片（状态需回查本期在榜明细）。 */
function scopedSurging(input: BriefingInput) {
  const snapshot = input.snapshot;
  if (!snapshot || !snapshot.hasBaseline) return [];
  const movieMap = new Map(input.all.map((movie) => [movie.id, movie]));
  return snapshot.surging.filter((item) => {
    if (input.filters.platform !== 'all' && item.platform !== input.filters.platform) return false;
    if (input.filters.regionGroup !== 'all' && item.regionGroup !== input.filters.regionGroup) return false;
    if (input.filters.category !== 'all' && item.category !== input.filters.category) return false;
    if (input.filters.status !== 'all') {
      const movie = movieMap.get(item.id);
      if (!movie || movie.status !== input.filters.status) return false;
    }
    return true;
  });
}

function buildOpportunity(insight: MarketInsight, hits: EfficiencyMetric[], input: BriefingInput): string {
  const lines: string[] = [];

  if (insight.blueOcean.length > 0) {
    lines.push('**蓝海候选（评分高于均值、样本占比偏低）**');
    for (const item of insight.blueOcean) {
      lines.push(
        `「${item.name}」评分 ${item.avgRating.toFixed(1)}（${item.gap >= 0 ? '+' : ''}${item.gap.toFixed(
          1,
        )}），仅占 ${formatPercent(item.share)}（${item.count} 部）—— 供给不足但口碑验证有效。`,
      );
    }
  } else {
    lines.push('**蓝海候选**：当前筛选下没有同时满足「高评分 + 低占比」的类型，说明竞争与口碑高度重合。');
  }

  if (insight.redOcean.length > 0) {
    lines.push('**红海区间（占比高或评分低于基准）**');
    for (const item of insight.redOcean.slice(0, 2)) {
      lines.push(
        `「${item.name}」占 ${formatPercent(item.share)}，平均评分 ${item.avgRating.toFixed(1)} —— 流量充足但同质化竞争激烈。`,
      );
    }
  }

  if (hits.length > 0) {
    lines.push('**热度密度 TOP 3（每百分钟评价人数）**');
    for (const hit of hits) {
      lines.push(
        `${hit.isBreakoutHit ? '**新锐黑马**' : '效率领先'}《${hit.movie.title}》（${hit.movie.category} · ${hit.movie.tags
          .slice(0, 3)
          .join('、')}）—— ${formatEfficiency(hit.efficiency)} 人/百分钟，较同类型均值 ${
          hit.relativeDelta >= 0 ? '+' : ''
        }${hit.relativeDelta.toFixed(1)}%，片长 ${hit.movie.duration} 分钟。`,
      );
    }
  } else {
    lines.push('**热度密度**：当前筛选样本不足以计算效率榜，建议放宽条件。');
  }

  const surging = scopedSurging(input);
  if (input.snapshot?.hasBaseline) {
    const top = surging
      .slice(0, 3)
      .map((item) => `《${item.title}》+${item.deltaPercent.toFixed(1)}%`)
      .join('、');
    lines.push(
      `**榜单异动**：本期新上榜 ${input.snapshot.summary.newCount} 部、热度飙升 ${input.snapshot.summary.surgingCount} 部、掉榜 ${input.snapshot.summary.droppedCount} 部${
        surging.length > 0 ? `；当前筛选内飙升代表：${top}` : '；当前筛选内暂无飙升影片'
      }。`,
    );
  } else {
    lines.push('**榜单异动**：暂无历史对比基线，本期先建立快照，下期即可追踪新上榜与热度飙升。');
  }

  if (insight.tagOpportunities.length > 0) {
    lines.push(
      `**潜力标签**：${insight.tagOpportunities
        .map((tag) => `\`${tag.name}\`（${formatPercent(tag.share)} · 评分 ${tag.avgRating.toFixed(1)}）`)
        .join('、')}，出现频次不高但评分表现优于基准。`,
    );
  }

  return bullet(lines);
}

function buildDuration(insight: MarketInsight): string {
  const band = insight.highRatedBand;
  const { finishedAvgWord, ongoingAvgWord } = insight.finishedVsOngoing;
  return bullet([
    `高分影片主流片长集中在 **${band.label}**（样本 ${band.count} 部，平均 ${band.avgDuration.toFixed(
      1,
    )} 分钟）。`,
    `经典佳作平均 ${finishedAvgWord.toFixed(1)} 分钟，院线热映影片平均 ${ongoingAvgWord.toFixed(
      1,
    )} 分钟，${
      finishedAvgWord > ongoingAvgWord
        ? '经典佳作片长更长，叙事体量更完整。'
        : '院线热映影片片长更长，商业大片化趋势明显。'
    }`,
    `高分区间经典占比 **${formatPercent(band.finishedRate)}**，当前整体经典占比 ${formatPercent(
      insight.finishRate,
    )}，${band.finishedRate >= insight.finishRate ? '高分影片更容易沉淀为经典佳作' : '高分影片中院线新片同样表现稳健，复看价值可观'}。`,
    `当前作用域平均片长 ${insight.avgDuration.toFixed(1)} 分钟，可作为新片时长控制的参考锚点。`,
  ]);
}

function buildAdvice(insight: MarketInsight): string {
  const lines: string[] = [];

  if (insight.tagPairs.length > 0) {
    lines.push('**推荐标签组合（按平均评价排序）**');
    for (const pair of insight.tagPairs) {
      lines.push(
        `\`${pair.tags.join(' + ')}\` —— ${pair.count} 部影片采用，平均评价 ${formatReviewCount(
          pair.avgReviewCount,
        )}，平均评分 ${pair.avgRating.toFixed(1)}。`,
      );
    }
  } else {
    lines.push('当前样本的标签组合较分散，建议优先补齐「类型 + 情绪 + 设定」三件套标签。');
  }

  const target = insight.blueOcean[0]?.name ?? insight.topCategory?.name ?? '头部类型';
  lines.push(
    `选题上建议以 **${target}** 为切入点，用「${insight.tagOpportunities[0]?.name ?? '差异化标签'}」做区分度，避免正面硬拼红海。`,
  );
  lines.push(
    `片长上参考 ${insight.highRatedBand.label} 的高分区间，${
      insight.highRatedBand.avgDuration > 0
        ? Math.round(insight.highRatedBand.avgDuration)
        : 110
    } 分钟左右更利于兼顾叙事完整度与排片场次。`,
  );
  lines.push('排期上可关注近 12 个月的月度上映节奏，避开同类型集中上映月，提升初期曝光效率。');

  return bullet(lines);
}

function pipelineImpactText(pipeline: PipelineSummary): string {
  if (pipeline.filteredHighRated.length > 0) {
    return `过滤机制对推荐位质量：全库共有 ${pipeline.filteredMoviesUnder10.toLocaleString('zh-CN')} 部影片因样本不足 ${pipeline.threshold} 人被剔除（当前抽样展示的 ${pipeline.filteredSampleCount} 部中有 ${pipeline.highRatedSampleCount} 部均分 8 分以上的高分冷门片），阈值有效避免了小样本偶然高分挤占 TOP 10 推荐位；同时这些影片仍保留在事实表与「不过滤」视图中，可做长尾冷启动验证，避免优质小众内容被彻底埋没。`;
  }
  return `过滤机制对推荐位质量：本次被剔除影片中没有均分 8 分以上小样本冷门片，过滤主要清理低样本噪音，对头部推荐位排序影响有限，TOP 10 结构保持稳定。`;
}

function buildPipeline(meta?: MrPipelineMeta | null): string {
  const pipeline = summarizePipeline(meta);
  if (!pipeline) {
    return bullet(['当前尚未加载 MapReduce 流水线元数据，无法评估评分人数过滤对推荐位质量的影响。']);
  }
  const cold =
    pipeline.filteredHighRated.length > 0
      ? pipeline.filteredHighRated
          .map(
            (item) =>
              `《${item.title}》${item.avgRating.toFixed(2)} 分（仅 ${item.ratingCount} 人）`,
          )
          .join('、')
      : '无均分 8 分以上的被剔除影片';
  const top =
    pipeline.top10Preview.length > 0
      ? `当前 TOP 10 前三位为 ${pipeline.top10Preview
          .slice(0, 3)
          .map((item) => `《${item.title}》${item.avgRating.toFixed(2)} 分 / ${item.ratingCount} 人`)
          .join('、')}。`
      : '';
  const thresholdRows = pipeline.thresholds
    .map(
      (item) =>
        `${item.minCount === 1 ? '不过滤' : `>= ${item.minCount.toLocaleString('zh-CN')} 人`}：剔除 ${item.filteredMovies.toLocaleString('zh-CN')} 部 / 有效候选 ${item.candidateMovies.toLocaleString('zh-CN')} 部${
          item.top1
            ? `，TOP 1《${item.top1.title}》${item.top1.avgRating.toFixed(2)} 分（${item.top1.ratingCount.toLocaleString('zh-CN')} 人评分）`
            : ''
        }`,
    )
    .join('；');
  return bullet([
    `${pipeline.dataset ? `数据源 **${pipeline.dataset}**，` : ''}全量真实评分日志 **${pipeline.totalLogs.toLocaleString('zh-CN')}** 行（约 ${formatWan(pipeline.totalLogs)} 条），Map 阶段输出 **${pipeline.mapPairs.toLocaleString('zh-CN')}** 个 (movie_id → rating, 1) 键值对，Reduce 聚合 **${pipeline.totalMovies.toLocaleString('zh-CN')}** 部影片（未按维表提前截断，内存流式单遍聚合）。`,
    `HAVING COUNT(*) >= ${pipeline.threshold} / Filter 算子过滤剔除 **${pipeline.filteredMoviesUnder10.toLocaleString('zh-CN')}** 部评分人数不足 ${pipeline.threshold} 人的冷门片，保留 **${pipeline.keptMovies.toLocaleString('zh-CN')}** 部影片参与 TOP 10 排名。`,
    `多档阈值业务规律：${thresholdRows}。`,
    `被过滤冷门高分片（${pipeline.filteredMoviesSampleNote ?? `抽样展示前 ${pipeline.filteredSampleCount} 部`}）：${cold}。${top}`,
    pipelineImpactText(pipeline),
  ]);
}

function buildSnapshot(input: BriefingInput): AnalystSnapshot {
  const insight = computeMarketInsight(input.filtered, input.all);
  const hits = topBreakoutHits(input.filtered, 3);
  return {
    scopeLabel: describeScope(input.filters, input.filtered.length),
    scopeCount: input.filtered.length,
    insight,
    sections: [
      { id: 'landscape', title: '① 市场格局与集中度', content: buildLandscape(insight) },
      {
        id: 'opportunity',
        title: '② 蓝海与高效率黑马识别',
        content: buildOpportunity(insight, hits, input),
      },
      { id: 'wordcount', title: '③ 片长与上映规律', content: buildDuration(insight) },
      { id: 'advice', title: '④ 类型选题与高热标签组合建议', content: buildAdvice(insight) },
      {
        id: 'pipeline',
        title: '⑤ 大数据过滤机制与推荐位质量',
        content: buildPipeline(input.mrMeta),
      },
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
/* 本地追问引擎（意图关键词匹配 + 实时数据）                            */
/* ------------------------------------------------------------------ */

export function answerLocalQuestion(question: string, input: BriefingInput): string {
  const q = question.trim();
  if (!q) return '请先输入你想了解的问题。';
  if (input.filtered.length === 0) return UI_COPY.emptyScope;

  const { insight } = buildSnapshot(input);
  const scope = describeScope(input.filters, input.filtered.length);

  if (/过滤|mapreduce|hive|冷门|推荐位|大数据|日志规模|评分人数/i.test(q)) {
    const pipeline = summarizePipeline(input.mrMeta);
    if (!pipeline) {
      return '当前尚未加载 MapReduce 流水线元数据，暂时无法分析日志规模与过滤机制对推荐位质量的影响。';
    }
    const cold =
      pipeline.filteredHighRated.length > 0
        ? pipeline.filteredHighRated
            .map(
              (item) =>
                `《${item.title}》${item.avgRating.toFixed(2)} 分（${item.ratingCount} 人${item.category ? ` · ${item.category}` : ''}）`,
            )
            .join('；')
        : '没有被剔除的 8 分以上冷门片';
    const thresholdBrief = pipeline.thresholds
      .map(
        (item) =>
          `${item.minCount === 1 ? '不过滤' : `>= ${item.minCount}`}：剔除 ${item.filteredMovies.toLocaleString('zh-CN')} 部 / 候选 ${item.candidateMovies.toLocaleString('zh-CN')} 部${
            item.top1 ? `（TOP 1《${item.top1.title}》${item.top1.avgRating.toFixed(2)} 分 / ${item.top1.ratingCount.toLocaleString('zh-CN')} 人）` : ''
          }`,
      )
      .join('；');
    return [
      `**日志与聚合规模**：${pipeline.dataset ? `${pipeline.dataset} 全量真实评分日志 ` : '真实评分日志 '}${pipeline.totalLogs.toLocaleString('zh-CN')} 行（约 ${formatWan(pipeline.totalLogs)} 条）→ Map 输出 ${pipeline.mapPairs.toLocaleString('zh-CN')} 个键值对 → Reduce 聚合 ${pipeline.totalMovies.toLocaleString('zh-CN')} 部影片。`,
      `**过滤机制**：按「评分人数 ≥ ${pipeline.threshold}」过滤剔除 ${pipeline.filteredMoviesUnder10.toLocaleString('zh-CN')} 部，保留 ${pipeline.keptMovies.toLocaleString('zh-CN')} 部进入 TOP 10；多档阈值表现：${thresholdBrief}。被剔除的冷门高分片（抽样）包括：${cold}。`,
      `**对推荐位质量的影响**：${pipelineImpactText(pipeline).replace('过滤机制对推荐位质量：', '')}`,
    ].join('\n\n');
  }

  if (/蓝海|红海|机会|潜力|竞争/.test(q)) {
    const blue =
      insight.blueOcean.length > 0
        ? insight.blueOcean
            .map(
              (item) =>
                `「${item.name}」占比 ${formatPercent(item.share)}、平均评分 ${item.avgRating.toFixed(
                  1,
                )}（较基准 ${item.gap >= 0 ? '+' : ''}${item.gap.toFixed(1)}）`,
            )
            .join('；')
        : '暂无严格意义上的蓝海类型';
    const red =
      insight.redOcean.length > 0
        ? insight.redOcean
            .map((item) => `「${item.name}」占比 ${formatPercent(item.share)}`)
            .join('；')
        : '暂无明显红海类型';
    return [
      `**红海**（高占比/低评分）：${red}。`,
      `**蓝海**（高评分/低占比）：${blue}。`,
      `判断依据：${scope}，全量基准评分 ${insight.benchmarkRating.toFixed(1)}，当前作用域均分 ${insight.avgRating.toFixed(
        1,
      )}。建议把样板资源压在蓝海类型上做小步验证。`,
    ].join('\n\n');
  }

  if (/黑马|效率|热度密度|吸量|新片/.test(q)) {
    const hits = topBreakoutHits(input.filtered, 3);
    const surging = scopedSurging(input);
    const lines = [
      '**热度密度 TOP3**（单位：人/百分钟；2020 年后上映且同类型前 20% 标记新锐黑马）：',
      ...hits.map(
        (hit, index) =>
          `${index + 1}. 《${hit.movie.title}》${hit.movie.category} / ${hit.movie.tags.join(
            '、',
          )} —— ${formatEfficiency(hit.efficiency)} 人/百分钟，较同类型均值 ${
            hit.relativeDelta >= 0 ? '+' : ''
          }${hit.relativeDelta.toFixed(1)}%，${hit.movie.duration} 分钟${
            hit.isBreakoutHit ? ' · 新锐黑马' : ' · 效率领先'
          }。`,
      ),
      `判断依据：${scope}；热度密度 = 评价人数 ÷ 片长（分钟）× 100。长片容易被时长摊薄，优先关注短时长、高密度的验证样本。`,
    ];
    if (surging.length > 0) {
      lines.push(
        `**异动概况**：当前筛选内热度飙升 ${surging.length} 部，代表 ${surging
          .slice(0, 3)
          .map((item) => `《${item.title}》+${item.deltaPercent.toFixed(1)}%`)
          .join('、')}。`,
      );
    }
    return lines.join('\n\n');
  }

  if (/标签|组合|爆款|高频|tag/i.test(q)) {
    const topTags = computeTagFrequency(input.filtered, 5)
      .map((tag) => `\`${tag.name}\`(${tag.value} 部 · 均分 ${tag.avgRating.toFixed(1)})`)
      .join('、');
    const pairs =
      insight.tagPairs.length > 0
        ? insight.tagPairs
            .map((pair) => `\`${pair.tags.join('+')}\`（均热 ${formatReviewCount(pair.avgReviewCount)}）`)
            .join('；')
        : '样本内标签组合不足，建议补齐设定类标签';
    return [
      `**高频标签 TOP5**：${topTags}。`,
      `**高热度组合**：${pairs}。`,
      `组合策略：类型标签负责检索，情绪标签（如治愈/燃/催泪）负责共鸣，设定标签（如赛博朋克/时空循环）负责差异化。同一部影片保持 2-4 个标签即可，过多会稀释推荐精度。`,
    ].join('\n\n');
  }

  if (/片长|时长|经典|多少分钟|区间/.test(q)) {
    return [
      `**高分影片片长区间**：${insight.highRatedBand.label}，平均 ${insight.highRatedBand.avgDuration.toFixed(
        1,
      )} 分钟（样本 ${insight.highRatedBand.count} 部）。`,
      `**经典 vs 院线热映**：经典佳作平均 ${insight.finishedVsOngoing.finishedAvgWord.toFixed(
        1,
      )} 分钟，院线热映影片平均 ${insight.finishedVsOngoing.ongoingAvgWord.toFixed(1)} 分钟。`,
      `**经典占比**：当前作用域 ${formatPercent(insight.finishRate)}，高分区间经典占比 ${formatPercent(
        insight.highRatedBand.finishedRate,
      )}。建议在 ${Math.max(20, Math.round(insight.avgDuration * 0.5))} 分钟左右设置第一个剧情高潮点。`,
    ].join('\n\n');
  }

  if (/平台|分布|格局|集中度|渠道/.test(q)) {
    const platforms = computePlatformStructure(input.filtered)
      .map(
        (item) =>
          `${item.platform}（${item.total} 部 · 占比 ${formatPercent(item.share)} · 经典占比 ${formatPercent(
            item.finishedRate,
          )}）`,
      )
      .join('；');
    return [
      `**平台结构**：${platforms}。`,
      `**类型集中度**：头部类型「${insight.topCategory?.name ?? '无'}」占比 ${formatPercent(
        insight.topCategory?.share ?? 0,
      )}，${(insight.topCategory?.share ?? 0) >= 30 ? '高度集中，新片需要更锋利的差异化切口' : '相对分散，长尾类型仍有机会'}。`,
      `整体平均评分 ${insight.avgRating.toFixed(1)}，可作为跨平台内容分发的基准参考。`,
    ].join('\n\n');
  }

  if (/类型|分类|排行|热门|风向/.test(q)) {
    const ranking = computeCategoryStats(input.filtered)
      .slice(0, 5)
      .map(
        (item, index) =>
          `${index + 1}. ${item.category}：${item.count} 部 / 占比 ${formatPercent(item.share)} / 均分 ${item.avgRating.toFixed(
            1,
          )} / 均热 ${formatReviewCount(item.avgReviewCount)}`,
      )
      .join('\n');
    return [
      `**类型热度 TOP5**（${scope}）：`,
      ranking,
      `建议：优先关注评分高于基准（${insight.benchmarkRating.toFixed(1)}）但占比不足的类型，用更短的验证周期试探市场。`,
    ].join('\n\n');
  }

  // 兜底：给出整体摘要
  return [
    `**当前作用域**：${scope}。`,
    `平均评分 ${insight.avgRating.toFixed(1)}（基准 ${insight.benchmarkRating.toFixed(
      1,
    )}），平均片长 ${insight.avgDuration.toFixed(1)} 分钟，经典占比 ${formatPercent(insight.finishRate)}。`,
    `头部类型「${insight.topCategory?.name ?? '无'}」占 ${formatPercent(
      insight.topCategory?.share ?? 0,
    )}；蓝海候选 ${
      insight.blueOcean.length > 0 ? insight.blueOcean.map((item) => item.name).join('、') : '暂不明显'
    }。`,
    `可以继续问我：高热度密度黑马拆解 / 红海与蓝海类型对比 / 爆款高频标签组合。`,
  ].join('\n\n');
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
      avgReviewCount: item.avgReviewCount,
    }));
  const tags = computeTagFrequency(input.filtered, 10).map((tag) => ({
    name: tag.name,
    count: tag.value,
    avgRating: tag.avgRating,
  }));
  const months = computeMonthlyTrend(input.filtered).map((m) => ({
    month: m.month,
    newCount: m.newCount,
    avgReviewCount: m.avgReviewCount,
  }));
  const platforms = computePlatformStructure(input.filtered).map((p) => ({
    platform: p.platform,
    total: p.total,
    finishedRate: p.finishedRate,
  }));
  const insight = computeMarketInsight(input.filtered, input.all);
  const efficiencyTop3 = topBreakoutHits(input.filtered, 3).map((hit) => ({
    title: hit.movie.title,
    director: hit.movie.director,
    category: hit.movie.category,
    tags: hit.movie.tags,
    duration: hit.movie.duration,
    efficiency: hit.efficiency,
    categoryAvgEfficiency: hit.categoryAvgEfficiency,
    relativeDelta: hit.relativeDelta,
    isBreakoutHit: hit.isBreakoutHit,
  }));
  const surging = scopedSurging(input);
  const mrPipeline = summarizePipeline(input.mrMeta);
  const snapshotSummary = input.snapshot?.hasBaseline
    ? {
        baselineAt: input.snapshot.baselineAt,
        currentAt: input.snapshot.currentAt,
        ...input.snapshot.summary,
        scopedSurgingCount: surging.length,
        surgingTop: surging.slice(0, 3).map((item) => ({
          title: item.title,
          deltaPercent: item.deltaPercent,
          rankDelta: item.rankDelta,
        })),
      }
    : null;

  return {
    scope: describeScope(input.filters, input.filtered.length),
    kpi: {
      total: kpis.total,
      share: kpis.share,
      avgRating: kpis.avgRating,
      avgDuration: kpis.avgDuration,
      finishRate: kpis.finishRate,
      totalReviewCount: kpis.totalReviewCount,
      topCategory: kpis.topCategory,
    },
    benchmark: { allCount: input.all.length, avgRating: insight.benchmarkRating },
    categories,
    tags,
    months,
    platforms,
    blueOcean: insight.blueOcean,
    redOcean: insight.redOcean,
    tagPairs: insight.tagPairs,
    highRatedBand: insight.highRatedBand,
    efficiencyTop3,
    snapshot: snapshotSummary,
    mrPipeline,
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function buildMessages(input: BriefingInput, question?: string): ChatMessage[] {
  const context = JSON.stringify(buildCompactContext(input));
  const system: ChatMessage = {
    role: 'system',
    content:
      '你是资深的电影市场与口碑数据分析师。请基于给定的聚合统计数据，用简体中文输出结构化 Markdown 分析；' +
      '使用二级小标题与要点列表，数字必须来自数据，禁止编造；如数据不足请直接说明。' +
      '你只能看到提示词中给出的站内统计摘要，不具备联网检索能力：当用户要求“从网上找”或询问站外信息时，' +
      '请直接说明当前仅基于站内数据、无法联网检索（可提示在 AI 设置中切换到带联网能力的模型），不要编造外部数据。',
  };
  const user: ChatMessage = {
    role: 'user',
    content: question
      ? `数据摘要（JSON）：\n${context}\n\n请回答：${question}`
      : `数据摘要（JSON）：\n${context}\n\n请输出一份电影口碑趋势简报，包含五个板块：① 市场格局与集中度 ② 蓝海与高热度密度黑马识别（结合 efficiencyTop3 与 snapshot 异动摘要） ③ 片长与上映规律 ④ 类型选题与高热标签组合建议 ⑤ 大数据过滤机制与推荐位质量（结合 mrPipeline 的全库千万级日志总量 totalLogs、聚合影片数 totalMovies、多档阈值 thresholds 与 < 10 过滤剔除数，对比低阈值长尾小众片与高阈值经典神作回归的规律，分析过滤机制对推荐位质量的影响）。`,
  };
  return [system, user];
}

export interface StreamOptions {
  config: AiConfig;
  messages: ChatMessage[];
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
}

/** 兼容旧调用签名：内部转交多协议适配层（OpenAI / Gemini / Anthropic / 自定义 HTTP）。 */
export async function streamChatCompletion({
  config,
  messages,
  onDelta,
  signal,
}: StreamOptions): Promise<string> {
  return streamAiCompletion(config, messages, { onToken: onDelta, signal });
}
