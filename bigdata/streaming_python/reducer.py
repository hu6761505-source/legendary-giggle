#!/usr/bin/env python3
"""Hadoop Streaming Reducer：汇总每部电影的评分总和与评分人数，计算精确平均分。

输入（stdin，按 key 排序）：电影ID\t评分总和\t评分条数（来自 Combiner 或 Mapper）
输出（stdout）：电影ID\t平均分\t评分人数\t评分总和
说明：评分人数 < 10 的过滤在流水线的 Filter 阶段统一执行（与 run_mr_pipeline 元数据统计一致）。
"""

from __future__ import annotations

import sys


def emit(movie_id: str, total: int, count: int) -> None:
    if not movie_id or count <= 0:
        return
    avg_rating = round(total / count, 4)
    sys.stdout.write(f"{movie_id}\t{avg_rating:.4f}\t{count}\t{total}\n")


def main() -> None:
    current_movie: str | None = None
    total = 0
    count = 0
    for raw_line in sys.stdin:
        line = raw_line.rstrip("\r\n")
        if not line:
            continue
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        movie_id = parts[0].strip()
        try:
            subtotal = int(parts[1])
            weight = int(parts[2])
        except ValueError:
            continue
        if not movie_id:
            continue
        if current_movie is None:
            current_movie = movie_id
        if movie_id != current_movie:
            emit(current_movie, total, count)
            current_movie = movie_id
            total = 0
            count = 0
        total += subtotal
        count += weight
    emit(current_movie or "", total, count)


if __name__ == "__main__":
    main()
