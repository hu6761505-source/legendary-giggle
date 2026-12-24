"""dataset_meta.json 同步器。

每次重建 public/data/movies.json 后必须同步覆写 dataset_meta.json，
用东八区真实当前时间写入 generatedAt / updatedAt，并写入最新影片总数，
避免前端顶栏长期显示写死的旧时间。
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable, Mapping

BEIJING_TZ = timezone(timedelta(hours=8))
ROOT = Path(__file__).resolve().parent.parent
META_TARGETS = (
    ROOT / "public" / "data" / "dataset_meta.json",
    ROOT / "src" / "data" / "dataset_meta.json",
)
PUBLIC_MOVIES = ROOT / "public" / "data" / "movies.json"


def beijing_now_iso() -> str:
    """东八区当前真实时间，精确到秒，例如 2026-12-24T11:25:08+08:00。"""
    return datetime.now(BEIJING_TZ).isoformat(timespec="seconds")


def build_dataset_meta(movies: Iterable[Mapping[str, object]]) -> dict[str, object]:
    counts: dict[str, int] = {}
    total = 0
    for movie in movies:
        total += 1
        platform = str(movie.get("platform") or "未知")
        counts[platform] = counts.get(platform, 0) + 1
    sources = [
        {"sourceId": name, "count": count}
        for name, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    ]
    stamp = beijing_now_iso()
    return {
        "generatedAt": stamp,
        "updatedAt": stamp,
        "totalRecords": total,
        "sources": sources,
    }


def write_dataset_meta(
    movies: Iterable[Mapping[str, object]] | None = None,
    targets: Iterable[Path] = META_TARGETS,
) -> dict[str, object]:
    """写入 dataset_meta.json；movies 为空时读取 public/data/movies.json。"""
    if movies is None:
        movies = json.loads(PUBLIC_MOVIES.read_text(encoding="utf-8"))
    payload = build_dataset_meta(movies)
    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    for path in targets:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    return payload
