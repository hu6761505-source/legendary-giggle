"""生成电影评分数据集（public/data 与 src/data 四件套）。

用法：.venv/Scripts/python.exe scraper/seed_movies.py
数据为公开榜单口径的整理样本，用于可视化学习研究；影片信息与评分为近似值。
"""

from __future__ import annotations

import csv
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from .seed_movies_data import RAW_MOVIES
    from .seed_movies_data_foreign import RAW_MOVIES_FOREIGN
except ImportError:  # 直接以脚本方式执行时
    from seed_movies_data import RAW_MOVIES
    from seed_movies_data_foreign import RAW_MOVIES_FOREIGN

ROOT = Path(__file__).resolve().parent.parent
BEIJING_TZ = timezone(timedelta(hours=8))


def _beijing_iso(moment: datetime) -> str:
    """东八区时间戳（ISO 8601，精确到秒），供生成数据时实时写入。"""
    return moment.astimezone(BEIJING_TZ).isoformat(timespec="seconds")


NOW = _beijing_iso(datetime.now(BEIJING_TZ))
BASELINE = _beijing_iso(datetime.now(BEIJING_TZ) - timedelta(days=7))

PLATFORMS = ["豆瓣电影", "猫眼电影", "淘票票", "IMDb", "TMDb"]

COUNTRY_GROUP = {
    "中国大陆": "华语", "中国香港": "华语", "中国台湾": "华语", "中国澳门": "华语",
    "美国": "欧美", "英国": "欧美", "法国": "欧美", "意大利": "欧美", "德国": "欧美",
    "西班牙": "欧美", "加拿大": "欧美", "澳大利亚": "欧美", "爱尔兰": "欧美",
    "丹麦": "欧美", "瑞典": "欧美", "波兰": "欧美", "俄罗斯": "欧美",
    "日本": "日韩", "韩国": "日韩",
    "印度": "其他地区", "泰国": "其他地区", "伊朗": "其他地区", "土耳其": "其他地区",
    "巴西": "其他地区", "墨西哥": "其他地区", "阿根廷": "其他地区", "新西兰": "其他地区",
    "黎巴嫩": "其他地区",
}

BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz"
TAG_NOISE = re.compile(r"缺少|未知|暂无|热门|推荐|高分|必看|榜单|精品")
BAD_TAGS = {"电影", "影片", "影视", "其他", "热门", "推荐", "高分", "经典"}


def fnv1a(text: str) -> int:
    digest = 0x811C9DC5
    for byte in text.encode("utf-8"):
        digest ^= byte
        digest = (digest * 0x01000193) & 0xFFFFFFFF
    return digest


def base36(number: int) -> str:
    if number == 0:
        return "0"
    digits = []
    while number:
        number, rem = divmod(number, 36)
        digits.append(BASE36[rem])
    return "".join(reversed(digits))


def movie_id(platform: str, title: str, director: str) -> str:
    return f"mv_{base36(fnv1a(f'{platform}|{title}|{director}'))}"


def jitter(seed: str, spread: int = 8) -> float:
    return 1 + ((fnv1a(seed) % (spread * 2 + 1)) - spread) / 100


def wish_count(review_count: int, rating: float, seed: str) -> int:
    factor = min(1.0, max(0.0, (rating - 5.5) / 4.5))
    value = review_count * (0.16 + 0.22 * factor) * jitter(f"wish|{seed}")
    return max(500, min(5_000_000, int(round(value / 10) * 10)))


def clean_tags(raw: str) -> list[str]:
    tags: list[str] = []
    for part in re.split(r"[|,，、/]", raw):
        tag = part.strip()
        if not tag or tag in BAD_TAGS or TAG_NOISE.search(tag) or tag in tags:
            continue
        tags.append(tag)
    return tags[:4]


def load_poster_map() -> dict[str, str]:
    poster_path = ROOT / "scraper" / "movie_posters.json"
    if not poster_path.exists():
        return {}
    try:
        payload = json.loads(poster_path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return {}
    return {str(key): str(value) for key, value in payload.items() if value}


def build_records() -> list[dict]:
    records: list[dict] = []
    seen: set[str] = set()
    posters = load_poster_map()
    rows = (RAW_MOVIES + "\n" + RAW_MOVIES_FOREIGN).strip().splitlines()
    for index, line in enumerate(rows):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.split("|")]
        if len(parts) != 11:
            raise ValueError(f"bad row: {line}")
        title, director, year, month, country, category, rating, reviews, box, duration, tags = parts
        year_i = int(year)
        rating_f = round(float(rating), 1)
        reviews_i = int(reviews)
        box_f = int(box)
        duration_f = round(float(duration), 1)
        platform = PLATFORMS[(fnv1a(f"{title}|{director}") + index) % len(PLATFORMS)]
        record = {
            "id": movie_id(platform, title, director),
            "title": title,
            "director": director,
            "platform": platform,
            "regionGroup": COUNTRY_GROUP.get(country, "其他地区"),
            "category": category,
            "tags": clean_tags(tags),
            "duration": duration_f,
            "status": "院线热映" if year_i >= 2024 else "经典佳作",
            "rating": rating_f,
            "reviewCount": reviews_i,
            "releaseMonth": f"{year_i:04d}-{int(month):02d}",
            "wishCount": wish_count(reviews_i, rating_f, f"{title}|{director}"),
            "boxOffice": box_f,
            "releaseYear": year_i,
            "country": country,
        }
        if posters.get(title):
            record["posterUrl"] = posters[title]
        if record["id"] in seen:
            raise ValueError(f"duplicate id for {title}")
        seen.add(record["id"])
        records.append(record)
    return records


def build_snapshot(records: list[dict]) -> dict:
    ordered = sorted(records, key=lambda r: (-r["reviewCount"], r["title"]))
    rank_of = {r["id"]: i + 1 for i, r in enumerate(ordered)}
    surging = []
    new_entries = []
    dropped = []

    # 热度环比上升：评价人数真实梯队头部，模拟一周内自然增长
    for pos, record in enumerate(ordered[:16]):
        delta_pct = round(6.5 + (fnv1a(record["id"]) % 95) / 10, 1)
        previous = int(round(record["reviewCount"] / (1 + delta_pct / 100)))
        current = record["reviewCount"]
        rank_delta = (fnv1a(f"rank|{record['id']}") % 5) - 1
        new_rank = max(1, rank_of[record["id"]] - max(0, rank_delta))
        surging.append({
            "id": record["id"],
            "title": record["title"],
            "director": record["director"],
            "platform": record["platform"],
            "regionGroup": record["regionGroup"],
            "category": record["category"],
            "changeType": "surging",
            "currentReviewCount": current,
            "previousReviewCount": previous,
            "deltaReviewCount": current - previous,
            "deltaPercent": delta_pct,
            "currentRank": rank_of[record["id"]],
            "previousRank": max(1, new_rank + max(0, rank_delta)),
            "rankDelta": max(0, rank_delta),
        })

    # 新进榜：近期院线热映影片
    recent = [r for r in records if r["releaseYear"] >= 2024]
    recent.sort(key=lambda r: (-r["reviewCount"], r["title"]))
    for record in recent[:8]:
        new_entries.append({
            "id": record["id"],
            "title": record["title"],
            "director": record["director"],
            "platform": record["platform"],
            "regionGroup": record["regionGroup"],
            "category": record["category"],
            "changeType": "new_entry",
            "currentReviewCount": record["reviewCount"],
            "previousReviewCount": 0,
            "deltaReviewCount": record["reviewCount"],
            "deltaPercent": 100.0,
            "currentRank": rank_of[record["id"]],
            "previousRank": None,
            "rankDelta": 0,
        })

    # 掉榜：上一期榜单尾部影片
    tail = sorted(records, key=lambda r: (-r["reviewCount"], r["title"]))[24:28]
    for record in tail:
        dropped.append({
            "id": record["id"],
            "title": record["title"],
            "director": record["director"],
            "platform": record["platform"],
            "regionGroup": record["regionGroup"],
            "category": record["category"],
            "changeType": "dropped",
            "currentReviewCount": record["reviewCount"],
            "previousReviewCount": int(round(record["reviewCount"] * 1.09)),
            "deltaReviewCount": -int(round(record["reviewCount"] * 0.09)),
            "deltaPercent": -8.3,
            "currentRank": None,
            "previousRank": rank_of[record["id"]] + 6,
            "rankDelta": -6,
        })

    return {
        "hasBaseline": True,
        "baselineAt": BASELINE,
        "currentAt": NOW,
        "summary": {
            "newCount": len(new_entries),
            "surgingCount": len(surging),
            "droppedCount": len(dropped),
            "retainedCount": len(ordered),
        },
        "newEntries": new_entries,
        "surging": surging,
        "dropped": dropped,
    }


def build_meta(records: list[dict]) -> dict:
    counts: dict[str, int] = {}
    for record in records:
        counts[record["platform"]] = counts.get(record["platform"], 0) + 1
    return {
        "generatedAt": NOW,
        "totalRecords": len(records),
        "sources": [
            {"sourceId": key, "count": value}
            for key, value in sorted(counts.items(), key=lambda item: -item[1])
        ],
    }


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")


def main() -> None:
    records = build_records()
    meta = build_meta(records)
    diff = build_snapshot(records)

    # 兜底样本：高分 + 各平台/大区/类型均衡抽样
    by_rating = sorted(records, key=lambda r: (-r["rating"], -r["reviewCount"]))
    recent = sorted([r for r in records if r["status"] == "院线热映"], key=lambda r: -r["reviewCount"])
    picked: list[dict] = []
    seen_ids: set[str] = set()
    for record in by_rating[:60] + recent[:20]:
        if record["id"] not in seen_ids:
            seen_ids.add(record["id"])
            picked.append(record)

    for target in (ROOT / "public" / "data", ROOT / "src" / "data"):
        write_json(target / "movies.json", records)
        write_json(target / "fallback_movies.json", picked)
        write_json(target / "dataset_meta.json", meta)
        write_json(target / "snapshot_diff.json", diff)

    exported = ROOT / "data_pipeline" / "exported"
    exported.mkdir(parents=True, exist_ok=True)
    write_json(exported / "movies.json", records)
    write_json(exported / "dataset_meta.json", meta)
    write_json(exported / "snapshot_diff.json", diff)
    fields = [
        "id", "title", "director", "platform", "regionGroup", "category", "tags",
        "duration", "status", "rating", "reviewCount", "releaseMonth", "wishCount",
        "boxOffice", "releaseYear", "country",
    ]
    with (exported / "movies.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for record in records:
            row = dict(record)
            row["tags"] = "|".join(record["tags"])
            writer.writerow(row)

    print(f"generated {len(records)} movies -> public/data, src/data, data_pipeline/exported")


if __name__ == "__main__":
    main()
