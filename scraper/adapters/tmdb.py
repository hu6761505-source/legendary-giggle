"""TMDb 真实电影元数据采集适配器。

真实来源组合：
  1. MovieLens 32M 官方 ``links.csv`` 中的真实 ``tmdbId`` / ``imdbId`` 映射；
  2. 公开开源真实 TMDb 元数据快照（``TMDB_movie_dataset_v11.csv``，含真实评分 / 评分人数 /
     上映日期 / 片长 / 类型 / 制片国家 / 海报路径），按真实 ``tmdbId`` 精确关联；
  3. 真实海报统一拼接 TMDb 官方 CDN 前缀 ``https://image.tmdb.org/t/p/w342/{poster_path}``。

严格只保留 links.csv 中真实存在的 tmdbId，绝不生成虚构条目或伪造字段。
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import ssl
import sys
import time
import urllib.request
import zipfile
from collections import defaultdict
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scraper.adapters.base import (  # noqa: E402
    LAYERED_CACHE_DIR,
    category_from_genres,
    clean_tags,
    normalize_country,
    parse_float,
    parse_int,
    region_group_of,
    save_json_cache,
    save_pool,
)
from scraper.config import MAX_PER_PLATFORM, PROJECT_ROOT  # noqa: E402

RAW_DIR = PROJECT_ROOT / "bigdata" / "raw"
TMDB_RAW_DIR = RAW_DIR / "tmdb"
V11_CSV = TMDB_RAW_DIR / "TMDB_movie_dataset_v11.csv"
ALL_10K_CSV = TMDB_RAW_DIR / "TMDB_10k_movies.csv"
ML_ZIP = RAW_DIR / "ml-32m.zip"
TMDB_IMDB_META = LAYERED_CACHE_DIR / "tmdb_imdb_meta.json"

V11_URL = (
    "https://huggingface.co/datasets/ada-datadruids/full_tmdb_movies_dataset/"
    "resolve/main/TMDB_movie_dataset_v11.csv"
)
ALL_10K_URL = "https://huggingface.co/datasets/bloc4488/TMDB-all-movies/resolve/main/TMDB_10k_movies.csv"
POSTER_PREFIX = "https://image.tmdb.org/t/p/w342"

GENRE_ZH = {
    "Action": "动作", "Adventure": "冒险", "Animation": "动画", "Comedy": "喜剧",
    "Crime": "犯罪", "Documentary": "纪录片", "Drama": "剧情", "Family": "家庭",
    "Fantasy": "奇幻", "History": "历史", "Horror": "恐怖", "Music": "音乐",
    "Mystery": "悬疑", "Romance": "爱情", "Science Fiction": "科幻", "TV Movie": "电视电影",
    "Thriller": "惊悚", "War": "战争", "Western": "西部",
}

COUNTRY_ZH = {
    "United States of America": "美国", "United States": "美国", "USA": "美国",
    "China": "中国大陆", "Hong Kong": "中国香港", "Taiwan": "中国台湾",
    "Macao": "中国澳门", "Singapore": "新加坡",
    "Japan": "日本", "South Korea": "韩国", "North Korea": "朝鲜",
    "United Kingdom": "英国", "France": "法国", "Germany": "德国", "West Germany": "德国",
    "Italy": "意大利", "Spain": "西班牙", "Canada": "加拿大", "Australia": "澳大利亚",
    "Ireland": "爱尔兰", "Denmark": "丹麦", "Sweden": "瑞典", "Poland": "波兰",
    "Russia": "俄罗斯", "Soviet Union": "俄罗斯", "Belgium": "比利时", "Netherlands": "荷兰",
    "Switzerland": "瑞士", "Austria": "奥地利", "Czech Republic": "捷克",
    "Czechoslovakia": "捷克", "Hungary": "匈牙利", "Portugal": "葡萄牙", "Greece": "希腊",
    "Norway": "挪威", "Finland": "芬兰", "Iceland": "冰岛", "Romania": "罗马尼亚",
    "Bulgaria": "保加利亚", "Ukraine": "乌克兰", "Croatia": "克罗地亚", "Serbia": "塞尔维亚",
    "Yugoslavia": "塞尔维亚", "Slovenia": "斯洛文尼亚", "Slovakia": "斯洛伐克",
    "Estonia": "爱沙尼亚", "Latvia": "拉脱维亚", "Lithuania": "立陶宛", "Luxembourg": "卢森堡",
    "Malta": "马耳他", "Cyprus": "塞浦路斯", "Belarus": "白俄罗斯", "Albania": "阿尔巴尼亚",
    "Bosnia and Herzegovina": "波黑", "North Macedonia": "北马其顿",
    "India": "印度", "Thailand": "泰国", "Iran": "伊朗", "Turkey": "土耳其",
    "Brazil": "巴西", "Mexico": "墨西哥", "Argentina": "阿根廷", "New Zealand": "新西兰",
    "Lebanon": "黎巴嫩", "Indonesia": "印度尼西亚", "Malaysia": "马来西亚",
    "Philippines": "菲律宾", "Vietnam": "越南", "Pakistan": "巴基斯坦",
    "Bangladesh": "孟加拉国", "Sri Lanka": "斯里兰卡", "Nepal": "尼泊尔",
    "Chile": "智利", "Colombia": "哥伦比亚", "Peru": "秘鲁", "Cuba": "古巴",
    "Uruguay": "乌拉圭", "Venezuela": "委内瑞拉", "South Africa": "南非", "Egypt": "埃及",
    "Nigeria": "尼日利亚", "Morocco": "摩洛哥", "Tunisia": "突尼斯", "Algeria": "阿尔及利亚",
    "Israel": "以色列", "Saudi Arabia": "沙特阿拉伯", "United Arab Emirates": "阿联酋",
    "Qatar": "卡塔尔", "Jordan": "约旦", "Kuwait": "科威特", "Georgia": "格鲁吉亚",
    "Armenia": "亚美尼亚", "Azerbaijan": "阿塞拜疆", "Kazakhstan": "哈萨克斯坦",
    "Uzbekistan": "乌兹别克斯坦", "Mongolia": "蒙古", "Cambodia": "柬埔寨",
    "Myanmar": "缅甸", "Laos": "老挝", "Brunei": "文莱",
}

POOL_TARGET = 3600
PER_DECADE_CAP = 520


def translate_country(raw: str) -> str:
    for part in str(raw or "").replace("/", ",").split(","):
        name = part.strip()
        if not name:
            continue
        mapped = COUNTRY_ZH.get(name)
        if mapped:
            return mapped
        zh = normalize_country(name)
        if zh:
            return zh
    return "其他"


def _download(url: str, dest: Path, timeout: float = 120.0) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response, tmp.open("wb") as out:
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)
    tmp.replace(dest)


def ensure_raw_files() -> None:
    if not V11_CSV.exists() or V11_CSV.stat().st_size < 300_000_000:
        print(f"[tmdb] downloading open TMDb dataset -> {V11_CSV.name} ...", flush=True)
        _download(V11_URL, V11_CSV)
    if not ALL_10K_CSV.exists() or ALL_10K_CSV.stat().st_size < 1_000_000:
        try:
            _download(ALL_10K_URL, ALL_10K_CSV, timeout=60.0)
        except Exception as error:  # noqa: BLE001 - 导演补充表为可选
            print(f"[tmdb] optional 10k director csv unavailable: {error}", flush=True)


def load_links() -> tuple[dict[str, dict], dict[str, int]]:
    """读取 ml-32m links.csv，返回 tmdbId → {mlId, imdbId} 与 tmdbId → mlId。"""
    if not ML_ZIP.exists():
        raise RuntimeError(f"缺少真实 MovieLens 压缩包：{ML_ZIP}")
    tmdb_links: dict[str, dict] = {}
    tmdb_to_ml: dict[str, int] = {}
    with zipfile.ZipFile(ML_ZIP) as archive:
        member = next(
            (
                name
                for name in archive.namelist()
                if name.endswith("/links.csv") or name == "links.csv"
            ),
            None,
        )
        if member is None:
            raise RuntimeError("ml-32m.zip 中未找到 links.csv")
        with io.TextIOWrapper(archive.open(member), encoding="utf-8", newline="") as handle:
            header = handle.readline()
            if not header.lower().startswith("movieid"):
                handle.seek(0)
            for line in handle:
                parts = line.strip().split(",")
                if len(parts) < 3:
                    continue
                try:
                    ml_id = int(parts[0])
                    tmdb_id = str(int(float(parts[2])))
                except (ValueError, TypeError):
                    continue
                imdb_raw = parts[1].strip()
                imdb_id = ""
                if imdb_raw:
                    try:
                        imdb_id = f"tt{int(float(imdb_raw)):07d}"
                    except ValueError:
                        imdb_id = imdb_raw if imdb_raw.startswith("tt") else ""
                tmdb_links[tmdb_id] = {"mlId": ml_id, "imdbId": imdb_id}
                tmdb_to_ml[tmdb_id] = ml_id
    return tmdb_links, tmdb_to_ml


def load_director_map() -> dict[str, str]:
    """公开 TMDb 电影数据表中的真实导演字段（可选补充）。"""
    if not ALL_10K_CSV.exists():
        return {}
    directors: dict[str, str] = {}
    try:
        with ALL_10K_CSV.open(encoding="utf-8", errors="replace", newline="") as handle:
            reader = csv.DictReader(handle)
            for row in reader:
                movie_id = str(row.get("id") or row.get("tmdb_id") or "").strip()
                director = str(row.get("director") or "").strip()
                if movie_id and director:
                    directors[movie_id] = director
    except (OSError, csv.Error):
        return {}
    return directors


def normalize_genres(raw: str) -> list[str]:
    result: list[str] = []
    for part in str(raw or "").replace("|", ",").split(","):
        name = part.strip()
        if not name:
            continue
        zh = GENRE_ZH.get(name)
        if zh and zh not in result:
            result.append(zh)
    return result


def collect_tmdb(pool_target: int = POOL_TARGET) -> tuple[list[dict], dict]:
    ensure_raw_files()
    tmdb_links, tmdb_to_ml = load_links()
    directors = load_director_map()
    print(f"[tmdb] links tmdbId={len(tmdb_to_ml):,}; scanning {V11_CSV.name} ...", flush=True)

    candidates: list[tuple] = []
    imdb_meta: dict[str, list] = {}
    scanned = 0
    matched = 0
    started = time.time()
    with V11_CSV.open(encoding="utf-8", errors="replace", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            scanned += 1
            tmdb_id = str(row.get("id") or "").strip()
            link = tmdb_links.get(tmdb_id)
            if link is None:
                continue
            if str(row.get("adult") or "").strip().lower() == "true":
                continue
            title = str(row.get("title") or row.get("original_title") or "").strip()
            release_date = str(row.get("release_date") or "").strip()
            year = parse_int(release_date[:4]) if len(release_date) >= 4 else 0
            runtime = parse_int(row.get("runtime"))
            vote_avg = parse_float(row.get("vote_average"))
            vote_count = parse_int(row.get("vote_count"))
            if not title or not (1888 <= year <= 2026) or not (20 <= runtime <= 400):
                continue
            if vote_avg <= 0 or vote_count < 10:
                continue
            country_raw = str(row.get("production_countries") or "").strip()
            country = translate_country(country_raw) if country_raw else "其他"
            imdb_id = str(row.get("imdb_id") or "").strip()
            if not imdb_id.startswith("tt"):
                imdb_id = link.get("imdbId") or ""
            # 供 IMDb 分层抽样与 MovieLens 片长补齐使用的真实 TMDb 元数据
            if imdb_id:
                imdb_meta[imdb_id] = [
                    country, runtime, tmdb_id, year, round(vote_avg, 3), vote_count,
                ]
            poster_path = str(row.get("poster_path") or "").strip()
            if not poster_path:
                continue
            genre_names = normalize_genres(str(row.get("genres") or ""))
            matched += 1
            candidates.append(
                (
                    tmdb_id,
                    title,
                    str(row.get("original_title") or title).strip(),
                    release_date,
                    year,
                    runtime,
                    genre_names,
                    country,
                    round(vote_avg, 3),
                    vote_count,
                    parse_float(row.get("popularity")),
                    poster_path,
                    imdb_id,
                    link.get("mlId"),
                )
            )
            if scanned % 300_000 == 0:
                print(
                    f"[tmdb] scanned {scanned:,} rows · matched {matched:,} · {time.time() - started:.0f}s",
                    flush=True,
                )

    print(
        f"[tmdb] scan done rows={scanned:,} matched_with_poster={matched:,} "
        f"imdb_meta={len(imdb_meta):,} in {time.time() - started:.0f}s",
        flush=True,
    )

    # 按年代分层优先保留高热度影片，避免全部集中在近年
    by_decade: dict[int, list[tuple]] = defaultdict(list)
    for item in candidates:
        year = item[4]
        bucket = max(1920, min(2020, (year // 10) * 10))
        by_decade[bucket].append(item)
    selected_ids: set[str] = set()
    selected: list[tuple] = []
    for bucket in sorted(by_decade):
        items = sorted(by_decade[bucket], key=lambda x: (-x[9], -x[10], x[0]))
        for item in items[:PER_DECADE_CAP]:
            if item[0] not in selected_ids:
                selected_ids.add(item[0])
                selected.append(item)
    if len(selected) < pool_target:
        rest = sorted(candidates, key=lambda x: (-x[9], -x[10], x[0]))
        for item in rest:
            if len(selected) >= pool_target:
                break
            if item[0] not in selected_ids:
                selected_ids.add(item[0])
                selected.append(item)
    print(f"[tmdb] selected candidate pool={len(selected):,}", flush=True)

    records: list[dict] = []
    for item in selected:
        (
            tmdb_id, title, original_title, release_date, year, runtime,
            genre_names, country, vote_avg, vote_count, _popularity, poster_path,
            imdb_id, _ml_id,
        ) = item
        category = category_from_genres(genre_names)
        month_match = release_date[5:7] if len(release_date) >= 7 and release_date[5:7].isdigit() else "01"
        record = {
            "platform": "TMDb",
            "sourceId": tmdb_id,
            "title": title,
            "originalTitle": original_title,
            "director": directors.get(tmdb_id, "未署名导演"),
            "releaseYear": year,
            "releaseMonth": f"{year}-{int(month_match):02d}",
            "country": country,
            "regionGroup": region_group_of(country),
            "category": category,
            "tags": clean_tags(genre_names, category),
            "duration": float(runtime),
            "rating": round(vote_avg, 1),
            "reviewCount": vote_count,
            "status": "院线热映" if year >= 2024 else "经典佳作",
            "posterUrl": f"{POSTER_PREFIX}{poster_path}",
        }
        if imdb_id.startswith("tt"):
            record["imdbId"] = imdb_id
        records.append(record)
    records.sort(key=lambda r: (-int(r["reviewCount"]), -float(r["rating"]), r["sourceId"]))
    save_json_cache(TMDB_IMDB_META, imdb_meta)
    print(f"[tmdb] normalized real records={len(records):,} · tmdb_imdb_meta saved", flush=True)
    return records, imdb_meta


def run(target_total: int = MAX_PER_PLATFORM, pool_target: int = POOL_TARGET) -> Path:
    records, _meta = collect_tmdb(pool_target=pool_target)
    path = save_pool("tmdb", records)
    print(f"[tmdb] pool saved -> {path} ({len(records)} records, platform cap={target_total})", flush=True)
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="TMDb 真实公开元数据采集")
    parser.add_argument("--target", type=int, default=MAX_PER_PLATFORM)
    parser.add_argument("--pool", type=int, default=POOL_TARGET)
    args = parser.parse_args(argv)
    run(target_total=args.target, pool_target=args.pool)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
