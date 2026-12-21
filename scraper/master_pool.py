"""跨次运行增量累积的主数据池（JSONL 持久化 + 去重键更新）。

猫眼 / 淘票票等榜单类接口可采集到的真实影片数量受网站公开栏目限制，
每次运行把新抓到的真实影片按去重键合并进 ``scraper/master_pool.jsonl``，
多次累积后逐步扩大真实样本，绝不生成或改写任何虚构记录。
"""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

SCRAPER_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRAPER_DIR.parent
MASTER_POOL_PATH = SCRAPER_DIR / "master_pool.jsonl"


def record_key(record: dict) -> str:
    """同一平台内优先按官方条目 ID 去重，其次按「片名|年份」去重。"""
    platform = str(record.get("platform") or "")
    source_id = str(record.get("sourceId") or "").strip()
    if source_id:
        return f"{platform}|id:{source_id}"
    title = str(record.get("title") or "").strip().lower()
    year = str(record.get("releaseYear") or "")
    return f"{platform}|title:{title}|{year}"


def load_pool(path: Path | None = None) -> dict[str, dict]:
    target = path or MASTER_POOL_PATH
    pool: dict[str, dict] = {}
    if not target.exists():
        return pool
    for line in target.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if not isinstance(record, dict) or not record.get("title"):
            continue
        pool[record_key(record)] = record
    return pool


def _merge_preferred(old: dict, new: dict) -> dict:
    """保留字段完整度更高的值（非空字段优先；新值有真实海报时覆盖旧值）。"""
    merged = dict(old)
    for key, value in new.items():
        if value in (None, "", [], {}):
            continue
        if key == "posterUrl" and str(value).startswith("http"):
            merged[key] = value
        elif key not in merged or merged.get(key) in (None, "", [], {}):
            merged[key] = value
        elif key in {"rating", "reviewCount", "duration", "wishCount"} and isinstance(value, (int, float)):
            # 新抓取到的评分 / 人数更完整时更新
            merged[key] = value
    return merged


def upsert_records(records: list[dict], path: Path | None = None) -> tuple[int, int]:
    """把真实采集记录写入主池，返回 (新增条数, 更新条数)。"""
    target = path or MASTER_POOL_PATH
    pool = load_pool(target)
    added = 0
    updated = 0
    for record in records:
        if not isinstance(record, dict) or not record.get("title"):
            continue
        key = record_key(record)
        if key in pool:
            before = pool[key]
            after = _merge_preferred(before, record)
            if after != before:
                updated += 1
            pool[key] = after
        else:
            pool[key] = dict(record)
            added += 1
    _atomic_write_pool(pool, target)
    return added, updated


def export_platform(platform: str, path: Path | None = None) -> list[dict]:
    pool = load_pool(path)
    return [record for record in pool.values() if record.get("platform") == platform]


def _atomic_write_pool(pool: dict[str, dict], target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps(record, ensure_ascii=False, separators=(",", ":")) for record in pool.values()]
    payload = "\n".join(lines) + ("\n" if lines else "")
    fd, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(payload)
        os.replace(temp_name, target)
    except BaseException:
        if os.path.exists(temp_name):
            os.unlink(temp_name)
        raise
