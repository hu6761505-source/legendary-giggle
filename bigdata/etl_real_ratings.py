"""真实 4 列用户评分事实表 ETL（不生成随机假数据）。

双源真实数据汇聚：
  渠道 B：GroupLens MovieLens ml-latest-small 真实人类评分（0.5-5.0 → ×2 映射为 1-10 分），
          通过 links.csv 的 imdbId / tmdbId 与多平台电影维表对齐。
  渠道 A：豆瓣移动端公开「看过/评分」接口真实用户评分（5 星 → ×2 映射为 1-10 分），
          仅抓取免登录公开页面并本地缓存，节流 2 秒/次。

输出：
  bigdata/data/ratings.tsv      无表头 4 列：用户ID\t电影ID\t评分(1-10)\t评分时间(YYYY-MM-DD)
  bigdata/data/movies_dim.tsv   电影维表（含 M001 编号、IMDb/TMDb/MovieLens 映射与多平台属性）
  bigdata/data/etl_summary.json 采集与映射摘要
"""

from __future__ import annotations

import csv
import io
import json
import ssl
import time
import urllib.request
import zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
BIGDATA = ROOT / "bigdata"
RAW_DIR = BIGDATA / "raw"
CACHE_DIR = BIGDATA / "cache"
DATA_DIR = BIGDATA / "data"
ML_DIR = RAW_DIR / "ml-latest-small"
ML_EXTRACTED = ML_DIR / "ml-latest-small"
ML_ZIP = RAW_DIR / "ml-latest-small.zip"
ML_URL = "https://files.grouplens.org/datasets/movielens/ml-latest-small.zip"
MOVIES_JSON = ROOT / "public" / "data" / "movies.json"

UA_DESKTOP = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
UA_MOBILE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
)

# 渠道 A 抓取的头部高分电影（按当前数据集综合评分与评价人数选取）
DOUBAN_TOP_TITLES = [
    "肖申克的救赎", "霸王别姬", "控方证人", "阿甘正传", "泰坦尼克号",
    "美丽人生", "辛德勒的名单", "这个杀手不太冷", "盗梦空间", "星际穿越",
]
DOUBAN_PAGES = 2
DOUBAN_PAGE_SIZE = 50


def ensure_dirs() -> None:
    for directory in (RAW_DIR, CACHE_DIR / "douban", DATA_DIR):
        directory.mkdir(parents=True, exist_ok=True)


def http_get(url: str, headers: dict[str, str], timeout: float = 18.0) -> bytes:
    request = urllib.request.Request(url, headers=headers)
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
        return response.read()


def load_json(path: Path) -> object | None:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return None


def save_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------------------
# 电影维表与 IMDb / TMDb / MovieLens 映射
# ---------------------------------------------------------------------------


def resolve_imdb_id(title: str, year: int) -> str | None:
    """IMDb 公开搜索建议接口：按片名搜索并用上映年份校验，返回 tt 编号。"""
    url = f"https://v3.sg.media-imdb.com/suggestion/x/{quote(title)}.json?includeArtwork=true"
    try:
        raw = http_get(url, {"User-Agent": UA_DESKTOP, "Accept": "application/json"}, timeout=12.0)
        payload = json.loads(raw.decode("utf-8"))
    except Exception:
        return None
    items = payload.get("d") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return None
    best: tuple[int, str] | None = None
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        identifier = str(item.get("id") or "")
        kind = str(item.get("qid") or item.get("q") or "").lower()
        if not identifier.startswith("tt") or kind in {"tvseries", "tvepisode", "tvminiseries", "videogame"}:
            continue
        item_year = str(item.get("y") or "")
        score = 1 if index == 0 else 0
        if item_year == str(year):
            score += 6
        elif item_year.isdigit() and abs(int(item_year) - year) <= 1:
            score += 2
        if score > 0 and (best is None or score > best[0]):
            best = (score, identifier)
    return best[1] if best else None


def fetch_imdb_ids(movies: list[dict]) -> dict[str, str]:
    cache_path = CACHE_DIR / "imdb_ids.json"
    cached = load_json(cache_path) or {}
    mapping: dict[str, str] = dict(cached) if isinstance(cached, dict) else {}
    pending = [movie for movie in movies if not mapping.get(movie["id"])]
    if pending:
        print(f"[imdb] resolving {len(pending)} movie ids ...", flush=True)
        for index, movie in enumerate(pending, start=1):
            imdb_id = resolve_imdb_id(str(movie["title"]), int(movie.get("releaseYear") or 0))
            if imdb_id:
                mapping[str(movie["id"])] = imdb_id
            if index % 40 == 0:
                save_json(cache_path, mapping)
                print(f"[imdb] {index}/{len(pending)} resolved={len(mapping)}", flush=True)
            time.sleep(0.04)
        save_json(cache_path, mapping)
    return mapping


def ensure_movielens() -> Path:
    if not (ML_EXTRACTED / "ratings.csv").exists():
        if not ML_ZIP.exists() or ML_ZIP.stat().st_size < 100_000:
            print("[ml] downloading ml-latest-small.zip ...", flush=True)
            raw = http_get(ML_URL, {"User-Agent": UA_DESKTOP}, timeout=90.0)
            ML_ZIP.write_bytes(raw)
        with zipfile.ZipFile(ML_ZIP) as archive:
            archive.extractall(ML_DIR)
    csv_files = list(ML_DIR.rglob("ratings.csv"))
    if not csv_files:
        raise FileNotFoundError("MovieLens ratings.csv 解压失败")
    return csv_files[0].parent


def load_movielens_links(ml_dir: Path) -> tuple[dict[int, dict[str, str]], dict[int, str], dict[str, int]]:
    links_by_ml: dict[int, dict[str, str]] = {}
    imdb_to_ml: dict[str, int] = {}
    tmdb_to_ml: dict[str, int] = {}
    with (ml_dir / "links.csv").open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            ml_id = int(row["movieId"])
            imdb_id = f"tt{int(row['imdbId']):07d}" if row.get("imdbId") else ""
            tmdb_id = row.get("tmdbId", "").strip()
            links_by_ml[ml_id] = {"imdbId": imdb_id, "tmdbId": tmdb_id}
            if imdb_id:
                imdb_to_ml[imdb_id] = ml_id
            if tmdb_id:
                tmdb_to_ml[tmdb_id] = ml_id
    return links_by_ml, imdb_to_ml, tmdb_to_ml


def assign_dim_ids(movies: list[dict]) -> list[dict]:
    dim: list[dict] = []
    for index, movie in enumerate(movies, start=1):
        dim.append(
            {
                "movieId": f"M{index:03d}",
                "sourceId": movie["id"],
                "title": movie["title"],
                "director": movie["director"],
                "platform": movie["platform"],
                "regionGroup": movie["regionGroup"],
                "category": movie["category"],
                "releaseYear": movie["releaseYear"],
                "releaseMonth": movie["releaseMonth"],
                "country": movie["country"],
                "curatedRating": movie["rating"],
                "curatedReviewCount": movie["reviewCount"],
                "posterUrl": movie.get("posterUrl", ""),
            }
        )
    return dim


# ---------------------------------------------------------------------------
# 渠道 B：GroupLens 真实人类评分
# ---------------------------------------------------------------------------


def collect_movielens_ratings(
    movies: list[dict],
    dim: list[dict],
    imdb_map: dict[str, str],
    ml_dir: Path,
) -> tuple[list[tuple[str, str, int, str]], dict[int, int], dict[str, object]]:
    _links, imdb_to_ml, tmdb_to_ml = load_movielens_links(ml_dir)
    source_to_dim = {row["sourceId"]: row["movieId"] for row in dim}

    ml_to_movie: dict[int, str] = {}
    dim_to_ml: dict[str, int] = {}
    for movie in movies:
        dim_id = source_to_dim[movie["id"]]
        imdb_id = imdb_map.get(movie["id"], "")
        ml_id = imdb_to_ml.get(imdb_id) if imdb_id else None
        tmdb_id = str(movie.get("tmdbId") or "").strip()
        if ml_id is None and tmdb_id:
            ml_id = tmdb_to_ml.get(tmdb_id)
        if ml_id is not None:
            ml_to_movie[ml_id] = dim_id
            dim_to_ml[dim_id] = ml_id

    rows: list[tuple[str, str, int, str]] = []
    ml_rating_rows = 0
    with (ml_dir / "ratings.csv").open(encoding="utf-8", newline="") as handle:
        for record in csv.DictReader(handle):
            ml_rating_rows += 1
            ml_id = int(record["movieId"])
            dim_id = ml_to_movie.get(ml_id)
            if dim_id is None:
                continue
            rating = int(round(float(record["rating"]) * 2))
            if not 1 <= rating <= 10:
                continue
            timestamp = int(record["timestamp"])
            date_text = datetime.fromtimestamp(timestamp, tz=timezone.utc).strftime("%Y-%m-%d")
            user_id = f"U{int(record['userId']):05d}"
            rows.append((user_id, dim_id, rating, date_text))

    stats = {
        "sourceFile": "ml-latest-small/ratings.csv",
        "rawRatingsRows": ml_rating_rows,
        "matchedRatingsRows": len(rows),
        "matchedMovies": len(dim_to_ml),
        "mapping": "links.csv imdbId/tmdbId → 电影维表；0.5-5.0 星 ×2 映射为 1-10 分",
    }
    return rows, dim_to_ml, stats


# ---------------------------------------------------------------------------
# 渠道 A：豆瓣公开真实评分（移动端公开接口 + 本地缓存）
# ---------------------------------------------------------------------------


def load_douban_subject_cache() -> dict[str, str]:
    cache_path = CACHE_DIR / "douban_subjects.json"
    cached = load_json(cache_path)
    return dict(cached) if isinstance(cached, dict) else {}


def resolve_douban_subject(title: str, director: str, year: int, cache: dict[str, str]) -> str | None:
    if cache.get(title):
        return cache[title]
    url = (
        "https://m.douban.com/rexxar/api/v2/search/subjects?q="
        f"{quote(title)}&type=movie"
    )
    headers = {"User-Agent": UA_MOBILE, "Referer": "https://m.douban.com/search/"}
    for attempt in range(2):
        try:
            payload = json.loads(http_get(url, headers, timeout=14.0).decode("utf-8"))
            items = ((payload.get("subjects") or {}).get("items") or []) if isinstance(payload, dict) else []
            best: tuple[int, str] | None = None
            for item in items:
                target = item.get("target") if isinstance(item, dict) else None
                if not isinstance(target, dict):
                    continue
                subject_id = str(target.get("id") or "")
                name = str(target.get("title") or "")
                if not subject_id or name != title:
                    continue
                score = 2
                if str(target.get("year") or "") == str(year):
                    score += 4
                subtitle = str(target.get("card_subtitle") or "")
                if director and director.split("、")[0].split(",")[0][:4] in subtitle:
                    score += 2
                if best is None or score > best[0]:
                    best = (score, subject_id)
            if best:
                cache[title] = best[1]
                save_json(CACHE_DIR / "douban_subjects.json", cache)
                return best[1]
            if items:
                return None
            time.sleep(8 + attempt * 6)
        except Exception:
            time.sleep(4 + attempt * 3)
    return None


def fetch_douban_interests(subject_id: str, page: int) -> dict | None:
    cache_path = CACHE_DIR / "douban" / f"{subject_id}_p{page}.json"
    cached = load_json(cache_path)
    if isinstance(cached, dict) and isinstance(cached.get("interests"), list):
        return cached
    url = (
        f"https://m.douban.com/rexxar/api/v2/movie/{subject_id}/interests"
        f"?count={DOUBAN_PAGE_SIZE}&start={page * DOUBAN_PAGE_SIZE}&order_by=hot"
    )
    headers = {
        "User-Agent": UA_MOBILE,
        "Referer": f"https://m.douban.com/movie/subject/{subject_id}/",
        "Accept": "application/json, text/plain, */*",
    }
    for attempt in range(2):
        try:
            payload = json.loads(http_get(url, headers, timeout=15.0).decode("utf-8"))
            if isinstance(payload, dict) and isinstance(payload.get("interests"), list) and payload["interests"]:
                save_json(cache_path, payload)
                return payload
            time.sleep(10 + attempt * 8)
        except Exception:
            time.sleep(5 + attempt * 4)
    return None


def collect_douban_ratings(movies: list[dict], dim: list[dict]) -> tuple[list[tuple[str, str, int, str]], dict[str, object]]:
    source_to_dim = {row["sourceId"]: row for row in dim}
    by_title = {movie["title"]: movie for movie in movies}
    subject_cache = load_douban_subject_cache()
    rows: list[tuple[str, str, int, str]] = []
    seen: set[tuple[str, str]] = set()
    movie_stats: list[dict] = []
    request_count = 0

    for title in DOUBAN_TOP_TITLES:
        movie = by_title.get(title)
        if not movie:
            continue
        dim_row = source_to_dim[movie["id"]]
        subject_id = resolve_douban_subject(
            title, str(movie.get("director") or ""), int(movie.get("releaseYear") or 0), subject_cache
        )
        if not subject_id:
            movie_stats.append({"title": title, "subjectId": None, "fetched": 0})
            continue
        collected = 0
        for page in range(DOUBAN_PAGES):
            payload = fetch_douban_interests(subject_id, page)
            request_count += 1
            if not payload:
                continue
            for interest in payload.get("interests", []):
                user = interest.get("user") if isinstance(interest, dict) else None
                rating_obj = interest.get("rating") if isinstance(interest, dict) else None
                if not isinstance(user, dict) or not isinstance(rating_obj, dict):
                    continue
                stars = rating_obj.get("value")
                if not isinstance(stars, (int, float)):
                    continue
                rating = int(round(float(stars) * 2))
                if not 1 <= rating <= 10:
                    continue
                uid = str(user.get("id") or "").strip()
                created = str(interest.get("create_time") or "")
                date_text = created[:10]
                if not uid or len(date_text) != 10:
                    continue
                user_key = f"DB{uid}"
                key = (user_key, dim_row["movieId"])
                if key in seen:
                    continue
                seen.add(key)
                rows.append((user_key, dim_row["movieId"], rating, date_text))
                collected += 1
            time.sleep(2.0)
        movie_stats.append({"title": title, "subjectId": subject_id, "fetched": collected})

    stats = {
        "source": "豆瓣移动端公开接口 /rexxar/api/v2/movie/{id}/interests（免登录公开真实评分）",
        "conversion": "5 星制用户评分 ×2 映射为 1-10 分；评分日期取 create_time 前 10 位",
        "movies": movie_stats,
        "matchedRatingsRows": len(rows),
        "apiRequestsThisRun": request_count,
    }
    return rows, stats


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def write_tsv(path: Path, header: list[str] | None, rows: list[list[object]]) -> None:
    lines: list[str] = []
    if header:
        lines.append("\t".join(header))
    for row in rows:
        lines.append("\t".join(str(cell) for cell in row))
    path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def main() -> None:
    ensure_dirs()
    movies = json.loads(MOVIES_JSON.read_text(encoding="utf-8"))
    print(f"[etl] movies={len(movies)}", flush=True)
    dim = assign_dim_ids(movies)
    imdb_map = fetch_imdb_ids(movies)
    print(f"[etl] imdb ids resolved={len(imdb_map)}/{len(movies)}", flush=True)

    ml_dir = ensure_movielens()
    rows_ml, dim_to_ml, ml_stats = collect_movielens_ratings(movies, dim, imdb_map, ml_dir)
    print(f"[etl] channel B MovieLens rows={len(rows_ml)} matchedMovies={len(dim_to_ml)}", flush=True)

    rows_douban, douban_stats = collect_douban_ratings(movies, dim)
    print(f"[etl] channel A Douban rows={len(rows_douban)}", flush=True)

    # 去重：(用户ID, 电影ID) 保留首次出现；合并两渠道
    merged: dict[tuple[str, str], tuple[str, str, int, str]] = {}
    for row in rows_ml + rows_douban:
        key = (row[0], row[1])
        if key not in merged:
            merged[key] = row
    rows = sorted(merged.values(), key=lambda item: (item[1], item[3], item[0]))
    write_tsv(DATA_DIR / "ratings.tsv", None, [list(row) for row in rows])

    # 维表：补充 imdb/tmdb/ml 映射列
    dim_header = [
        "movie_id", "source_movie_id", "title", "director", "platform", "region_group",
        "category", "release_year", "release_month", "country", "curated_rating",
        "curated_review_count", "imdb_id", "tmdb_id", "ml_movie_id", "poster_url",
    ]
    dim_rows: list[list[object]] = []
    for movie, row in zip(movies, dim):
        dim_rows.append([
            row["movieId"], row["sourceId"], row["title"], row["director"], row["platform"],
            row["regionGroup"], row["category"], row["releaseYear"], row["releaseMonth"],
            row["country"], row["curatedRating"], row["curatedReviewCount"],
            imdb_map.get(movie["id"], ""), str(movie.get("tmdbId") or ""),
            dim_to_ml.get(row["movieId"], ""), row["posterUrl"],
        ])
    write_tsv(DATA_DIR / "movies_dim.tsv", dim_header, dim_rows)

    counts = Counter(row[1] for row in rows)
    cold = [
        {"movieId": row["movieId"], "title": row["title"], "ratingCount": counts.get(row["movieId"], 0)}
        for row in dim
        if counts.get(row["movieId"], 0) < 10
    ]
    summary = {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "moviesDimRows": len(dim),
        "ratingsRows": len(rows),
        "distinctMoviesInFact": len(counts),
        "coldMoviesUnder10": len(cold),
        "channels": {
            "movielens": ml_stats,
            "douban": douban_stats,
        },
        "ratingDistribution": dict(sorted(Counter(row[2] for row in rows).items())),
        "dateRange": {
            "min": min((row[3] for row in rows), default=""),
            "max": max((row[3] for row in rows), default=""),
        },
    }
    save_json(DATA_DIR / "etl_summary.json", summary)
    print(
        f"[etl] done: ratings.tsv rows={len(rows)}, dim rows={len(dim)}, "
        f"distinct movies={len(counts)}, cold(<10)={len(cold)}",
        flush=True,
    )
    print(f"[etl] rating distribution={summary['ratingDistribution']}", flush=True)


if __name__ == "__main__":
    main()
