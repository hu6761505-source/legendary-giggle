"""电影数据管道编排：原始记录 → 清洗 → 质量门禁 → 差分 → 导出 → 校验。

设计原则：
- 脏数据单条跳过，不阻断整条管道；
- 有效记录数不足或脏数据比例超阈值时终止，避免污染导出；
- 导出后自动执行 validate_export 门禁。
"""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from .cleaner import CleanResult, clean_records, summarize
from .config import (
    EXPORTED_DIR,
    MAX_INVALID_RATIO,
    MIN_EXPORT_RECORDS,
    PROCESSED_DIR,
    PROCESSED_MERGED,
    PROCESSED_PREV,
    QUALITY_REPORT,
)
from .diff_engine import build_snapshot_diff
from .exporter import export_dataset
from .models import DatasetMeta, DatasetSourceCount, MovieRecord, SnapshotDiff
from .validate_export import validate_directory


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


@dataclass
class PipelineReport:
    raw_count: int
    passed: int
    skipped: int
    duplicates: int
    reasons: dict[str, int]
    imputed: dict[str, int]
    warnings: list[str]
    meta: DatasetMeta
    snapshot: SnapshotDiff
    outputs: dict[str, Path] = field(default_factory=dict)
    quality_path: Path | None = None
    summary: dict[str, Any] = field(default_factory=dict)

    @property
    def has_baseline(self) -> bool:
        return self.snapshot.has_baseline


class PipelineError(RuntimeError):
    """质量门禁未通过。"""


def _load_previous(path: Path) -> list[MovieRecord]:
    if not path.exists():
        return []
    records: list[MovieRecord] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(MovieRecord.model_validate_json(line))
        except Exception:
            continue
    return records


def _write_jsonl(records: Sequence[MovieRecord], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "\n".join(record.model_dump_json(by_alias=True) for record in records)
    path.write_text(text + ("\n" if text else ""), encoding="utf-8")


def _build_meta(records: Sequence[MovieRecord], generated_at: str) -> DatasetMeta:
    counts = Counter(record.platform for record in records)
    return DatasetMeta(
        generated_at=generated_at,
        total_records=len(records),
        sources=[
            DatasetSourceCount(source_id=platform, count=count)
            for platform, count in sorted(counts.items(), key=lambda item: -item[1])
        ],
    )


def run_pipeline(
    raw_records: Iterable[Any] | None = None,
    *,
    out_dir: Path | str = EXPORTED_DIR,
    sync_frontend: bool = True,
    min_records: int = MIN_EXPORT_RECORDS,
    previous_path: Path | None = None,
    generated_at: str | None = None,
    baseline_at: str | None = None,
) -> PipelineReport:
    if raw_records is None:
        from .seed_movies import build_records

        raw_records = build_records()
    raw_list = [
        item.as_dict() if hasattr(item, "as_dict") else dict(item) for item in raw_records
    ]
    source_ids = [str(item.get("platform") or "") for item in raw_list]
    result: CleanResult = clean_records(raw_list, source_ids)

    invalid = result.skipped + result.duplicates
    if len(result.records) < min_records:
        raise PipelineError(f"有效记录 {len(result.records)} 低于质量下限 {min_records}")
    if result.raw_count and invalid / result.raw_count > MAX_INVALID_RATIO:
        raise PipelineError(f"脏数据比例 {invalid / result.raw_count:.2%} 超过阈值 {MAX_INVALID_RATIO:.0%}")

    stamp = generated_at or now_iso()
    previous = _load_previous(previous_path or (PROCESSED_DIR / PROCESSED_PREV))
    diff = build_snapshot_diff(result.records, previous, current_at=stamp, baseline_at=baseline_at)
    meta = _build_meta(result.records, stamp)
    outputs = export_dataset(result.records, meta, diff, out_dir=out_dir, sync_frontend=sync_frontend)

    _write_jsonl(result.records, PROCESSED_DIR / PROCESSED_MERGED)
    quality_path = Path(out_dir) / QUALITY_REPORT
    quality_payload = {
        "generatedAt": stamp,
        "rawCount": result.raw_count,
        "passed": len(result.records),
        "skipped": result.skipped,
        "duplicates": result.duplicates,
        "validRatio": round(len(result.records) / max(1, result.raw_count), 3),
        "reasons": result.reason_counts,
        "imputed": result.imputed,
        "warnings": [],
        "summary": summarize(result.records),
        "sources": [item.to_export_dict() for item in meta.sources],
        "hasBaseline": diff.has_baseline,
        "outputs": {name: str(path) for name, path in outputs.items()},
    }
    quality_path.write_text(json.dumps(quality_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    errors = validate_directory(out_dir, min_records)
    if errors:
        raise PipelineError("导出校验失败：" + "；".join(errors[:5]))

    return PipelineReport(
        raw_count=result.raw_count,
        passed=len(result.records),
        skipped=result.skipped,
        duplicates=result.duplicates,
        reasons=result.reason_counts,
        imputed=result.imputed,
        warnings=[],
        meta=meta,
        snapshot=diff,
        outputs=outputs,
        quality_path=quality_path,
        summary=quality_payload["summary"],
    )


def process_records(records: Sequence[Mapping[str, Any]]) -> CleanResult:
    """仅清洗不入库：供测试与临时数据检查使用。"""
    return clean_records(records)
