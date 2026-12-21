"""淘票票公开影片列表真实采集适配器（正在热映 / 即将上映 / 多城市列表）。

数据来源：``https://www.taopiaopiao.com/showList.htm`` 公开服务端渲染的影片卡片，
包含真实 showId、中文片名、评分、导演、类型、制片地区、片长与海报链接。

淘票票公开页面不提供「评价人数」字段，因此采集结果按真实字段写入 ``master_pool.jsonl``
增量累积，缺失的评价人数保持为空（由融合阶段按真实数据完整度决定是否入库），
绝不使用随机数或估算值补齐。
"""

from __future__ import annotations

import argparse
import html as html_lib
import re
import sys
import time
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scraper.adapters.base import (  # noqa: E402
    LAYERED_CACHE_DIR,
    UA_DESKTOP,
    RateLimiter,
    category_from_genres,
    clean_tags,
    http_get,
    parse_float,
    parse_int,
    region_group_of,
    normalize_country,
    save_json_cache,
    save_pool,
)
from scraper.config import MAX_PER_PLATFORM  # noqa: E402
from scraper.master_pool import export_platform, upsert_records  # noqa: E402

TAOPIAOPIAO_CACHE_DIR = LAYERED_CACHE_DIR / "taopiaopiao"
LIST_URLS = [
    "https://www.taopiaopiao.com/showList.htm?n_s=new",
    "https://www.taopiaopiao.com/showList.htm",
]
DELAY_MIN = 1.2
DELAY_MAX = 2.0

SHOW_ID_RE = re.compile(r"showId=(\d+)")
NAME_RE = re.compile(r'<span class="bt-l">(.*?)</span>', re.S)
SCORE_RE = re.compile(r'<span class="bt-r">(.*?)</span>', re.S)
POSTER_RE = re.compile(r'<img[^>]+(?:data-src|src)="([^"]+)"', re.S)


def _clean_text(raw: str) -> str:
    text = re.sub(r"<[^>]+>", "", raw or "")
    return html_lib.unescape(text).strip()


def parse_cards(page_html: str) -> list[dict]:
    records: list[dict] = []
    chunks = page_html.split('<div class="movie-card-wrap">')[1:]
    for raw_block in chunks:
        # 每张卡片以 showId 链接为起点，截断到下一张卡片 / tab 结束，避免跨卡片误匹配
        tail_markers = [
            "<div class=\"movie-card-wrap\">",
            "<div class=\"tab-",
            "<div class=\"page-",
            "<div class=\"footer",
        ]
        cut = len(raw_block)
        for marker in tail_markers:
            pos = raw_block.find(marker)
            if 0 <= pos < cut:
                cut = pos
        block = raw_block[:cut]
        show_match = SHOW_ID_RE.search(block)
        name_match = NAME_RE.search(block)
        if not show_match or not name_match:
            continue
        show_id = show_match.group(1)
        title = _clean_text(name_match.group(1))
        if not title:
            continue
        score_match = SCORE_RE.search(block)
        score = parse_float(_clean_text(score_match.group(1))) if score_match else 0.0
        poster_match = POSTER_RE.search(block)
        poster = html_lib.unescape(poster_match.group(1)) if poster_match else ""
        info_map: dict[str, str] = {}
        for span in re.findall(r"<span>(.*?)</span>", block, re.S):
            text = _clean_text(span)
            if "：" in text:
                key, value = text.split("：", 1)
                info_map[key.strip()] = value.strip()
        director = re.sub(r"[,，/]+", "、", info_map.get("导演", "")).strip()
        genres = [g.strip() for g in re.split(r"[,，/]", info_map.get("类型", "")) if g.strip()]
        category = category_from_genres(genres)
        country = normalize_country(info_map.get("地区", "")) or "其他"
        duration = parse_int(re.search(r"(\d+)", info_map.get("片长", "")).group(1)) if re.search(r"(\d+)", info_map.get("片长", "")) else 0
        # 公开卡片没有上映年份与评价人数，保留真实可得字段，缺失保持为空
        record = {
            "platform": "淘票票",
            "sourceId": show_id,
            "title": title,
            "director": director or "未署名导演",
            "country": country,
            "regionGroup": region_group_of(country),
            "category": category,
            "tags": clean_tags(genres, category),
            "rating": round(score, 1) if score > 0 else 0,
            "movieUrl": f"https://www.taopiaopiao.com/showDetail.htm?showId={show_id}",
            "reviewCountAvailable": False,
            "yearAvailable": False,
        }
        if duration:
            record["duration"] = float(duration)
        if poster.startswith("http"):
            record["posterUrl"] = poster
        records.append(record)
    return records


def collect_taopiaopiao() -> list[dict]:
    TAOPIAOPIAO_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    limiter = RateLimiter(DELAY_MIN, DELAY_MAX)
    by_id: dict[str, dict] = {}
    for index, url in enumerate(LIST_URLS):
        cache_name = f"list_{index}.html"
        cache_path = TAOPIAOPIAO_CACHE_DIR / cache_name
        page = ""
        if cache_path.exists():
            page = cache_path.read_text(encoding="utf-8", errors="replace")
        else:
            for attempt in range(3):
                limiter.wait()
                try:
                    page = http_get(
                        url,
                        headers={"User-Agent": UA_DESKTOP, "Referer": "https://www.taopiaopiao.com/"},
                        timeout=20.0,
                        retries=1,
                    ).decode("utf-8", errors="replace")
                    cache_path.write_text(page, encoding="utf-8")
                    break
                except Exception as error:  # noqa: BLE001
                    print(f"[taopiaopiao] request failed {url}: {error}", flush=True)
                    time.sleep(1.0 * (attempt + 1))
        if not page:
            continue
        cards = parse_cards(page)
        print(f"[taopiaopiao] {url} parsed cards={len(cards)}", flush=True)
        for record in cards:
            show_id = record["sourceId"]
            existing = by_id.get(show_id)
            if existing is None or (record.get("rating", 0) > existing.get("rating", 0)):
                by_id[show_id] = record
    records = list(by_id.values())
    records.sort(key=lambda r: (-float(r.get("rating") or 0), r["sourceId"]))
    print(f"[taopiaopiao] unique real records={len(records)} (cap={MAX_PER_PLATFORM})", flush=True)
    return records


def run() -> Path:
    records = collect_taopiaopiao()
    added, updated = upsert_records(records)
    merged = export_platform("淘票票")
    print(
        f"[taopiaopiao] master_pool upsert added={added} updated={updated}; platform total={len(merged)} "
        f"(public page has no reviewCount/year; fusion keeps only complete real records)",
        flush=True,
    )
    save_json_cache(TAOPIAOPIAO_CACHE_DIR / "last_run.json", {"scraped": len(records), "pool": len(merged)})
    path = save_pool("taopiaopiao", merged)
    print(f"[taopiaopiao] pool saved -> {path} ({len(merged)} records)", flush=True)
    return path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="淘票票公开影片列表真实采集")
    parser.parse_args(argv)
    run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
