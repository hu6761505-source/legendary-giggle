#!/usr/bin/env python3
"""Hadoop Streaming Combiner：Map 端按 movie_id 本地预聚合为 (sum_rating, count)。

输入（stdin，已按 key 排序）：电影ID\t评分\t1
输出（stdout）：电影ID\t评分总和\t评分条数
"""

from __future__ import annotations

import sys


def flush(movie_id: str, total: int, count: int) -> None:
    if movie_id and count > 0:
        sys.stdout.write(f"{movie_id}\t{total}\t{count}\n")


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
            rating = int(parts[1])
            weight = int(parts[2])
        except ValueError:
            continue
        if not movie_id:
            continue
        if current_movie is None:
            current_movie = movie_id
        if movie_id != current_movie:
            flush(current_movie, total, count)
            current_movie = movie_id
            total = 0
            count = 0
        total += rating
        count += weight
    flush(current_movie or "", total, count)


if __name__ == "__main__":
    main()
