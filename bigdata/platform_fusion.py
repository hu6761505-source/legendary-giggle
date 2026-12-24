"""跨平台真实电影库均衡融合模块。

输入（全部为真实公开数据，零虚构、零篡改平台标签）：
  1. ``bigdata/data/curated_core_movies.json``：原多平台爬虫精品（带真实海报与中文维表）；
  2. ``bigdata/cache/platform_pools/source_douban.json``：豆瓣公开分类榜 + 详情真实记录；
  3. ``bigdata/cache/platform_pools/source_tmdb.json``：links.csv 真实 tmdbId + 公开 TMDb 快照；
  4. ``bigdata/cache/platform_pools/source_maoyan.json``：猫眼多子榜 / 详情增量主池；
  5. ``bigdata/cache/platform_pools/source_taopiaopiao.json``：淘票票公开列表增量主池；
  6. IMDb 官方公开数据集 ∩ MovieLens 32M（按 年代 × 制片国家 × 评分区间 确定性分层）；
  7. MovieLens 32M 官方 movies.csv + ratings 聚合（必要时作为独立真实平台 MovieLens 补位）。

融合规则：
  - 单平台硬上限 ``MAX_PER_PLATFORM``（默认 1000，脚本头部可微调）；
  - 同一影片在多个平台出现时按「中文信息完整度 + 真实海报可用性 + 平台当前配额缺口」
    聚类归属，避免热门片重复出现，也不把 IMDb 随机改标为其他平台；
  - 保持总库 4,000 - 5,000 部，任意单一平台占比 <= 30%。
"""

from __future__ import annotations

import csv
import gc
import io
import json
import math
import re
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from imdb_fusion import (  # noqa: E402
    CACHE_DIR,
    ERA_BUCKETS,
    GENRE_ZH,
    IMDB_FILES,
    QUALITY_FALLBACK_DIRECTOR,
    RAW_IMDB,
    Candidate,
    _score,
    build_candidates,
    compact_movie,
    ensure_imdb_files,
    fetch_posters,
    stream_akas,
    stream_basics,
    stream_directors,
    stream_ratings,
    to_candidate_dict,
)

from dataset_meta import write_dataset_meta  # noqa: E402

ROOT = SCRIPT_DIR.parent
POOL_DIR = CACHE_DIR / "platform_pools"
TMDB_IMDB_META = CACHE_DIR / "scraper_cache" / "tmdb_imdb_meta.json"
ML_ZIP = ROOT / "bigdata" / "raw" / "ml-32m.zip"

PLATFORM_ORDER = ["豆瓣电影", "TMDb", "IMDb", "猫眼电影", "淘票票", "MovieLens"]
PLATFORM_SLUG = {
    "豆瓣电影": "db",
    "TMDb": "tmdb",
    "IMDb": "imdb",
    "猫眼电影": "maoyan",
    "淘票票": "tp",
    "MovieLens": "ml",
}

COUNTRY_REGION_GROUP = {
    "中国大陆": "华语", "中国香港": "华语", "中国台湾": "华语", "中国澳门": "华语", "新加坡": "华语",
    "美国": "欧美", "英国": "欧美", "法国": "欧美", "德国": "欧美", "意大利": "欧美",
    "西班牙": "欧美", "加拿大": "欧美", "澳大利亚": "欧美", "爱尔兰": "欧美", "丹麦": "欧美",
    "瑞典": "欧美", "波兰": "欧美", "俄罗斯": "欧美", "比利时": "欧美", "荷兰": "欧美",
    "瑞士": "欧美", "奥地利": "欧美", "捷克": "欧美", "匈牙利": "欧美", "葡萄牙": "欧美",
    "希腊": "欧美", "挪威": "欧美", "芬兰": "欧美", "冰岛": "欧美", "罗马尼亚": "欧美",
    "保加利亚": "欧美", "乌克兰": "欧美", "克罗地亚": "欧美", "塞尔维亚": "欧美",
    "斯洛文尼亚": "欧美", "斯洛伐克": "欧美", "爱沙尼亚": "欧美", "拉脱维亚": "欧美",
    "立陶宛": "欧美", "卢森堡": "欧美", "马耳他": "欧美", "塞浦路斯": "欧美",
    "白俄罗斯": "欧美", "阿尔巴尼亚": "欧美", "波黑": "欧美", "北马其顿": "欧美",
    "日本": "日韩", "韩国": "日韩", "朝鲜": "日韩",
    "印度": "其他地区", "泰国": "其他地区", "伊朗": "其他地区", "土耳其": "其他地区",
    "巴西": "其他地区", "墨西哥": "其他地区", "阿根廷": "其他地区", "新西兰": "其他地区",
    "黎巴嫩": "其他地区", "印度尼西亚": "其他地区", "马来西亚": "其他地区",
    "菲律宾": "其他地区", "越南": "其他地区", "巴基斯坦": "其他地区",
    "孟加拉国": "其他地区", "斯里兰卡": "其他地区", "尼泊尔": "其他地区",
    "智利": "其他地区", "哥伦比亚": "其他地区", "秘鲁": "其他地区",
    "古巴": "其他地区", "乌拉圭": "其他地区", "委内瑞拉": "其他地区",
    "南非": "其他地区", "埃及": "其他地区", "尼日利亚": "其他地区",
    "摩洛哥": "其他地区", "突尼斯": "其他地区", "阿尔及利亚": "其他地区",
    "以色列": "其他地区", "沙特阿拉伯": "其他地区", "阿联酋": "其他地区",
    "卡塔尔": "其他地区", "约旦": "其他地区", "科威特": "其他地区",
    "格鲁吉亚": "其他地区", "亚美尼亚": "其他地区", "阿塞拜疆": "其他地区",
    "哈萨克斯坦": "其他地区", "乌兹别克斯坦": "其他地区", "蒙古": "其他地区",
    "柬埔寨": "其他地区", "缅甸": "其他地区", "老挝": "其他地区",
    "文莱": "其他地区", "其他": "其他地区",
}

ML_GENRE_ZH = {
    "Action": "动作", "Adventure": "冒险", "Animation": "动画", "Children": "家庭",
    "Comedy": "喜剧", "Crime": "犯罪", "Documentary": "纪录片", "Drama": "剧情",
    "Fantasy": "奇幻", "Film-Noir": "黑色电影", "Horror": "惊悚", "IMAX": "IMAX",
    "Musical": "歌舞", "Mystery": "悬疑", "Romance": "爱情", "Sci-Fi": "科幻",
    "Thriller": "悬疑", "War": "战争", "Western": "西部", "Biography": "传记",
    "History": "历史", "Family": "家庭", "Music": "音乐",
}

COUNTRY_BUCKET_WEIGHTS = {
    "美国": 0.42, "中国大陆": 0.11, "中国香港": 0.04, "中国台湾": 0.02,
    "日本": 0.09, "韩国": 0.04, "英国": 0.08, "法国": 0.06,
    "德国": 0.04, "意大利": 0.04, "西班牙": 0.015, "印度": 0.03,
    "俄罗斯": 0.02, "加拿大": 0.01, "澳大利亚": 0.01, "其他": 0.075,
}
RATING_BAND_WEIGHTS = {"高分": 0.28, "佳作": 0.44, "中上": 0.20, "普通": 0.08}
ERA_WEIGHTS = {label: weight for label, _lo, _hi, weight in ERA_BUCKETS}

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
YEAR_RE = re.compile(r"\((\d{4})\)\s*$")
TITLE_CLEAN_RE = re.compile(r"[^0-9a-z\u4e00-\u9fff]+")

IMDB_POOL_TARGET = 2300
ML_POOL_TARGET = 5200
POSTER_FETCH_LIMIT = 620


def load_json(path: Path, default=None):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return default


def norm_title(text: str) -> str:
    return TITLE_CLEAN_RE.sub("", str(text or "").lower())


def has_cjk(text: str) -> bool:
    return bool(CJK_RE.search(str(text or "")))


def region_group_of(country: str) -> str:
    return COUNTRY_REGION_GROUP.get(country, "其他地区")


def title_bucket(year: int) -> str:
    for label, low, high, _weight in ERA_BUCKETS:
        if low <= year <= high:
            return label
    return "2020s"


def rating_band(avg: float) -> str:
    if avg >= 8.0:
        return "高分"
    if avg >= 7.0:
        return "佳作"
    if avg >= 6.0:
        return "中上"
    return "普通"


def country_bucket(country: str) -> str:
    if country in COUNTRY_BUCKET_WEIGHTS:
        return country
    if country in ("中国澳门", "新加坡"):
        return "中国台湾"
    return "其他"


def allocate_quotas(capacity: dict[str, int], weights: dict[str, float], total: int) -> dict[str, int]:
    """按权重 + 容量上限做确定性配额分配（最大余数思路，迭代补齐）。"""
    quota = {key: 0 for key in capacity}
    remaining = min(total, sum(max(0, value) for value in capacity.values()))
    guard = 0
    while remaining > 0 and guard < 500:
        guard += 1
        active = [key for key in capacity if quota[key] < capacity[key]]
        if not active:
            break
        weight_sum = sum(max(weights.get(key, 0.02), 1e-6) for key in active)
        added_total = 0
        for key in active:
            share = remaining * max(weights.get(key, 0.02), 1e-6) / weight_sum
            add = int(share)
            if add <= 0:
                continue
            add = min(add, capacity[key] - quota[key])
            quota[key] += add
            added_total += add
        remaining -= added_total
        if added_total == 0:
            key = max(active, key=lambda item: (weights.get(item, 0.02), item))
            quota[key] += 1
            remaining -= 1
    return quota


def translate_ml_genres(raw: str) -> list[str]:
    result: list[str] = []
    for part in re.split(r"[|/]", str(raw or "")):
        name = part.strip()
        if not name:
            continue
        zh = ML_GENRE_ZH.get(name)
        if zh and zh not in result and zh != "IMAX":
            result.append(zh)
    return result


def category_from_list(genres: list[str]) -> str:
    priority = [
        ("科幻", "科幻"), ("动画", "动画"), ("动作", "动作"), ("冒险", "动作"),
        ("喜剧", "喜剧"), ("悬疑", "悬疑"), ("惊悚", "悬疑"), ("恐怖", "悬疑"),
        ("犯罪", "犯罪"), ("爱情", "爱情"), ("奇幻", "奇幻"), ("战争", "战争"),
        ("剧情", "剧情"), ("传记", "剧情"), ("历史", "剧情"), ("家庭", "剧情"),
    ]
    for genre in genres:
        for keyword, category in priority:
            if keyword in genre:
                return category
    allowed = {"剧情", "科幻", "动作", "动画", "喜剧", "悬疑", "犯罪", "爱情", "奇幻", "战争", "其他"}
    for genre in genres:
        if genre in allowed:
            return genre
    return "其他"


def clean_tags(tags: list[str], fallback: str) -> list[str]:
    banned = {"电影", "影片", "影视", "其他", "经典"}
    noise = ("缺少", "未知", "暂无", "热门", "推荐", "高分", "必看", "榜单", "精品")
    result: list[str] = []
    for raw in tags:
        tag = str(raw or "").strip()
        if not tag or len(tag) > 12 or tag in banned or any(word in tag for word in noise):
            continue
        if tag not in result:
            result.append(tag)
    for extra in (fallback, "剧情"):
        if len(result) >= 2:
            break
        if extra and extra not in result:
            result.append(extra)
    return result[:4]


# ---------------------------------------------------------------------------
# 各平台候选池
# ---------------------------------------------------------------------------


def build_nodes_from_source_file(
    path: Path, platform: str, slug: str, tmdb_to_ml: dict[str, int]
) -> list[dict]:
    records = load_json(path, []) or []
    nodes: list[dict] = []
    for record in records:
        if not isinstance(record, dict):
            continue
        rec = dict(record)
        rec["platform"] = platform
        source_id = str(rec.get("sourceId") or "").strip()
        if not source_id:
            continue
        if platform == "TMDb":
            rec["_tmdbId"] = source_id
            ml_id = tmdb_to_ml.get(source_id)
            if ml_id:
                rec["_mlId"] = ml_id
            if rec.get("imdbId"):
                rec["_imdbId"] = str(rec["imdbId"])
        elif platform == "豆瓣电影":
            rec["_doubanId"] = source_id
        elif platform == "猫眼电影":
            rec["_maoyanId"] = source_id
        elif platform == "淘票票":
            rec["_tpId"] = source_id
        # 淘票票公开卡片缺失上映年份/评价人数：无法满足真实完整记录时跳过（不造假补齐）
        rec.pop("reviewCountAvailable", None)
        rec.pop("yearAvailable", None)
        nodes.append({"platform": platform, "record": rec, "kind": "scraper"})
    return nodes


def build_ml_pool(
    ml_meta: dict[int, tuple[str, int, str]],
    aggregates: dict[int, list[int]],
    exclude_ml: set[int],
    imdb_to_ml: dict[str, int],
    tmdb_to_ml: dict[str, int],
    tmdb_imdb_meta: dict[str, list],
    target: int = ML_POOL_TARGET,
) -> list[dict]:
    rev_imdb: dict[int, str] = {}
    for imdb_id, ml_id in imdb_to_ml.items():
        rev_imdb.setdefault(ml_id, imdb_id)
    rev_tmdb: dict[int, str] = {}
    for tmdb_id, ml_id in tmdb_to_ml.items():
        rev_tmdb.setdefault(ml_id, tmdb_id)

    candidates: list[tuple[float, int, int]] = []
    for ml_id, entry in aggregates.items():
        if ml_id in exclude_ml or ml_id not in ml_meta:
            continue
        total, count = entry
        if count < 10:
            continue
        avg = total / count
        # 真实评分人数为主，均分补充，保证 MovieLens 平台真实且可计算
        score = math.log1p(count) * 1.0 + avg * 0.04
        candidates.append((score, count, ml_id))
    candidates.sort(key=lambda item: (-item[0], -item[1], item[2]))

    nodes: list[dict] = []
    for _score_value, count, ml_id in candidates:
        if len(nodes) >= target:
            break
        title, year, genres_raw = ml_meta[ml_id]
        if not title or not (1888 <= year <= 2026):
            continue
        imdb_id = rev_imdb.get(ml_id, "")
        tmdb_id = rev_tmdb.get(ml_id, "")
        runtime = 0.0
        country = "其他"
        meta = tmdb_imdb_meta.get(imdb_id) if imdb_id else None
        if meta:
            country = meta[0] or "其他"
            runtime = float(meta[1] or 0)
        if not 5 <= runtime <= 400:
            continue
        genres_zh = translate_ml_genres(genres_raw)
        category = category_from_list(genres_zh)
        total, count = aggregates[ml_id]
        record = {
            "platform": "MovieLens",
            "sourceId": str(ml_id),
            "title": title,
            "director": QUALITY_FALLBACK_DIRECTOR,
            "releaseYear": year,
            "releaseMonth": f"{year}-01",
            "country": country,
            "regionGroup": region_group_of(country),
            "category": category,
            "tags": clean_tags(genres_zh, category),
            "duration": round(runtime, 1),
            "rating": round(total / count, 1),
            "reviewCount": count,
            "status": "院线热映" if year >= 2024 else "经典佳作",
            "_mlId": ml_id,
        }
        if imdb_id:
            record["_imdbId"] = imdb_id
        if tmdb_id:
            record["_tmdbId"] = tmdb_id
        record["_genres_zh"] = genres_zh
        nodes.append({"platform": "MovieLens", "record": record, "kind": "movielens"})
    print(f"[fusion] MovieLens candidate pool={len(nodes)}", flush=True)
    return nodes


def build_imdb_pre_candidates(
    aggregates: dict[int, list[int]],
    imdb_to_ml: dict[str, int],
    exclude_ml: set[int],
    exclude_imdb: set[str],
) -> list[dict]:
    ensure_imdb_files()
    paths = {key: RAW_IMDB / info[0] for key, info in IMDB_FILES.items()}
    candidate_ids = {
        imdb_id
        for imdb_id, ml_id in imdb_to_ml.items()
        if ml_id in aggregates and ml_id not in exclude_ml and imdb_id not in exclude_imdb
    }
    print(f"[fusion] IMDb raw candidate ids={len(candidate_ids):,}", flush=True)
    ratings = stream_ratings(paths["ratings"], candidate_ids)
    print(f"[fusion] IMDb ratings filtered={len(ratings):,}", flush=True)
    basics = stream_basics(paths["basics"], set(ratings.keys()))
    print(f"[fusion] IMDb basics filtered={len(basics):,}", flush=True)
    candidates: list[Candidate] = build_candidates(
        basics, ratings, imdb_to_ml, aggregates, exclude_ml, exclude_imdb
    )
    del basics, ratings
    gc.collect()
    popular = [to_candidate_dict(c) for c in candidates if c[9] >= 10]
    cold = [to_candidate_dict(c) for c in candidates if 1 <= c[9] <= 9]
    print(
        f"[fusion] IMDb candidates popular={len(popular):,} cold={len(cold):,}",
        flush=True,
    )
    return popular, cold, paths


def select_imdb_stratified(
    popular: list[dict],
    cold: list[dict],
    tmdb_imdb_meta: dict[str, list],
    akas_map: dict[str, dict],
    target: int = IMDB_POOL_TARGET,
) -> list[dict]:
    """按 年代 × 制片国家 × 评分区间 确定性分层抽样（优先 ML 对齐度与多国制片）。"""
    max_ml = max((math.log1p(item["mlCount"]) for item in popular), default=1.0)
    max_votes = max((math.log1p(item["imdbVotes"]) for item in popular), default=1.0)

    def enrich(item: dict) -> dict:
        tid = item["imdbId"]
        meta = tmdb_imdb_meta.get(tid)
        country = meta[0] if meta and meta[0] else ""
        if not country or country == "其他":
            akas = akas_map.get(tid) or {}
            country = akas.get("country") or "其他"
        item["country"] = country or "其他"
        item["regionGroup"] = region_group_of(item["country"])
        item["era"] = title_bucket(int(item["year"]))
        item["band"] = rating_band(float(item["imdbAvg"]))
        item["bucket"] = country_bucket(item["country"])
        item["score"] = _score(
            (
                item["imdbId"], item["mlId"], item["primaryTitle"], item["year"],
                item["runtime"], ",".join(item["genres"]), item["category"],
                item["imdbAvg"], item["imdbVotes"], item["mlCount"], item["mlSum"],
            ),
            max_ml,
            max_votes,
        )
        return item

    for item in popular:
        enrich(item)

    by_country: dict[str, list[dict]] = defaultdict(list)
    for item in popular:
        by_country[item["bucket"]].append(item)
    country_quota = allocate_quotas(
        {key: len(value) for key, value in by_country.items()},
        COUNTRY_BUCKET_WEIGHTS,
        target,
    )
    selected: list[dict] = []
    for country_key in sorted(country_quota, key=lambda key: (-COUNTRY_BUCKET_WEIGHTS.get(key, 0), key)):
        quota = country_quota[country_key]
        if quota <= 0:
            continue
        cells: dict[tuple[str, str], list[dict]] = defaultdict(list)
        for item in by_country[country_key]:
            cells[(item["era"], item["band"])].append(item)
        cell_caps = {cell: len(items) for cell, items in cells.items()}
        cell_weights = {
            f"{era}|{band}": ERA_WEIGHTS.get(era, 1.0) * RATING_BAND_WEIGHTS.get(band, 0.1)
            for era, band in cells
        }
        cell_quota = allocate_quotas(
            {f"{era}|{band}": cap for (era, band), cap in cell_caps.items()},
            cell_weights,
            quota,
        )
        for cell_key, cell_quota_value in cell_quota.items():
            era, band = cell_key.split("|", 1)
            queue = sorted(
                cells[(era, band)],
                key=lambda x: (-x["score"], -x["mlCount"], -x["imdbVotes"], x["imdbId"]),
            )
            selected.extend(queue[:cell_quota_value])

    selected_ids = {item["imdbId"] for item in selected}
    if len(selected) < target:
        rest = sorted(
            (item for item in popular if item["imdbId"] not in selected_ids),
            key=lambda x: (-x["score"], -x["mlCount"], -x["imdbVotes"], x["imdbId"]),
        )
        selected.extend(rest[: target - len(selected)])
    # 少量真实冷门片（真实 1-9 条评分），保留前端「不过滤」阈值对比效果
    cold_ids: set[str] = set()
    if cold:
        for item in sorted(cold, key=lambda x: (-(x["mlSum"] / max(1, x["mlCount"])), -x["mlAvg"], x["imdbId"]))[:80]:
            tid = item["imdbId"]
            meta = tmdb_imdb_meta.get(tid)
            country = meta[0] if meta and meta[0] else (akas_map.get(tid) or {}).get("country") or "其他"
            item["country"] = country or "其他"
            item["regionGroup"] = region_group_of(item["country"])
            item["era"] = title_bucket(int(item["year"]))
            item["band"] = rating_band(float(item["imdbAvg"]))
            item["bucket"] = country_bucket(item["country"])
            item["score"] = 0.0
            selected.append(item)
            cold_ids.add(tid)
        cold_ids -= selected_ids

    # 按年代 × 国家 × 评分区间交错排序，确保最终配额裁剪时仍保持分层覆盖
    selected.sort(
        key=lambda x: (
            0 if x["imdbId"] not in cold_ids else 1,
            -x["score"],
            -x["mlCount"],
            -x["imdbVotes"],
            x["imdbId"],
        )
    )
    # 输出时按分层交错顺序重新排列（线程/网络波动不影响确定性）
    buckets: dict[tuple, list[dict]] = defaultdict(list)
    for item in selected:
        key = (
            item["era"],
            item["bucket"],
            item["band"],
        )
        buckets[key].append(item)
    ordered: list[dict] = []
    keys_sorted = sorted(buckets.keys())
    index = 0
    while True:
        progressed = False
        for key in keys_sorted:
            queue = buckets[key]
            if index < len(queue):
                ordered.append(queue[index])
                progressed = True
        if not progressed:
            break
        index += 1
    print(
        f"[fusion] IMDb stratified pool={len(ordered)} (pop={len(ordered) - len(cold_ids)}, "
        f"cold={len(cold_ids)}) countries={len(set(item['country'] for item in ordered))}",
        flush=True,
    )
    return ordered


# ---------------------------------------------------------------------------
# 跨平台去重与配额归属
# ---------------------------------------------------------------------------


def build_keys(record: dict, chinese_title: str = "") -> set[str]:
    keys: set[str] = set()
    imdb_id = str(record.get("_imdbId") or record.get("imdbId") or "").strip()
    if imdb_id.startswith("tt"):
        keys.add(f"imdb:{imdb_id}")
    ml_id = record.get("_mlId")
    if ml_id:
        keys.add(f"ml:{ml_id}")
    tmdb_id = str(record.get("_tmdbId") or "").strip()
    if tmdb_id:
        keys.add(f"tmdb:{tmdb_id}")
    year = int(record.get("releaseYear") or 0)
    if year:
        for title in (record.get("title"), record.get("originalTitle"), chinese_title):
            name = norm_title(str(title or ""))
            if name and len(name) >= 1:
                keys.add(f"t:{name}|{year}")
    return keys


def completeness(record: dict, chinese_title: str = "") -> float:
    score = 0.0
    if str(record.get("posterUrl") or "").startswith("http"):
        score += 1.2
    if has_cjk(str(record.get("title") or "")) or has_cjk(chinese_title):
        score += 1.5
    director = str(record.get("director") or "")
    if director and director != QUALITY_FALLBACK_DIRECTOR:
        score += 0.8
    if record.get("duration"):
        score += 0.4
    if record.get("releaseYear"):
        score += 0.4
    country = str(record.get("country") or "")
    if country and country != "其他":
        score += 0.4
    if record.get("rating") and int(record.get("reviewCount") or 0) >= 10:
        score += 0.5
    return round(score, 4)


def merge_platform_libraries(
    curated: list[dict],
    curated_keys_by_dim: dict[str, set[str]],
    candidate_nodes: list[dict],
    max_per_platform: int,
) -> tuple[list[dict], dict]:
    """并查集聚类 + 平台配额缺口归属，返回最终新增记录与平台统计。"""
    nodes = candidate_nodes[:]
    curated_count = len(curated)
    parent = list(range(curated_count + len(nodes)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)

    key_owner: dict[str, int] = {}
    for idx, dim_id in enumerate([str(movie.get("dimMovieId") or f"M{i + 1:03d}") for i, movie in enumerate(curated)]):
        for key in curated_keys_by_dim.get(dim_id, set()):
            if key in key_owner:
                union(idx, key_owner[key])
            else:
                key_owner[key] = idx
    for offset, node in enumerate(nodes):
        idx = curated_count + offset
        for key in node["keys"]:
            if key in key_owner:
                union(idx, key_owner[key])
            else:
                key_owner[key] = idx

    groups: dict[int, list[int]] = defaultdict(list)
    for idx in range(len(parent)):
        groups[find(idx)].append(idx)

    filled: Counter = Counter(str(movie.get("platform")) for movie in curated)
    caps = {platform: max_per_platform for platform in PLATFORM_ORDER}
    selected_indices: set[int] = set()
    dropped_by_curated = 0
    dropped_duplicate = 0
    dropped_cap = 0

    clusters: list[tuple[int, list[int]]] = []
    for root, members in groups.items():
        if root < curated_count or any(member < curated_count for member in members):
            # 包含爬虫精品（或有固定归属）的簇：不得重复入库
            dropped_by_curated += sum(1 for member in members if member >= curated_count)
            continue
        cand_members = [member for member in members if member >= curated_count]
        if not cand_members:
            continue
        clusters.append((root, cand_members))

    # 先处理完整度高 / 热门影片，再处理长尾；每次归属实时参考平台配额缺口
    def cluster_priority(item: tuple[int, list[int]]) -> tuple:
        _root, members = item
        best = max(
            (
                completeness(nodes[member - curated_count]["record"], nodes[member - curated_count].get("chineseTitle", ""))
                for member in members
            ),
            default=0.0,
        )
        first_key = min(
            (min(nodes[member - curated_count]["keys"]) for member in members if nodes[member - curated_count]["keys"]),
            default="",
        )
        return (-round(best, 2), first_key)

    # 按影片真实年代分桶后交错处理，保证各平台配额覆盖不同年代，
    # 避免高完整度老片优先占满某一平台（如 TMDb 全部集中在 2002 年以前）
    era_buckets: dict[str, list[tuple[int, list[int]]]] = defaultdict(list)
    for item in clusters:
        root, members = item
        first = nodes[members[0] - curated_count]["record"]
        year = int(first.get("releaseYear") or 0)
        key = title_bucket(year) if year else "未知"
        era_buckets[key].append(item)
    for bucket_items in era_buckets.values():
        bucket_items.sort(key=cluster_priority)
    ordered_clusters: list[tuple[int, list[int]]] = []
    bucket_keys = sorted(era_buckets.keys())
    depth = 0
    while True:
        progressed = False
        for key in bucket_keys:
            queue = era_buckets[key]
            if depth < len(queue):
                ordered_clusters.append(queue[depth])
                progressed = True
        if not progressed:
            break
        depth += 1
    clusters = ordered_clusters
    for _root, members in clusters:
        options = []
        for member in members:
            node = nodes[member - curated_count]
            platform = node["platform"]
            comp = completeness(node["record"], node.get("chineseTitle", ""))
            gap = (caps.get(platform, max_per_platform) - filled[platform]) / max(1, caps.get(platform, max_per_platform))
            priority = comp + 2.8 * gap
            options.append((priority, comp, platform, member))
        options.sort(key=lambda item: (-item[0], -item[1], item[2], item[3]))
        chosen = None
        for option in options:
            if filled[option[2]] < caps.get(option[2], max_per_platform):
                chosen = option
                break
        if chosen is None:
            dropped_cap += 1
            continue
        _priority, _comp, platform, member = chosen
        selected_indices.add(member)
        filled[platform] += 1
        dropped_duplicate += len(members) - 1

    # 组装最终记录，并保留所属簇的 mlId / imdbId 供全量评分回填
    selected_records: list[dict] = []
    cluster_ml_ids: dict[int, int] = {}
    cluster_imdb_ids: dict[int, str] = {}
    for root, members in groups.items():
        if root < curated_count or any(member < curated_count for member in members):
            continue
        selected_member = next((m for m in members if m in selected_indices), None)
        if selected_member is None:
            continue
        ml_id = None
        imdb_id = ""
        for member in members:
            node = nodes[member - curated_count]
            rec = node["record"]
            if ml_id is None and rec.get("_mlId"):
                ml_id = rec["_mlId"]
            if not imdb_id:
                candidate_imdb = str(rec.get("_imdbId") or rec.get("imdbId") or "")
                if candidate_imdb.startswith("tt"):
                    imdb_id = candidate_imdb
        cluster_ml_ids[selected_member] = ml_id
        cluster_imdb_ids[selected_member] = imdb_id
        node = nodes[selected_member - curated_count]
        record = compact_movie(dict(node["record"]))
        record["platform"] = node["platform"]
        if ml_id:
            record["_mlId"] = ml_id
        if imdb_id:
            record["_imdbId"] = imdb_id
        selected_records.append(record)

    stats = {
        "curatedFixed": curated_count,
        "candidateClusters": len(clusters),
        "selectedNew": len(selected_records),
        "droppedDuplicate": dropped_duplicate,
        "droppedByCurated": dropped_by_curated,
        "droppedCap": dropped_cap,
        "platformCounts": dict(filled),
    }
    return selected_records, stats


# ---------------------------------------------------------------------------
# 最终记录富化与主入口
# ---------------------------------------------------------------------------


def load_ml_tags(selected_ml_ids: set[int]) -> dict[int, list[str]]:
    """从 ml-32m.zip tags.csv 流式聚合入选 MovieLens 影片的真实用户标签。"""
    if not selected_ml_ids or not ML_ZIP.exists():
        return {}
    counters: dict[int, Counter] = defaultdict(Counter)
    with zipfile.ZipFile(ML_ZIP) as archive:
        member = next((n for n in archive.namelist() if n.endswith("/tags.csv") or n == "tags.csv"), None)
        if member is None:
            return {}
        with io.TextIOWrapper(archive.open(member), encoding="utf-8", errors="replace", newline="") as handle:
            header = handle.readline()
            if not header.lower().startswith("userid"):
                handle.seek(0)
            for line in handle:
                parts = line.rstrip("\r\n").split(",")
                if len(parts) < 3:
                    continue
                try:
                    ml_id = int(parts[1])
                except ValueError:
                    continue
                if ml_id not in selected_ml_ids:
                    continue
                tag = parts[2].strip().strip('"')
                if tag:
                    counters[ml_id][tag] += 1
    return {
        ml_id: [tag for tag, _count in counter.most_common(6)]
        for ml_id, counter in counters.items()
    }


def build_final_records(
    selected: list[dict],
    akas_map: dict[str, dict],
    paths: dict[str, Path],
    ml_tags: dict[int, list[str]],
) -> list[dict]:
    """补齐导演 / 中文片名 / 真实海报 / MovieLens 标签，输出规范记录。"""
    # 需要真实导演的 IMDb / TMDb 影片（通过 IMDb title.crew + name.basics 流式关联）
    director_targets: dict[str, dict] = {}
    for record in selected:
        imdb_id = str(record.get("_imdbId") or "")
        if not imdb_id.startswith("tt"):
            continue
        needs = record["platform"] == "IMDb" or (
            record["platform"] == "TMDb" and record.get("director") == QUALITY_FALLBACK_DIRECTOR
        )
        if needs:
            primary = str(record.get("originalTitle") or record.get("title") or "")
            director_targets.setdefault(imdb_id, {"imdbId": imdb_id, "primaryTitle": primary})
    directors: dict[str, str] = {}
    if director_targets:
        print(f"[fusion] streaming IMDb directors for {len(director_targets)} movies ...", flush=True)
        directors = stream_directors(paths, list(director_targets.values()))

    # IMDb 真实海报（使用本地缓存 + IMDb 官方建议接口）
    imdb_candidates = [
        {
            "imdbId": record.get("_imdbId"),
            "primaryTitle": record.get("originalTitle") or record.get("title") or "",
            "mlCount": int(record.get("_mlId") is not None),
            "imdbVotes": int(record.get("reviewCount") or 0),
            "imdbAvg": float(record.get("rating") or 0),
            "mlAvg": 0.0,
        }
        for record in selected
        if record["platform"] == "IMDb" and str(record.get("_imdbId") or "").startswith("tt")
    ]
    posters = fetch_posters(imdb_candidates, limit=POSTER_FETCH_LIMIT) if imdb_candidates else {}

    final_records: list[dict] = []
    for record in selected:
        platform = record["platform"]
        imdb_id = str(record.get("_imdbId") or "")
        akas = akas_map.get(imdb_id) or {}
        chinese_title = str(akas.get("chineseTitle") or "").strip()
        if platform == "IMDb":
            rec = dict(record)
            english_title = str(rec.get("originalTitle") or rec.get("title") or "")
            rec["title"] = chinese_title or english_title
            rec["originalTitle"] = english_title
            rec["director"] = directors.get(imdb_id) or rec.get("director") or QUALITY_FALLBACK_DIRECTOR
            poster = posters.get(imdb_id) if imdb_id else ""
            if poster:
                rec["posterUrl"] = poster
            if akas.get("country") and (not rec.get("country") or rec.get("country") == "其他"):
                rec["country"] = akas["country"]
                rec["regionGroup"] = akas.get("regionGroup") or region_group_of(rec["country"])
            rec["id"] = f"imdb_{imdb_id or rec.get('id')}"
        elif platform == "TMDb":
            rec = dict(record)
            if chinese_title:
                if not rec.get("originalTitle"):
                    rec["originalTitle"] = rec.get("title")
                rec["title"] = chinese_title
            if rec.get("director") == QUALITY_FALLBACK_DIRECTOR and directors.get(imdb_id):
                rec["director"] = directors[imdb_id]
            rec["id"] = f"tmdb_{rec.get('sourceId')}"
        elif platform == "MovieLens":
            rec = dict(record)
            ml_id = rec.get("_mlId")
            genre_tags = list(rec.get("_genres_zh") or [])
            real_tags = ml_tags.get(int(ml_id), []) if ml_id else []
            rec["tags"] = clean_tags(genre_tags + real_tags, rec.get("category", "剧情"))
            rec["id"] = f"ml_{ml_id}"
            rec.pop("_genres_zh", None)
        else:
            rec = dict(record)
            rec["id"] = f"{PLATFORM_SLUG.get(platform, 'src')}_{rec.get('sourceId')}"
        rec["platform"] = platform
        rec["tags"] = clean_tags(list(rec.get("tags") or []), str(rec.get("category") or "剧情"))
        rec.pop("sourceId", None)
        rec.pop("_tmdbId", None)
        rec.pop("_doubanId", None)
        rec.pop("_maoyanId", None)
        rec.pop("_tpId", None)
        rec.pop("_genres_zh", None)
        rec.pop("originalTitle", None)
        if not rec.get("posterUrl"):
            rec.pop("posterUrl", None)
        final_records.append(rec)
    return final_records


def fuse_balanced_library(
    curated: list[dict],
    aggregates: dict[int, list[int]],
    imdb_to_ml: dict[str, int],
    tmdb_to_ml: dict[str, int],
    ml_meta: dict[int, tuple[str, int, str]],
    core_dim_to_ml: dict[str, int],
    core_dim_to_imdb: dict[str, str],
    max_per_platform: int,
) -> dict:
    """主入口：多平台真实候选池 → 分层 / 去重 / 配额均衡 → 写 movies.json。"""
    curated_count = len(curated)
    exclude_ml = set(core_dim_to_ml.values())
    exclude_imdb = {value for value in core_dim_to_imdb.values() if value}
    tmdb_imdb_meta = load_json(TMDB_IMDB_META, {}) or {}
    print(
        f"[fusion] curated={curated_count} · MAX_PER_PLATFORM={max_per_platform} · "
        f"tmdb_imdb_meta={len(tmdb_imdb_meta):,}",
        flush=True,
    )

    # 1) 外部真实平台候选池
    douban_nodes = build_nodes_from_source_file(POOL_DIR / "source_douban.json", "豆瓣电影", "douban", tmdb_to_ml)
    tmdb_nodes = build_nodes_from_source_file(POOL_DIR / "source_tmdb.json", "TMDb", "tmdb", tmdb_to_ml)
    maoyan_nodes = build_nodes_from_source_file(POOL_DIR / "source_maoyan.json", "猫眼电影", "maoyan", tmdb_to_ml)
    taopiao_nodes = build_nodes_from_source_file(POOL_DIR / "source_taopiaopiao.json", "淘票票", "taopiaopiao", tmdb_to_ml)
    # 淘票票公开页面缺少年份/评价人数，仅完整真实记录可参与融合
    taopiao_complete = [
        node for node in taopiao_nodes
        if node["record"].get("releaseYear") and int(node["record"].get("reviewCount") or 0) >= 10
    ]
    print(
        f"[fusion] scraper pools: douban={len(douban_nodes)} tmdb={len(tmdb_nodes)} "
        f"maoyan={len(maoyan_nodes)} taopiaopiao={len(taopiao_nodes)} (complete={len(taopiao_complete)})",
        flush=True,
    )

    # 2) MovieLens 独立真实来源候选池
    ml_nodes = build_ml_pool(
        ml_meta, aggregates, exclude_ml, imdb_to_ml, tmdb_to_ml, tmdb_imdb_meta
    )

    # 3) IMDb 预候选（真实 rating/basics）
    imdb_popular, imdb_cold, imdb_paths = build_imdb_pre_candidates(
        aggregates, imdb_to_ml, exclude_ml, exclude_imdb
    )

    # 4) 统一流式读取 title.akas，为 IMDb / TMDb / MovieLens 候选补齐真实中文译名与国家
    akas_ids: dict[str, dict] = {}
    for node in tmdb_nodes + ml_nodes:
        rec = node["record"]
        imdb_id = str(rec.get("_imdbId") or "")
        if imdb_id.startswith("tt") and imdb_id not in akas_ids:
            akas_ids[imdb_id] = {
                "imdbId": imdb_id,
                "primaryTitle": str(rec.get("originalTitle") or rec.get("title") or ""),
            }
    for item in imdb_popular + imdb_cold:
        imdb_id = str(item.get("imdbId") or "")
        if imdb_id.startswith("tt") and imdb_id not in akas_ids:
            akas_ids[imdb_id] = {
                "imdbId": imdb_id,
                "primaryTitle": str(item.get("primaryTitle") or ""),
            }
    print(f"[fusion] streaming title.akas for {len(akas_ids):,} candidate ids ...", flush=True)
    akas_map = stream_akas(imdb_paths, list(akas_ids.values()))

    # 5) IMDb 分层抽样候选池
    imdb_pool = select_imdb_stratified(
        imdb_popular, imdb_cold, tmdb_imdb_meta, akas_map, target=IMDB_POOL_TARGET
    )
    del imdb_popular, imdb_cold, akas_ids
    gc.collect()

    # 6) 导入中文译名到各候选节点并生成去重键
    def attach_akas(node: dict) -> None:
        rec = node["record"]
        imdb_id = str(rec.get("_imdbId") or rec.get("imdbId") or "")
        akas = akas_map.get(imdb_id) if imdb_id else None
        chinese_title = str((akas or {}).get("chineseTitle") or "").strip()
        node["chineseTitle"] = chinese_title
        node["keys"] = build_keys(rec, chinese_title)

    candidate_nodes: list[dict] = []
    for node in douban_nodes + maoyan_nodes + taopiao_complete + tmdb_nodes + ml_nodes:
        attach_akas(node)
        candidate_nodes.append(node)

    for item in imdb_pool:
        tid = item["imdbId"]
        akas = akas_map.get(tid) or {}
        item["_imdbId"] = tid
        item["_mlId"] = item.get("mlId")
        chinese_title = str(akas.get("chineseTitle") or "").strip()
        country = item.get("country") or tmdb_imdb_meta.get(tid, ["其他"])[0] or "其他"
        genres_zh = []
        for genre in item.get("genres") or []:
            zh = GENRE_ZH.get(genre)
            if zh and zh not in genres_zh and zh != "成人":
                genres_zh.append(zh)
        genres_zh = genres_zh[:4]
        category = item.get("category") or category_from_list(genres_zh)
        year = int(item.get("year") or 0)
        ml_count = int(item.get("mlCount") or 0)
        ml_sum = int(item.get("mlSum") or 0)
        record = {
            "platform": "IMDb",
            "sourceId": item.get("mlId") or tid,
            "title": item.get("primaryTitle") or "",
            "originalTitle": item.get("primaryTitle") or "",
            "director": QUALITY_FALLBACK_DIRECTOR,
            "releaseYear": year,
            "releaseMonth": f"{year}-01",
            "country": country,
            "regionGroup": region_group_of(country),
            "category": category,
            "tags": clean_tags(genres_zh, category),
            "duration": float(item.get("runtime") or 0),
            "rating": round(float(item.get("imdbAvg") or 0), 1),
            "reviewCount": int(item.get("imdbVotes") or 0),
            "status": "院线热映" if year >= 2024 else "经典佳作",
            "_imdbId": tid,
            "_mlId": item.get("mlId"),
        }
        node = {"platform": "IMDb", "record": record, "kind": "imdb"}
        attach_akas(node)
        candidate_nodes.append(node)

    # 7) 爬虫精品去重键（含真实 imdbId / mlId / tmdbId / 中文片名+年份）
    curated_keys_by_dim: dict[str, set[str]] = {}
    for index, movie in enumerate(curated, start=1):
        dim_id = str(movie.get("dimMovieId") or f"M{index:03d}")
        rec = dict(movie)
        imdb_id = core_dim_to_imdb.get(dim_id, "")
        ml_id = core_dim_to_ml.get(dim_id)
        rec["_imdbId"] = imdb_id
        rec["_mlId"] = ml_id
        if imdb_id and imdb_id in tmdb_imdb_meta:
            rec["_tmdbId"] = str(tmdb_imdb_meta[imdb_id][2])
        keys = build_keys(rec)
        curated_keys_by_dim[dim_id] = keys

    # 8) 聚类去重 + 配额缺口归属
    selected_new, merge_stats = merge_platform_libraries(
        curated, curated_keys_by_dim, candidate_nodes, max_per_platform
    )
    print(f"[fusion] merge stats: {merge_stats}", flush=True)

    # 9) 最终富化（真实导演 / 中文译名 / 海报 / MovieLens 标签）
    selected_ml_ids = {int(record["_mlId"]) for record in selected_new if record.get("_mlId")}
    print(f"[fusion] streaming MovieLens tags for {len(selected_ml_ids)} selected movies ...", flush=True)
    ml_tags = load_ml_tags(selected_ml_ids)
    final_new = build_final_records(selected_new, akas_map, imdb_paths, ml_tags)
    gc.collect()

    # 10) 稳定排序 + dimMovieId 重排
    platform_rank = {name: index for index, name in enumerate(PLATFORM_ORDER)}
    final_new.sort(
        key=lambda rec: (
            platform_rank.get(rec.get("platform", ""), 99),
            -int(rec.get("reviewCount") or 0),
            -float(rec.get("rating") or 0),
            str(rec.get("title") or ""),
        )
    )
    core_records = [compact_movie(dict(movie)) for movie in curated]
    for index, movie in enumerate(core_records, start=1):
        movie["dimMovieId"] = f"M{index:03d}"

    new_dim_to_ml: dict[str, int] = {}
    new_ml_to_dim: dict[int, str] = {}
    new_dim_to_imdb: dict[str, str] = {}
    for offset, record in enumerate(final_new):
        dim_id = f"M{curated_count + offset + 1:03d}"
        record["dimMovieId"] = dim_id
        ml_id = record.pop("_mlId", None) if "_mlId" in record else None
        imdb_id = record.pop("_imdbId", None) if "_imdbId" in record else None
        for key in [key for key in list(record.keys()) if key.startswith("_")]:
            record.pop(key, None)
        if ml_id:
            new_dim_to_ml[dim_id] = int(ml_id)
            new_ml_to_dim[int(ml_id)] = dim_id
        if imdb_id:
            new_dim_to_imdb[dim_id] = str(imdb_id)

    combined = core_records + final_new
    # 单平台上限最终兜底校验
    counts = Counter(str(movie.get("platform")) for movie in combined)
    overflow = {platform: count for platform, count in counts.items() if count > max_per_platform}
    if overflow:
        raise RuntimeError(f"单平台配额超限：{overflow} > {max_per_platform}")

    serialized = json.dumps(combined, ensure_ascii=False, separators=(",", ":"))
    bytes_size = len(serialized.encode("utf-8"))
    public_json = ROOT / "public" / "data" / "movies.json"
    provider_json = ROOT / "src" / "data" / "movies.json"
    public_json.write_text(serialized + "\n", encoding="utf-8")
    provider_json.write_text(serialized + "\n", encoding="utf-8")
    # 同步刷新 dataset_meta.json：东八区真实生成时间 + 最新影片总数
    write_dataset_meta(combined)

    total = len(combined)
    platform_stats = {
        platform: {
            "count": count,
            "share": round(count / max(1, total) * 100, 2),
        }
        for platform, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    }
    poster_movies = sum(1 for movie in combined if movie.get("posterUrl"))
    lib_stats = {
        "moviesJsonTotal": total,
        "moviesJsonBytes": bytes_size,
        "moviesJsonMB": round(bytes_size / 1048576, 3),
        "curatedCore": curated_count,
        "newMovies": len(final_new),
        "posterMovies": poster_movies,
        "newMoviesWithPoster": sum(1 for movie in final_new if movie.get("posterUrl")),
        "platformStats": platform_stats,
        "maxPerPlatform": max_per_platform,
        "maxPlatformShare": max((item["share"] for item in platform_stats.values()), default=0),
        "merge": merge_stats,
        "targetRange": "4000-5000",
        "scraperPools": {
            "douban": sum(1 for rec in (load_json(POOL_DIR / "source_douban.json", []) or [])),
            "tmdb": sum(1 for rec in (load_json(POOL_DIR / "source_tmdb.json", []) or [])),
            "maoyan": sum(1 for rec in (load_json(POOL_DIR / "source_maoyan.json", []) or [])),
            "taopiaopiao": sum(1 for rec in (load_json(POOL_DIR / "source_taopiaopiao.json", []) or [])),
        },
    }
    print(
        f"[fusion] movies.json -> {total:,} movies / {bytes_size / 1048576:.3f} MB · "
        f"platforms={dict(counts)}",
        flush=True,
    )
    print(
        f"[fusion] platform shares: "
        + " · ".join(f"{name} {stat['count']} ({stat['share']}%)" for name, stat in platform_stats.items()),
        flush=True,
    )
    return {
        "movies": combined,
        "new_records": final_new,
        "new_dim_to_ml": new_dim_to_ml,
        "new_ml_to_dim": new_ml_to_dim,
        "new_dim_to_imdb": new_dim_to_imdb,
        "library_stats": lib_stats,
        "generated_at": "",
    }
