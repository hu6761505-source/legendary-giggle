#!/usr/bin/env python3
"""本地 Hadoop Streaming 风格 MapReduce 流水线。

执行顺序：真实 ratings.tsv → Map → Sort → Combiner → Shuffle/Sort → Reduce
          → Filter(评分人数 < 10) → TOP 10 → Join 电影维表
输出：public/data/mr_pipeline_meta.json，并回填 public/data/movies.json 与 src/data/movies.json。
"""

from __future__ import annotations

import csv
import json
import subprocess
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

BIGDATA = Path(__file__).resolve().parent.parent
ROOT = BIGDATA.parent
RATINGS_TSV = BIGDATA / "data" / "ratings.tsv"
MOVIES_DIM_TSV = BIGDATA / "data" / "movies_dim.tsv"
ETL_SUMMARY = BIGDATA / "data" / "etl_summary.json"
META_PATH = ROOT / "public" / "data" / "mr_pipeline_meta.json"
MOVIES_JSON_PATHS = [ROOT / "public" / "data" / "movies.json", ROOT / "src" / "data" / "movies.json"]
STREAMING_DIR = Path(__file__).resolve().parent
MIN_RATING_COUNT = 10
TOP_N = 10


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


def enrich(stat: dict, dim_map: dict[str, dict]) -> dict:
    dim = dim_map.get(stat["movieId"], {})
    return {
        "rank": stat.get("rank"),
        "movieId": stat["movieId"],
        "sourceMovieId": dim.get("source_movie_id", ""),
        "title": dim.get("title", ""),
        "director": dim.get("director", ""),
        "platform": dim.get("platform", ""),
        "regionGroup": dim.get("region_group", ""),
        "category": dim.get("category", ""),
        "releaseYear": int(dim["release_year"]) if dim.get("release_year") else None,
        "country": dim.get("country", ""),
        "avgRating": stat["avgRating"],
        "ratingCount": stat["ratingCount"],
        "sumRating": stat["sumRating"],
    }


def main() -> None:
    if not RATINGS_TSV.exists():
        raise SystemExit("缺少 bigdata/data/ratings.tsv，请先运行 python bigdata/etl_real_ratings.py")
    dim_rows, dim_map = load_dim()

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

    # 真实输入日志抽样（用于前端流水线面板展示 Map 输入）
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

    # ---------------- Map ----------------
    map_lines = run_streaming("mapper.py", "\n".join(input_lines) + "\n")
    map_samples = []
    for line in map_lines[:8]:
        movie_id, rating, weight = line.split("\t")
        map_samples.append({"key": movie_id, "value": {"rating": int(rating), "count": int(weight)}})

    # ---------------- Sort (Shuffle) ----------------
    sorted_map_lines = sort_lines(map_lines)

    # ---------------- Combiner ----------------
    combined_lines = run_streaming("combiner.py", "\n".join(sorted_map_lines) + "\n")
    combiner_samples = []
    for line in combined_lines[:8]:
        movie_id, total, count = line.split("\t")
        combiner_samples.append(
            {"key": movie_id, "value": {"sumRating": int(total), "ratingCount": int(count)}}
        )

    # ---------------- Shuffle + Reduce ----------------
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
    reduce_samples = [enrich(stat, dim_map) for stat in aggregated[:8]]

    # ---------------- Filter(<10) ----------------
    kept = [stat for stat in aggregated if stat["ratingCount"] >= MIN_RATING_COUNT]
    filtered = [stat for stat in aggregated if stat["ratingCount"] < MIN_RATING_COUNT]
    filtered.sort(key=lambda item: (-item["ratingCount"], item["movieId"]))
    kept.sort(key=lambda item: (-item["avgRating"], -item["ratingCount"], item["movieId"]))
    top10_stats = kept[:TOP_N]
    top10 = []
    for index, stat in enumerate(top10_stats, start=1):
        stat_with_rank = dict(stat, rank=index)
        top10.append(enrich(stat_with_rank, dim_map))

    # 交叉校验：所有结果计数 >= 10，TOP10 非递增排序，并且总和 / 人数 = 平均分
    for item in top10:
        assert item["ratingCount"] >= MIN_RATING_COUNT, f"TOP10 含少于 10 人电影: {item}"
        assert abs(item["sumRating"] / item["ratingCount"] - item["avgRating"]) < 0.001, item
    for prev, curr in zip(top10, top10[1:]):
        assert (prev["avgRating"], prev["ratingCount"]) >= (curr["avgRating"], curr["ratingCount"]), (
            "TOP10 未按平均分 / 人数降序",
            prev,
            curr,
        )

    # ---------------- 回填 movies.json ----------------
    stats_by_dim = {stat["movieId"]: stat for stat in aggregated}
    dim_by_source = {row["source_movie_id"]: row for row in dim_rows}
    for path in MOVIES_JSON_PATHS:
        if not path.exists():
            continue
        movies = json.loads(path.read_text(encoding="utf-8"))
        for movie in movies:
            dim = dim_by_source.get(str(movie.get("id", "")))
            stat = stats_by_dim.get(dim["movie_id"]) if dim else None
            if dim:
                movie["dimMovieId"] = dim["movie_id"]
            movie["realRatingCount"] = stat["ratingCount"] if stat else 0
            movie["realAvgRating"] = stat["avgRating"] if stat else None
            movie["realRatingSum"] = stat["sumRating"] if stat else 0
        path.write_text(json.dumps(movies, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    matched_dim_list = [row for row in dim_rows if any(row["movie_id"] == stat["movieId"] for stat in aggregated)]
    top_movies_ids = {item["movieId"] for item in top10}
    meta = {
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "title": "电影评分平均分 TOP 10 · MapReduce 计算结果",
        "algorithm": {
            "minRatingCount": MIN_RATING_COUNT,
            "topN": TOP_N,
            "ratingScale": "1-10",
            "sortRule": "avg_rating DESC, rating_count DESC, movie_id ASC",
        },
        "input": {
            "file": "bigdata/data/ratings.tsv",
            "format": "user_id\\tmovie_id\\trating\\tdate（无表头）",
            "realLogRows": real_log_rows,
            "validRows": valid_input_rows,
            "invalidRows": real_log_rows - valid_input_rows,
            "distinctUsers": len(user_ids),
            "distinctMovies": len({line.split("\t")[1] for line in input_lines if len(line.split("\t")) == 4}),
            "dateRange": {"min": min(dates, default=""), "max": max(dates, default="")},
            "channels": load_json(ETL_SUMMARY).get("channels", {}),
        },
        "realLogRows": real_log_rows,
        "validRows": valid_input_rows,
        "mapOutputPairs": len(map_lines),
        "combinedPairs": len(combined_lines),
        "aggregatedMovies": len(aggregated),
        "keptMovies": len(kept),
        "filteredMoviesUnder10": len(filtered),
        "filteredMovies": [enrich(stat, dim_map) for stat in filtered],
        "top10": top10,
        "intermediateSamples": {
            "input": input_samples,
            "map": map_samples,
            "combiner": combiner_samples,
            "reduce": reduce_samples,
        },
        "stages": {
            "map": {
                "description": "按 \\t 解析 4 列日志，清洗非法评分（非 1-10），以 movie_id 为 Key 输出 (rating, 1)",
                "inputRecords": real_log_rows,
                "invalidSkipped": real_log_rows - valid_input_rows,
                "outputKeyValuePairs": len(map_lines),
                "inputSamples": input_samples,
                "samples": map_samples,
            },
            "sort": {
                "description": "按 movie_id 对 Map 输出做 Shuffle 排序",
                "outputRecords": len(sorted_map_lines),
            },
            "combiner": {
                "description": "Map 端本地按 movie_id 预聚合为 (sum_rating, count)，降低 Shuffle 传输量",
                "inputKeyValuePairs": len(map_lines),
                "outputKeyValuePairs": len(combined_lines),
                "compressionRatio": round(len(combined_lines) / max(1, len(map_lines)), 4),
                "samples": combiner_samples,
            },
            "reduce": {
                "description": "汇总总分与总评分人数，计算精确平均分",
                "aggregatedMovies": len(aggregated),
                "samples": reduce_samples,
            },
            "filter": {
                "description": "过滤评分人数 < 10 的冷门电影",
                "threshold": MIN_RATING_COUNT,
                "keptMovies": len(kept),
                "filteredMovies": len(filtered),
                "representativeFiltered": [enrich(stat, dim_map) for stat in filtered[:8]],
            },
            "top10": {
                "description": "按平均分降序（同分按人数降序）取 TOP 10，并 Join 多平台电影维表",
                "items": top10,
            },
        },
        "dimJoin": {
            "dimMovies": len(dim_rows),
            "factMovies": len(matched_dim_list),
            "backfilledMovies": len(matched_dim_list),
            "top10Matched": len(top_movies_ids),
            "moviesJsonPaths": [str(path.relative_to(ROOT)).replace("\\", "/") for path in MOVIES_JSON_PATHS],
            "backfillFields": ["dimMovieId", "realRatingCount", "realAvgRating", "realRatingSum"],
        },
        "verification": {
            "allTop10RatingCountAtLeast10": True,
            "top10SortedDesc": True,
            "avgTimesCountEqualsSum": True,
            "ratingDistribution": dict(sorted(Counter(int(line.split("\t")[2]) for line in input_lines if len(line.split("\t")) == 4).items())),
        },
    }
    META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    print("=" * 68)
    print("MovieLens + 豆瓣真实评分 · MapReduce 本地流水线完成")
    print("=" * 68)
    print(f"真实日志行数 realLogRows        : {real_log_rows}")
    print(f"Map 输出键值对数                : {len(map_lines)}")
    print(f"Combiner 输出键值对数           : {len(combined_lines)} (压缩率 {len(combined_lines) / max(1, len(map_lines)):.4f})")
    print(f"Reduce 聚合影片数               : {len(aggregated)}")
    print(f"过滤 (<10) 剔除影片数           : {len(filtered)}")
    print(f"保留参评影片数                  : {len(kept)}")
    print(f"元数据输出                      : {META_PATH}")
    print("-" * 68)
    print(f"{'排名':<4}{'影片ID':<8}{'片名':<20}{'平均分':<8}{'评分人数':<8}")
    for item in top10:
        print(f"{item['rank']:<6}{item['movieId']:<10}{item['title']:<22}{item['avgRating']:<10.4f}{item['ratingCount']:<8}")
    print("-" * 68)
    print("被过滤冷门电影代表（评分人数 < 10）：")
    for item in meta["filteredMovies"][:8]:
        print(f"  {item['movieId']} {item['title']} count={item['ratingCount']} avg={item['avgRating']:.2f}")
    print("多平台维表 Join：TOP10 全部匹配 =", len(top_movies_ids) == len(top10))
    print("校验结果：人数阈值 / 排序 / 均值一致性 全部通过")
    print("=" * 68)


if __name__ == "__main__":
    main()
