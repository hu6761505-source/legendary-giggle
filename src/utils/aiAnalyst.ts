import type { AiConfig, FilterState, Novel, SnapshotDiff } from '../types/novel';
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
  formatReading,
  topBreakoutHits,
  type EfficiencyMetric,
  type MarketInsight,
} from './analytics';

/* ------------------------------------------------------------------ */
/* 结构定义                                                            */
/* ------------------------------------------------------------------ */

export interface BriefingSection {
  id: 'landscape' | 'opportunity' | 'wordcount' | 'advice';
  title: string;
  content: string;
}

export interface BriefingInput {
  filtered: Novel[];
  all: Novel[];
  filters: FilterState;
  snapshot: SnapshotDiff | null;
}

export interface AnalystSnapshot {
  scopeLabel: string;
  scopeCount: number;
  insight: MarketInsight;
  sections: BriefingSection[];
}

export const PROMPT_SUGGESTIONS = [
  '高吸量效率黑马拆解',
  '红海与蓝海题材对比',
  '爆款高频标签组合',
] as const;

export const UI_COPY = {
  title: 'AI 题材趋势简报',
  subtitle: '基于当前筛选数据的确定性分析，可切换为自建模型',
  emptyScope: '当前筛选没有命中作品，请放宽筛选条件后再生成简报。',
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
    `当前作用域共 **${insight.scopeCount}** 本作品（占全量 ${formatPercent(
      (insight.scopeCount / Math.max(1, insight.allCount)) * 100,
    )}），平均评分 **${insight.avgRating.toFixed(1)}**，${gapText}。`,
    `头部题材为 **${top.name}**，占比 **${formatPercent(top.share)}**，平均热度 ${formatReading(
      top.avgReading,
    )} 人在读，题材集中度${top.share >= 30 ? '偏高，头部效应明显' : '相对分散，长尾空间更足'}。`,
    `平台维度上 **${platform.name}** 贡献了 ${formatPercent(platform.share)} 的作品量（${
      platform.count
    } 本），是当前样本的主要来源。`,
    `整体完结率 **${formatPercent(insight.finishRate)}**，${
      insight.finishRate >= 50
        ? '存量完本作品占比更高，读者对“可一口气读完”的需求较强。'
        : '在更作品仍占主流，连载型内容的曝光窗口更长。'
    }`,
  ]);
}

/** 当前筛选作用域内的飙升作品（状态需回查本期在榜明细）。 */
function scopedSurging(input: BriefingInput) {
  const snapshot = input.snapshot;
  if (!snapshot || !snapshot.hasBaseline) return [];
  const novelMap = new Map(input.all.map((novel) => [novel.id, novel]));
  return snapshot.surging.filter((item) => {
    if (input.filters.platform !== 'all' && item.platform !== input.filters.platform) return false;
    if (input.filters.channel !== 'all' && item.channel !== input.filters.channel) return false;
    if (input.filters.category !== 'all' && item.category !== input.filters.category) return false;
    if (input.filters.status !== 'all') {
      const novel = novelMap.get(item.id);
      if (!novel || novel.status !== input.filters.status) return false;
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
        )}），仅占 ${formatPercent(item.share)}（${item.count} 本）—— 供给不足但口碑验证有效。`,
      );
    }
  } else {
    lines.push('**蓝海候选**：当前筛选下没有同时满足「高评分 + 低占比」的题材，说明竞争与口碑高度重合。');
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
    lines.push('**吸量效率 TOP 3（每万字在读人数）**');
    for (const hit of hits) {
      lines.push(
        `${hit.isBreakoutHit ? '**新书黑马**' : '效率领先'}《${hit.novel.title}》（${hit.novel.category} · ${hit.novel.tags
          .slice(0, 3)
          .join('、')}）—— ${formatEfficiency(hit.efficiency)} 人/万字，较同题材均值 ${
          hit.relativeDelta >= 0 ? '+' : ''
        }${hit.relativeDelta.toFixed(1)}%，字数 ${hit.novel.wordCount} 万字。`,
      );
    }
  } else {
    lines.push('**吸量效率**：当前筛选样本不足以计算效率榜，建议放宽条件。');
  }

  const surging = scopedSurging(input);
  if (input.snapshot?.hasBaseline) {
    const top = surging
      .slice(0, 3)
      .map((item) => `《${item.title}》+${item.deltaPercent.toFixed(1)}%`)
      .join('、');
    lines.push(
      `**榜单异动**：本周期新上榜 ${input.snapshot.summary.newCount} 本、热度飙升 ${input.snapshot.summary.surgingCount} 本、掉榜 ${input.snapshot.summary.droppedCount} 本${
        surging.length > 0 ? `；当前筛选内飙升代表：${top}` : '；当前筛选内暂无飙升作品'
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

function buildWordCount(insight: MarketInsight): string {
  const band = insight.highRatedBand;
  const { finishedAvgWord, ongoingAvgWord } = insight.finishedVsOngoing;
  return bullet([
    `高分作品主流篇幅集中在 **${band.label}**（样本 ${band.count} 本，平均 ${band.avgWordCount.toFixed(
      1,
    )} 万字）。`,
    `完结作品平均 ${finishedAvgWord.toFixed(1)} 万字，在更作品平均 ${ongoingAvgWord.toFixed(
      1,
    )} 万字，${
      finishedAvgWord > ongoingAvgWord
        ? '完本往往意味着更长的体量沉淀。'
        : '在更作品体量更大，存在“越写越长”的趋势。'
    }`,
    `高分区间完结率 **${formatPercent(band.finishedRate)}**，当前整体完结率 ${formatPercent(
      insight.finishRate,
    )}，${band.finishedRate >= insight.finishRate ? '高分作品更容易走到完本' : '高分作品并不必然完本，追更黏性可观'}。`,
    `当前作用域平均字数 ${insight.avgWordCount.toFixed(1)} 万字，可作为开书节奏的参考锚点。`,
  ]);
}

function buildAdvice(insight: MarketInsight): string {
  const lines: string[] = [];

  if (insight.tagPairs.length > 0) {
    lines.push('**推荐标签组合（按平均热度排序）**');
    for (const pair of insight.tagPairs) {
      lines.push(
        `\`${pair.tags.join(' + ')}\` —— ${pair.count} 本作品采用，平均热度 ${formatReading(
          pair.avgReading,
        )}，平均评分 ${pair.avgRating.toFixed(1)}。`,
      );
    }
  } else {
    lines.push('当前样本的标签组合较分散，建议优先补齐「题材 + 情绪 + 设定」三件套标签。');
  }

  const target = insight.blueOcean[0]?.name ?? insight.topCategory?.name ?? '头部题材';
  lines.push(
    `选题上建议以 **${target}** 为切入点，用「${insight.tagOpportunities[0]?.name ?? '差异化标签'}」做区分度，避免正面硬拼红海。`,
  );
  lines.push(
    `篇幅上参考 ${insight.highRatedBand.label} 的高分区间，先以 ${
      insight.highRatedBand.avgWordCount > 0
        ? Math.round(insight.highRatedBand.avgWordCount * 0.6)
        : 60
    } 万字左右完成第一阶段的读者验证。`,
  );
  lines.push('排期上可关注近 12 个月的月度上架节奏，避开同题材集中上架月，提升初期曝光效率。');

  return bullet(lines);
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
      { id: 'wordcount', title: '③ 字数与完结规律', content: buildWordCount(insight) },
      { id: 'advice', title: '④ 创作选题与高热标签组合建议', content: buildAdvice(insight) },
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
        : '暂无严格意义上的蓝海题材';
    const red =
      insight.redOcean.length > 0
        ? insight.redOcean
            .map((item) => `「${item.name}」占比 ${formatPercent(item.share)}`)
            .join('；')
        : '暂无明显红海题材';
    return [
      `**红海**（高占比/低评分）：${red}。`,
      `**蓝海**（高评分/低占比）：${blue}。`,
      `判断依据：${scope}，全量基准评分 ${insight.benchmarkRating.toFixed(1)}，当前作用域均分 ${insight.avgRating.toFixed(
        1,
      )}。建议把样板资源压在蓝海题材上做小步验证。`,
    ].join('\n\n');
  }

  if (/黑马|效率|吸量|新书/.test(q)) {
    const hits = topBreakoutHits(input.filtered, 3);
    const surging = scopedSurging(input);
    const lines = [
      '**吸量效率 TOP3**（单位：人/万字；字数 ≤ 60 万且同题材前 20% 标记新书黑马）：',
      ...hits.map(
        (hit, index) =>
          `${index + 1}. 《${hit.novel.title}》${hit.novel.category} / ${hit.novel.tags.join(
            '、',
          )} —— ${formatEfficiency(hit.efficiency)} 人/万字，较同题材均值 ${
            hit.relativeDelta >= 0 ? '+' : ''
          }${hit.relativeDelta.toFixed(1)}%，${hit.novel.wordCount} 万字${
            hit.isBreakoutHit ? ' · 新书黑马' : ' · 效率领先'
          }。`,
      ),
      `判断依据：${scope}；效率 = 在读人数 ÷ 字数（万字）。高字数作品容易被体量摊薄，优先关注低字数、高效率的验证样本。`,
    ];
    if (surging.length > 0) {
      lines.push(
        `**异动概况**：当前筛选内热度飙升 ${surging.length} 本，代表 ${surging
          .slice(0, 3)
          .map((item) => `《${item.title}》+${item.deltaPercent.toFixed(1)}%`)
          .join('、')}。`,
      );
    }
    return lines.join('\n\n');
  }

  if (/标签|组合|爆款|高频|tag/i.test(q)) {
    const topTags = computeTagFrequency(input.filtered, 5)
      .map((tag) => `\`${tag.name}\`(${tag.value} 本 · 均分 ${tag.avgRating.toFixed(1)})`)
      .join('、');
    const pairs =
      insight.tagPairs.length > 0
        ? insight.tagPairs
            .map((pair) => `\`${pair.tags.join('+')}\`（均热 ${formatReading(pair.avgReading)}）`)
            .join('；')
        : '样本内标签组合不足，建议补齐设定类标签';
    return [
      `**高频标签 TOP5**：${topTags}。`,
      `**高热度组合**：${pairs}。`,
      `组合策略：题材标签负责引流，情绪标签（如爽文/治愈/虐恋）负责留存，设定标签（如系统/规则怪谈）负责差异化。同一本书保持 2-4 个标签即可，过多会稀释推荐精度。`,
    ].join('\n\n');
  }

  if (/字数|篇幅|完结|多少万|区间/.test(q)) {
    return [
      `**高分作品字数区间**：${insight.highRatedBand.label}，平均 ${insight.highRatedBand.avgWordCount.toFixed(
        1,
      )} 万字（样本 ${insight.highRatedBand.count} 本）。`,
      `**完结 vs 在更**：完结作品平均 ${insight.finishedVsOngoing.finishedAvgWord.toFixed(
        1,
      )} 万字，在更作品平均 ${insight.finishedVsOngoing.ongoingAvgWord.toFixed(1)} 万字。`,
      `**完结率**：当前作用域 ${formatPercent(insight.finishRate)}，高分区间完结率 ${formatPercent(
        insight.highRatedBand.finishedRate,
      )}。建议在 ${Math.max(20, Math.round(insight.avgWordCount * 0.5))} 万字左右设置第一个剧情高潮点。`,
    ].join('\n\n');
  }

  if (/平台|分布|格局|集中度|渠道/.test(q)) {
    const platforms = computePlatformStructure(input.filtered)
      .map(
        (item) =>
          `${item.platform}（${item.total} 本 · 占比 ${formatPercent(item.share)} · 完结率 ${formatPercent(
            item.finishedRate,
          )}）`,
      )
      .join('；');
    return [
      `**平台结构**：${platforms}。`,
      `**题材集中度**：头部题材「${insight.topCategory?.name ?? '无'}」占比 ${formatPercent(
        insight.topCategory?.share ?? 0,
      )}，${(insight.topCategory?.share ?? 0) >= 30 ? '高度集中，新书需要更锋利的差异化切口' : '相对分散，长尾题材仍有机会'}。`,
      `整体平均评分 ${insight.avgRating.toFixed(1)}，可作为跨平台内容分发的基准参考。`,
    ].join('\n\n');
  }

  if (/题材|分类|排行|热门|风向/.test(q)) {
    const ranking = computeCategoryStats(input.filtered)
      .slice(0, 5)
      .map(
        (item, index) =>
          `${index + 1}. ${item.category}：${item.count} 本 / 占比 ${formatPercent(item.share)} / 均分 ${item.avgRating.toFixed(
            1,
          )} / 均热 ${formatReading(item.avgReading)}`,
      )
      .join('\n');
    return [
      `**题材热度 TOP5**（${scope}）：`,
      ranking,
      `建议：优先关注评分高于基准（${insight.benchmarkRating.toFixed(1)}）但占比不足的题材，用更短的验证周期试探市场。`,
    ].join('\n\n');
  }

  // 兜底：给出整体摘要
  return [
    `**当前作用域**：${scope}。`,
    `平均评分 ${insight.avgRating.toFixed(1)}（基准 ${insight.benchmarkRating.toFixed(
      1,
    )}），平均字数 ${insight.avgWordCount.toFixed(1)} 万字，完结率 ${formatPercent(insight.finishRate)}。`,
    `头部题材「${insight.topCategory?.name ?? '无'}」占 ${formatPercent(
      insight.topCategory?.share ?? 0,
    )}；蓝海候选 ${
      insight.blueOcean.length > 0 ? insight.blueOcean.map((item) => item.name).join('、') : '暂不明显'
    }。`,
    `可以继续问我：高吸量效率黑马拆解 / 红海与蓝海题材对比 / 爆款高频标签组合。`,
  ].join('\n\n');
}

/* ------------------------------------------------------------------ */
/* 可选：OpenAI 兼容 API（SSE 流式）                                    */
/* ------------------------------------------------------------------ */

const AI_CONFIG_KEY = 'novel-insight.ai-config';

export const DEFAULT_AI_CONFIG: AiConfig = {
  enabled: false,
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  apiKey: '',
};

export function loadAiConfig(): AiConfig {
  if (typeof window === 'undefined') return DEFAULT_AI_CONFIG;
  try {
    const raw = window.sessionStorage.getItem(AI_CONFIG_KEY);
    if (!raw) return DEFAULT_AI_CONFIG;
    const parsed = JSON.parse(raw) as Partial<AiConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl ? parsed.baseUrl : DEFAULT_AI_CONFIG.baseUrl,
      model: typeof parsed.model === 'string' && parsed.model ? parsed.model : DEFAULT_AI_CONFIG.model,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    };
  } catch {
    return DEFAULT_AI_CONFIG;
  }
}

export function saveAiConfig(config: AiConfig): void {
  if (typeof window === 'undefined') return;
  window.sessionStorage.setItem(AI_CONFIG_KEY, JSON.stringify(config));
}

export function clearAiConfig(): void {
  if (typeof window === 'undefined') return;
  window.sessionStorage.removeItem(AI_CONFIG_KEY);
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
      avgReading: item.avgReading,
    }));
  const tags = computeTagFrequency(input.filtered, 10).map((tag) => ({
    name: tag.name,
    count: tag.value,
    avgRating: tag.avgRating,
  }));
  const months = computeMonthlyTrend(input.filtered).map((m) => ({
    month: m.month,
    newCount: m.newCount,
    avgReading: m.avgReading,
  }));
  const platforms = computePlatformStructure(input.filtered).map((p) => ({
    platform: p.platform,
    total: p.total,
    finishedRate: p.finishedRate,
  }));
  const insight = computeMarketInsight(input.filtered, input.all);
  const efficiencyTop3 = topBreakoutHits(input.filtered, 3).map((hit) => ({
    title: hit.novel.title,
    author: hit.novel.author,
    category: hit.novel.category,
    tags: hit.novel.tags,
    wordCount: hit.novel.wordCount,
    efficiency: hit.efficiency,
    categoryAvgEfficiency: hit.categoryAvgEfficiency,
    relativeDelta: hit.relativeDelta,
    isBreakoutHit: hit.isBreakoutHit,
  }));
  const surging = scopedSurging(input);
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
      avgWordCount: kpis.avgWordCount,
      finishRate: kpis.finishRate,
      totalReading: kpis.totalReading,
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
      '你是资深的网络文学市场分析师。请基于给定的聚合统计数据，用简体中文输出结构化 Markdown 分析；' +
      '使用二级小标题与要点列表，数字必须来自数据，禁止编造；如数据不足请直接说明。',
  };
  const user: ChatMessage = {
    role: 'user',
    content: question
      ? `数据摘要（JSON）：\n${context}\n\n请回答：${question}`
      : `数据摘要（JSON）：\n${context}\n\n请输出一份市场趋势简报，包含四个板块：① 市场格局与集中度 ② 蓝海与高效率黑马识别（结合 efficiencyTop3 与 snapshot 异动摘要） ③ 字数与完结规律 ④ 创作选题与高热标签组合建议。`,
  };
  return [system, user];
}

export interface StreamOptions {
  config: AiConfig;
  messages: ChatMessage[];
  onDelta: (delta: string) => void;
  signal?: AbortSignal;
}

/** 调用 OpenAI 兼容接口，SSE 增量回调；失败时抛出异常由调用方降级。 */
export async function streamChatCompletion({
  config,
  messages,
  onDelta,
  signal,
}: StreamOptions): Promise<string> {
  if (!config.apiKey.trim()) throw new Error('未配置 API Key');
  if (!config.model.trim()) throw new Error('未配置模型名称');

  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const response = await fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: config.model.trim(),
      stream: true,
      temperature: 0.5,
      messages,
    }),
  });

  if (!response.ok) {
    throw new Error(`模型接口返回 HTTP ${response.status}`);
  }
  if (!response.body) {
    throw new Error('当前环境不支持流式响应');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const json = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) {
          full += delta;
          onDelta(delta);
        }
      } catch {
        // 忽略 keep-alive / 半包分片
      }
    }
  }

  return full;
}
