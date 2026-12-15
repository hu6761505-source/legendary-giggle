#!/usr/bin/env python3
"""合并 6 个平台的榜单数据，输出单一的 data/novels.json。

平台：番茄、起点中文网、晋江文学城、七猫免费小说、纵横中文网、SF轻小说

产物：
    data/novels.json                —— 合并后的唯一真源（16 字段契约）
    src/data/novels.json            —— 同步副本，供前端 Vite 构建直接引用
    src/data/dataset_meta.json      —— 数据源统计与各平台更新状态（前端读取）

故障隔离与旧快照回退：
    每个平台独立读取；某平台本次采集文件缺失或为 0 条时，
    自动从当前 data/novels.json 中提取该平台上一批数据参与合并，
    并在 dataset_meta.json 中标记该平台为 fallback。
    仅当 6 个平台全部没有可用数据时才以非零码退出。

用法：
    python scripts/build_novels.py
    python scripts/build_novels.py --no-mirror    # 只写 data/novels.json
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_SCRIPTS_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _SCRIPTS_DIR.parent

# 16 字段契约（顺序即输出顺序）
FIELD_ORDER: tuple[str, ...] = (
    "id",
    "title",
    "author",
    "platform",
    "channel",
    "category",
    "tags",
    "wordCount",
    "status",
    "rating",
    "readingCount",
    "publishMonth",
    "subscriptions",
    "monthlyTickets",
    "region",
    "bookUrl",
)

_NUMERIC_FIELDS = {"wordCount", "rating", "readingCount", "subscriptions", "monthlyTickets"}


@dataclass(frozen=True)
class PlatformSource:
    key: str
    platform: str
    source_id: str
    file_name: str
    max_records: int | None = None


# 顺序即 dataset_meta.sources 的展示顺序
PLATFORM_SOURCES: tuple[PlatformSource, ...] = (
    PlatformSource("fanqie", "番茄", "fanqie_radar", "fanqie_novels.json", max_records=400),
    PlatformSource("qidian", "起点中文网", "qidian_ranking", "qidian_novels.json"),
    PlatformSource("jjwxc", "晋江文学城", "jjwxc_ranking", "jjwxc_novels.json", max_records=150),
    PlatformSource("qimao", "七猫免费小说", "qimao_ranking", "qimao_novels.json", max_records=150),
    PlatformSource("zongheng", "纵横中文网", "zongheng_ranking", "zongheng_novels.json", max_records=150),
    PlatformSource("sfacg", "SF轻小说", "sfacg_ranking", "sfacg_novels.json", max_records=150),
)


def log(msg: str) -> None:
    print(msg, flush=True)


def read_json_list(path: Path) -> list[dict[str, Any]] | None:
    """读取 JSON 数组；文件不存在或格式异常返回 None。"""
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        log(f"⚠ 无法解析 JSON，视为空数据源：{path}")
        return None
    return data if isinstance(data, list) else None


def normalize_record(record: dict[str, Any], source: str) -> dict[str, Any] | None:
    """按 16 字段契约束形并做类型兜底；缺关键字段则丢弃。"""
    nid = str(record.get("id") or "").strip()
    title = str(record.get("title") or "").strip()
    if not nid or not title:
        log(f"⚠ {source}: 丢弃缺少 id/title 的记录：{record!r:.80}")
        return None

    normalized: dict[str, Any] = {}
    for field in FIELD_ORDER:
        value = record.get(field)
        if field == "tags":
            if not isinstance(value, list) or not value:
                value = ["热门"]
            else:
                value = [str(v).strip() for v in value if str(v).strip()][:4] or ["热门"]
        elif field in _NUMERIC_FIELDS:
            try:
                value = float(value) if field in ("wordCount", "rating") else int(float(value or 0))
            except (TypeError, ValueError):
                value = 0.0 if field in ("wordCount", "rating") else 0
        elif field == "platform":
            value = str(value or source)
        else:
            value = str(value or "")
        normalized[field] = value

    if normalized["rating"] <= 0:
        normalized["rating"] = 8.0
    if normalized["readingCount"] <= 0:
        normalized["readingCount"] = 1000
    return normalized


def merge(sources: list[tuple[str, list[dict[str, Any]]]]) -> list[dict[str, Any]]:
    """按 id 去重（同 id 保留 readingCount 更高者），再按热度降序。"""
    best: dict[str, dict[str, Any]] = {}
    dropped = 0
    for source_name, records in sources:
        for record in records:
            normalized = normalize_record(record, source_name)
            if normalized is None:
                dropped += 1
                continue
            nid = normalized["id"]
            current = best.get(nid)
            if current is None or normalized["readingCount"] > current["readingCount"]:
                if current is not None:
                    dropped += 1
                best[nid] = normalized
            else:
                dropped += 1

    if dropped:
        log(f"  （去重/丢弃 {dropped} 条重复或残缺记录）")

    merged = list(best.values())
    merged.sort(key=lambda n: (n["readingCount"], n["title"]), reverse=True)
    return merged


def trim_by_heat(records: list[dict[str, Any]], limit: int | None) -> tuple[list[dict[str, Any]], bool]:
    """按热度截断；返回 (截断后记录, 是否发生截断)。"""
    if not limit or len(records) <= limit:
        return records, False
    ordered = sorted(records, key=lambda r: int(float(r.get("readingCount") or 0)), reverse=True)
    return ordered[:limit], True


def build_meta(
    novels: list[dict[str, Any]],
    platform_status: list[dict[str, Any]],
    notes: list[str],
) -> dict[str, Any]:
    platform_counts = Counter(n["platform"] for n in novels)
    return {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "totalRecords": len(novels),
        "platformCount": len(platform_counts),
        "sources": platform_status,
        "platforms": dict(platform_counts.most_common()),
        "tags": sorted(platform_counts),
        "categories": dict(Counter(n["category"] for n in novels).most_common()),
        "channels": dict(Counter(n["channel"] for n in novels).most_common()),
        "notes": notes,
        "generator": "scripts/build_novels.py",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="合并 6 平台榜单数据为单一 data/novels.json")
    parser.add_argument("--out", default=str(_PROJECT_ROOT / "data" / "novels.json"), help="合并输出路径")
    parser.add_argument("--no-mirror", action="store_true", help="不同步到 src/data/")
    args = parser.parse_args(argv)

    out_path = Path(args.out)
    previous = read_json_list(out_path) or []
    log(f"✓ 旧快照池：{len(previous)} 条 ← {out_path}")

    merged_inputs: list[tuple[str, list[dict[str, Any]]]] = []
    platform_status: list[dict[str, Any]] = []
    notes: list[str] = []

    for source in PLATFORM_SOURCES:
        path = _SCRIPTS_DIR / source.file_name
        records = read_json_list(path) or []
        trimmed = False

        if records:
            records, trimmed = trim_by_heat(records, source.max_records)

        if records:
            platform_status.append(
                {
                    "sourceId": source.source_id,
                    "platform": source.platform,
                    "status": "live",
                    "count": len(records),
                    "file": source.file_name,
                    "note": f"按热度保留前 {source.max_records} 本" if trimmed else "",
                }
            )
            merged_inputs.append((source.platform, records))
            log(f"✓ live     {source.platform:<10} {len(records):>4} 本 ← {source.file_name}" + ("（已截断）" if trimmed else ""))
            continue

        fallback = [n for n in previous if n.get("platform") == source.platform]
        fallback, _ = trim_by_heat(fallback, source.max_records)
        if fallback:
            platform_status.append(
                {
                    "sourceId": source.source_id,
                    "platform": source.platform,
                    "status": "fallback",
                    "count": len(fallback),
                    "file": source.file_name,
                    "note": "本次采集失败，沿用旧快照",
                }
            )
            merged_inputs.append((source.platform, fallback))
            notes.append(f"{source.platform}：本次采集失败，沿用旧快照 {len(fallback)} 本")
            log(f"⚠ fallback {source.platform:<10} {len(fallback):>4} 本 ← 旧快照 {out_path.name}")
        else:
            platform_status.append(
                {
                    "sourceId": source.source_id,
                    "platform": source.platform,
                    "status": "missing",
                    "count": 0,
                    "file": source.file_name,
                    "note": "无本次数据且无历史快照",
                }
            )
            notes.append(f"{source.platform}：无任何可用数据")
            log(f"✗ missing  {source.platform:<10}    0 本（无本次数据且无历史快照）")

    live_platforms = [s for s in platform_status if s["status"] == "live"]
    if not live_platforms:
        log("\n✗ 6 个平台本次采集全部失败，且无可回退快照，终止")
        return 1

    novels = merge(merged_inputs)
    if not novels:
        log("✗ 合并后无有效记录")
        return 1

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(novels, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"\n✓ 合并 {len(novels)} 本 → {out_path}")
    log(f"  平台分布：{dict(Counter(n['platform'] for n in novels))}")
    log(f"  频道分布：{dict(Counter(n['channel'] for n in novels))}")
    log(f"  题材 Top：{dict(Counter(n['category'] for n in novels).most_common(10))}")
    log(f"  更新状态：live={len(live_platforms)} fallback={len([s for s in platform_status if s['status'] == 'fallback'])}")

    if not args.no_mirror:
        src_data = _PROJECT_ROOT / "src" / "data"
        src_data.mkdir(parents=True, exist_ok=True)
        (src_data / "novels.json").write_text(
            json.dumps(novels, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        meta = build_meta(novels, platform_status, notes)
        (src_data / "dataset_meta.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        log(f"✓ 已同步前端数据源：{src_data / 'novels.json'}")
        log(f"✓ 已更新元信息：{src_data / 'dataset_meta.json'}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
