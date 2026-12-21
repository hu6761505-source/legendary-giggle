import { AlertCircle, ArrowRight, ChevronDown, Cpu, Filter, Layers, Loader2, Trophy } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { MrPipelineMeta, MrMovieStat } from '../../types/mr';

interface MrPipelinePanelProps {
  /** 上传 4 列日志后由前端等价 MapReduce 生成的结果，优先级高于远端元数据 */
  overrideMeta?: MrPipelineMeta | null;
  /** 远端 meta 加载完成回调，用于同步给 AI 简报上下文 */
  onMetaLoaded?: (meta: MrPipelineMeta | null) => void;
}

type PipelineTab = 'samples' | 'filtered' | 'mapping';

const TABS: Array<{ key: PipelineTab; label: string }> = [
  { key: 'samples', label: '计算过程抽样' },
  { key: 'filtered', label: '被过滤低样本名单（< 10 人）' },
  { key: 'mapping', label: 'Hive ↔ MapReduce 对应关系' },
];

const HIVE_MAPPING_ROWS = [
  {
    clause: 'SELECT',
    hive: 'SELECT movie_id, ROUND(AVG(rating), 4) AS avg_rating, COUNT(*) AS rating_cnt',
    mr: 'Reduce 输出端',
    note: '输出影片 ID、精确平均分与评分人数三列 TOP 10 结果',
  },
  {
    clause: 'WHERE',
    hive: 'WHERE rating BETWEEN 1 AND 10',
    mr: 'Map 阶段清洗',
    note: '丢弃评分非 1-10 的非法日志，与 RatingMapper / mapper.py 一致',
  },
  {
    clause: 'GROUP BY',
    hive: 'GROUP BY movie_id',
    mr: 'Shuffle & Sort（Key = movie_id）',
    note: 'Map 以 movie_id 为 Key 输出 (rating, 1)，按 Key 分区排序后分组',
  },
  {
    clause: 'AVG / COUNT',
    hive: 'AVG(rating), COUNT(*)',
    mr: 'Combiner 预聚合 + Reducer 汇总',
    note: 'Combiner 本地合并为 (sum_rating, count)，Reducer 汇总后 avg = sum / count',
  },
  {
    clause: 'HAVING',
    hive: 'HAVING COUNT(*) >= 10',
    mr: 'Reducer 过滤算子',
    note: '严格过滤评分人数 < 10 的高分冷门片，防止小样本虚高',
  },
  {
    clause: 'ORDER BY / LIMIT 10',
    hive: 'ORDER BY avg_rating DESC, rating_cnt DESC LIMIT 10',
    mr: 'Reducer.cleanup() 全局 TOP10',
    note: '按平均分降序、同分按评分人数降序取前 10（单 Reducer 保证全局有序）',
  },
];

const STATUS_KEPT = '保留';
const STATUS_FILTERED = '剔除 <10';

function formatNumber(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('zh-CN');
}

/** 千万级/万级紧凑展示：32,000,204 → 3,200.0万；84,432 → 84,432。 */
function formatCompactNumber(value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value >= 10000000) {
    const wan = value / 10000;
    const text = wan.toLocaleString('zh-CN', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    return `${text}万`;
  }
  return Math.round(value).toLocaleString('zh-CN');
}

function sourceLabel(meta: MrPipelineMeta): string {
  if (meta.sourceName) return `上传日志 · ${meta.sourceName}`;
  if (meta.input?.file) return `真实日志 · ${meta.input.file}`;
  return '真实评分日志';
}

/** 真实 MapReduce / Hive 计算流水线面板：默认折叠为 5 步指标条，展开为 3 个 Tab。 */
export function MrPipelinePanel({ overrideMeta = null, onMetaLoaded }: MrPipelinePanelProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PipelineTab>('samples');
  const [fetchedMeta, setFetchedMeta] = useState<MrPipelineMeta | null>(null);
  const [loading, setLoading] = useState(!overrideMeta);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (overrideMeta) {
      setLoading(false);
      setError(null);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    const base = (import.meta.env.BASE_URL as string | undefined) ?? '/';
    fetch(`${base}data/mr_pipeline_meta.json?t=${Date.now()}`, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<MrPipelineMeta>;
      })
      .then((payload) => {
        if (!alive) return;
        setFetchedMeta(payload);
        onMetaLoaded?.(payload);
      })
      .catch(() => {
        if (!alive) return;
        setError('流水线元数据加载失败，请确认 public/data/mr_pipeline_meta.json 可访问');
        onMetaLoaded?.(null);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [overrideMeta, onMetaLoaded]);

  const meta = overrideMeta ?? fetchedMeta;
  const threshold = meta?.algorithm?.minRatingCount ?? 10;

  const filteredSorted = useMemo<MrMovieStat[]>(
    () =>
      [...(meta?.filteredMovies ?? [])].sort(
        (a, b) =>
          b.avgRating - a.avgRating ||
          b.ratingCount - a.ratingCount ||
          a.movieId.localeCompare(b.movieId),
      ),
    [meta?.filteredMovies],
  );

  const inputSamples = meta?.intermediateSamples?.input ?? [];
  const mapSamples = meta?.intermediateSamples?.map ?? [];
  const combinerSamples = meta?.intermediateSamples?.combiner ?? [];
  const reduceSamples = meta?.intermediateSamples?.reduce ?? [];

  const totalLogs = meta?.totalLogs ?? meta?.realLogRows;
  const mapPairs = meta?.mapPairs ?? meta?.mapOutputPairs;
  const totalMovies = meta?.totalMovies ?? meta?.aggregatedMovies;
  const metrics = meta
    ? [
        {
          label: '真实评分日志总量',
          value: formatCompactNumber(totalLogs),
          unit: '条',
          exactTitle: `${formatNumber(totalLogs)} 条${meta.dataset ? ` · 数据源 ${meta.dataset}` : ''}`,
          tone: 'text-ink-900',
        },
        {
          label: 'Map (评分,1) 键值对',
          value: formatCompactNumber(mapPairs),
          unit: '对',
          exactTitle: `${formatNumber(mapPairs)} 个键值对`,
          tone: 'text-ink-900',
        },
        {
          label: 'Reduce 聚合影片数',
          value: formatCompactNumber(totalMovies),
          unit: '部',
          exactTitle: `${formatNumber(totalMovies)} 部影片`,
          tone: 'text-ink-900',
        },
        {
          label: '过滤人数 < 10 剔除数',
          value: formatCompactNumber(meta.filteredMoviesUnder10),
          unit: '部',
          exactTitle: `${formatNumber(meta.filteredMoviesUnder10)} 部影片因评分人数 < 10 被剔除`,
          tone: 'text-coral-500',
        },
        {
          label: '「高分佳作」TOP 10',
          value: `TOP ${meta.top10?.length ?? 0}`,
          unit: '',
          exactTitle: '评分人数 >= 10 的高分佳作 TOP 10',
          tone: 'text-coral-500',
        },
      ]
    : [];

  return (
    <section className="panel overflow-hidden" aria-label="MapReduce / Hive 计算流水线">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-controls="mr-pipeline-body"
        className="flex w-full flex-col gap-2 p-4 text-left transition-colors hover:bg-slate-50/60 lg:flex-row lg:items-center lg:gap-4 lg:px-5 lg:py-3.5"
      >
        <span className="flex shrink-0 items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ink-900 text-white">
            <Layers size={14} />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold leading-tight text-ink-900">
              MapReduce / Hive 计算流水线
            </span>
            <span className="mt-0.5 block text-[11px] text-ink-500">
              {meta
                ? `${sourceLabel(meta)} · 算子映射与真实过程抽样`
                : loading
                  ? '正在读取真实流水线元数据…'
                  : 'MapReduce / Hive 算子映射'}
            </span>
          </span>
        </span>

        <span className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pb-0.5 lg:justify-end">
          {loading && !meta ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-500">
              <Loader2 size={12} className="animate-spin" />
              加载中…
            </span>
          ) : error && !meta ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-700">
              <AlertCircle size={12} />
              {error}
            </span>
          ) : meta ? (
            metrics.map((metric, index) => (
              <span key={metric.label} className="flex shrink-0 items-center gap-2">
                {index > 0 ? <ArrowRight size={11} className="text-slate-300" /> : null}
                <span
                  className="flex items-baseline gap-1.5 whitespace-nowrap rounded-lg bg-slate-50 px-2 py-1"
                  title={metric.exactTitle}
                >
                  <span className="text-[10px] text-ink-500">{metric.label}</span>
                  <b className={`text-[13px] font-bold tabular-nums ${metric.tone}`}>{metric.value}</b>
                  {metric.unit ? (
                    <span className="text-[10px] text-ink-500">{metric.unit}</span>
                  ) : null}
                </span>
              </span>
            ))
          ) : null}
          <span className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-ink-500">
            {open ? '收起' : '展开 3 个视图'}
            <ChevronDown
              size={12}
              className={`transition-transform duration-300 ${open ? 'rotate-180' : ''}`}
            />
          </span>
        </span>
      </button>

      <div
        id="mr-pipeline-body"
        className={`grid transition-all duration-300 ease-out ${
          open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="overflow-hidden">
          <div className="border-t border-slate-100 px-3 pb-4 pt-3 sm:px-4">
            {!meta ? (
              <p className="py-5 text-center text-xs text-ink-500">
                {loading ? '正在读取真实流水线元数据…' : error ?? '暂无流水线数据'}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  {TABS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setTab(item.key)}
                      aria-pressed={tab === item.key}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        tab === item.key
                          ? 'border-ink-900 bg-ink-900 text-white'
                          : 'border-slate-200 bg-white text-ink-500 hover:text-ink-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                  {overrideMeta ? (
                    <span className="ml-auto rounded-full border border-coral-500/25 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-coral-600">
                      当前展示：上传日志实时计算
                    </span>
                  ) : null}
                </div>

                {tab === 'samples' ? (
                  <div className="mt-3 space-y-3">
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-800">
                          <Cpu size={12} className="text-coral-500" />
                          Map 输入 · 真实 4 列日志抽样
                        </p>
                        <p className="mt-0.5 text-[10px] text-ink-500">
                          用户ID \t 电影ID \t 评分(1-10) \t 评分时间
                        </p>
                        <div className="scroll-thin mt-1.5 max-h-40 space-y-1 overflow-y-auto font-mono text-[10px] leading-4 text-ink-700">
                          {inputSamples.length > 0 ? (
                            inputSamples.map((sample, index) => (
                              <div
                                key={`${sample.userId}-${sample.movieId}-${index}`}
                                className="flex items-center justify-between gap-2 rounded bg-white px-2 py-1"
                              >
                                <span className="truncate">
                                  {sample.userId} <span className="text-slate-300">|</span> {sample.movieId}{' '}
                                  <span className="text-slate-300">|</span> {sample.rating} 分{' '}
                                  <span className="text-slate-300">|</span> {sample.date}
                                </span>
                              </div>
                            ))
                          ) : (
                            <p className="py-2 text-center font-sans text-[10px] text-ink-300">
                              暂无输入抽样（旧版元数据）
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-800">
                          <Cpu size={12} className="text-coral-500" />
                          Map 输出 · (key, value) 真实抽样
                        </p>
                        <p className="mt-0.5 text-[10px] text-ink-500">
                          key = movie_id，value = (rating, 1)，共 {formatNumber(meta.mapOutputPairs)} 对
                        </p>
                        <div className="scroll-thin mt-1.5 max-h-40 space-y-1 overflow-y-auto font-mono text-[10px] leading-4 text-ink-700">
                          {mapSamples.length > 0 ? (
                            mapSamples.map((sample, index) => (
                              <div
                                key={`${sample.key}-${index}`}
                                className="flex items-center gap-1.5 rounded bg-white px-2 py-1"
                              >
                                <span className="rounded bg-ink-900/5 px-1 text-ink-900">{sample.key}</span>
                                <span className="text-slate-400">→</span>
                                <span>
                                  ({sample.value.rating}, {sample.value.count})
                                </span>
                              </div>
                            ))
                          ) : (
                            <p className="py-2 text-center font-sans text-[10px] text-ink-300">暂无抽样</p>
                          )}
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-800">
                          <Layers size={12} className="text-coral-500" />
                          Combiner 预聚合 · (sum_rating, count)
                        </p>
                        <p className="mt-0.5 text-[10px] text-ink-500">
                          Map 端本地合并后仅 {formatNumber(meta.combinedPairs)} 对进入 Shuffle
                        </p>
                        <div className="scroll-thin mt-1.5 max-h-40 space-y-1 overflow-y-auto font-mono text-[10px] leading-4 text-ink-700">
                          {combinerSamples.map((sample, index) => (
                            <div key={`${sample.key}-${index}`} className="flex items-center gap-1.5 rounded bg-white px-2 py-1">
                              <span className="rounded bg-ink-900/5 px-1 text-ink-900">{sample.key}</span>
                              <span className="text-slate-400">→</span>
                              <span>
                                (sum={sample.value.sumRating}, count={sample.value.ratingCount})
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                        <p className="flex items-center gap-1.5 text-[11px] font-semibold text-ink-800">
                          <Filter size={12} className="text-coral-500" />
                          Reduce 聚合与过滤样例（阈值 {threshold} 人）
                        </p>
                        <p className="mt-0.5 text-[10px] text-ink-500">
                          精确平均分 = sum_rating ÷ count；低于 {threshold} 人标记剔除
                        </p>
                        <div className="scroll-thin mt-1.5 max-h-40 space-y-1 overflow-y-auto text-[10px] leading-4 text-ink-700">
                          {reduceSamples.length > 0 ? (
                            reduceSamples.map((sample, index) => {
                              const kept = sample.ratingCount >= threshold;
                              return (
                                <div
                                  key={`${sample.movieId}-${index}`}
                                  className="flex items-center justify-between gap-2 rounded bg-white px-2 py-1"
                                >
                                  <span className="min-w-0 truncate">
                                    <span className="font-mono text-ink-900">{sample.movieId}</span>{' '}
                                    <span className="text-ink-600">{sample.title}</span>
                                  </span>
                                  <span className="flex shrink-0 items-center gap-1.5 font-mono">
                                    <span>{sample.avgRating.toFixed(2)} 分</span>
                                    <span className="text-ink-500" title={`${formatNumber(sample.ratingCount)} 人`}>
                                      {formatNumber(sample.ratingCount)} 人
                                    </span>
                                    <span
                                      className={`rounded px-1 font-sans text-[9px] font-medium ${
                                        kept
                                          ? 'bg-emerald-50 text-emerald-700'
                                          : 'bg-red-50 text-coral-600'
                                      }`}
                                    >
                                      {kept ? STATUS_KEPT : STATUS_FILTERED}
                                    </span>
                                  </span>
                                </div>
                              );
                            })
                          ) : (
                            <p className="py-2 text-center font-sans text-[10px] text-ink-300">暂无抽样</p>
                          )}
                        </div>
                      </div>
                    </div>
                    <p className="text-[10px] leading-4 text-ink-300">
                      数据生成于 {meta.generatedAt}
                      {meta.dataset ? ` · 数据源 ${meta.dataset}` : ''} · 真实日志{' '}
                      <span title={`${formatNumber(totalLogs)} 条`}>{formatCompactNumber(totalLogs)} 条</span> · Map 输出{' '}
                      <span title={`${formatNumber(mapPairs)} 对`}>{formatCompactNumber(mapPairs)} 对</span> · Reduce 聚合{' '}
                      <span title={`${formatNumber(totalMovies)} 部`}>{formatCompactNumber(totalMovies)} 部</span> ·
                      过滤后保留{' '}
                      <span title={`${formatNumber(meta.keptMovies ?? meta.aggregatedMovies - meta.filteredMoviesUnder10)} 部`}>
                        {formatNumber(meta.keptMovies ?? meta.aggregatedMovies - meta.filteredMoviesUnder10)} 部
                      </span>
                    </p>
                  </div>
                ) : null}

                {tab === 'filtered' ? (
                  <div className="mt-3">
                    <p className="text-[11px] leading-5 text-ink-500">
                      共{' '}
                      <b className="tabular-nums text-coral-500" title={`${formatNumber(meta.filteredMoviesUnder10)} 部`}>
                        {formatNumber(meta.filteredMoviesUnder10)}
                      </b>{' '}
                      部电影因真实评分人数不足 <b>{threshold}</b> 人被 HAVING / Filter 算子剔除；
                      {meta.filteredMoviesSampleNote
                        ? `此处抽样展示高分冷门前 ${filteredSorted.length} 部（${meta.filteredMoviesSampleNote}）。`
                        : '以下按平均分降序展示，可直观看到若不设门槛会冲击榜单的高分冷门片。'}
                    </p>
                    {filteredSorted.length === 0 ? (
                      <p className="py-5 text-center text-xs text-ink-500">没有被过滤的低样本电影</p>
                    ) : (
                      <div className="scroll-thin mt-2 grid max-h-[300px] grid-cols-1 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-2 xl:grid-cols-3">
                        {filteredSorted.map((item) => (
                          <div
                            key={item.movieId}
                            className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                          >
                            <div className="min-w-0">
                              <p className="flex items-center gap-1.5 truncate text-[12px] font-semibold text-ink-900">
                                <span className="truncate">{item.title}</span>
                                {item.avgRating >= 8 ? (
                                  <span className="shrink-0 rounded bg-amber-50 px-1 text-[9px] font-medium text-amber-700">
                                    高分冷门
                                  </span>
                                ) : null}
                              </p>
                              <p className="mt-0.5 truncate text-[10px] text-ink-500">
                                {item.movieId} · {item.director ?? '—'} · {item.category ?? '—'}
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              <p className="text-[13px] font-bold tabular-nums text-ink-900">
                                {item.avgRating.toFixed(2)}
                              </p>
                              <p
                                className="text-[10px] text-coral-500"
                                title={`${formatNumber(item.ratingCount)} 人评分`}
                              >
                                {formatNumber(item.ratingCount)} 人评分
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}

                {tab === 'mapping' ? (
                  <div className="mt-3">
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="w-full min-w-[680px] border-collapse text-left text-[11px]">
                        <thead>
                          <tr className="bg-slate-50 text-[10px] uppercase tracking-wide text-ink-500">
                            <th className="px-3 py-2 font-medium">Hive 子句</th>
                            <th className="px-3 py-2 font-medium">HiveQL 实现</th>
                            <th className="px-3 py-2 font-medium">MapReduce 阶段 / 算子</th>
                            <th className="px-3 py-2 font-medium">对应关系说明</th>
                          </tr>
                        </thead>
                        <tbody>
                          {HIVE_MAPPING_ROWS.map((row) => (
                            <tr key={row.clause} className="border-t border-slate-100 align-top">
                              <td className="whitespace-nowrap px-3 py-2 font-semibold text-ink-900">
                                {row.clause}
                              </td>
                              <td className="px-3 py-2 font-mono text-[10px] leading-4 text-ink-700">
                                {row.hive}
                              </td>
                              <td className="px-3 py-2 text-[11px] font-medium text-coral-600">{row.mr}</td>
                              <td className="px-3 py-2 text-[11px] leading-4 text-ink-500">{row.note}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="mt-2 flex items-center gap-1 text-[10px] text-ink-300">
                      <Trophy size={10} />
                      完整 HiveQL 见 bigdata/hive/movie_top10.sql；Java MapReduce 见 bigdata/mapreduce_java/；Streaming 见 bigdata/streaming_python/
                    </p>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export default MrPipelinePanel;
