"""猫眼电影公开榜单 / 详情真实采集适配器（热映榜、待映期待榜、经典搜索）。

数据来源均为猫眼移动端公开免登录接口：
  - ``https://m.maoyan.com/ajax/movieOnInfoList``：正在热映榜；
  - ``https://m.maoyan.com/ajax/comingList``：即将上映 / 期待榜；
  - ``https://m.maoyan.com/ajax/search``：经典影片口碑检索（按公开片名检索）；
  - ``https://m.maoyan.com/ajax/detailmovie``：真实详情（评分 sc、评分人数 snum、
    想看人数 wish、片长 dur、导演、类型、制片地区、海报、历史上映日期 frt）。

每次抓取结果通过 ``scraper/master_pool.py`` 增量写入 ``scraper/master_pool.jsonl``，
多次运行累积去重；严格保留真实字段，零虚构。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scraper.adapters.base import (  # noqa: E402
    LAYERED_CACHE_DIR,
    UA_MOBILE,
    RateLimiter,
    category_from_genres,
    clean_tags,
    http_get,
    load_json_cache,
    normalize_country,
    parse_float,
    parse_int,
    region_group_of,
    save_json_cache,
    save_pool,
)
from scraper.config import MAX_PER_PLATFORM  # noqa: E402
from scraper.master_pool import export_platform, upsert_records  # noqa: E402

MAOYAN_CACHE_DIR = LAYERED_CACHE_DIR / "maoyan"
NOW_URL = "https://m.maoyan.com/ajax/movieOnInfoList?token="
COMING_URL = "https://m.maoyan.com/ajax/comingList?token=&limit=60&movieIds="
SEARCH_URL = "https://m.maoyan.com/ajax/search?kw={kw}&cityId=1&stype=-1"
DETAIL_URL = "https://m.maoyan.com/ajax/detailmovie?movieId={movie_id}"

DELAY_MIN = 1.2
DELAY_MAX = 2.0
WORKERS = 3
RETRIES = 3

# 经典高分 / 口碑影片检索词（用于触发猫眼公开搜索接口，结果全部真实入库主池）
CLASSIC_QUERIES = [
    "肖申克的救赎", "霸王别姬", "阿甘正传", "泰坦尼克号", "这个杀手不太冷",
    "千与千寻", "盗梦空间", "星际穿越", "楚门的世界", "大话西游",
    "活着", "无间道", "让子弹飞", "我不是药神", "流浪地球",
    "教父", "辛德勒的名单", "美丽人生", "海上钢琴师", "三傻大闹宝莱坞",
    "疯狂动物城", "寻梦环游记", "摔跤吧！爸爸", "哪吒之魔童降世", "战狼2",
]


def fetch_json(url: str, limiter: RateLimiter, cache_name: str) -> dict | None:
    cache_path = MAOYAN_CACHE_DIR / cache_name
    cached = load_json_cache(cache_path)
    if isinstance(cached, dict):
        return cached
    headers = {"User-Agent": UA_MOBILE, "Referer": "https://m.maoyan.com/"}
    last_error: Exception | None = None
    for attempt in range(RETRIES):
        limiter.wait()
        try:
            raw = http_get(url, headers=headers, timeout=20.0, retries=1)
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            if isinstance(payload, dict):
                save_json_cache(cache_path, payload)
                return payload
            raise ValueError("not a json object")
        except Exception as error:  # noqa: BLE001
            last_error = error
            time.sleep(1.0 * (attempt + 1))
    print(f"[maoyan] request failed {cache_name}: {last_error}", flush=True)
    return None


def parse_year_month(detail: dict) -> tuple[int, str]:
    """从真实历史上映日期 frt 取最早年份与月份（避免重映日期覆盖原始年份）。"""
    frt = str(detail.get("frt") or "")
    candidates: list[tuple[int, int]] = []
    for part in frt.split(","):
        match = re.match(r"(\d{4})-(\d{2})", part.strip())
        if match:
            year, month = int(match.group(1)), int(match.group(2))
            if 1888 <= year <= 2026 and 1 <= month <= 12:
                candidates.append((year, month))
    if not candidates:
        match = re.match(r"(\d{4})-(\d{2})", str(detail.get("rt") or ""))
        if match:
            year, month = int(match.group(1)), int(match.group(2))
            if 1888 <= year <= 2026 and 1 <= month <= 12:
                candidates.append((year, month))
    if not candidates:
        return 0, ""
    year, month = min(candidates)
    return year, f"{year}-{month:02d}"


def build_maoyan_record(detail: dict) -> dict | None:
    movie_id = str(detail.get("id") or "").strip()
    title = str(detail.get("nm") or "").strip()
    if not movie_id or not title:
        return None
    score = parse_float(detail.get("sc"))
    review_count = parse_int(detail.get("snum"))
    if not (0 < score <= 10) or review_count < 10:
        return None
    duration = parse_int(detail.get("dur"))
    if not 5 <= duration <= 400:
        return None
    year, month = parse_year_month(detail)
    if not year:
        return None
    genres = [g.strip() for g in re.split(r"[,，/]", str(detail.get("cat") or "")) if g.strip()]
    category = category_from_genres(genres)
    country = normalize_country(detail.get("src")) or "其他"
    director = str(detail.get("dir") or "").strip()
    director = re.sub(r"[,，/]+", "、", director) if director else "未署名导演"
    record = {
        "platform": "猫眼电影",
        "sourceId": movie_id,
        "title": title,
        "originalTitle": str(detail.get("enm") or "").strip(),
        "director": director,
        "releaseYear": year,
        "releaseMonth": month,
        "country": country,
        "regionGroup": region_group_of(country),
        "category": category,
        "tags": clean_tags(genres, category),
        "duration": float(duration),
        "rating": round(score, 1),
        "reviewCount": review_count,
        "wishCount": parse_int(detail.get("wish")),
        "status": "院线热映" if year >= 2024 else "经典佳作",
        "posterUrl": str(detail.get("img") or "").strip(),
        "movieUrl": f"https://maoyan.com/films/{movie_id}",
    }
    if not record["originalTitle"]:
        record.pop("originalTitle")
    if not str(record["posterUrl"]).startswith("http"):
        record.pop("posterUrl")
    return record


def fetch_detail(movie_id: str, limiter: RateLimiter) -> dict | None:
    payload = fetch_json(DETAIL_URL.format(movie_id=movie_id), limiter, f"detail_{movie_id}.json")
    if not payload:
        return None
    detail = payload.get("detailMovie") if isinstance(payload.get("detailMovie"), dict) else None
    if detail and not detail.get("id"):
        detail["id"] = parse_int(movie_id)
    return detail


def collect_maoyan(workers: int = WORKERS, include_classic: bool = True) -> list[dict]:
    MAOYAN_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    limiter = RateLimiter(DELAY_MIN, DELAY_MAX)
    movie_ids: list[str] = []
    seen_ids: set[str] = set()

    now_payload = fetch_json(NOW_URL, limiter, "list_now.json")
    if now_payload:
        for item in now_payload.get("movieList") or []:
            mid = str(item.get("id") or "")
            if mid and mid not in seen_ids:
                seen_ids.add(mid)
                movie_ids.append(mid)
        for mid in now_payload.get("movieIds") or []:
            mid = str(mid)
            if mid and mid not in seen_ids:
                seen_ids.add(mid)
                movie_ids.append(mid)
        print(f"[maoyan] now playing ids={len(movie_ids)}", flush=True)

    coming_payload = fetch_json(COMING_URL, limiter, "list_coming.json")
    if coming_payload:
        added = 0
        for item in coming_payload.get("coming") or []:
            mid = str(item.get("id") or "")
            if mid and mid not in seen_ids:
                seen_ids.add(mid)
                movie_ids.append(mid)
                added += 1
        for mid in coming_payload.get("movieIds") or []:
            mid = str(mid)
            if mid and mid not in seen_ids:
                seen_ids.add(mid)
                movie_ids.append(mid)
                added += 1
        print(f"[maoyan] coming list added={added}, total ids={len(movie_ids)}", flush=True)

    if include_classic:
        for query in CLASSIC_QUERIES:
            payload = fetch_json(
                SEARCH_URL.format(kw=urllib.parse.quote(query)),
                limiter,
                f"search_{re.sub(r'[^0-9a-zA-Z\u4e00-\u9fff]+', '_', query)}.json",
            )
            movies = ((payload or {}).get("movies") or {}).get("list") or []
            for item in movies[:2]:
                mid = str(item.get("id") or "")
                if mid and mid not in seen_ids and str(item.get("nm") or "") == query:
                    seen_ids.add(mid)
                    movie_ids.append(mid)
        print(f"[maoyan] after classic search total ids={len(movie_ids)}", flush=True)

    # 详情富化（真实评分人数 snum / 历史上映日期 / 导演等）
    details: dict[str, dict] = {}
    pending = []
    for mid in movie_ids:
        cache_path = MAOYAN_CACHE_DIR / f"detail_{mid}.json"
        cached = load_json_cache(cache_path)
        if isinstance(cached, dict) and isinstance(cached.get("detailMovie"), dict):
            details[mid] = cached["detailMovie"]
        else:
            pending.append(mid)
    print(f"[maoyan] fetching details pending={len(pending)} (workers={workers}) ...", flush=True)
    if pending:
        def task(movie_id: str) -> tuple[str, dict | None]:
            return movie_id, fetch_detail(movie_id, RateLimiter(DELAY_MIN, DELAY_MAX))

        started = time.time()
        with ThreadPoolExecutor(max_workers=max(1, workers)) as executor:
            futures = {executor.submit(task, mid): mid for mid in pending}
            for index, future in enumerate(as_completed(futures), start=1):
                mid, detail = future.result()
                if detail:
                    details[mid] = detail
                if index % 40 == 0 or index == len(pending):
                    print(
                        f"[maoyan] detail {index}/{len(pending)} elapsed={time.time() - started:.0f}s",
                        flush=True,
                    )

    records: list[dict] = []
    for mid in movie_ids:
        detail = details.get(mid)
        if not detail:
            continue
        record = build_maoyan_record(detail)
        if record:
            records.append(record)
    records.sort(key=lambda r: (-int(r.get("reviewCount") or 0), r["sourceId"]))
    print(f"[maoyan] normalized real records={len(records)} (cap={MAX_PER_PLATFORM})", flush=True)
    return records


def run(workers: int = WORKERS, include_classic: bool = True) -> Path:
    records = collect_maoyan(workers=workers, include_classic=include_classic)
    added, updated = upsert_records(records)
    total = len(export_platform("猫眼电影"))
    print(f"[maoyan] master_pool upsert added={added} updated={updated}; platform total={total}", flush=True)
    merged = export_platform("猫眼电影")
    merged.sort(key=lambda r: (-int(r.get("reviewCount") or 0), str(r.get("sourceId") or "")))
    path = save_pool("maoyan", merged)
    print(f"[maoyan] pool saved -> {path} ({len(merged)} records)", flush=True)
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="猫眼电影公开榜单真实采集")
    parser.add_argument("--workers", type=int, default=WORKERS)
    parser.add_argument("--no-classic", action="store_true")
    args = parser.parse_args(argv)
    run(workers=args.workers, include_classic=not args.no_classic)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
