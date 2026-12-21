"""导出质量门禁：校验电影 17 字段契约、数值范围、元信息与两期差分一致性。

独立可执行（CI 使用）：
    python -m scraper.validate_export --dir data_pipeline/exported --min-records 20
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

from .config import (
    CATEGORIES,
    COUNTRY_REGION_GROUP,
    EXPORTED_DIR,
    INVALID_TAG_MARKERS,
    INVALID_TAG_VALUES,
    MIN_EXPORT_RECORDS,
    PLATFORM_QUOTAS,
    REGION_GROUPS,
    STATUS_ALIASES,
)
from .models import DATASET_FIELDS, OPTIONAL_DATASET_FIELDS

_COUNTRY_NAMES = set(COUNTRY_REGION_GROUP.keys())
_MONTH_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_STATUSES = set(STATUS_ALIASES.values())


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def validate_movies(rows: Any, min_records: int = MIN_EXPORT_RECORDS) -> list[str]:
    errors: list[str] = []
    if not isinstance(rows, list):
        return ["movies.json 顶层必须为数组"]
    if len(rows) < min_records:
        errors.append(f"记录数 {len(rows)} 低于质量下限 {min_records}")

    seen: set[str] = set()
    for index, row in enumerate(rows, start=1):
        prefix = f"第 {index} 条"
        if not isinstance(row, dict):
            errors.append(f"{prefix}：不是 JSON 对象")
            continue

        required = [field for field in DATASET_FIELDS if field != "movieUrl"]
        missing = [field for field in required if field not in row]
        allowed = set(DATASET_FIELDS) | set(OPTIONAL_DATASET_FIELDS)
        extra = [field for field in row if field not in allowed]
        if missing:
            errors.append(f"{prefix}：缺少字段 {missing}")
        if extra:
            errors.append(f"{prefix}：多余字段 {extra}")
        if missing or extra:
            continue

        if not isinstance(row["id"], str) or not row["id"].strip():
            errors.append(f"{prefix}：id 非法")
        elif row["id"] in seen:
            errors.append(f"{prefix}：id 重复（{row['id']}）")
        else:
            seen.add(row["id"])

        for field in ("title", "director", "platform"):
            if not isinstance(row[field], str) or not row[field].strip():
                errors.append(f"{prefix}：{field} 不能为空")

        if row["regionGroup"] not in REGION_GROUPS:
            errors.append(f"{prefix}：regionGroup「{row['regionGroup']}」不在契约内")
        if row["category"] not in CATEGORIES:
            errors.append(f"{prefix}：category「{row['category']}」不在契约内")
        if row["status"] not in _STATUSES:
            errors.append(f"{prefix}：status「{row['status']}」不在契约内")

        tags = row["tags"]
        if not isinstance(tags, list) or not all(isinstance(tag, str) and tag.strip() for tag in tags):
            errors.append(f"{prefix}：tags 必须为非空字符串数组")
        elif not 2 <= len(tags) <= 4:
            errors.append(f"{prefix}：tags 数量 {len(tags)} 不在 2-4 范围")
        elif len(set(tags)) != len(tags):
            errors.append(f"{prefix}：tags 存在重复项")
        elif any(tag in INVALID_TAG_VALUES for tag in tags) or any(
            marker in tag for tag in tags for marker in INVALID_TAG_MARKERS
        ):
            errors.append(f"{prefix}：tags 含告警、营销或泛化占位词")

        if not _is_number(row["duration"]) or not 5 <= row["duration"] <= 400:
            errors.append(f"{prefix}：duration 超出 5-400 分钟")
        if not _is_number(row["rating"]) or not 0 <= row["rating"] <= 10:
            errors.append(f"{prefix}：rating 超出 0.0-10.0")
        if not _is_number(row["reviewCount"]) or not 10 <= row["reviewCount"] <= 50_000_000:
            errors.append(f"{prefix}：reviewCount 超出 10-50,000,000")
        if not isinstance(row["releaseMonth"], str) or not _MONTH_PATTERN.match(row["releaseMonth"]):
            errors.append(f"{prefix}：releaseMonth 需为 YYYY-MM")
        if not _is_number(row["releaseYear"]) or row["releaseYear"] != int(row["releaseMonth"][:4]):
            errors.append(f"{prefix}：releaseYear 与 releaseMonth 不一致")
        if not _is_number(row["wishCount"]) or not 100 <= row["wishCount"] <= 5_000_000:
            errors.append(f"{prefix}：wishCount 超出 100-5,000,000")
        if not _is_number(row["boxOffice"]) or not 10 <= row["boxOffice"] <= 5_000_000:
            errors.append(f"{prefix}：boxOffice 超出 10-5,000,000")
        if row["country"] not in _COUNTRY_NAMES:
            errors.append(f"{prefix}：country「{row['country']}」不是规范制片国家/地区")
        elif COUNTRY_REGION_GROUP[row["country"]] != row["regionGroup"]:
            errors.append(f"{prefix}：regionGroup 与 country 不匹配")
        if "movieUrl" in row and (
            not isinstance(row["movieUrl"], str)
            or not row["movieUrl"].startswith(("http://", "https://"))
        ):
            errors.append(f"{prefix}：movieUrl 需为 http/https 链接")
        if "posterUrl" in row and row["posterUrl"] is not None and (
            not isinstance(row["posterUrl"], str)
            or not row["posterUrl"].startswith(("http://", "https://"))
        ):
            errors.append(f"{prefix}：posterUrl 需为 http/https 链接或 null")

    platform_counts = Counter(
        row.get("platform") for row in rows if isinstance(row, dict) and isinstance(row.get("platform"), str)
    )
    for platform, (_minimum, maximum) in PLATFORM_QUOTAS.items():
        if platform_counts[platform] > maximum:
            errors.append(f"平台 {platform} 导出 {platform_counts[platform]} 条，超过配额上限 {maximum}")
    return errors


def validate_meta(meta: Any, rows: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(meta, dict):
        return ["dataset_meta.json 顶层必须为对象"]
    for field in ("generatedAt", "totalRecords", "sources"):
        if field not in meta:
            errors.append(f"dataset_meta.json 缺少字段 {field}")
    if errors:
        return errors
    if not isinstance(meta["sources"], list):
        errors.append("dataset_meta.json sources 必须为数组")
    elif isinstance(rows, list) and meta["totalRecords"] != len(rows):
        errors.append(f"dataset_meta.json totalRecords={meta['totalRecords']} 与导出行数 {len(rows)} 不一致")
    return errors


def validate_snapshot(snapshot: Any, rows: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(snapshot, dict):
        return ["snapshot_diff.json 顶层必须为对象"]
    for field in ("hasBaseline", "baselineAt", "currentAt", "summary", "newEntries", "surging", "dropped"):
        if field not in snapshot:
            errors.append(f"snapshot_diff.json 缺少字段 {field}")
    if errors:
        return errors
    item_fields = {
        "id", "title", "director", "platform", "regionGroup", "category", "changeType",
        "currentReviewCount", "previousReviewCount", "deltaReviewCount", "deltaPercent",
        "currentRank", "previousRank", "rankDelta",
    }
    allowed = item_fields | {"posterUrl"}
    row_map = {row.get("id"): row for row in rows if isinstance(row, dict)} if isinstance(rows, list) else {}
    for bucket in ("newEntries", "surging", "dropped"):
        items = snapshot.get(bucket)
        if not isinstance(items, list):
            errors.append(f"snapshot_diff.json {bucket} 必须为数组")
            continue
        for index, item in enumerate(items, start=1):
            if not isinstance(item, dict) or not item_fields.issubset(item):
                errors.append(f"snapshot {bucket}[{index}] 字段不完整")
                continue
            if set(item) - allowed:
                errors.append(f"snapshot {bucket}[{index}] 含多余字段 {sorted(set(item) - allowed)}")
            if item["id"] not in row_map:
                errors.append(f"snapshot {bucket}[{index}] 的 id 不在导出数据中")
            if item["deltaReviewCount"] != item["currentReviewCount"] - item["previousReviewCount"]:
                errors.append(f"snapshot {bucket}[{index}] deltaReviewCount 不一致")
    return errors


def validate_all(rows: Any, meta: Any, snapshot: Any, min_records: int = MIN_EXPORT_RECORDS) -> list[str]:
    return validate_movies(rows, min_records) + validate_meta(meta, rows) + validate_snapshot(snapshot, rows)


def validate_directory(directory: Path | str = EXPORTED_DIR, min_records: int = MIN_EXPORT_RECORDS) -> list[str]:
    target = Path(directory)
    movies_path = target / "movies.json"
    meta_path = target / "dataset_meta.json"
    snapshot_path = target / "snapshot_diff.json"
    missing = [str(path) for path in (movies_path, meta_path, snapshot_path) if not path.exists()]
    if missing:
        return [f"缺少导出文件：{', '.join(missing)}"]
    rows = _read_json(movies_path)
    meta = _read_json(meta_path)
    snapshot = _read_json(snapshot_path)
    return validate_all(rows, meta, snapshot, min_records)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="校验电影数据导出质量门禁")
    parser.add_argument("--dir", default=str(EXPORTED_DIR), help="导出目录")
    parser.add_argument("--min-records", type=int, default=MIN_EXPORT_RECORDS, help="最低记录数")
    args = parser.parse_args(argv)
    errors = validate_directory(args.dir, args.min_records)
    if errors:
        print(f"校验失败（{len(errors)} 项）：")
        for error in errors[:50]:
            print(f"  - {error}")
        return 1
    print(f"校验通过：{args.dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
