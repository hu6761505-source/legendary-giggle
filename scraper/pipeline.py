"""数据管道编排：采集原始文件 → raw 快照 → 离线解析 → 清洗 → processed 基线 → 差分 → 导出。

设计原则：
- 单一数据源失败不阻断整条管道；
- 质量门禁（有效记录数、脏数据比例）不通过时终止，避免污染导出；
- 先计算差分，再写入本期 merged 快照（内容变化时自动备份上一期为基线）。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Sequence

from .adapters.base import BaseSourceAdapter
from .cleaner import CleanResult, clean_records, normalize_platform, summarize
from .config import (
    EXPORTED_DIR,
    MAX_INVALID_RATIO,
    MIN_EXPORT_RECORDS,
    SNAPSHOT_TOP_N,
)
from .diff_engine import build_snapshot_diff
from .exporter import export_dataset
from .master_pool import MasterPool
from .models import DatasetMeta, DatasetSourceCount, NovelRecord, RawArtifact, SnapshotDiff
from .storage import LayeredStorage, utc_now_iso


@dataclass
class PipelineReport:
    raw_count: int
    passed: int
    skipped: int
    duplicates: int
    reasons: dict[str, int]
    imputed: dict[str, int]
    mapping: dict[str, str]
    warnings: list[str]
    meta: DatasetMeta
    snapshot: SnapshotDiff
    outputs: dict[str, Path] = field(default_factory=dict)
    quality_path: Path | None = None
    summary: dict[str, Any] = field(default_factory=dict)

    @property
    def has_baseline(self) -> bool:
        return self.snapshot.has_baseline


def _quality_payload(report: PipelineReport, captured_at: str) -> dict[str, Any]:
    return {
        "generatedAt": captured_at,
        "rawCount": report.raw_count,
        "passed": report.passed,
        "skipped": report.skipped,
        "duplicates": report.duplicates,
        "validRatio": round(report.passed / max(1, report.raw_count), 3),
        "reasons": report.reasons,
        "imputed": report.imputed,
        "mapping": report.mapping,
        "warnings": report.warnings,
        "summary": report.summary,
        "sources": [item.to_export_dict() for item in report.meta.sources],
        "hasBaseline": report.snapshot.has_baseline,
        "outputs": {name: str(path) for name, path in report.outputs.items()},
    }


def _build_sources(
    adapters: Sequence[BaseSourceAdapter],
    records: Sequence[NovelRecord],
    live_source_counts: Mapping[str, int],
) -> list[DatasetSourceCount]:
    """按最终平台计数生成来源状态，计数之和始终等于导出记录数。"""
    remaining = Counter(record.platform for record in records)
    sources: list[DatasetSourceCount] = []
    for adapter in adapters:
        platform_map = getattr(adapter, "platforms", None)
        if isinstance(platform_map, Mapping):
            live_counts = getattr(adapter, "live_counts", {})
            for key, raw_platform in platform_map.items():
                platform = normalize_platform(raw_platform)
                count = remaining.pop(platform, 0)
                live = int(live_counts.get(key, 0)) > 0
                sources.append(
                    DatasetSourceCount(
                        source_id=f"{key}_ranking",
                        platform=platform,
                        count=count,
                        status="live" if live else ("fallback" if count else "missing"),
                        note="" if live else "本次实时采集不可用，沿用历史池",
                    )
                )
            continue

        raw_platform = str(getattr(adapter, "platform", "") or "").strip()
        live_count = int(live_source_counts.get(adapter.source_id, 0))
        if raw_platform:
            platform = normalize_platform(raw_platform)
            count = remaining.pop(platform, 0)
            sources.append(
                DatasetSourceCount(
                    source_id=adapter.source_id,
                    platform=platform,
                    count=count,
                    status="live" if live_count else ("fallback" if count else "missing"),
                    note="" if live_count else "沿用历史池",
                )
            )
        else:
            # CSV 等多平台来源无法从适配器静态拆分时，作为一个来源汇总。
            count = sum(remaining.values())
            remaining.clear()
            sources.append(
                DatasetSourceCount(
                    source_id=adapter.source_id,
                    count=count,
                    status="live" if live_count else ("fallback" if count else "missing"),
                    note="" if live_count else "沿用历史池",
                )
            )

    for platform, count in sorted(remaining.items()):
        sources.append(
            DatasetSourceCount(
                source_id="master_pool",
                platform=platform,
                count=count,
                status="fallback",
                note="历史池记录",
            )
        )
    return sources


def run_pipeline(
    adapters: Sequence[BaseSourceAdapter],
    export_dir: Path | str = EXPORTED_DIR,
    sync_frontend: bool = False,
    storage: LayeredStorage | None = None,
    current_at: str | None = None,
    top_n: int = SNAPSHOT_TOP_N,
    min_records: int = MIN_EXPORT_RECORDS,
    use_baseline: bool = True,
    artifacts: Sequence[RawArtifact | None] | None = None,
) -> PipelineReport:
    """执行完整管道并返回质量与异动报告。

    `artifacts` 用于 `process --raw-dirs`：直接复用已有 raw 快照，跳过网络采集。
    """
    store = storage or LayeredStorage()
    captured_at = current_at or utc_now_iso()

    previous: list[NovelRecord] = []
    baseline_at: str | None = None
    if use_baseline:
        previous = store.load_previous_records()
        if previous:
            baseline_at = store.load_quality_report().get("generatedAt")

    raw_records: list[object] = []
    raw_source_ids: list[str] = []
    warnings: list[str] = []
    mapping: dict[str, str] = {}

    for index, adapter in enumerate(adapters):
        source_id = adapter.source_id
        preloaded = artifacts[index] if artifacts and index < len(artifacts) else None
        try:
            artifact = preloaded or adapter.fetch_raw(store, captured_at=captured_at)
            drafts = adapter.parse_raw(artifact)
            adapter_warnings = getattr(adapter, "warnings", [])
            if isinstance(adapter_warnings, list):
                warnings.extend(str(message) for message in adapter_warnings)
        except Exception as error:  # noqa: BLE001 - 单一源失败不中断整条管道
            warnings.append(f"{source_id} 采集 / 解析失败：{error}")
            continue

        if not drafts:
            warnings.append(f"{source_id} 未解析出任何记录（raw={artifact.path}）")
            continue

        raw_records.extend(drafts)
        raw_source_ids.extend([source_id] * len(drafts))

        header_mapping = getattr(adapter, "header_mapping", None)
        if isinstance(header_mapping, Mapping):
            mapping.update({str(key): str(value) for key, value in header_mapping.items()})

    result = clean_records(raw_records, raw_source_ids) if raw_records else CleanResult()
    pool = MasterPool(store.processed_dir / "master_pool.jsonl")
    pool.load_pool()
    if not result.records and not pool.records:
        raise RuntimeError("没有采集到有效记录，且历史池为空，管道终止")

    invalid_ratio = result.skipped / max(1, result.total)
    if invalid_ratio > MAX_INVALID_RATIO:
        if not pool.records:
            raise ValueError(
                f"质量门禁未通过：脏数据占比 {invalid_ratio:.0%} 超过上限 {MAX_INVALID_RATIO:.0%}"
            )
        warnings.append("本期脏数据比例过高，本次仅沿用历史池，未写入新的有效记录")
    else:
        pool.upsert(result.records)
    removed = pool.enforce_platform_quotas()
    for platform, count in sorted(removed.items()):
        warnings.append(f"{platform} 清理佚名重复或超配额历史记录 {count} 条")
    final_records = pool.records
    if len(final_records) < min_records:
        raise ValueError(
            f"质量门禁未通过：有效记录 {len(final_records)} 条低于下限 {min_records} 条"
        )

    snapshot = build_snapshot_diff(
        final_records,
        previous,
        current_at=captured_at,
        baseline_at=baseline_at,
        top_n=top_n,
    )
    sources = _build_sources(adapters, final_records, result.source_counts)
    meta = DatasetMeta(
        generated_at=captured_at,
        total_records=len(final_records),
        sources=sources or [DatasetSourceCount(source_id="master_pool", count=len(final_records))],
    )

    store.save_processed(final_records, rotate=use_baseline)
    pool.save_pool()
    outputs = export_dataset(
        final_records,
        meta,
        snapshot,
        out_dir=export_dir,
        sync_frontend=sync_frontend,
    )

    report = PipelineReport(
        raw_count=result.total,
        passed=len(result.records),
        skipped=result.skipped,
        duplicates=result.duplicates,
        reasons=dict(result.reason_counts),
        imputed=dict(result.imputed),
        mapping=mapping,
        warnings=warnings,
        meta=meta,
        snapshot=snapshot,
        outputs=outputs,
        summary=summarize(final_records),
    )
    report.quality_path = store.save_quality_report(_quality_payload(report, captured_at))

    return report


def records_from_raw(values: Sequence[object]) -> list[NovelRecord]:
    """调试辅助：把 raw 草稿直接清洗为记录（不落盘）。"""
    return clean_records(values).records
