"""真实 4 列用户评分事实表 ETL（GroupLens 千万级真实评分，不生成随机假数据）。

数据源优先级（自动降级）：
  1. MovieLens ml-32m.zip（约 3,200 万条真实评分 / 20 万用户 / 8.7 万部电影）
  2. MovieLens ml-25m.zip
  3. MovieLens ml-10m.zip

处理流程：
  - 使用 zipfile + io.TextIOWrapper 流式逐行遍历全量 ratings.csv（不一次性读入内存）；
  - 对全量 8 万+ 部电影聚合真实 ratingCount 与 sum/avgRating（0.5-5.0 星 ×2 → 1-10 分）；
  - 严禁提前 Inner Join 截断：全量日志全部进入聚合，仅按 links.csv（imdbId/tmdbId）与
    中英文片名 + 年份，将 292 部精品维表电影映射到全量统计；
  - 写出全量聚合中间结果 bigdata/data/mr_full_aggregates.tsv.gz（约 1-2MB），供
    run_mr_pipeline.py 计算多档阈值全库统计；
  - 从全量真实日志中按电影分层抽取约 10-20 万条真实子集 bigdata/data/ratings.tsv（4-6MB），
    包含 matched 经典 / 热门 / <10 人冷门片，供 Java MapReduce / Hadoop Streaming / Hive 实跑演示。

输出：
  bigdata/data/ratings.tsv                   实跑子集（无表头 4 列：用户ID\t电影ID\t评分\t日期）
  bigdata/data/movies_dim.tsv                292 部精品电影维表（含 M001 编号与 IMDb/TMDb/MovieLens 映射）
  bigdata/data/mr_full_aggregates.tsv.gz     全量 8 万+ 电影真实评分聚合（gzip）
  bigdata/data/etl_summary.json              全量统计、阈值统计、匹配经典影片与抽样摘要
"""

from __future__ import annotations

import csv
import ctypes
import gc
import gzip
import io
import json
import math
import os
import re
import ssl
import sys
import time
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
BIGDATA = ROOT / "bigdata"
RAW_DIR = BIGDATA / "raw"
CACHE_DIR = BIGDATA / "cache"
DATA_DIR = BIGDATA / "data"
MOVIES_JSON = ROOT / "public" / "data" / "movies.json"
CURATED_CORE_JSON = DATA_DIR / "curated_core_movies.json"
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
from platform_fusion import fuse_balanced_library  # noqa: E402
from dataset_meta import write_dataset_meta  # noqa: E402

DATASETS = [
    ("ml-32m", "https://files.grouplens.org/datasets/movielens/ml-32m.zip"),
    ("ml-25m", "https://files.grouplens.org/datasets/movielens/ml-25m.zip"),
    ("ml-10m", "https://files.grouplens.org/datasets/movielens/ml-10m.zip"),
]

HEADER_LINES = {
    "ratings.csv": "userId,movieId,rating,timestamp",
    "links.csv": "movieId,imdbId,tmdbId",
    "movies.csv": "movieId,title,genres",
}

THRESHOLDS = [1, 10, 100, 1000, 5000]

# 单平台配额上限（可按需在脚本头部微调，最终任意平台 <= 该值且占比 <= 30%）
MAX_PER_PLATFORM = 1000

# 打分字符串 → 1-10 分整数（0.5-5.0 星精确 ×2）
RATING_MAP = {
    "0.5": 1, "1.0": 2, "1.5": 3, "2.0": 4, "2.5": 5,
    "3.0": 6, "3.5": 7, "4.0": 8, "4.5": 9, "5.0": 10,
}

# 分层抽样配额（真实日志子集，约 15 万行 / 5MB）
CURATED_QUOTA = 60        # 292 部爬虫精品：每部最多抽 60 条
NEW_DIM_QUOTA = 20        # 新增 IMDb/MovieLens 入池电影：每部最多抽 20 条
POPULAR_MOVIES = 140      # 未入维表热门电影数量
POPULAR_QUOTA = 240       # 每部热门电影最多抽 240 条
COLD_HIGH_AVG = 2200      # <10 人冷门片中按均分最高选 2200 部
COLD_HIGH_COUNT = 4000    # <10 人冷门片中按人数最多选 4000 部
SAMPLE_TARGET_MAX = 190_000

UA_DESKTOP = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

YEAR_RE = re.compile(r"^(.*?)\s*\((\d{4})\)\s*$")
TITLE_CLEAN_RE = re.compile(r"[^0-9a-z\u4e00-\u9fff]+")


def ensure_dirs() -> None:
    for directory in (RAW_DIR, CACHE_DIR, DATA_DIR):
        directory.mkdir(parents=True, exist_ok=True)


def peak_rss_mb() -> float | None:
    """Windows 下读取进程峰值工作集（MB），用于验证流式读取内存占用。"""
    try:
        from ctypes import wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(counters)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            wintypes.DWORD,
        ]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        process = kernel32.GetCurrentProcess()
        if psapi.GetProcessMemoryInfo(process, ctypes.byref(counters), counters.cb):
            return round(counters.PeakWorkingSetSize / (1024 * 1024), 1)
    except Exception as exc:
        print(f"[etl] peak_rss_mb failed: {exc}", flush=True)
        return None
    return None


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
# IMDb / 数据集下载
# ---------------------------------------------------------------------------


def http_get(url: str, headers: dict[str, str], timeout: float = 18.0) -> bytes:
    request = urllib.request.Request(url, headers=headers)
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
        return response.read()


def resolve_imdb_id(title: str, year: int) -> str | None:
    url = f"https://v3.sg.media-imdb.com/suggestion/x/{quote(title)}.json?includeArtwork=true"
    try:
        raw = http_get(url, {"User-Agent": UA_DESKTOP, "Accept": "application/json"}, timeout=10.0)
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
            try:
                imdb_id = resolve_imdb_id(str(movie["title"]), int(movie.get("releaseYear") or 0))
            except Exception:
                imdb_id = None
            if imdb_id:
                mapping[str(movie["id"])] = imdb_id
            if index % 40 == 0:
                save_json(cache_path, mapping)
                print(f"[imdb] {index}/{len(pending)} resolved={len(mapping)}", flush=True)
            time.sleep(0.04)
        save_json(cache_path, mapping)
    return mapping


def download_file(url: str, dest: Path, timeout: float = 60.0) -> None:
    """流式下载大文件（SSL 容错），边下边写盘，避免占内存。"""
    request = urllib.request.Request(url, headers={"User-Agent": UA_DESKTOP})
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    tmp = dest.with_suffix(dest.suffix + ".part")
    if tmp.exists():
        tmp.unlink()
    downloaded = 0
    last_report = 0
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response, tmp.open("wb") as handle:
        total_header = response.headers.get("Content-Length")
        total = int(total_header) if total_header and total_header.isdigit() else 0
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            handle.write(chunk)
            downloaded += len(chunk)
            if downloaded - last_report >= 25 * 1024 * 1024:
                last_report = downloaded
                if total:
                    print(
                        f"[ml] downloading {dest.name}: {downloaded / 1048576:.0f}/{total / 1048576:.0f} MB "
                        f"({downloaded / total * 100:.0f}%)",
                        flush=True,
                    )
                else:
                    print(f"[ml] downloading {dest.name}: {downloaded / 1048576:.0f} MB", flush=True)
    if downloaded < 1_000_000 or not zipfile.is_zipfile(tmp):
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"{dest.name} 下载不完整或不是有效 zip（{downloaded} bytes）")
    tmp.replace(dest)


def ensure_ml_archive() -> tuple[str, Path, str]:
    """按 ml-32m → ml-25m → ml-10m 顺序检查本地缓存或自动下载。"""
    for name, url in DATASETS:
        path = RAW_DIR / f"{name}.zip"
        if path.exists() and path.stat().st_size > 1_000_000 and zipfile.is_zipfile(path):
            print(f"[ml] using cached {path.name} ({path.stat().st_size / 1048576:.1f} MB)", flush=True)
            return name, path, url
    for name, url in DATASETS:
        path = RAW_DIR / f"{name}.zip"
        print(f"[ml] downloading {name} from {url} ...", flush=True)
        try:
            download_file(url, path, timeout=90.0)
            print(f"[ml] downloaded {path.name} ({path.stat().st_size / 1048576:.1f} MB)", flush=True)
            return name, path, url
        except Exception as exc:
            print(f"[ml] {name} download failed: {exc}; trying next fallback ...", flush=True)
    raise RuntimeError("GroupLens MovieLens 数据集下载全部失败")


# ---------------------------------------------------------------------------
# zip 内文件定位与解析
# ---------------------------------------------------------------------------


def find_zip_member(archive: zipfile.ZipFile, filename: str) -> str:
    matches = [
        name
        for name in archive.namelist()
        if not name.endswith("/") and name.rsplit("/", 1)[-1].lower() == filename
    ]
    if not matches:
        raise FileNotFoundError(filename)
    matches.sort(key=len)
    return matches[0]


def open_zip_text(archive: zipfile.ZipFile, member: str, encoding: str = "utf-8") -> io.TextIOWrapper:
    return io.TextIOWrapper(archive.open(member, "r"), encoding=encoding, newline="")


def load_links(archive: zipfile.ZipFile) -> tuple[dict[str, int], dict[str, int]]:
    imdb_to_ml: dict[str, int] = {}
    tmdb_to_ml: dict[str, int] = {}
    try:
        member = find_zip_member(archive, "links.csv")
    except FileNotFoundError:
        print("[ml] links.csv not found in archive (10m fallback?); using title/year matching only", flush=True)
        return imdb_to_ml, tmdb_to_ml
    with open_zip_text(archive, member) as handle:
        header = handle.readline()
        if not header.lower().startswith("movieid"):
            handle.seek(0)
        for line in handle:
            parts = line.strip().split(",")
            if len(parts) < 2:
                continue
            try:
                ml_id = int(parts[0])
            except ValueError:
                continue
            imdb_raw = parts[1].strip()
            if imdb_raw:
                try:
                    imdb_to_ml[f"tt{int(float(imdb_raw)):07d}"] = ml_id
                except ValueError:
                    if imdb_raw.startswith("tt"):
                        imdb_to_ml[imdb_raw] = ml_id
            tmdb_raw = parts[2].strip() if len(parts) > 2 else ""
            if tmdb_raw:
                try:
                    tmdb_to_ml[str(int(float(tmdb_raw)))] = ml_id
                except ValueError:
                    tmdb_to_ml[tmdb_raw] = ml_id
    return imdb_to_ml, tmdb_to_ml


def parse_ml_title(raw_title: str) -> tuple[str, int]:
    """拆分 MovieLens 片名与年份，并把 'Usual Suspects, The (1995)' 规范为 'The Usual Suspects'。"""
    raw_title = raw_title.strip()
    match = YEAR_RE.match(raw_title)
    if match:
        title = match.group(1).strip()
        year = int(match.group(2))
    else:
        title = raw_title
        year = 0
    article = re.match(r"^(.*),\s*(The|A|An)$", title)
    if article and article.group(1).strip():
        title = f"{article.group(2)} {article.group(1).strip()}"
    return title.replace("\t", " "), year


def load_movies_meta(archive: zipfile.ZipFile) -> dict[int, tuple[str, int, str]]:
    """返回 mlId -> (cleanTitle, releaseYear, genres)，使用 csv.reader 正确处理带逗号的引号片名。"""
    meta: dict[int, tuple[str, int, str]] = {}
    member = find_zip_member(archive, "movies.csv")
    with open_zip_text(archive, member) as handle:
        header = handle.readline()
        if not header.lower().startswith("movieid"):
            handle.seek(0)
        for parts in csv.reader(handle):
            if len(parts) < 3:
                continue
            try:
                ml_id = int(parts[0])
            except ValueError:
                continue
            title, year = parse_ml_title(parts[1])
            genres = parts[2].strip().replace("|", " / ")
            meta[ml_id] = (title, year, genres.replace("\t", " ")[:60])
    return meta


def load_movies_meta_dat(archive: zipfile.ZipFile) -> dict[int, tuple[str, int, str]]:
    meta: dict[int, tuple[str, int, str]] = {}
    member = find_zip_member(archive, "movies.dat")
    with open_zip_text(archive, member, encoding="latin-1") as handle:
        for line in handle:
            parts = line.strip().split("::")
            if len(parts) < 3:
                continue
            try:
                ml_id = int(parts[0])
            except ValueError:
                continue
            raw_title = parts[1].strip()
            genres = parts[2].strip().replace("|", " / ")
            title, year = parse_ml_title(raw_title)
            meta[ml_id] = (title, year, genres[:60])
    return meta


def normalize_title(title: str) -> str:
    return TITLE_CLEAN_RE.sub("", title.lower())


def match_dims_to_ml(
    movies: list[dict],
    imdb_map: dict[str, str],
    imdb_to_ml: dict[str, int],
    tmdb_to_ml: dict[str, int],
    ml_meta: dict[int, tuple[str, int, str]],
) -> tuple[dict[str, int], dict[int, str], dict[str, str]]:
    """imdbId → tmdbId → 中英文片名 + 年份 三级映射，返回 dimId→mlId / mlId→dimId(主) / 匹配方式。"""
    title_index: dict[tuple[str, int], int] = {}
    for ml_id, (title, year, _genres) in ml_meta.items():
        title_index[(normalize_title(title), year)] = ml_id

    dim_to_ml: dict[str, int] = {}
    ml_to_dim: dict[int, str] = {}
    methods: dict[str, str] = {}
    for index, movie in enumerate(movies, start=1):
        dim_id = f"M{index:03d}"
        source_id = str(movie.get("id", ""))
        ml_id: int | None = None
        method = ""
        imdb_id = imdb_map.get(source_id, "")
        if imdb_id and imdb_id in imdb_to_ml:
            ml_id = imdb_to_ml[imdb_id]
            method = "imdbId"
        if ml_id is None:
            tmdb_id = str(movie.get("tmdbId") or movie.get("tmdb_id") or "").strip()
            if tmdb_id and str(tmdb_id) in tmdb_to_ml:
                ml_id = tmdb_to_ml[tmdb_id]
                method = "tmdbId"
        if ml_id is None:
            title = str(movie.get("title") or "")
            year = int(movie.get("releaseYear") or 0)
            for candidate_title in (title, movie.get("originalTitle") or ""):
                key = (normalize_title(str(candidate_title or "")), year)
                if key[0] and key in title_index:
                    ml_id = title_index[key]
                    method = "title+year"
                    break
        if ml_id is not None and ml_id in ml_meta:
            dim_to_ml[dim_id] = ml_id
            ml_to_dim.setdefault(ml_id, dim_id)
            methods[dim_id] = method
    return dim_to_ml, ml_to_dim, methods


# ---------------------------------------------------------------------------
# 全量流式聚合
# ---------------------------------------------------------------------------


def stream_full_aggregates(
    archive: zipfile.ZipFile,
    ratings_member: str,
    is_dat: bool,
) -> tuple[dict[int, list[int]], dict[str, int], list[int], int, int, int, int]:
    """流式遍历全量 ratings.csv，聚合每部电影 (sum_rating, count)；内存只保留 8-9 万条聚合。"""
    aggregates: dict[int, list[int]] = {}
    distribution = [0] * 11
    seen_users = bytearray(300_000)
    total_rows = 0
    invalid_rows = 0
    min_ts = 10**12
    max_ts = 0
    started = time.time()
    delimiter = "::" if is_dat else ","

    with open_zip_text(archive, ratings_member) as handle:
        first_line = handle.readline()
        if not first_line.lower().startswith("userid"):
            handle.seek(0)
        else:
            pass
        for line in handle:
            if not line or line == "\n":
                continue
            parts = line.rstrip("\r\n").split(delimiter)
            if len(parts) < 4:
                invalid_rows += 1
                continue
            try:
                uid = int(parts[0])
                mid = int(parts[1])
            except ValueError:
                invalid_rows += 1
                continue
            rating_text = parts[2].strip()
            rating = RATING_MAP.get(rating_text)
            if rating is None:
                try:
                    rating = int(round(float(rating_text) * 2))
                except ValueError:
                    invalid_rows += 1
                    continue
            if not 1 <= rating <= 10:
                invalid_rows += 1
                continue
            try:
                ts = int(parts[3])
            except ValueError:
                ts = 0
            total_rows += 1
            distribution[rating] += 1
            if ts:
                if ts < min_ts:
                    min_ts = ts
                if ts > max_ts:
                    max_ts = ts
            if uid >= len(seen_users):
                seen_users.extend(b"\x00" * (uid - len(seen_users) + 1))
            seen_users[uid] = 1
            entry = aggregates.get(mid)
            if entry is None:
                aggregates[mid] = [rating, 1]
            else:
                entry[0] += rating
                entry[1] += 1
            if total_rows % 5_000_000 == 0:
                print(
                    f"[etl] streamed {total_rows:,} ratings · movies={len(aggregates):,} · "
                    f"{time.time() - started:.0f}s · peakRSS={peak_rss_mb()}MB",
                    flush=True,
                )
    distinct_users = sum(seen_users)
    stats = {
        "totalRows": total_rows,
        "invalidRows": invalid_rows,
        "distinctUsers": distinct_users,
        "distribution": distribution,
        "minTs": 0 if min_ts == 10**12 else min_ts,
        "maxTs": max_ts,
    }
    return aggregates, stats, distribution, total_rows, invalid_rows, distinct_users, max_ts


# ---------------------------------------------------------------------------
# 输出全量聚合与分层抽样
# ---------------------------------------------------------------------------


def write_full_aggregates(
    aggregates: dict[int, list[int]],
    ml_meta: dict[int, tuple[str, int, str]],
    ml_to_dim: dict[int, str],
) -> int:
    path = DATA_DIR / "mr_full_aggregates.tsv.gz"
    header = "movie_id\tml_movie_id\ttitle\trelease_year\tgenres\trating_count\tsum_rating\tavg_rating\n"
    count = 0
    with gzip.open(path, "wt", encoding="utf-8", newline="\n", compresslevel=6) as handle:
        handle.write(header)
        for mid in sorted(aggregates.keys()):
            total, cnt = aggregates[mid]
            if cnt <= 0:
                continue
            title, year, genres = ml_meta.get(mid, (f"Movie {mid}", 0, ""))
            movie_id = ml_to_dim.get(mid) or f"L{mid}"
            avg = total / cnt
            handle.write(
                f"{movie_id}\t{mid}\t{title}\t{year}\t{genres}\t{cnt}\t{total}\t{avg:.4f}\n"
            )
            count += 1
    print(
        f"[etl] full aggregates -> {path.name} rows={count:,} size={path.stat().st_size / 1048576:.2f} MB",
        flush=True,
    )
    return count


def build_sample_quotas(
    aggregates: dict[int, list[int]],
    ml_to_dim: dict[int, str],
    dim_to_ml: dict[str, int],
    core_dim_count: int = 292,
) -> tuple[dict[int, int], dict[str, int]]:
    """按电影分层：头部爬虫精品 + 新增维表影片 + 未匹配热门片 + <10 人冷门片。"""
    quotas: dict[int, int] = {}
    matched_ml = set(dim_to_ml.values())
    matched_rows_quota = 0
    for dim_id, ml in dim_to_ml.items():
        entry = aggregates.get(ml)
        if not entry or entry[1] <= 0:
            continue
        try:
            dim_number = int(dim_id[1:])
        except ValueError:
            dim_number = core_dim_count + 1
        quota_limit = CURATED_QUOTA if dim_number <= core_dim_count else NEW_DIM_QUOTA
        q = min(entry[1], quota_limit)
        quotas[ml] = q
        matched_rows_quota += q

    # 未匹配热门片
    popular = sorted(
        (ml for ml, entry in aggregates.items() if ml not in matched_ml and entry[1] >= 10),
        key=lambda ml: (-aggregates[ml][1], ml),
    )[:POPULAR_MOVIES]
    for ml in popular:
        quotas[ml] = min(aggregates[ml][1], POPULAR_QUOTA)

    cold = [ml for ml, entry in aggregates.items() if entry[1] < 10]
    high_avg = sorted(
        cold,
        key=lambda ml: (-(aggregates[ml][0] / aggregates[ml][1]), -aggregates[ml][1], ml),
    )[:COLD_HIGH_AVG]
    high_count = sorted(
        cold,
        key=lambda ml: (-aggregates[ml][1], -(aggregates[ml][0] / aggregates[ml][1]), ml),
    )[:COLD_HIGH_COUNT]
    cold_selected = set(high_avg) | set(high_count)
    for ml in cold_selected:
        if ml not in quotas:
            quotas[ml] = aggregates[ml][1]

    planned = sum(quotas.values())
    if planned > SAMPLE_TARGET_MAX:
        overflow = planned - SAMPLE_TARGET_MAX
        for dim_id, ml in sorted(dim_to_ml.items(), key=lambda item: item[0]):
            if overflow <= 0:
                break
            current = quotas.get(ml, 0)
            try:
                dim_number = int(dim_id[1:])
            except ValueError:
                dim_number = core_dim_count + 1
            floor = 20 if dim_number <= core_dim_count else 6
            if current <= floor:
                continue
            cut = min(current - floor, overflow)
            quotas[ml] = current - cut
            overflow -= cut
    breakdown = {
        "matchedMovies": len([ml for ml in quotas if ml in matched_ml]),
        "curatedCoreMovies": len(
            [
                dim_id
                for dim_id, ml in dim_to_ml.items()
                if ml in quotas and dim_id[1:].isdigit() and int(dim_id[1:]) <= core_dim_count
            ]
        ),
        "newDimMovies": len(
            [
                dim_id
                for dim_id, ml in dim_to_ml.items()
                if ml in quotas and (not dim_id[1:].isdigit() or int(dim_id[1:]) > core_dim_count)
            ]
        ),
        "popularMovies": len([ml for ml in popular if ml in quotas]),
        "coldMovies": len([ml for ml in cold_selected if ml in quotas]),
        "plannedRows": sum(quotas.values()),
        "matchedRowsQuota": matched_rows_quota,
    }
    return quotas, breakdown


def extract_sample_rows(
    archive: zipfile.ZipFile,
    ratings_member: str,
    is_dat: bool,
    quotas: dict[int, int],
    ml_to_dim: dict[int, str],
) -> list[str]:
    """第二次流式遍历：按配额抽取真实评分行（不造假、不重复），约 10-20 万行。"""
    taken: dict[int, int] = {}
    remaining = sum(quotas.values())
    rows: list[str] = []
    date_cache: dict[int, str] = {}
    delimiter = "::" if is_dat else ","
    started = time.time()

    with open_zip_text(archive, ratings_member) as handle:
        first_line = handle.readline()
        if not first_line.lower().startswith("userid"):
            handle.seek(0)
        for line in handle:
            if remaining <= 0:
                break
            if not line or line == "\n":
                continue
            parts = line.rstrip("\r\n").split(delimiter)
            if len(parts) < 4:
                continue
            try:
                mid = int(parts[1])
            except ValueError:
                continue
            limit = quotas.get(mid)
            if limit is None:
                continue
            used = taken.get(mid, 0)
            if used >= limit:
                continue
            rating_text = parts[2].strip()
            rating = RATING_MAP.get(rating_text)
            if rating is None:
                try:
                    rating = int(round(float(rating_text) * 2))
                except ValueError:
                    continue
            if not 1 <= rating <= 10:
                continue
            try:
                uid = int(parts[0])
                ts = int(parts[3])
            except ValueError:
                continue
            day_key = ts // 86400
            date_text = date_cache.get(day_key)
            if date_text is None:
                date_text = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d")
                date_cache[day_key] = date_text
            movie_id = ml_to_dim.get(mid) or f"L{mid}"
            rows.append(f"U{uid:05d}\t{movie_id}\t{rating}\t{date_text}")
            taken[mid] = used + 1
            remaining -= 1
    print(
        f"[etl] sample extracted rows={len(rows):,} movies={len(taken):,} "
        f"in {time.time() - started:.0f}s",
        flush=True,
    )
    return rows


def legacy_main() -> None:
    ensure_dirs()
    movies = json.loads(MOVIES_JSON.read_text(encoding="utf-8"))
    print(f"[etl] movies_dim={len(movies)}", flush=True)
    imdb_map = fetch_imdb_ids(movies)
    print(f"[etl] imdb cache resolved={len(imdb_map)}/{len(movies)}", flush=True)

    dataset_name, zip_path, source_url = ensure_ml_archive()
    started = time.time()

    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        ratings_member = find_zip_member(archive, "ratings.csv") if any(
            n.endswith("ratings.csv") for n in names
        ) else find_zip_member(archive, "ratings.dat")
        is_dat = ratings_member.lower().endswith(".dat")
        if any(n.lower().endswith("movies.csv") for n in names):
            ml_meta = load_movies_meta(archive)
        else:
            ml_meta = load_movies_meta_dat(archive)
        imdb_to_ml, tmdb_to_ml = load_links(archive)
        dim_to_ml, ml_to_dim, match_methods = match_dims_to_ml(
            movies, imdb_map, imdb_to_ml, tmdb_to_ml, ml_meta
        )
        print(
            f"[ml] dataset={dataset_name} movies_meta={len(ml_meta):,} links_imdb={len(imdb_to_ml):,} "
            f"links_tmdb={len(tmdb_to_ml):,}",
            flush=True,
        )
        method_counts = {
            method: sum(1 for value in match_methods.values() if value == method)
            for method in sorted(set(match_methods.values()))
        }
        print(
            f"[ml] dim matched={len(dim_to_ml)}/{len(movies)} methods={method_counts}",
            flush=True,
        )
        # 释放映射大索引，降低全量流式遍历期间内存占用
        del imdb_to_ml, tmdb_to_ml

        aggregates, stream_stats, distribution, total_rows, invalid_rows, distinct_users, _ = (
            stream_full_aggregates(archive, ratings_member, is_dat)
        )
        total_movies = len(aggregates)
        print(
            f"[etl] full stream done: totalLogs={total_rows:,} movies={total_movies:,} "
            f"users={distinct_users:,} invalid={invalid_rows:,} elapsed={time.time() - started:.0f}s",
            flush=True,
        )

        # 匹配电影的全量真实统计（仅 292 条，用于 summary / 终端验收打印）
        matched_stats: list[dict] = []
        dim_title_by_id = {f"M{i:03d}": movie["title"] for i, movie in enumerate(movies, start=1)}
        for dim_id, ml_id in dim_to_ml.items():
            entry = aggregates.get(ml_id)
            if not entry or entry[1] <= 0:
                continue
            total, cnt = entry
            matched_stats.append(
                {
                    "movieId": dim_id,
                    "title": dim_title_by_id.get(dim_id, dim_id),
                    "mlMovieId": ml_id,
                    "matchBy": match_methods.get(dim_id, ""),
                    "ratingCount": cnt,
                    "sumRating": total,
                    "avgRating": round(total / cnt, 4),
                }
            )
        matched_stats.sort(key=lambda item: (-item["ratingCount"], item["movieId"]))

        full_aggregate_rows = write_full_aggregates(aggregates, ml_meta, ml_to_dim)

        quota, sample_breakdown = build_sample_quotas(aggregates, ml_to_dim, dim_to_ml)
        print(f"[etl] sample quotas: {sample_breakdown}", flush=True)
        # 抽样前释放全量聚合与片名映射，保证第二遍流式内存更低
        threshold_stats = {
            str(th): {
                "filteredMovies": sum(1 for _ml, e in aggregates.items() if e[1] < th),
                "candidateMovies": sum(1 for _ml, e in aggregates.items() if e[1] >= th),
            }
            for th in THRESHOLDS
        }
        del aggregates, ml_meta

        sample_lines = extract_sample_rows(archive, ratings_member, is_dat, quota, ml_to_dim)
        sample_path = DATA_DIR / "ratings.tsv"
        sample_path.write_text("\n".join(sample_lines) + "\n", encoding="utf-8")
        sample_bytes = sample_path.stat().st_size
        print(
            f"[etl] ratings.tsv -> {len(sample_lines):,} rows / {sample_bytes / 1048576:.2f} MB",
            flush=True,
        )

    # 维表：补充 imdb/tmdb/ml 映射列
    dim_header = [
        "movie_id", "source_movie_id", "title", "director", "platform", "region_group",
        "category", "release_year", "release_month", "country", "curated_rating",
        "curated_review_count", "imdb_id", "tmdb_id", "ml_movie_id", "poster_url",
    ]
    dim_lines = ["\t".join(dim_header)]
    for index, movie in enumerate(movies, start=1):
        dim_id = f"M{index:03d}"
        row = [
            dim_id, movie["id"], movie["title"], movie["director"], movie["platform"],
            movie["regionGroup"], movie["category"], movie["releaseYear"], movie["releaseMonth"],
            movie["country"], movie["rating"], movie["reviewCount"],
            imdb_map.get(movie["id"], ""), str(movie.get("tmdbId") or movie.get("tmdb_id") or ""),
            dim_to_ml.get(dim_id, ""), movie.get("posterUrl", ""),
        ]
        dim_lines.append("\t".join(str(cell) for cell in row))
    (DATA_DIR / "movies_dim.tsv").write_text("\n".join(dim_lines) + "\n", encoding="utf-8")

    min_date = (
        datetime.fromtimestamp(stream_stats["minTs"], tz=timezone.utc).strftime("%Y-%m-%d")
        if stream_stats["minTs"] else ""
    )
    max_date = (
        datetime.fromtimestamp(stream_stats["maxTs"], tz=timezone.utc).strftime("%Y-%m-%d")
        if stream_stats["maxTs"] else ""
    )
    summary = {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "dataset": dataset_name,
        "sourceUrl": source_url,
        "totalLogs": total_rows,
        "rawRatingsRows": total_rows,
        "validRatingsRows": total_rows - invalid_rows,
        "invalidRows": invalid_rows,
        "distinctUsers": distinct_users,
        "totalMovies": total_movies,
        "thresholds": threshold_stats,
        "ratingScale": "0.5-5.0 星 ×2 精确换算为 1-10 分",
        "ratingDistribution": {str(i): distribution[i] for i in range(1, 11) if distribution[i]},
        "dateRange": {"min": min_date, "max": max_date},
        "matchedDimMovies": len(dim_to_ml),
        "matchedDimMoviesWithRatings": len(matched_stats),
        "matchMethods": {
            method: sum(1 for value in match_methods.values() if value == method)
            for method in sorted(set(match_methods.values()))
        },
        "matchedStats": matched_stats,
        "sample": {
            "file": "bigdata/data/ratings.tsv",
            "rows": len(sample_lines),
            "bytes": sample_bytes,
            "matchedMovies": sample_breakdown["matchedMovies"],
            "popularMovies": sample_breakdown["popularMovies"],
            "coldMovies": sample_breakdown["coldMovies"],
            "plannedRows": sample_breakdown["plannedRows"],
            "strategy": (
                f"matched 每部≤{MATCHED_QUOTA} + 未匹配热门 TOP{POPULAR_MOVIES} 每部≤{POPULAR_QUOTA} "
                f"+ <10 人冷门片（高均分 TOP{COLD_HIGH_AVG} ∪ 人数 TOP{COLD_HIGH_COUNT}）全量"
            ),
        },
        "fullAggregates": {
            "file": "bigdata/data/mr_full_aggregates.tsv.gz",
            "rows": full_aggregate_rows,
            "bytes": (DATA_DIR / "mr_full_aggregates.tsv.gz").stat().st_size,
        },
        "moviesDimRows": len(movies),
        "elapsedSeconds": round(time.time() - started, 1),
        "peakRssMB": peak_rss_mb(),
        "channels": {
            "movielens": {
                "source": f"GroupLens {dataset_name} 全量真实人类评分（流式解析，未按维表截断）",
                "conversion": "0.5-5.0 星 ×2 精确换算为 1-10 分；日期为 UTC YYYY-MM-DD",
                "mapping": "links.csv imdbId/tmdbId → 中英文片名 + 上映年份三级匹配",
            }
        },
    }
    save_json(DATA_DIR / "etl_summary.json", summary)

    print("=" * 76)
    print(f"GroupLens {dataset_name} 全量真实评分 ETL 完成")
    print("=" * 76)
    print(f"全量真实日志条数 totalLogs      : {total_rows:,}")
    print(f"全量聚合电影数 totalMovies      : {total_movies:,}")
    print(f"全量独立用户数 distinctUsers    : {distinct_users:,}")
    print(f"过滤 <10 人剔除电影数           : {threshold_stats['10']['filteredMovies']:,}")
    print(f"有效候选 (>=10) 电影数          : {threshold_stats['10']['candidateMovies']:,}")
    print(f"订阅维表匹配电影数              : {len(dim_to_ml)}/{len(movies)} (有评分 {len(matched_stats)})")
    print(f"实跑子集 ratings.tsv            : {len(sample_lines):,} 行 / {sample_bytes / 1048576:.2f} MB")
    print(f"全量聚合中间文件                : {full_aggregate_rows:,} 行 / {(DATA_DIR / 'mr_full_aggregates.tsv.gz').stat().st_size / 1048576:.2f} MB (gz)")
    print(f"峰值内存 peakRSS                : {summary['peakRssMB']} MB")
    print(f"耗时 elapsed                    : {summary['elapsedSeconds']} s")
    print("-" * 76)
    print("经典影片全量真实评分人数（全量提升至几千～十万人级）：")
    wanted = {"肖申克的救赎", "教父", "蝙蝠侠：黑暗骑士", "控方证人", "霸王别姬"}
    for item in matched_stats:
        if item["title"] in wanted:
            print(
                f"  {item['title']} ({item['movieId']} / ml {item['mlMovieId']}) : "
                f"{item['ratingCount']:,} 人评分 · 均分 {item['avgRating']:.4f}"
            )
    print("=" * 76)


def main() -> None:
    """三源融合 ETL：292 部爬虫精品 + MovieLens 32M 全量评分 + IMDb 官方公开数据 → 4,500-5,500 部真实电影。"""
    ensure_dirs()
    core_path = CURATED_CORE_JSON if CURATED_CORE_JSON.exists() else MOVIES_JSON
    curated = json.loads(core_path.read_text(encoding="utf-8"))
    if not isinstance(curated, list) or len(curated) > 600:
        raise RuntimeError(f"{core_path} 不是爬虫精品核心集（期望 ≤600 部，实际 {len(curated) if isinstance(curated, list) else '?'} 部）")
    print(f"[etl] curated core from {core_path.name}: {len(curated)} movies", flush=True)
    imdb_map = fetch_imdb_ids(curated)
    print(f"[etl] core imdb cache resolved={len(imdb_map)}/{len(curated)}", flush=True)

    dataset_name, zip_path, source_url = ensure_ml_archive()
    started = time.time()
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        ratings_member = find_zip_member(archive, "ratings.csv") if any(
            n.endswith("ratings.csv") for n in names
        ) else find_zip_member(archive, "ratings.dat")
        is_dat = ratings_member.lower().endswith(".dat")
        has_movies_csv = any(n.lower().endswith("movies.csv") for n in names)
        ml_meta = load_movies_meta(archive) if has_movies_csv else load_movies_meta_dat(archive)
        imdb_to_ml, tmdb_to_ml = load_links(archive)
        dim_to_ml, ml_to_dim, match_methods = match_dims_to_ml(curated, imdb_map, imdb_to_ml, tmdb_to_ml, ml_meta)
        print(
            f"[ml] dataset={dataset_name} movies_meta={len(ml_meta):,} links_imdb={len(imdb_to_ml):,} "
            f"links_tmdb={len(tmdb_to_ml):,} core_dim_matched={len(dim_to_ml)}/{len(curated)}",
            flush=True,
        )

        aggregates, stream_stats, distribution, total_rows, invalid_rows, distinct_users, _ = stream_full_aggregates(
            archive, ratings_member, is_dat
        )
        total_movies = len(aggregates)
        print(
            f"[etl] full MovieLens stream done: totalLogs={total_rows:,} movies={total_movies:,} "
            f"users={distinct_users:,} invalid={invalid_rows:,} elapsed={time.time() - started:.0f}s",
            flush=True,
        )

        core_dim_to_imdb = {
            f"M{index:03d}": imdb_map.get(str(movie.get("id", "")), "")
            for index, movie in enumerate(curated, start=1)
            if imdb_map.get(str(movie.get("id", "")))
        }
        gc.collect()
        fusion = fuse_balanced_library(
            curated,
            aggregates,
            imdb_to_ml,
            tmdb_to_ml,
            ml_meta,
            dim_to_ml,
            core_dim_to_imdb,
            MAX_PER_PLATFORM,
        )
        gc.collect()
        movies = fusion["movies"]
        combined_dim_to_ml = dict(dim_to_ml)
        combined_dim_to_ml.update(fusion["new_dim_to_ml"])
        combined_ml_to_dim = dict(ml_to_dim)
        combined_ml_to_dim.update(fusion["new_ml_to_dim"])
        print(
            f"[etl] fused library total={len(movies):,} dims_with_ml={len(combined_dim_to_ml):,} "
            f"json={fusion['library_stats']['moviesJsonMB']} MB",
            flush=True,
        )

        matched_stats: list[dict] = []
        core_title_by_id = {
            f"M{i:03d}": movie.get("title", f"M{i:03d}") for i, movie in enumerate(curated, start=1)
        }
        for dim_id, ml_id in dim_to_ml.items():
            entry = aggregates.get(ml_id)
            if not entry or entry[1] <= 0:
                continue
            total, cnt = entry
            matched_stats.append(
                {
                    "movieId": dim_id,
                    "title": core_title_by_id.get(dim_id, dim_id),
                    "mlMovieId": ml_id,
                    "matchBy": match_methods.get(dim_id, ""),
                    "ratingCount": cnt,
                    "sumRating": total,
                    "avgRating": round(total / cnt, 4),
                }
            )
        matched_stats.sort(key=lambda item: (-item["ratingCount"], item["movieId"]))

        full_aggregate_rows = write_full_aggregates(aggregates, ml_meta, combined_ml_to_dim)

        quota, sample_breakdown = build_sample_quotas(
            aggregates, combined_ml_to_dim, combined_dim_to_ml, len(curated)
        )
        print(f"[etl] sample quotas: {sample_breakdown}", flush=True)
        threshold_stats = {
            str(th): {
                "filteredMovies": sum(1 for _ml, e in aggregates.items() if e[1] < th),
                "candidateMovies": sum(1 for _ml, e in aggregates.items() if e[1] >= th),
            }
            for th in THRESHOLDS
        }
        del aggregates, ml_meta, imdb_to_ml

        sample_lines = extract_sample_rows(archive, ratings_member, is_dat, quota, combined_ml_to_dim)
        sample_path = DATA_DIR / "ratings.tsv"
        sample_path.write_text("\n".join(sample_lines) + "\n", encoding="utf-8")
        sample_bytes = sample_path.stat().st_size
        print(
            f"[etl] ratings.tsv -> {len(sample_lines):,} rows / {sample_bytes / 1048576:.2f} MB",
            flush=True,
        )

    dim_header = [
        "movie_id", "source_movie_id", "title", "director", "platform", "region_group",
        "category", "release_year", "release_month", "country", "curated_rating",
        "curated_review_count", "imdb_id", "tmdb_id", "ml_movie_id", "poster_url",
    ]
    dim_lines = ["\t".join(dim_header)]
    for index, movie in enumerate(movies, start=1):
        dim_id = f"M{index:03d}"
        imdb_id = fusion["new_dim_to_imdb"].get(dim_id) or imdb_map.get(str(movie.get("id", "")), "")
        row = [
            dim_id, movie["id"], movie["title"], movie.get("director", ""), movie.get("platform", ""),
            movie.get("regionGroup", ""), movie.get("category", ""), movie.get("releaseYear", ""),
            movie.get("releaseMonth", ""), movie.get("country", ""), movie.get("rating", ""),
            movie.get("reviewCount", 0), imdb_id, str(movie.get("tmdbId") or movie.get("tmdb_id") or ""),
            combined_dim_to_ml.get(dim_id, ""), movie.get("posterUrl", ""),
        ]
        dim_lines.append("\t".join(str(cell) for cell in row))
    (DATA_DIR / "movies_dim.tsv").write_text("\n".join(dim_lines) + "\n", encoding="utf-8")

    min_date = datetime.fromtimestamp(stream_stats["minTs"], tz=timezone.utc).strftime("%Y-%m-%d") if stream_stats["minTs"] else ""
    max_date = datetime.fromtimestamp(stream_stats["maxTs"], tz=timezone.utc).strftime("%Y-%m-%d") if stream_stats["maxTs"] else ""
    summary = {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "dataset": dataset_name,
        "sourceUrl": source_url,
        "totalLogs": total_rows,
        "rawRatingsRows": total_rows,
        "validRatingsRows": total_rows - invalid_rows,
        "invalidRows": invalid_rows,
        "distinctUsers": distinct_users,
        "totalMovies": total_movies,
        "thresholds": threshold_stats,
        "ratingScale": "0.5-5.0 星 ×2 精确换算为 1-10 分",
        "ratingDistribution": {str(i): distribution[i] for i in range(1, 11) if distribution[i]},
        "dateRange": {"min": min_date, "max": max_date},
        "matchedDimMovies": len(combined_dim_to_ml),
        "matchedCoreDimMovies": len(dim_to_ml),
        "matchedDimMoviesWithRatings": len(matched_stats),
        "matchMethods": {
            method: sum(1 for value in match_methods.values() if value == method)
            for method in sorted(set(match_methods.values()))
        },
        "matchedStats": matched_stats,
        "moviesLibrary": fusion["library_stats"],
        "sample": {
            "file": "bigdata/data/ratings.tsv",
            "rows": len(sample_lines),
            "bytes": sample_bytes,
            "matchedMovies": sample_breakdown["matchedMovies"],
            "curatedCoreMovies": sample_breakdown["curatedCoreMovies"],
            "newDimMovies": sample_breakdown["newDimMovies"],
            "popularMovies": sample_breakdown["popularMovies"],
            "coldMovies": sample_breakdown["coldMovies"],
            "plannedRows": sample_breakdown["plannedRows"],
            "strategy": (
                f"爬虫精品每部≤{CURATED_QUOTA} + 新增入池电影每部≤{NEW_DIM_QUOTA} + 未匹配热门 TOP{POPULAR_MOVIES} 每部≤{POPULAR_QUOTA} "
                f"+ <10 人冷门片（高均分 TOP{COLD_HIGH_AVG} ∪ 人数 TOP{COLD_HIGH_COUNT}）全量"
            ),
        },
        "fullAggregates": {
            "file": "bigdata/data/mr_full_aggregates.tsv.gz",
            "rows": full_aggregate_rows,
            "bytes": (DATA_DIR / "mr_full_aggregates.tsv.gz").stat().st_size,
        },
        "moviesDimRows": len(movies),
        "elapsedSeconds": round(time.time() - started, 1),
        "peakRssMB": peak_rss_mb(),
        "channels": {
            "movielens": {
                "source": f"GroupLens {dataset_name} 全量真实人类评分（流式解析，未按维表截断）",
                "conversion": "0.5-5.0 星 ×2 精确换算为 1-10 分；日期为 UTC YYYY-MM-DD",
                "mapping": "links.csv imdbId/tmdbId → 中英文片名 + 上映年份三级匹配",
            },
            "imdb": {
                "source": "IMDb 官方公开非商业数据集 datasets.imdbws.com（title.basics / title.ratings / title.crew / name.basics / title.akas 流式过滤）",
                "fields": "真实 primaryTitle / startYear / runtimeMinutes / genres / averageRating / numVotes / 导演姓名 / 中文译名 / 制片地区",
                "posters": "新增头部高人气影片通过 IMDb 官方建议接口补齐真实海报 URL，其余长尾回退内置影封",
            },
            "scraper": {
                "source": "现有 scraper/ 多平台爬虫精品 292 部（保留真实海报与中文维表，不覆盖原 rating/reviewCount）",
            },
            "douban": {
                "source": "豆瓣公开免登录分类榜单 /j/chart/top_list（多类型×评分区间分页）+ 移动端公开详情接口",
                "quota": f"<= {MAX_PER_PLATFORM}",
            },
            "tmdb": {
                "source": "MovieLens links.csv 真实 tmdbId + 公开 TMDb 元数据快照，真实海报前缀 image.tmdb.org/t/p/w342",
                "quota": f"<= {MAX_PER_PLATFORM}",
            },
            "maoyan_taopiaopiao": {
                "source": "猫眼热映/待映/搜索详情与淘票票公开列表增量主池 scraper/master_pool.jsonl（真实可得字段）",
                "quota": f"<= {MAX_PER_PLATFORM}",
            },
            "movielens": {
                "source": "GroupLens ml-32m movies.csv + tags.csv + 全量评分聚合，独立平台 MovieLens 真实补位",
                "quota": f"<= {MAX_PER_PLATFORM}",
            },
            "imdb_quota": {
                "note": "IMDb 官方公开数据集按 年代 × 制片国家 × 评分区间 确定性分层抽样，控制在单平台配额内",
            },
        },
    }
    save_json(DATA_DIR / "etl_summary.json", summary)
    # 融合写出 movies.json 后同步刷新 dataset_meta.json（东八区真实时间 + 最新总数）
    write_dataset_meta()

    lib = fusion["library_stats"]
    print("=" * 78)
    print("多平台真实电影库均衡融合 + GroupLens 全量真实评分 ETL 完成")
    print("=" * 78)
    print(f"movies.json 收录影片总数        : {len(movies):,} 部（爬虫精品核心 {lib['curatedCore']} + 新增真实影片 {lib['newMovies']:,}）")
    print(f"movies.json 文件体积            : {lib['moviesJsonMB']} MB（{lib['moviesJsonBytes']:,} bytes，未压缩）")
    print(f"真实海报数量                    : {lib['posterMovies']:,} 部（新增 {lib['newMoviesWithPoster']:,} 部）")
    print(f"单平台配额上限 MAX_PER_PLATFORM : {lib['maxPerPlatform']} 部 · 最大单平台占比 {lib['maxPlatformShare']}%")
    print("各平台最终入库部数与占比：")
    for platform, stat in lib["platformStats"].items():
        print(f"  - {platform:<8}: {stat['count']:>5} 部 · 占比 {stat['share']:>5.2f}%")
    print(f"抓取候选池（真实）：{lib['scraperPools']} · 去重合并：{lib['merge']}")
    print(f"全量真实日志条数 totalLogs      : {total_rows:,}")
    print(f"全量聚合电影数 totalMovies      : {total_movies:,}")
    print(f"全量独立用户数 distinctUsers    : {distinct_users:,}")
    print(f"过滤 <10 人剔除电影数           : {threshold_stats['10']['filteredMovies']:,}")
    print(f"有效候选 (>=10) 电影数          : {threshold_stats['10']['candidateMovies']:,}")
    print(f"核心维表匹配电影数              : {len(dim_to_ml)}/{len(curated)} · 融合维表有评分 {len(combined_dim_to_ml)}/{len(movies)}")
    print(f"实跑子集 ratings.tsv            : {len(sample_lines):,} 行 / {sample_bytes / 1048576:.2f} MB")
    print(f"全量聚合中间文件                : {full_aggregate_rows:,} 行 / {(DATA_DIR / 'mr_full_aggregates.tsv.gz').stat().st_size / 1048576:.2f} MB (gz)")
    print(f"峰值内存 peakRSS                : {summary['peakRssMB']} MB")
    print(f"耗时 elapsed                    : {summary['elapsedSeconds']} s")
    print("-" * 78)
    wanted = {"肖申克的救赎", "教父", "蝙蝠侠：黑暗骑士", "控方证人", "霸王别姬"}
    print("经典影片全量真实评分人数：")
    for item in matched_stats:
        if item["title"] in wanted:
            print(
                f"  {item['title']} ({item['movieId']} / ml {item['mlMovieId']}) : "
                f"{item['ratingCount']:,} 人评分 · 均分 {item['avgRating']:.4f}"
            )
    print("=" * 78)


if __name__ == "__main__":
    main()
