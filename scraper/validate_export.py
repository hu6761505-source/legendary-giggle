"""导出质量门禁：校验 16 字段契约、数值范围、元信息与两期差分一致性。

独立可执行（CI 使用）：
    python -m scraper.validate_export --dir data_pipeline/exported --min-records 20
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Sequence

from .config import (
    EXPORTED_DIR,
    FRONTEND_DATA_DIR,
    INVALID_TAG_MARKERS,
    INVALID_TAG_VALUES,
    MIN_EXPORT_RECORDS,
    PLATFORM_QUOTAS,
)
from .derive import PROVINCES, build_book_url
from .models import DATASET_FIELDS, OPTIONAL_DATASET_FIELDS

_PROVINCES = set(PROVINCES)

_MONTH_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_CATEGORIES = {
    "玄幻",
    "都市脑洞",
    "末世科幻",
    "悬疑灵异",
    "无限流",
    "古言",
    "轻小说",
    "历史架空",
    "其他",
}
_CHANNELS = {"男频", "女频"}
_STATUSES = {"连载中", "已完结"}


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def validate_novels(rows: Any, min_records: int = MIN_EXPORT_RECORDS) -> list[str]:
    errors: list[str] = []
    if not isinstance(rows, list):
        return ["novels.json 顶层必须为数组"]
    if len(rows) < min_records:
        errors.append(f"记录数 {len(rows)} 低于质量下限 {min_records}")

    seen: set[str] = set()
    for index, row in enumerate(rows, start=1):
        prefix = f"第 {index} 条"
        if not isinstance(row, dict):
            errors.append(f"{prefix}：不是 JSON 对象")
            continue

        required = [field for field in DATASET_FIELDS if field != "bookUrl"]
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

        for field in ("title", "author", "platform"):
            if not isinstance(row[field], str) or not row[field].strip():
                errors.append(f"{prefix}：{field} 不能为空")

        if row["channel"] not in _CHANNELS:
            errors.append(f"{prefix}：channel「{row['channel']}」不在契约内")
        if row["category"] not in _CATEGORIES:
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

        if not _is_number(row["wordCount"]) or not 5 <= row["wordCount"] <= 300:
            errors.append(f"{prefix}：wordCount 超出 5-300 万字")
        if not _is_number(row["rating"]) or not 6.5 <= row["rating"] <= 9.8:
            errors.append(f"{prefix}：rating 超出 6.5-9.8")
        if not _is_number(row["readingCount"]) or not 5000 <= row["readingCount"] <= 20_000_000:
            errors.append(f"{prefix}：readingCount 超出 5,000-1,200,000")
        if not isinstance(row["publishMonth"], str) or not _MONTH_PATTERN.match(row["publishMonth"]):
            errors.append(f"{prefix}：publishMonth 需为 YYYY-MM")
        if not _is_number(row["subscriptions"]) or not 1_000 <= row["subscriptions"] <= 5_000_000:
            errors.append(f"{prefix}：subscriptions 超出 1,000-350,000")
        if not _is_number(row["monthlyTickets"]) or not 500 <= row["monthlyTickets"] <= 2_000_000:
            errors.append(f"{prefix}：monthlyTickets 超出 500-180,000")
        if not isinstance(row["region"], str) or row["region"] not in _PROVINCES:
            errors.append(f"{prefix}：region「{row['region']}」不是省级行政区规范全称")
        if "bookUrl" in row and (
            not isinstance(row["bookUrl"], str)
            or not row["bookUrl"].startswith(("http://", "https://"))
        ):
            errors.append(f"{prefix}：bookUrl 需为 http/https 链接")
        if "coverUrl" in row and row["coverUrl"] is not None and (
            not isinstance(row["coverUrl"], str)
            or not row["coverUrl"].startswith(("http://", "https://"))
        ):
            errors.append(f"{prefix}：coverUrl 需为 http/https 链接或 null")

    platform_counts = Counter(
        row.get("platform") for row in rows if isinstance(row, dict) and isinstance(row.get("platform"), str)
    )
    for platform, (_minimum, maximum) in PLATFORM_QUOTAS.items():
        if platform_counts[platform] > maximum:
            errors.append(f"平台 {platform} 数量 {platform_counts[platform]} 超过健康上限 {maximum}")

    return errors


def validate_meta(meta: Any, novels: Sequence[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    if not isinstance(meta, dict):
        return ["dataset_meta.json 顶层必须为对象"]
    if not isinstance(meta.get("generatedAt"), str) or not meta["generatedAt"]:
        errors.append("dataset_meta.generatedAt 缺失")
    if meta.get("totalRecords") != len(novels):
        errors.append(f"dataset_meta.totalRecords={meta.get('totalRecords')} 与实际 {len(novels)} 不一致")

    sources = meta.get("sources")
    if not isinstance(sources, list):
        errors.append("dataset_meta.sources 必须为数组")
        return errors

    total = 0
    for index, item in enumerate(sources, start=1):
        if not isinstance(item, dict) or not isinstance(item.get("sourceId"), str):
            errors.append(f"dataset_meta.sources[{index}] 缺少 sourceId")
            continue
        count = item.get("count")
        if not _is_number(count) or count < 0:
            errors.append(f"dataset_meta.sources[{index}].count 非法")
            continue
        total += int(count)
    if total != len(novels):
        errors.append(f"dataset_meta.sources 计数合计 {total} 与实际 {len(novels)} 不一致")
    return errors


def validate_snapshot(snapshot: Any, novels: Sequence[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    if not isinstance(snapshot, dict):
        return ["snapshot_diff.json 顶层必须为对象"]

    has_baseline = snapshot.get("hasBaseline")
    if not isinstance(has_baseline, bool):
        errors.append("snapshot_diff.hasBaseline 必须为布尔值")
        return errors
    if not isinstance(snapshot.get("currentAt"), str) or not snapshot["currentAt"]:
        errors.append("snapshot_diff.currentAt 缺失")
    if has_baseline and not isinstance(snapshot.get("baselineAt"), str):
        errors.append("有基线时 baselineAt 必须为 ISO 字符串")
    if not has_baseline and snapshot.get("baselineAt") is not None:
        errors.append("无基线时 baselineAt 必须为 null")

    summary = snapshot.get("summary")
    if not isinstance(summary, dict):
        errors.append("snapshot_diff.summary 必须为对象")
        return errors

    lists = {
        "new_entry": snapshot.get("newEntries", []),
        "surging": snapshot.get("surging", []),
        "dropped": snapshot.get("dropped", []),
    }
    for name, items in lists.items():
        if not isinstance(items, list):
            errors.append(f"snapshot_diff.{name} 必须为数组")

    ids = {row.get("id") for row in novels if isinstance(row, dict)}

    if not has_baseline:
        for name, items in lists.items():
            if items:
                errors.append(f"无基线时 {name} 必须为空")
        return errors

    expected_counts = {
        "newCount": len(lists["new_entry"]),
        "surgingCount": len(lists["surging"]),
        "droppedCount": len(lists["dropped"]),
    }
    for key, expected in expected_counts.items():
        if summary.get(key) != expected:
            errors.append(f"snapshot_diff.summary.{key}={summary.get(key)} 与列表长度 {expected} 不一致")

    all_ids: set[str] = set()
    for change_type, items in lists.items():
        if not isinstance(items, list):
            continue
        for index, item in enumerate(items, start=1):
            prefix = f"{change_type}[{index}]"
            if not isinstance(item, dict):
                errors.append(f"{prefix} 不是对象")
                continue
            if item.get("changeType") != change_type:
                errors.append(f"{prefix}.changeType 应为 {change_type}")

            item_id = item.get("id")
            if not isinstance(item_id, str):
                errors.append(f"{prefix}.id 非法")
            elif item_id in all_ids:
                errors.append(f"{prefix}.id 在异动列表中重复（{item_id}）")
            else:
                all_ids.add(item_id)

            required = (
                "currentReadingCount",
                "previousReadingCount",
                "deltaReadingCount",
                "deltaPercent",
            )
            if any(not _is_number(item.get(field)) for field in required):
                errors.append(f"{prefix} 数值字段缺失或类型错误")
                continue

            current = item["currentReadingCount"]
            previous = item["previousReadingCount"]
            delta = item["deltaReadingCount"]
            if current - previous != delta:
                errors.append(f"{prefix}.deltaReadingCount 与差值不一致")
            expected_percent = round(delta / previous * 100, 1) if previous else 100.0
            if abs(expected_percent - item["deltaPercent"]) > 0.3:
                errors.append(
                    f"{prefix}.deltaPercent={item['deltaPercent']} 与重算值 {expected_percent} 不一致"
                )

            current_rank = item.get("currentRank")
            previous_rank = item.get("previousRank")
            if current_rank is not None and previous_rank is not None:
                if item.get("rankDelta") != previous_rank - current_rank:
                    errors.append(f"{prefix}.rankDelta 与名次差不一致")

            if change_type == "new_entry":
                if previous != 0 or current <= 0:
                    errors.append(f"{prefix} 新增作品热度字段异常")
                if item_id not in ids:
                    errors.append(f"{prefix} 新增作品 id 不在本期数据集中")
                if previous_rank is not None:
                    errors.append(f"{prefix} 新增作品 previousRank 应为 null")
            elif change_type == "dropped":
                if current != 0 or previous <= 0:
                    errors.append(f"{prefix} 掉榜作品热度字段异常")
                if current_rank is not None:
                    errors.append(f"{prefix} 掉榜作品 currentRank 应为 null")
            elif change_type == "surging":
                if delta <= 0:
                    errors.append(f"{prefix} 飙升作品必须为正增长")
                if item_id not in ids:
                    errors.append(f"{prefix} 飙升作品 id 不在本期数据集中")

    return errors


def validate_csv(path: Path, expected_rows: Sequence[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    if not path.exists():
        return [f"缺少 CSV 导出：{path.name}"]

    raw = path.read_bytes()
    if not raw.startswith(b"\xef\xbb\xbf"):
        errors.append("novels.csv 缺少 UTF-8 BOM（Excel 打开会乱码）")
    text = raw.decode("utf-8-sig")
    reader = list(csv.reader(io.StringIO(text)))
    if not reader:
        return ["novels.csv 为空"]

    header = reader[0]
    allowed_headers = (list(DATASET_FIELDS), list(DATASET_FIELDS + OPTIONAL_DATASET_FIELDS))
    if header not in allowed_headers:
        errors.append(f"CSV 表头与契约不一致：{header}")

    body = [row for row in reader[1:] if any(cell.strip() for cell in row)]
    if len(body) != len(expected_rows):
        errors.append(f"CSV 行数 {len(body)} 与 JSON 记录数 {len(expected_rows)} 不一致")

    tags_index = list(DATASET_FIELDS).index("tags")
    for index, row in enumerate(body, start=2):
        if len(row) != len(header):
            errors.append(f"CSV 第 {index} 行列数异常")
            continue
        tags = [tag for tag in row[tags_index].split("|") if tag]
        if not 2 <= len(tags) <= 4:
            errors.append(f"CSV 第 {index} 行 tags 数量异常")
    return errors


def validate_frontend_sync(
    directory: Path | str = EXPORTED_DIR,
    frontend_dir: Path | str = FRONTEND_DATA_DIR,
) -> list[str]:
    """比较静态副本；允许公开版省略可按平台与书名重建的默认搜索链接。"""
    exported = Path(directory) / "novels.json"
    frontend = Path(frontend_dir) / "novels.json"
    if exported.resolve() == frontend.resolve():
        return []
    if not frontend.exists():
        return [f"前端内置数据缺失：{frontend}"]

    def restore(rows: object) -> object:
        if not isinstance(rows, list):
            return rows
        restored = []
        for row in rows:
            if not isinstance(row, dict):
                return rows
            item = dict(row)
            if "bookUrl" not in item:
                item["bookUrl"] = build_book_url(
                    str(item.get("platform") or ""), str(item.get("title") or "")
                )
            restored.append(item)
        return restored

    try:
        canonical = json.loads(exported.read_text(encoding="utf-8"))
        public = json.loads(frontend.read_text(encoding="utf-8"))
        matches = restore(public) == canonical
    except (json.JSONDecodeError, OSError):
        matches = False
    if not matches:
        return [
            "导出数据与前端内置数据不一致："
            f"{exported} != {frontend}（请加 --sync-frontend 重新同步）"
        ]
    return []


def validate_export_dir(
    directory: Path | str = EXPORTED_DIR,
    min_records: int = MIN_EXPORT_RECORDS,
    check_frontend: bool = False,
    frontend_dir: Path | str = FRONTEND_DATA_DIR,
) -> list[str]:
    directory = Path(directory)
    novels_path = directory / "novels.json"
    meta_path = directory / "dataset_meta.json"
    snapshot_path = directory / "snapshot_diff.json"

    missing = [path.name for path in (novels_path, meta_path, snapshot_path) if not path.exists()]
    if missing:
        return [f"导出目录缺少文件：{', '.join(missing)}"]

    try:
        novels = _read_json(novels_path)
        meta = _read_json(meta_path)
        snapshot = _read_json(snapshot_path)
    except json.JSONDecodeError as error:
        return [f"导出 JSON 解析失败：{error}"]

    errors = validate_novels(novels, min_records=min_records)
    if isinstance(novels, list):
        errors.extend(validate_meta(meta, novels))
        errors.extend(validate_snapshot(snapshot, novels))
        errors.extend(validate_csv(directory / "novels.csv", novels))
        if check_frontend:
            errors.extend(validate_frontend_sync(directory, frontend_dir))
    return errors


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m scraper.validate_export",
        description="校验导出数据是否满足 16 字段契约、元信息、两期差分与前端一致性",
    )
    parser.add_argument("--dir", type=Path, default=EXPORTED_DIR, help="导出目录")
    parser.add_argument("--min-records", type=int, default=MIN_EXPORT_RECORDS, help="最少记录数")
    parser.add_argument(
        "--no-frontend",
        action="store_true",
        help="跳过与 src/data/novels.json 的一致性校验",
    )
    args = parser.parse_args(argv)

    errors = validate_export_dir(
        args.dir,
        min_records=args.min_records,
        check_frontend=not args.no_frontend,
    )
    if errors:
        print(f"[质量门禁] 未通过，共 {len(errors)} 项问题：", file=sys.stderr)
        for message in errors[:50]:
            print(f"  - {message}", file=sys.stderr)
        return 1

    print(f"[质量门禁] 通过：{args.dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
