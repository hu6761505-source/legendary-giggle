#!/usr/bin/env python3
"""Hadoop Streaming Mapper：解析 4 列真实评分日志，输出 (movie_id, rating, 1)。

输入（stdin）：用户ID\t电影ID\t评分(1-10)\t评分时间(YYYY-MM-DD)
输出（stdout）：电影ID\t评分\t1
非法行（列数不足、评分非整数或不在 1-10）直接丢弃。
"""

from __future__ import annotations

import sys


def main() -> None:
    for raw_line in sys.stdin:
        line = raw_line.rstrip("\r\n")
        if not line:
            continue
        parts = line.split("\t")
        if len(parts) != 4:
            continue
        user_id, movie_id, rating_text, rating_date = (part.strip() for part in parts)
        if not user_id or not movie_id or not rating_date:
            continue
        try:
            rating = int(rating_text)
        except ValueError:
            continue
        if not 1 <= rating <= 10:
            continue
        sys.stdout.write(f"{movie_id}\t{rating}\t1\n")


if __name__ == "__main__":
    main()
