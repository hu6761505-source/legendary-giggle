"""从 IMDb 公开搜索建议接口抓取电影海报直链，写入 scraper/movie_posters.json。

用法：python scraper/fetch_posters.py
IMDb 图片 CDN（m.media-amazon.com）支持无 Referer 直连，与前端 no-referrer 策略兼容。
"""

from __future__ import annotations

import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import quote

import httpx

SCRAPER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRAPER_DIR))

from seed_movies_data import RAW_MOVIES  # noqa: E402
from seed_movies_data_foreign import RAW_MOVIES_FOREIGN  # noqa: E402

MAP_PATH = SCRAPER_DIR / "movie_posters.json"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
}


def all_movies() -> list[tuple[str, str, str]]:
    rows = (RAW_MOVIES + "\n" + RAW_MOVIES_FOREIGN).strip().splitlines()
    movies: list[tuple[str, str, str]] = []
    seen: set[str] = set()
    for line in rows:
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [part.strip() for part in line.split("|")]
        title, director, year = parts[0], parts[1], parts[2]
        if title in seen:
            continue
        seen.add(title)
        movies.append((title, director, year))
    return movies


def optimize_image(url: str) -> str:
    # 342px 宽竖版规格，足够 3:4 小海报清晰显示且显著降低流量
    if "._V1_" in url:
        base = url.split("._V1_")[0]
        return f"{base}._V1_QL75_UX342_.jpg"
    return url.replace("http://", "https://")


def pick_poster(title: str, year: str, payload: dict) -> str | None:
    items = payload.get("d") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return None
    best: tuple[int, str] | None = None
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            continue
        image = item.get("i") if isinstance(item.get("i"), dict) else None
        url = str(image.get("imageUrl") or "").strip() if image else ""
        if not url:
            continue
        kind = str(item.get("qid") or item.get("q") or "").lower()
        if kind in {"tvseries", "tvepisode", "tvminiseries", "videoGame", "podcastseries"}:
            continue
        score = 1 if index == 0 else 0
        item_year = str(item.get("y") or "")
        if item_year == year:
            score += 6
        elif item_year and abs(int(item_year) - int(year)) <= 1:
            score += 2
        if score > 0 and (best is None or score > best[0]):
            best = (score, url)
    return optimize_image(best[1]) if best else None


def fetch_one(client: httpx.Client, movie: tuple[str, str, str]) -> tuple[str, str | None]:
    title, _director, year = movie
    for attempt in range(2):
        try:
            response = client.get(
                f"https://v3.sg.media-imdb.com/suggestion/x/{quote(title)}.json",
                params={"includeArtwork": "true"},
                headers=HEADERS,
            )
            if response.status_code == 200:
                return title, pick_poster(title, year, response.json())
            time.sleep(1 + attempt * 2)
        except Exception:
            time.sleep(1 + attempt * 2)
    return title, None


def main() -> None:
    movies = all_movies()
    existing: dict[str, str] = {}
    if MAP_PATH.exists():
        existing = {
            key: value
            for key, value in json.loads(MAP_PATH.read_text(encoding="utf-8")).items()
            if "media-amazon.com" in value
        }
    pending = [movie for movie in movies if not existing.get(movie[0])]
    print(f"total titles={len(movies)}, pending={len(pending)}", flush=True)
    found = dict(existing)

    with httpx.Client(timeout=12.0, follow_redirects=True) as client:
        with ThreadPoolExecutor(max_workers=5) as pool:
            futures = [pool.submit(fetch_one, client, movie) for movie in pending]
            for index, future in enumerate(as_completed(futures), start=1):
                title, url = future.result()
                if url:
                    found[title] = url
                if index % 30 == 0:
                    MAP_PATH.write_text(json.dumps(found, ensure_ascii=False, indent=1), encoding="utf-8")
                    print(f"progress {index}/{len(pending)} found={len(found)}", flush=True)
                time.sleep(0.03)

    MAP_PATH.write_text(json.dumps(found, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"saved {len(found)} poster urls -> {MAP_PATH}", flush=True)


if __name__ == "__main__":
    main()
