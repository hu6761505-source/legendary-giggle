"""电影数据集导出：CSV、JSON、质量报告与 public/data + src/data 静态副本。"""

from __future__ import annotations

import csv
import io
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Sequence

from .cleaner import CleanResult, summarize
from .config import EXPORTED_DIR, FRONTEND_DATA_DIR, OUTPUT_DIR, PUBLIC_DATA_DIR, PROJECT_ROOT
from .derive import build_movie_url
from .models import (
    DATASET_FIELDS,
    OPTIONAL_DATASET_FIELDS,
    DatasetMeta,
    MovieRecord,
    SnapshotDiff,
)
from .storage import atomic_write_bytes

BUILTIN_FALLBACK_PATH = PROJECT_ROOT / "src" / "data" / "fallback_movies.json"


def _write_json(payload: object, path: Path) -> Path:
    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    return atomic_write_bytes(path, text.encode("utf-8"))


def is_default_movie_url(record: MovieRecord) -> bool:
    return record.movie_url == build_movie_url(record.platform, record.title)


def _json_row(record: MovieRecord, omit_default_movie_url: bool = False) -> dict[str, object]:
    row = record.to_export_dict()
    if omit_default_movie_url and is_default_movie_url(record):
        row.pop("movieUrl", None)
    return row


def export_json(records: Sequence[MovieRecord], path: Path, omit_default_movie_url: bool = False) -> Path:
    return _write_json([_json_row(record, omit_default_movie_url) for record in records], path)


def export_csv(records: Sequence[MovieRecord], path: Path) -> Path:
    fields = list(DATASET_FIELDS)
    if any(record.poster_url for record in records):
        fields.extend(OPTIONAL_DATASET_FIELDS)
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(fields)
    for record in records:
        data = record.to_export_dict()
        writer.writerow(
            ["|".join(record.tags) if field == "tags" else str(data.get(field, "")) for field in fields]
        )
    return atomic_write_bytes(path, ("\ufeff" + buffer.getvalue()).encode("utf-8"))


def export_fallback(records: Sequence[MovieRecord], path: Path, limit: int = 80) -> Path:
    """兜底样本：高分优先 + 近期院线热映，保证离线打开也有完整视觉层次。"""
    high = sorted(records, key=lambda record: (-record.rating, -record.review_count))
    recent = sorted(
        [record for record in records if record.status == "院线热映"],
        key=lambda record: -record.review_count,
    )
    rows: list[dict[str, object]] = []
    seen: set[str] = set()
    for record in list(high[:60]) + recent[:20]:
        if record.id in seen:
            continue
        seen.add(record.id)
        rows.append(_json_row(record, omit_default_movie_url=True))
        if len(rows) >= limit:
            break
    return _write_json(rows, path)


def _atomic_sync(source: Path, destination: Path) -> Path:
    return atomic_write_bytes(destination, source.read_bytes())


def _sync_public(
    records: Sequence[MovieRecord],
    meta_path: Path | None = None,
    snapshot_path: Path | None = None,
) -> dict[str, Path]:
    paths: dict[str, Path] = {}
    for label, directory in (("frontend", PUBLIC_DATA_DIR), ("builtin", FRONTEND_DATA_DIR)):
        paths[f"{label}_json"] = export_json(
            records, directory / "movies.json", omit_default_movie_url=True
        )
        paths[f"{label}_fallback"] = export_fallback(records, directory / "fallback_movies.json")
        if meta_path is not None:
            paths[f"{label}_meta"] = _atomic_sync(meta_path, directory / "dataset_meta.json")
        if snapshot_path is not None:
            paths[f"{label}_snapshot"] = _atomic_sync(snapshot_path, directory / "snapshot_diff.json")
    return paths


def export_all(
    records: Sequence[MovieRecord],
    out_dir: Path | str = OUTPUT_DIR,
    stem: str = "movies",
    sync_frontend: bool = False,
) -> dict[str, Path]:
    target_dir = Path(out_dir)
    paths = {
        "json": export_json(records, target_dir / f"{stem}.json"),
        "csv": export_csv(records, target_dir / f"{stem}.csv"),
    }
    if sync_frontend:
        paths.update(_sync_public(records))
    return paths


def export_dataset(
    records: Sequence[MovieRecord],
    meta: DatasetMeta,
    diff: SnapshotDiff,
    out_dir: Path | str = EXPORTED_DIR,
    sync_frontend: bool = False,
) -> dict[str, Path]:
    target_dir = Path(out_dir)
    paths = export_all(records, target_dir, sync_frontend=False)
    paths["meta"] = _write_json(meta.to_export_dict(), target_dir / "dataset_meta.json")
    paths["snapshot"] = _write_json(diff.to_export_dict(), target_dir / "snapshot_diff.json")
    if sync_frontend:
        paths.update(_sync_public(records, paths["meta"], paths["snapshot"]))
    return paths


def verify_export(json_path: Path, expected: int, fields: Sequence[str] = DATASET_FIELDS) -> None:
    """导出后自检：posterUrl 与可动态重建的 movieUrl 均允许省略。"""
    payload = json.loads(json_path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("导出 JSON 顶层必须为数组")
    if len(payload) != expected:
        raise ValueError(f"导出行数不一致：{len(payload)} != {expected}")
    required = [field for field in fields if field != "movieUrl"]
    allowed = set(fields) | set(OPTIONAL_DATASET_FIELDS)
    for row in payload:
        missing = [field for field in required if field not in row]
        extra = [key for key in row if key not in allowed]
        if missing or extra:
            raise ValueError(f"字段契约不一致：缺失 {missing}，多余 {extra}")


@dataclass
class QualityReport:
    raw_count: int
    passed: int
    skipped: int
    duplicates: int
    reasons: dict[str, int] = field(default_factory=dict)
    imputed: dict[str, int] = field(default_factory=dict)
    mapping: dict[str, str] = field(default_factory=dict)
    outputs: dict[str, Path] = field(default_factory=dict)
    summary: dict[str, Any] = field(default_factory=dict)


def build_quality_report(
    result: CleanResult,
    mapping: Mapping[str, str] | None = None,
    outputs: Mapping[str, Path] | None = None,
) -> QualityReport:
    return QualityReport(
        raw_count=result.total,
        passed=len(result.records),
        skipped=result.skipped,
        duplicates=result.duplicates,
        reasons=dict(result.reason_counts),
        imputed=dict(result.imputed),
        mapping=dict(mapping or {}),
        outputs=dict(outputs or {}),
        summary=summarize(result.records),
    )


def print_quality_report(report: QualityReport) -> None:
    line = "=" * 56
    print(f"\n{line}\n电影数据质量报告\n{line}")
    print(f"原始记录：{report.raw_count} 条")
    print(f"通过校验：{report.passed} 条")
    print(f"去重剔除：{report.duplicates} 条")
    print(f"校验失败：{report.skipped} 条")
    imputed = {key: value for key, value in report.imputed.items() if value}
    if imputed:
        print("补全字段：" + "、".join(f"{key} × {value}" for key, value in imputed.items()))
    if report.reasons:
        print("丢弃原因统计：")
        for reason, count in sorted(report.reasons.items(), key=lambda kv: -kv[1]):
            print(f"  - {reason}：{count} 条")
    if report.summary:
        print(
            f"数据概览：平均评分 {report.summary.get('avgRating')} · "
            f"平均片长 {report.summary.get('avgDuration')} 分钟 · "
            f"平均评价人数 {report.summary.get('avgReviewCount')}"
        )
        print(f"类型分布：{report.summary.get('categories')}")
        print(f"平台分布：{report.summary.get('platforms')}")
    if report.outputs:
        print("输出文件：")
        for label, path in report.outputs.items():
            print(f"  - {label}: {path}")
    print(line)
