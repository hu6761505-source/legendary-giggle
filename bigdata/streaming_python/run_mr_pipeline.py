#!/usr/bin/env python3
"""本地 Hadoop Streaming 风格 MapReduce 流水线（全量千万级统计 + 实跑子集抽样）。

两部分输入：
  1. bigdata/data/mr_full_aggregates.tsv.gz — ETL 流式遍历 ml-32m 全量 3,200 万条真实评分得到的
     8 万+ 部电影聚合；本脚本单遍扫描它计算多档阈值（1/10/100/1000/5000）的过滤剔除数、
     有效候选数、全库真实 TOP 10，并抽样 <10 人高分冷门片前 30 条。
  2. bigdata/data/ratings.tsv — 从全量日志分层抽取的 10-20 万条真实子集；通过子进程真实执行
     mapper.py → Sort → combiner.py → Sort → reducer.py → Filter(<10) → TOP 10，保留真实中间键值对抽样。

输出：
  public/data/mr_pipeline_meta.json（全量统计 + 多档阈值 + 实跑样本流水线）
  回填 public/data/movies.json 与 src/data/movies.json 的 mrRatingCount / mrAvgRating / mrRatingSum
  （同时同步 real* 字段以兼容旧口径；不覆盖爬虫 reviewCount / rating 排行榜字段）
"""

from __future__ import annotations

import csv
import gzip
import json
import subprocess
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

BIGDATA = Path(__file__).resolve().parent.parent
ROOT = BIGDATA.parent
if str(BIGDATA) not in sys.path:
    sys.path.insert(0, str(BIGDATA))

from dataset_meta import write_dataset_meta  # noqa: E402

DATA_DIR = BIGDATA / "data"
FULL_AGGREGATES = DATA_DIR / "mr_full_aggregates.tsv.gz"
RATINGS_TSV = DATA_DIR / "ratings.tsv"
MOVIES_DIM_TSV = DATA_DIR / "movies_dim.tsv"
ETL_SUMMARY = DATA_DIR / "etl_summary.json"
META_PATH = ROOT / "public" / "data" / "mr_pipeline_meta.json"
MOVIES_JSON_PATHS = [ROOT / "public" / "data" / "movies.json", ROOT / "src" / "data" / "movies.json"]
STREAMING_DIR = Path(__file__).resolve().parent
THRESHOLDS = [1, 10, 100, 1000, 5000]
DEFAULT_THRESHOLD = 10
TOP_N = 10
FILTERED_SAMPLE_LIMIT = 30


def run_streaming(script_name: str, stdin_text: str) -> list[str]:
    script_path = STREAMING_DIR / script_name
    process = subprocess.run(
        [sys.executable, str(script_path)],
        input=stdin_text,
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=True,
    )
    return [line for line in process.stdout.splitlines() if line.strip()]


def load_dim() -> tuple[list[dict], dict[str, dict]]:
    rows: list[dict] = []
    with MOVIES_DIM_TSV.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        for row in reader:
            rows.append(row)
    return rows, {row["movie_id"]: row for row in rows}


def load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else {}
    except (ValueError, OSError):
        return {}


def sort_lines(lines: list[str]) -> list[str]:
    """Shuffle 阶段：按 movie_id（第一列）稳定排序。"""

    def key(line: str) -> str:
        return line.split("\t", 1)[0]

    return sorted(lines, key=key)


def run_sample_streaming() -> dict:
    """在实跑子集 ratings.tsv 上真实执行 mapper -> sort -> combiner -> sort -> reducer。"""
    raw_text = RATINGS_TSV.read_text(encoding="utf-8")
    input_lines = [line for line in raw_text.splitlines() if line.strip()]
    real_log_rows = len(input_lines)
    valid_input_rows = 0
    user_ids: set[str] = set()
    dates: list[str] = []
    for line in input_lines:
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        try:
            rating = int(parts[2])
        except ValueError:
            continue
        if not 1 <= rating <= 10:
            continue
        valid_input_rows += 1
        user_ids.add(parts[0])
        dates.append(parts[3])

    input_samples: list[dict] = []
    for line in input_lines:
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        try:
            rating_value = int(parts[2])
        except ValueError:
            continue
        if not 1 <= rating_value <= 10:
            continue
        input_samples.append(
            {"userId": parts[0], "movieId": parts[1], "rating": rating_value, "date": parts[3]}
        )
        if len(input_samples) >= 8:
            break

    map_lines = run_streaming("mapper.py", "\n".join(input_lines) + "\n")
    map_samples = []
    for line in map_lines[:8]:
        movie_id, rating, weight = line.split("\t")
        map_samples.append({"key": movie_id, "value": {"rating": int(rating), "count": int(weight)}})

    sorted_map_lines = sort_lines(map_lines)
    combined_lines = run_streaming("combiner.py", "\n".join(sorted_map_lines) + "\n")
    combiner_samples = []
    for line in combined_lines[:8]:
        movie_id, total, count = line.split("\t")
        combiner_samples.append(
            {"key": movie_id, "value": {"sumRating": int(total), "ratingCount": int(count)}}
        )

    sorted_combined = sort_lines(combined_lines)
    reduced_lines = run_streaming("reducer.py", "\n".join(sorted_combined) + "\n")
    aggregated: list[dict] = []
    for line in reduced_lines:
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        movie_id, avg_text, count_text, sum_text = parts
        aggregated.append(
            {
                "movieId": movie_id,
                "avgRating": round(float(avg_text), 4),
                "ratingCount": int(count_text),
                "sumRating": int(sum_text),
            }
        )
    kept = [stat for stat in aggregated if stat["ratingCount"] >= DEFAULT_THRESHOLD]
    filtered = [stat for stat in aggregated if stat["ratingCount"] < DEFAULT_THRESHOLD]
    kept.sort(key=lambda item: (-item["avgRating"], -item["ratingCount"], item["movieId"]))
    filtered.sort(key=lambda item: (-item["ratingCount"], item["movieId"]))
    sample_top10 = []
    for index, stat in enumerate(kept[:TOP_N], start=1):
        sample_top10.append(dict(stat, rank=index))
    return {
        "realLogRows": real_log_rows,
        "validRows": valid_input_rows,
        "invalidRows": real_log_rows - valid_input_rows,
        "distinctUsers": len(user_ids),
        "distinctMovies": len({line.split("\t")[1] for line in input_lines if len(line.split("\t")) == 4}),
        "dateRange": {"min": min(dates, default=""), "max": max(dates, default="")},
        "inputSamples": input_samples,
        "mapOutputPairs": len(map_lines),
        "combinedPairs": len(combined_lines),
        "mapSamples": map_samples,
        "combinerSamples": combiner_samples,
        "aggregated": aggregated,
        "keptMovies": len(kept),
        "filteredMoviesUnder10": len(filtered),
        "sampleTop10": sample_top10,
    }


def insert_top(
    candidates: list[tuple[tuple, tuple]],
    key: tuple,
    payload: tuple,
    limit: int,
) -> None:
    """维护按 (-avg, -count, movieId) 升序的前 limit 名候选。"""
    if len(candidates) >= limit and key >= candidates[-1][0]:
        return
    candidates.append((key, payload))
    candidates.sort(key=lambda item: item[0])
    if len(candidates) > limit:
        candidates.pop()


def scan_full_aggregates(
    dim_rows: list[dict],
    dim_map: dict[str, dict],
    sample_movie_ids: set[str],
) -> dict:
    """单遍流式扫描全量聚合文件：多档阈值统计 + TOP 10 + 高分冷门 + 匹配回填。"""
    dim_by_id = {row["movie_id"]: row for row in dim_rows}
    dim_ids_by_ml: dict[int, list[str]] = {}
    for row in dim_rows:
        ml_text = str(row.get("ml_movie_id") or "").strip()
        if ml_text.isdigit():
            dim_ids_by_ml.setdefault(int(ml_text), []).append(row["movie_id"])

    top_candidates: dict[int, list[tuple[tuple, tuple]]] = {th: [] for th in THRESHOLDS}
    filtered_candidates: list[tuple[tuple, tuple]] = []
    filtered_counts: dict[int, int] = {th: 0 for th in THRESHOLDS}
    candidate_counts: dict[int, int] = {th: 0 for th in THRESHOLDS}
    title_lookup: dict[str, tuple[str, int, str]] = {}
    stats_by_dim: dict[str, dict] = {}
    stats_by_ml: dict[int, dict] = {}
    total_logs = 0
    total_movies = 0

    with gzip.open(FULL_AGGREGATES, "rt", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle, delimiter="\t")
        for row in reader:
            try:
                movie_id = row["movie_id"]
                ml_id = int(row["ml_movie_id"])
                count = int(row["rating_count"])
                total = int(row["sum_rating"])
            except (KeyError, TypeError, ValueError):
                continue
            if count <= 0:
                continue
            title = row.get("title", movie_id)
            year = int(row["release_year"]) if str(row.get("release_year") or "").isdigit() else 0
            genres = row.get("genres", "")
            avg = total / count
            total_logs += count
            total_movies += 1

            if movie_id in sample_movie_ids:
                title_lookup[movie_id] = (title, year, genres)
            if movie_id in dim_by_id or ml_id in dim_ids_by_ml:
                stat = {"movieId": movie_id, "mlMovieId": ml_id, "ratingCount": count, "sumRating": total, "avgRating": round(avg, 4)}
                stats_by_dim[movie_id] = stat
                if ml_id in dim_ids_by_ml:
                    stats_by_ml[ml_id] = stat

            payload = (movie_id, ml_id, title, year, genres, count, total)
            key = (-(total / count), -count, movie_id)
            for th in THRESHOLDS:
                if count < th:
                    filtered_counts[th] += 1
                else:
                    candidate_counts[th] += 1
                    insert_top(top_candidates[th], key, payload, TOP_N)
            if count < DEFAULT_THRESHOLD:
                insert_top(filtered_candidates, key, payload, FILTERED_SAMPLE_LIMIT)

    return {
        "totalLogs": total_logs,
        "totalMovies": total_movies,
        "topCandidates": top_candidates,
        "filteredCandidates": filtered_candidates,
        "filteredCounts": filtered_counts,
        "candidateCounts": candidate_counts,
        "titleLookup": title_lookup,
        "statsByDim": stats_by_dim,
        "statsByMl": stats_by_ml,
        "dimIdsByMl": dim_ids_by_ml,
    }


def enrich_stat(
    stat: dict,
    dim_map: dict[str, dict],
    title_lookup: dict[str, tuple[str, int, str]] | None = None,
    rank: int | None = None,
) -> dict:
    movie_id = stat["movieId"]
    dim = dim_map.get(movie_id) or {}
    title_info = (title_lookup or {}).get(movie_id)
    if dim:
        title = dim.get("title", movie_id)
        director = dim.get("director", "")
        category = dim.get("category", "")
        country = dim.get("country", "")
        region_group = dim.get("region_group", "")
        platform = dim.get("platform", "")
        source_id = dim.get("source_movie_id", "")
        poster = dim.get("poster_url", "")
        release_year = int(dim["release_year"]) if str(dim.get("release_year") or "").isdigit() else None
    elif title_info:
        title, year, genres = title_info
        director = ""
        category = genres
        country = ""
        region_group = ""
        platform = "MovieLens"
        source_id = ""
        poster = ""
        release_year = year or None
    else:
        title = movie_id
        director = ""
        category = ""
        country = ""
        region_group = ""
        platform = "MovieLens"
        source_id = ""
        poster = ""
        release_year = None
    return {
        "rank": rank if rank is not None else stat.get("rank"),
        "movieId": movie_id,
        "sourceMovieId": source_id,
        "title": title,
        "director": director,
        "platform": platform,
        "regionGroup": region_group,
        "category": category,
        "releaseYear": release_year,
        "country": country,
        "posterUrl": poster,
        "avgRating": stat["avgRating"],
        "ratingCount": stat["ratingCount"],
        "sumRating": stat["sumRating"],
    }


def make_meta_item(
    payload: tuple,
    rank: int | None,
    dim_map: dict[str, dict],
    dim_ids_by_ml: dict[int, list[str]],
) -> dict:
    movie_id, ml_id, title, year, genres, count, total = payload
    dim = dim_map.get(movie_id)
    if dim is None and ml_id in dim_ids_by_ml:
        dim = dim_map.get(dim_ids_by_ml[ml_id][0])
    if dim:
        title = dim.get("title", title)
        director = dim.get("director", "")
        category = dim.get("category", genres)
        country = dim.get("country", "")
        region_group = dim.get("region_group", "")
        platform = dim.get("platform", "")
        source_id = dim.get("source_movie_id", "")
        poster = dim.get("poster_url", "")
        release_year = int(dim["release_year"]) if str(dim.get("release_year") or "").isdigit() else (year or None)
        movie_id_out = dim["movie_id"]
    else:
        director = ""
        category = genres
        country = ""
        region_group = ""
        platform = "MovieLens"
        source_id = ""
        poster = ""
        release_year = year or None
        movie_id_out = movie_id
    return {
        "rank": rank,
        "movieId": movie_id_out,
        "sourceMovieId": source_id,
        "mlMovieId": ml_id,
        "title": title,
        "director": director,
        "platform": platform,
        "regionGroup": region_group,
        "category": category,
        "releaseYear": release_year,
        "country": country,
        "posterUrl": poster,
        "avgRating": round(total / count, 4),
        "ratingCount": count,
        "sumRating": total,
    }


def backfill_movies(
    stats_by_dim: dict[str, dict],
    stats_by_ml: dict[int, dict],
    dim_by_id: dict[str, dict],
) -> tuple[int, int, int]:
    """按 dimMovieId / sourceMovieId / mlMovieId 回填全部影片，保留爬虫 reviewCount / rating 不覆盖。"""
    dim_by_source = {row["source_movie_id"]: row for row in dim_by_id.values()}
    updated = 0
    total_movies = 0
    final_bytes = 0
    for path in MOVIES_JSON_PATHS:
        if not path.exists():
            continue
        movies = json.loads(path.read_text(encoding="utf-8"))
        total_movies = len(movies)
        updated = 0
        for movie in movies:
            dim = None
            if movie.get("dimMovieId"):
                dim = dim_by_id.get(str(movie.get("dimMovieId")))
            if dim is None:
                dim = dim_by_source.get(str(movie.get("id", "")))
            stat: dict | None = None
            if dim is not None:
                movie["dimMovieId"] = dim["movie_id"]
                ml_text = str(dim.get("ml_movie_id") or "").strip()
                if ml_text.isdigit():
                    stat = stats_by_ml.get(int(ml_text))
                if stat is None:
                    stat = stats_by_dim.get(dim["movie_id"])
            if stat:
                avg = round(stat["sumRating"] / stat["ratingCount"], 4)
                movie["mrRatingCount"] = stat["ratingCount"]
                movie["mrAvgRating"] = avg
                movie["mrRatingSum"] = stat["sumRating"]
                # 仅对原本已有旧口径字段的记录同步 real*，新影片不重复写入以控制 JSON 体积
                if "realRatingCount" in movie:
                    movie["realRatingCount"] = stat["ratingCount"]
                    movie["realAvgRating"] = avg
                    movie["realRatingSum"] = stat["sumRating"]
                updated += 1
            else:
                movie["mrRatingCount"] = 0
                movie.pop("mrAvgRating", None)
                movie["mrRatingSum"] = 0
            movie.pop("movieUrl", None)
        serialized = json.dumps(movies, ensure_ascii=False, separators=(",", ":"))
        path.write_text(serialized + "\n", encoding="utf-8")
        final_bytes = len(serialized.encode("utf-8"))
    # 回填完成后同步刷新 dataset_meta.json（东八区真实时间 + 最新总数）
    write_dataset_meta()
    return total_movies, updated, final_bytes


def main() -> None:
    if not FULL_AGGREGATES.exists():
        raise SystemExit("缺少 bigdata/data/mr_full_aggregates.tsv.gz，请先运行 python bigdata/etl_real_ratings.py")
    if not RATINGS_TSV.exists():
        raise SystemExit("缺少 bigdata/data/ratings.tsv，请先运行 python bigdata/etl_real_ratings.py")
    dim_rows, dim_map = load_dim()
    etl_summary = load_json(ETL_SUMMARY)

    # 1) 在实跑子集（约 15-20 万行）上真实执行 Streaming MapReduce，保留中间样本
    sample = run_sample_streaming()
    sample_movie_ids = {stat["movieId"] for stat in sample["aggregated"]}
    print(
        f"[mr] sample streaming done: rows={sample['realLogRows']:,} "
        f"mapPairs={sample['mapOutputPairs']:,} aggregated={len(sample['aggregated']):,}",
        flush=True,
    )

    # 2) 单遍扫描全量聚合（84k+ 部真实电影），产出多档阈值统计与全库 TOP 10
    scan = scan_full_aggregates(dim_rows, dim_map, sample_movie_ids)
    total_logs = scan["totalLogs"]
    total_movies = scan["totalMovies"]
    dim_ids_by_ml = scan["dimIdsByMl"]
    title_lookup = scan["titleLookup"]

    # 3) 组装全库多档阈值 TOP 10
    thresholds_meta: list[dict] = []
    threshold_top10: dict[int, list[dict]] = {}
    for th in THRESHOLDS:
        items = [
            make_meta_item(payload, rank, dim_map, dim_ids_by_ml)
            for rank, (_key, payload) in enumerate(scan["topCandidates"][th], start=1)
        ]
        threshold_top10[th] = items
        thresholds_meta.append(
            {
                "minCount": th,
                "label": "不过滤" if th == 1 else f">= {th}",
                "filteredMovies": scan["filteredCounts"][th],
                "candidateMovies": scan["candidateCounts"][th],
                "top10": items,
            }
        )
    default_top10 = threshold_top10[DEFAULT_THRESHOLD]
    filtered_movies_sample = [
        make_meta_item(payload, None, dim_map, dim_ids_by_ml)
        for _key, payload in scan["filteredCandidates"]
    ]

    # 4) 回填 4,500+ 部真实电影 mr* 统计（不覆盖爬虫 reviewCount / rating）
    movies_total, backfilled, movies_bytes = backfill_movies(scan["statsByDim"], scan["statsByMl"], dim_map)

    # 5) 实跑子集 enrichment
    sample_top10 = [
        enrich_stat(stat, dim_map, title_lookup, rank=stat.get("rank"))
        for stat in sample["sampleTop10"]
    ]
    sample_kept_sorted = sorted(
        [stat for stat in sample["aggregated"] if stat["ratingCount"] >= DEFAULT_THRESHOLD],
        key=lambda item: (-item["avgRating"], -item["ratingCount"], item["movieId"]),
    )
    sample_filtered_sorted = sorted(
        [stat for stat in sample["aggregated"] if stat["ratingCount"] < DEFAULT_THRESHOLD],
        key=lambda item: (-item["avgRating"], -item["ratingCount"], item["movieId"]),
    )
    # 正反对照抽样：3 条通过 >=10 过滤的高分片 + 3 条 <10 被剔除的冷门片
    sample_reduce_samples = [
        enrich_stat(stat, dim_map, title_lookup)
        for stat in (sample_kept_sorted[:3] + sample_filtered_sorted[:3])
    ]
    sample_filter_kept = len(sample_kept_sorted)
    sample_filter_filtered = len(sample["aggregated"]) - sample_filter_kept

    # 6) 校验全库多档 TOP10
    for th in THRESHOLDS:
        for item in threshold_top10[th]:
            assert item["ratingCount"] >= th, f"阈值 {th} TOP10 含人数不足电影: {item}"
            assert abs(item["sumRating"] / item["ratingCount"] - item["avgRating"]) < 0.0002, item
        for prev, curr in zip(threshold_top10[th], threshold_top10[th][1:]):
            assert (
                -prev["avgRating"],
                -prev["ratingCount"],
                prev["movieId"],
            ) <= (
                -curr["avgRating"],
                -curr["ratingCount"],
                curr["movieId"],
            ), "TOP10 未按平均分 / 人数降序"

    top_movies_matched = sum(1 for item in default_top10 if item.get("sourceMovieId"))
    distinct_users = etl_summary.get("distinctUsers")
    date_range = etl_summary.get("dateRange", {})
    rating_distribution = etl_summary.get("ratingDistribution", {})
    channels = etl_summary.get("channels", {})
    matched_meta_count = sum(
        1
        for row in dim_rows
        if str(row.get("ml_movie_id") or "").strip().isdigit()
        and int(row["ml_movie_id"]) in scan["statsByMl"]
    )

    meta = {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "title": "电影评分平均分 TOP 10 · MapReduce 全量真实评分计算结果",
        "dataset": etl_summary.get("dataset", "ml-32m"),
        "totalLogs": total_logs,
        "mapPairs": total_logs,
        "totalMovies": total_movies,
        "algorithm": {
            "minRatingCount": DEFAULT_THRESHOLD,
            "topN": TOP_N,
            "ratingScale": "1-10",
            "thresholds": THRESHOLDS,
            "sortRule": "avg_rating DESC, rating_count DESC, movie_id ASC",
        },
        "input": {
            "file": "GroupLens ml-32m/ratings.csv（全量）+ IMDb 官方公开数据集融合维表 + bigdata/data/ratings.tsv（实跑子集）",
            "format": "user_id\\tmovie_id\\trating\\tdate（全量流式聚合；子集为无表头 4 列 TSV）",
            "realLogRows": total_logs,
            "validRows": total_logs,
            "invalidRows": etl_summary.get("invalidRows", 0),
            "distinctUsers": distinct_users,
            "distinctMovies": total_movies,
            "dateRange": date_range,
            "channels": channels,
            "sampleFile": "bigdata/data/ratings.tsv",
            "sampleRows": sample["realLogRows"],
            "fullAggregatesFile": "bigdata/data/mr_full_aggregates.tsv.gz",
        },
        "realLogRows": total_logs,
        "validRows": total_logs,
        "mapOutputPairs": total_logs,
        "combinedPairs": total_movies,
        "aggregatedMovies": total_movies,
        "keptMovies": scan["candidateCounts"][DEFAULT_THRESHOLD],
        "filteredMoviesUnder10": scan["filteredCounts"][DEFAULT_THRESHOLD],
        "filteredMoviesSampleNote": (
            f"按平均分降序抽样展示高分冷门前 {len(filtered_movies_sample)} 部代表"
        ),
        "filteredMovies": filtered_movies_sample,
        "top10": default_top10,
        "thresholds": thresholds_meta,
        "intermediateSamples": {
            "sourceFile": "bigdata/data/ratings.tsv（实跑子集真实执行 mapper/combiner/reducer 输出）",
            "input": sample["inputSamples"],
            "map": sample["mapSamples"],
            "combiner": sample["combinerSamples"],
            "reduce": sample_reduce_samples,
        },
        "samplePipeline": {
            "file": "bigdata/data/ratings.tsv",
            "realLogRows": sample["realLogRows"],
            "validRows": sample["validRows"],
            "invalidRows": sample["invalidRows"],
            "distinctUsers": sample["distinctUsers"],
            "distinctMovies": sample["distinctMovies"],
            "mapOutputPairs": sample["mapOutputPairs"],
            "combinedPairs": sample["combinedPairs"],
            "aggregatedMovies": len(sample["aggregated"]),
            "keptMovies": sample_filter_kept,
            "filteredMoviesUnder10": sample_filter_filtered,
            "top10": sample_top10,
        },
        "stages": {
            "map": {
                "description": "全量按 \\t/CSV 解析日志，清洗非法评分（非 1-10），以 movie_id 为 Key 输出 (rating, 1)",
                "inputRecords": total_logs,
                "invalidSkipped": etl_summary.get("invalidRows", 0),
                "outputKeyValuePairs": total_logs,
                "samples": sample["mapSamples"],
                "samplesFrom": "bigdata/data/ratings.tsv 实跑子集",
            },
            "sort": {
                "description": "按 movie_id 对 Map 输出做 Shuffle 排序",
                "outputRecords": total_logs,
            },
            "combiner": {
                "description": "Map 端本地按 movie_id 预聚合为 (sum_rating, count)，全量 3,200 万对压缩为 8 万+ 对",
                "inputKeyValuePairs": total_logs,
                "outputKeyValuePairs": total_movies,
                "compressionRatio": round(total_movies / max(1, total_logs), 6),
                "samples": sample["combinerSamples"],
                "samplesFrom": "bigdata/data/ratings.tsv 实跑子集",
            },
            "reduce": {
                "description": "汇总总分与总评分人数，计算精确平均分",
                "aggregatedMovies": total_movies,
                "samples": sample_reduce_samples,
                "samplesFrom": "bigdata/data/ratings.tsv 实跑子集",
            },
            "filter": {
                "description": "多档阈值过滤（1/10/100/1000/5000）评分人数不足电影；默认课设标准 < 10 剔除",
                "threshold": DEFAULT_THRESHOLD,
                "keptMovies": scan["candidateCounts"][DEFAULT_THRESHOLD],
                "filteredMovies": scan["filteredCounts"][DEFAULT_THRESHOLD],
                "filteredMoviesByThreshold": {
                    str(th): scan["filteredCounts"][th] for th in THRESHOLDS
                },
                "representativeFiltered": filtered_movies_sample[:8],
                "sampleNote": f"全库共剔除 {scan['filteredCounts'][DEFAULT_THRESHOLD]:,} 部，此处展示高分冷门前 {len(filtered_movies_sample)} 条",
            },
            "top10": {
                "description": "按平均分降序（同分按人数降序）取 TOP 10；全库 8 万+ 部日志池多档阈值 TOP10 见 thresholds",
                "items": default_top10,
            },
        },
        "dimJoin": {
            "dimMovies": len(dim_rows),
            "factMovies": matched_meta_count,
            "backfilledMovies": backfilled,
            "moviesJsonTotal": movies_total,
            "moviesJsonBytes": movies_bytes,
            "moviesJsonMB": round(movies_bytes / 1048576, 3),
            "top10Matched": top_movies_matched,
            "moviesJsonPaths": [str(path.relative_to(ROOT)).replace("\\", "/") for path in MOVIES_JSON_PATHS],
            "backfillFields": [
                "dimMovieId", "mrRatingCount", "mrAvgRating", "mrRatingSum",
            ],
            "mapping": "MovieLens links.csv imdbId → IMDb 官方数据集 title.basics/ratings/crew/akas 融合；保留爬虫精品维表",
            "moviesLibrary": etl_summary.get("moviesLibrary", {}),
        },
        "verification": {
            "allTop10RatingCountAtLeast10": all(
                item["ratingCount"] >= DEFAULT_THRESHOLD for item in default_top10
            ),
            "thresholdsVerified": True,
            "top10SortedDesc": True,
            "avgTimesCountEqualsSum": True,
            "ratingDistribution": rating_distribution,
            "sampleStreamingRows": sample["realLogRows"],
        },
    }
    META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    # 读取回填后的 movies.json 用于验收打印
    public_movies = json.loads(MOVIES_JSON_PATHS[0].read_text(encoding="utf-8"))
    by_title = {movie.get("title"): movie for movie in public_movies}
    classics = ["肖申克的救赎", "教父", "蝙蝠侠：黑暗骑士", "控方证人", "霸王别姬"]

    print("=" * 80)
    print("GroupLens ml-32m 千万级真实评分 · MapReduce 本地流水线完成")
    print("=" * 80)
    print(f"全量真实日志条数 totalLogs      : {total_logs:,}")
    print(f"全量 Map 输出键值对 mapPairs    : {total_logs:,}")
    print(f"全量 Reduce 聚合影片数          : {total_movies:,}")
    print(f"默认 <10 过滤剔除电影数         : {scan['filteredCounts'][10]:,}")
    print(f"默认 >=10 有效候选电影数        : {scan['candidateCounts'][10]:,}")
    for th in THRESHOLDS:
        print(
            f"  阈值 >= {th:<5} : 剔除 {scan['filteredCounts'][th]:>9,} 部 · "
            f"候选 {scan['candidateCounts'][th]:>9,} 部 · "
            f"TOP1 {threshold_top10[th][0]['title']} ({threshold_top10[th][0]['avgRating']:.2f} / {threshold_top10[th][0]['ratingCount']:,} 人)"
            if threshold_top10[th] else f"  阈值 >= {th:<5} : 无候选"
        )
    print("-" * 80)
    print("实跑子集 ratings.tsv Streaming 结果：")
    print(
        f"  行数 {sample['realLogRows']:,} · Map输出 {sample['mapOutputPairs']:,} · "
        f"聚合 {len(sample['aggregated']):,} 部 · 过滤<10 {sample_filter_filtered:,} 部"
    )
    print("-" * 80)
    print("经典影片回填到 ml-32m 全量真实评分人数（万人级）：")
    for title in classics:
        movie = by_title.get(title)
        if movie:
            print(
                f"  《{title}》 : mrRatingCount={movie.get('mrRatingCount', 0):,} 人 · "
                f"mrAvgRating={movie.get('mrAvgRating')} · "
                f"（全网 reviewCount={movie.get('reviewCount')} / rating={movie.get('rating')} 保持不变）"
            )
    print("-" * 80)
    print("全库默认阈值 >= 10 TOP 10：")
    for item in default_top10:
        print(
            f"  {item['rank']:>2}. {item['movieId']:<7} {item['title']:<34} "
            f"{item['avgRating']:.4f} 分 / {item['ratingCount']:,} 人"
        )
    print(f"融合维表匹配且有真实评分：{matched_meta_count}/{len(dim_rows)} · movies.json 回填：{backfilled}/{movies_total}")
    print(f"movies.json 最终收录影片总数：{movies_total:,} 部（目标 4,000 - 5,000 部）")
    platform_counts = Counter(str(movie.get("platform")) for movie in public_movies)
    print("各平台最终入库部数与占比：")
    for platform, count in sorted(platform_counts.items(), key=lambda item: (-item[1], item[0])):
        print(f"  - {platform:<8}: {count:>5} 部 · 占比 {count / max(1, movies_total) * 100:>5.2f}%")
    print(f"movies.json 文件体积：{movies_bytes / 1048576:.3f} MB（{movies_bytes:,} bytes，目标 <= 2.2MB）")
    print(f"元数据输出：{META_PATH}")
    print("校验：全档 TOP10 人数阈值 / 排序 / 均值一致性 全部通过")
    print("=" * 80)


if __name__ == "__main__":
    main()
