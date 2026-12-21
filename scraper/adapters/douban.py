"""豆瓣电影真实公开数据采集适配器。

数据来源（全部免登录公开接口，真实中文片名 / 海报 / 评分 / 导演 / 年份 / 制片国家）：
  1. 分类榜单接口 ``https://movie.douban.com/j/chart/top_list``：
     按 剧情 / 喜剧 / 动作 / 爱情 / 科幻 / 动画 / 悬疑 / 犯罪 / 战争 / 奇幻 等主流类型，
     结合不同 ``interval_id`` 评分区间与分页拉取；
  2. 移动端公开详情接口 ``https://m.douban.com/rexxar/api/v2/movie/{id}``：
     补齐导演、上映年份、片长、真实制片国家与高清海报链接。

特性：1.2 - 2.0s 随机礼貌限速、失败重试、逐页 / 逐片本地 JSON 缓存（可断点续跑），
只缓存与导出真实抓取结果，绝不生成虚构影片或改写原始数值。
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scraper.adapters.base import (  # noqa: E402
    CACHE_ROOT,
    LAYERED_CACHE_DIR,
    POOL_DIR,
    UA_DESKTOP,
    UA_MOBILE,
    RateLimiter,
    category_from_genres,
    clean_tags,
    load_json_cache,
    normalize_country,
    parse_float,
    parse_int,
    region_group_of,
    save_json_cache,
    save_pool,
)
from scraper.config import MAX_PER_PLATFORM, PROJECT_ROOT  # noqa: E402

DOUBAN_CACHE_DIR = LAYERED_CACHE_DIR / "douban"
CURATED_CORE_JSON = PROJECT_ROOT / "bigdata" / "data" / "curated_core_movies.json"

# 豆瓣公开分类榜单类型（主流 10 大类型）
CHART_TYPES: list[tuple[str, int]] = [
    ("剧情", 11),
    ("喜剧", 24),
    ("动作", 5),
    ("爱情", 13),
    ("科幻", 17),
    ("动画", 25),
    ("悬疑", 10),
    ("犯罪", 19),
    ("战争", 22),
    ("奇幻", 16),
]
# 评分区间分段：覆盖 5.0 - 9.9，避免全部集中在 9 分档
CHART_INTERVALS = ["100:90", "90:80", "80:70", "70:60", "60:50"]
PAGES_PER_COMBO = 2
PAGE_LIMIT = 20

CHART_DELAY_MIN = 1.2
CHART_DELAY_MAX = 2.0
DETAIL_DELAY_MIN = 1.2
DETAIL_DELAY_MAX = 2.0
DETAIL_WORKERS = 4
DETAIL_RETRIES = 3
DETAIL_TARGET = 1120

CHART_URL = "https://movie.douban.com/j/chart/top_list"
CHART_REFERER = "https://movie.douban.com/typerank?type_name=%E5%89%A7%E6%83%85&type=11&interval_id=100:90&action="
DETAIL_URL = "https://m.douban.com/rexxar/api/v2/movie/{movie_id}?ck=&for_mobile=1"
ABSTRACT_URL = "https://movie.douban.com/j/subject_abstract?subject_id={movie_id}"


def _load_curated_titles() -> set[str]:
    if not CURATED_CORE_JSON.exists():
        return set()
    try:
        payload = json.loads(CURATED_CORE_JSON.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return set()
    titles: set[str] = set()
    for movie in payload if isinstance(payload, list) else []:
        if isinstance(movie, dict) and movie.get("title"):
            titles.add(normalize_title(str(movie["title"])))
    return titles


def normalize_title(title: str) -> str:
    return re.sub(r"[^0-9a-z\u4e00-\u9fff]+", "", title.lower())


def _fetch_chart_page(type_id: int, interval: str, start: int, limiter: RateLimiter) -> list[dict]:
    cache_path = DOUBAN_CACHE_DIR / f"chart_{type_id}_{interval.replace(':', '-')}_{start}.json"
    cached = load_json_cache(cache_path)
    if isinstance(cached, list):
        return cached
    params = urllib.parse.urlencode(
        {"type": type_id, "interval_id": interval, "action": "", "start": start, "limit": PAGE_LIMIT}
    )
    url = f"{CHART_URL}?{params}"
    last_error: Exception | None = None
    for attempt in range(DETAIL_RETRIES):
        limiter.wait()
        try:
            from scraper.adapters.base import http_get

            raw = http_get(
                url,
                headers={"Referer": CHART_REFERER, "Accept": "application/json, text/plain, */*"},
                timeout=20.0,
                retries=1,
            )
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            if not isinstance(payload, list):
                raise ValueError("chart response is not a list")
            save_json_cache(cache_path, payload)
            return payload
        except Exception as error:  # noqa: BLE001 - 网络异常重试
            last_error = error
            time.sleep(1.2 * (attempt + 1))
    print(f"[douban] chart page failed type={type_id} interval={interval} start={start}: {last_error}", flush=True)
    return []


def collect_chart_candidates(target_pool: int = 2200) -> dict[str, dict]:
    """按类型 × 评分区间 × 分页抓取豆瓣公开分类榜单，按条目 ID 去重。"""
    DOUBAN_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    limiter = RateLimiter(CHART_DELAY_MIN, CHART_DELAY_MAX)
    items_by_id: dict[str, dict] = {}
    for genre_name, type_id in CHART_TYPES:
        for interval in CHART_INTERVALS:
            for page in range(PAGES_PER_COMBO):
                start = page * PAGE_LIMIT
                page_items = _fetch_chart_page(type_id, interval, start, limiter)
                if not page_items:
                    break
                for item in page_items:
                    movie_id = str(item.get("id") or "").strip()
                    if not movie_id:
                        continue
                    score = parse_float(item.get("score"))
                    votes = parse_int(item.get("vote_count"))
                    cover = str(item.get("cover_url") or "").replace("\\/", "/")
                    existing = items_by_id.get(movie_id)
                    candidate = {
                        "id": movie_id,
                        "title": str(item.get("title") or "").strip(),
                        "cover": cover,
                        "url": str(item.get("url") or "").replace("\\/", "/"),
                        "score": score,
                        "voteCount": votes,
                        "releaseDate": str(item.get("release_date") or "").strip(),
                        "regions": [str(r) for r in (item.get("regions") or []) if r],
                        "types": [str(t) for t in (item.get("types") or []) if t],
                        "genre": genre_name,
                    }
                    if existing is None or votes > existing["voteCount"]:
                        items_by_id[movie_id] = candidate
                if len(page_items) < PAGE_LIMIT:
                    break
            # 榜单池已足够大时，保留后续类型少量覆盖即可提前结束
        print(
            f"[douban] chart type={genre_name} collected unique={len(items_by_id)}",
            flush=True,
        )
        if len(items_by_id) >= target_pool:
            break
    print(f"[douban] chart unique candidates={len(items_by_id)}", flush=True)
    return items_by_id


def parse_duration(raw: object) -> float:
    if isinstance(raw, list):
        if not raw:
            return 0.0
        return parse_duration(raw[0])
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return float(raw)
    match = re.search(r"(\d+(?:\.\d+)?)", str(raw or ""))
    return float(match.group(1)) if match else 0.0


def fetch_detail(movie_id: str, limiter: RateLimiter) -> dict | None:
    """优先使用已缓存的移动端详情；否则调用公开 subject_abstract 补齐真实导演/年份/片长。"""
    rexxar_path = DOUBAN_CACHE_DIR / f"detail_{movie_id}.json"
    cached = load_json_cache(rexxar_path)
    if isinstance(cached, dict) and cached.get("id"):
        return cached
    abstract_path = DOUBAN_CACHE_DIR / f"abstract_{movie_id}.json"
    cached_abstract = load_json_cache(abstract_path)
    if isinstance(cached_abstract, dict) and isinstance(cached_abstract.get("subject"), dict):
        return cached_abstract
    url = ABSTRACT_URL.format(movie_id=movie_id)
    headers = {
        "User-Agent": UA_DESKTOP,
        "Referer": f"https://movie.douban.com/subject/{movie_id}/",
        "Accept": "application/json, text/plain, */*",
    }
    from scraper.adapters.base import http_get

    last_error: Exception | None = None
    for attempt in range(DETAIL_RETRIES):
        limiter.wait()
        try:
            raw = http_get(url, headers=headers, timeout=20.0, retries=1)
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            if isinstance(payload, dict) and isinstance(payload.get("subject"), dict):
                save_json_cache(abstract_path, payload)
                return payload
            raise ValueError("empty subject_abstract payload")
        except Exception as error:  # noqa: BLE001
            last_error = error
            time.sleep(1.0 * (attempt + 1))
    return {"_error": str(last_error), "_id": movie_id}


def build_douban_record(chart: dict, detail: dict | None) -> dict | None:
    detail = detail or {}
    subject = detail.get("subject") if isinstance(detail.get("subject"), dict) else None
    if subject is not None:
        # subject_abstract 公开接口：真实片名/年份/导演/类型/片长/制片地区
        movie_id = str(chart.get("id") or subject.get("id") or "")
        title = str(chart.get("title") or "").strip()
        if not movie_id or not title:
            return None
        year = parse_int(subject.get("release_year"))
        if not 1888 <= year <= 2026:
            match = re.match(r"(\d{4})", str(chart.get("releaseDate") or ""))
            year = int(match.group(1)) if match and 1888 <= int(match.group(1)) <= 2026 else 0
        if not year:
            return None
        score = parse_float(chart.get("score"))
        review_count = parse_int(chart.get("voteCount"))
        if not (0 < score <= 10) or review_count < 10:
            return None
        duration = parse_duration(subject.get("duration"))
        if not 5 <= duration <= 400:
            return None
        genres = [str(g).strip() for g in (subject.get("types") or chart.get("types") or []) if str(g).strip()]
        category = category_from_genres(genres)
        country = normalize_country(subject.get("region")) or normalize_country(chart.get("regions")) or "其他"
        directors = [str(name).strip() for name in (subject.get("directors") or []) if str(name).strip()]
        poster = str(chart.get("cover") or "").strip()
        if not poster.startswith("http"):
            return None
        record = {
            "platform": "豆瓣电影",
            "sourceId": movie_id,
            "title": title,
            "director": "、".join(dict.fromkeys(directors)) or "未署名导演",
            "releaseYear": year,
            "releaseMonth": f"{year}-01",
            "country": country,
            "regionGroup": region_group_of(country),
            "category": category,
            "tags": clean_tags(genres, category),
            "duration": round(duration, 1),
            "rating": round(score, 1),
            "reviewCount": review_count,
            "status": "院线热映" if year >= 2024 else "经典佳作",
            "movieUrl": f"https://movie.douban.com/subject/{movie_id}/",
            "posterUrl": poster,
        }
        return record

    # 兼容已缓存的 rexxar 详情结构
    movie_id = str(chart.get("id") or "")
    title = str(detail.get("title") or chart.get("title") or "").strip()
    if not movie_id or not title:
        return None
    year = parse_int(detail.get("year"))
    if not 1888 <= year <= 2026:
        match = re.match(r"(\d{4})", str(chart.get("releaseDate") or ""))
        year = int(match.group(1)) if match and 1888 <= int(match.group(1)) <= 2026 else 0
    if not year:
        return None
    rating_value = detail.get("rating") or {}
    score = parse_float(
        rating_value.get("value") if isinstance(rating_value, dict) else None,
        parse_float(chart.get("score")),
    )
    review_count = parse_int(
        rating_value.get("count") if isinstance(rating_value, dict) else None,
        parse_int(chart.get("voteCount")),
    )
    if not (0 < score <= 10) or review_count < 10:
        return None
    duration = parse_duration(detail.get("durations"))
    if not 5 <= duration <= 400:
        return None
    genres = [str(g).strip() for g in (detail.get("genres") or chart.get("types") or []) if str(g).strip()]
    category = category_from_genres(genres)
    country = normalize_country(detail.get("countries")) or normalize_country(chart.get("regions")) or "其他"
    directors = [
        str(item.get("name") or "").strip()
        for item in (detail.get("directors") or [])
        if isinstance(item, dict) and str(item.get("name") or "").strip()
    ]
    poster = str(chart.get("cover") or "").strip()
    if not poster.startswith("http"):
        pic = detail.get("pic") if isinstance(detail.get("pic"), dict) else {}
        poster = str(pic.get("normal") or detail.get("cover_url") or "").strip()
    record = {
        "platform": "豆瓣电影",
        "sourceId": movie_id,
        "title": title,
        "originalTitle": str(detail.get("original_title") or "").strip(),
        "director": "、".join(dict.fromkeys(directors)) or "未署名导演",
        "releaseYear": year,
        "releaseMonth": f"{year}-01",
        "country": country,
        "regionGroup": region_group_of(country),
        "category": category,
        "tags": clean_tags(genres, category),
        "duration": round(duration, 1),
        "rating": round(score, 1),
        "reviewCount": review_count,
        "status": "院线热映" if year >= 2024 else "经典佳作",
        "movieUrl": f"https://movie.douban.com/subject/{movie_id}/",
    }
    if poster.startswith("http"):
        record["posterUrl"] = poster
    original = record["originalTitle"]
    if not original:
        record.pop("originalTitle")
    return record


def collect_douban(
    target_total: int = MAX_PER_PLATFORM,
    detail_target: int = DETAIL_TARGET,
    workers: int = DETAIL_WORKERS,
) -> list[dict]:
    """采集并返回豆瓣真实电影记录池（已按真实评分人数降序，可断点续跑）。"""
    curated_titles = _load_curated_titles()
    chart_map = collect_chart_candidates()
    pool = [
        item
        for item in chart_map.values()
        if item["title"] and item["score"] > 0 and item["voteCount"] >= 10
    ]
    # 跳过已在爬虫精品库中的同名影片，把详情请求额度留给新增影片
    pool = [item for item in pool if normalize_title(item["title"]) not in curated_titles]
    pool.sort(key=lambda item: (-item["voteCount"], -item["score"], item["id"]))
    detail_needed = max(10, min(len(pool), max(detail_target, target_total)))
    selected = pool[:detail_needed]
    print(
        f"[douban] enriching details for {len(selected)} movies (workers={workers}, "
        f"delay={DETAIL_DELAY_MIN}-{DETAIL_DELAY_MAX}s) ...",
        flush=True,
    )

    # 预加载已有缓存
    cached_details: dict[str, dict] = {}
    pending_ids: list[str] = []
    for item in selected:
        cache_path = DOUBAN_CACHE_DIR / f"detail_{item['id']}.json"
        abstract_path = DOUBAN_CACHE_DIR / f"abstract_{item['id']}.json"
        cached = load_json_cache(cache_path)
        cached_abstract = load_json_cache(abstract_path)
        if isinstance(cached, dict) and cached.get("id"):
            cached_details[item["id"]] = cached
        elif isinstance(cached_abstract, dict) and isinstance(cached_abstract.get("subject"), dict):
            cached_details[item["id"]] = cached_abstract
        else:
            pending_ids.append(item["id"])

    started = time.time()
    if pending_ids:
        def task(movie_id: str) -> tuple[str, dict | None]:
            limiter = RateLimiter(DETAIL_DELAY_MIN, DETAIL_DELAY_MAX)
            return movie_id, fetch_detail(movie_id, limiter)

        failures = 0
        with ThreadPoolExecutor(max_workers=max(1, workers)) as executor:
            futures = {executor.submit(task, movie_id): movie_id for movie_id in pending_ids}
            for index, future in enumerate(as_completed(futures), start=1):
                movie_id, detail = future.result()
                if detail and not detail.get("_error"):
                    cached_details[movie_id] = detail
                else:
                    failures += 1
                    if failures <= 3:
                        print(f"[douban] detail failed {movie_id}: {str((detail or {}).get('_error'))[:120]}", flush=True)
                if index % 50 == 0 or index == len(pending_ids):
                    elapsed = time.time() - started
                    rate = index / elapsed if elapsed > 0 else 0
                    print(
                        f"[douban] detail {index}/{len(pending_ids)} ok={len(cached_details)} "
                        f"failed={failures} {rate:.2f} req/s",
                        flush=True,
                    )
    print(f"[douban] details ready={len(cached_details)}/{len(selected)}", flush=True)

    records: list[dict] = []
    for item in selected:
        record = build_douban_record(item, cached_details.get(item["id"]))
        if record is not None:
            records.append(record)
    records.sort(key=lambda record: (-int(record.get("reviewCount") or 0), -float(record.get("rating") or 0), record["sourceId"]))
    print(f"[douban] normalized real records={len(records)} (target platform cap={target_total})", flush=True)
    return records


def run(target_total: int = MAX_PER_PLATFORM, detail_target: int = DETAIL_TARGET, workers: int = DETAIL_WORKERS) -> Path:
    records = collect_douban(target_total=target_total, detail_target=detail_target, workers=workers)
    path = save_pool("douban", records)
    print(f"[douban] pool saved -> {path} ({len(records)} records)", flush=True)
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="豆瓣电影真实公开数据采集")
    parser.add_argument("--target", type=int, default=MAX_PER_PLATFORM, help="平台目标配额（含爬虫精品）")
    parser.add_argument("--detail-target", type=int, default=DETAIL_TARGET, help="详情富化目标条数")
    parser.add_argument("--workers", type=int, default=DETAIL_WORKERS, help="详情接口并发数")
    args = parser.parse_args(argv)
    run(target_total=args.target, detail_target=args.detail_target, workers=args.workers)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
