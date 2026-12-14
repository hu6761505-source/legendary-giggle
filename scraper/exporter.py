"""数据集导出：UTF-8-SIG CSV（Excel 友好）+ 标准 JSON（前端直接消费）+ 数据质量报告。

所有落盘均为「同目录临时文件 + os.replace」原子写入；`--sync-frontend` 同步到
`src/data/` 时同样原子替换，避免前端读到半截 JSON。
"""

from __future__ import annotations

import csv
import io
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Sequence

from .cleaner import CleanResult, summarize
from .config import EXPORTED_DIR, FRONTEND_DATA_DIR, OUTPUT_DIR
from .models import DATASET_FIELDS, DatasetMeta, NovelRecord, SnapshotDiff
from .storage import atomic_write_bytes


def _write_json(payload: object, path: Path) -> Path:
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    return atomic_write_bytes(path, text.encode("utf-8"))


def export_json(records: Sequence[NovelRecord], path: Path) -> Path:
    return _write_json([record.to_export_dict() for record in records], path)


def export_csv(records: Sequence[NovelRecord], path: Path) -> Path:
    """CSV 带 UTF-8 BOM，tags 以竖线拼接，兼容 Excel 与前端导入器。"""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(list(DATASET_FIELDS))
    for record in records:
        writer.writerow(record.to_csv_row())
    return atomic_write_bytes(path, ("\ufeff" + buffer.getvalue()).encode("utf-8"))


def _atomic_sync(source: Path, destination: Path) -> Path:
    """原子同步：先原子写目标文件，再返回目标路径。"""
    return atomic_write_bytes(destination, source.read_bytes())


def export_all(
    records: Sequence[NovelRecord],
    out_dir: Path | str = OUTPUT_DIR,
    stem: str = "novels",
    sync_frontend: bool = False,
) -> dict[str, Path]:
    """导出 JSON + CSV；可选同步到前端 `src/data/novels.json`。"""
    target_dir = Path(out_dir)
    json_path = export_json(records, target_dir / f"{stem}.json")
    csv_path = export_csv(records, target_dir / f"{stem}.csv")

    paths = {"json": json_path, "csv": csv_path}

    if sync_frontend:
        paths["frontend"] = _atomic_sync(json_path, FRONTEND_DATA_DIR / "novels.json")

    return paths


def export_dataset(
    records: Sequence[NovelRecord],
    meta: DatasetMeta,
    diff: SnapshotDiff,
    out_dir: Path | str = EXPORTED_DIR,
    sync_frontend: bool = False,
) -> dict[str, Path]:
    """完整导出：novels.json / novels.csv / dataset_meta.json / snapshot_diff.json。"""
    target_dir = Path(out_dir)
    paths = export_all(records, target_dir, sync_frontend=False)

    paths["meta"] = _write_json(meta.to_export_dict(), target_dir / "dataset_meta.json")
    paths["snapshot"] = _write_json(diff.to_export_dict(), target_dir / "snapshot_diff.json")

    if sync_frontend:
        for key, name in (
            ("json", "novels.json"),
            ("meta", "dataset_meta.json"),
            ("snapshot", "snapshot_diff.json"),
        ):
            paths[f"frontend_{key}"] = _atomic_sync(paths[key], FRONTEND_DATA_DIR / name)

    return paths


def verify_export(json_path: Path, expected: int, fields: Sequence[str] = DATASET_FIELDS) -> None:
    """导出后自检：字段齐全、条目数一致，避免前后端契约漂移。"""
    payload = json.loads(json_path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("导出 JSON 顶层必须为数组")
    if len(payload) != expected:
        raise ValueError(f"导出行数不一致：{len(payload)} != {expected}")
    for row in payload:
        missing = [field for field in fields if field not in row]
        extra = [key for key in row if key not in fields]
        if missing or extra:
            raise ValueError(f"字段契约不一致：缺失 {missing}，多余 {extra}")


# ---------------------------------------------------------------------------
# 数据质量报告
# ---------------------------------------------------------------------------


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

    @property
    def mapped_fields(self) -> str:
        if not self.mapping:
            return "（当前模式无表头映射）"
        return "、".join(f"{source} → {field}" for source, field in self.mapping.items())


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
    print(f"\n{line}\n数据质量报告\n{line}")
    print(f"原始记录：{report.raw_count} 条")
    print(f"字段映射：{report.mapped_fields}")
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
            f"平均字数 {report.summary.get('avgWordCount')} 万字 · "
            f"平均热度 {report.summary.get('avgReading')}"
        )
        print(f"题材分布：{report.summary.get('categories')}")
        print(f"平台分布：{report.summary.get('platforms')}")

    if report.outputs:
        print("输出文件：")
        for label, path in report.outputs.items():
            print(f"  - {label}: {path}")
    print(line)
