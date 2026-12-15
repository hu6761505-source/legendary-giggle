#!/usr/bin/env python3
"""合并起点 + 番茄小说数据，输出单一的 data/novels.json。

产物：
    data/novels.json                —— 合并后的唯一真源（16 字段契约）
    src/data/novels.json            —— 同步副本，供前端 Vite 构建直接引用
    src/data/dataset_meta.json      —— 数据源统计元信息（前端 Header 读取）

用法：
    python scripts/build_novels.py
    python scripts/build_novels.py --qidian scripts/qidian_novels.json --fanqie scripts/fanqie_novels.json
    python scripts/build_novels.py --no-mirror   # 只写 data/novels.json，不同步 src/data

字段契约（与 parse_qidian_markdown.build_novel 完全一致）：
    id, title, author, platform, channel, category, tags, wordCount, status,
    rating, readingCount, publishMonth, subscriptions, monthlyTickets, region, bookUrl
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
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


def log(msg: str) -> None:
    print(msg, flush=True)


def load_novels(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        log(f"⚠ 数据源不存在，跳过：{path}")
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"{path} 不是合法 JSON：{exc}") from exc
    if not isinstance(data, list):
        raise RuntimeError(f"{path} 顶层应为 JSON 数组")
    log(f"✓ 载入 {len(data):>4} 条 ← {path.relative_to(_PROJECT_ROOT) if path.is_relative_to(_PROJECT_ROOT) else path}")
    return data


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


SOURCE_META: dict[str, tuple[str, str]] = {
    "起点中文网": ("qidian_ranking", "qidian"),
    "番茄": ("fanqie_radar", "fanqie"),
}


def build_meta(novels: list[dict[str, Any]], source_paths: list[Path]) -> dict[str, Any]:
    platform_counts = Counter(n["platform"] for n in novels)
    sources = []
    for platform, count in platform_counts.most_common():
        source_id, stem_hint = SOURCE_META.get(platform, (platform, platform))
        matched = next((p for p in source_paths if stem_hint in p.stem), None)
        sources.append(
            {
                "sourceId": source_id,
                "platform": platform,
                "count": count,
                "file": matched.name if matched else "",
            }
        )
    return {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "totalRecords": len(novels),
        "sources": sources,
        "tags": sorted({n["platform"] for n in novels}),
        "categories": dict(Counter(n["category"] for n in novels).most_common()),
        "channels": dict(Counter(n["channel"] for n in novels).most_common()),
        "generator": "scripts/build_novels.py",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="合并起点 + 番茄数据为单一 data/novels.json")
    parser.add_argument("--qidian", default=str(_SCRIPTS_DIR / "qidian_novels.json"), help="起点数据 JSON")
    parser.add_argument("--fanqie", default=str(_SCRIPTS_DIR / "fanqie_novels.json"), help="番茄数据 JSON")
    parser.add_argument("--out", default=str(_PROJECT_ROOT / "data" / "novels.json"), help="合并输出路径")
    parser.add_argument("--no-mirror", action="store_true", help="不同步到 src/data/")
    args = parser.parse_args(argv)

    qidian_path = Path(args.qidian)
    fanqie_path = Path(args.fanqie)
    out_path = Path(args.out)

    qidian = load_novels(qidian_path)
    fanqie = load_novels(fanqie_path)
    if not qidian and not fanqie:
        log("✗ 两个数据源都为空，终止")
        return 1

    novels = merge([("起点中文网", qidian), ("番茄", fanqie)])
    if not novels:
        log("✗ 合并后无有效记录")
        return 1

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(novels, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"\n✓ 合并 {len(novels)} 本 → {out_path}")
    log(f"  平台分布：{dict(Counter(n['platform'] for n in novels))}")
    log(f"  频道分布：{dict(Counter(n['channel'] for n in novels))}")
    log(f"  题材分布：{dict(Counter(n['category'] for n in novels).most_common())}")

    if not args.no_mirror:
        src_data = _PROJECT_ROOT / "src" / "data"
        src_data.mkdir(parents=True, exist_ok=True)
        (src_data / "novels.json").write_text(
            json.dumps(novels, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        meta = build_meta(novels, [qidian_path, fanqie_path])
        (src_data / "dataset_meta.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        log(f"✓ 已同步前端数据源：{src_data / 'novels.json'}")
        log(f"✓ 已更新元信息：{src_data / 'dataset_meta.json'}")
        log(f"  数据源：{meta['sources']}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
