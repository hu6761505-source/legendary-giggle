"""电影字段的确定性推导规则（与前端 src/utils/derive.ts 保持一致）。"""

from __future__ import annotations

import re

from .config import COUNTRY_ALIASES, COUNTRY_REGION_GROUP

COUNTRIES: tuple[str, ...] = tuple(COUNTRY_REGION_GROUP.keys())

_COUNTRY_POOL = (
    ["中国大陆"] * 34
    + ["美国"] * 30
    + ["日本"] * 12
    + ["英国"] * 8
    + ["法国"] * 6
    + ["中国香港"] * 6
    + ["韩国"] * 6
    + ["意大利"] * 4
    + ["德国"] * 4
    + ["西班牙"] * 4
    + ["中国台湾"] * 3
    + ["印度"] * 3
    + ["加拿大"] * 3
    + ["澳大利亚"] * 2
)


def fnv1a(text: str) -> int:
    digest = 0x811C9DC5
    for byte in text.encode("utf-8"):
        digest ^= byte
        digest = (digest * 0x01000193) & 0xFFFFFFFF
    return digest


def stable_hash(seed: str) -> int:
    return fnv1a(seed)


def _jitter(seed: str, spread: int = 6) -> float:
    return 1 + ((stable_hash(seed) % (spread * 2 + 1)) - spread) / 100


def _clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def normalize_country(raw: str | None) -> str | None:
    text = re.sub(r"\s+", "", str(raw or ""))
    if not text:
        return None
    if text in COUNTRIES:
        return text
    if text in COUNTRY_ALIASES:
        return COUNTRY_ALIASES[text]
    for country in COUNTRIES:
        if country in text:
            return country
    for alias, canonical in COUNTRY_ALIASES.items():
        if len(alias) >= 2 and alias in text:
            return canonical
    return None


def region_group_of(country: str) -> str:
    normalized = normalize_country(country) or country
    return COUNTRY_REGION_GROUP.get(normalized, "其他地区")


def default_country(seed: str) -> str:
    return _COUNTRY_POOL[stable_hash(f"country|{seed}") % len(_COUNTRY_POOL)]


def estimate_wish_count(review_count: int, rating: float, seed: str) -> int:
    factor = _clamp((rating - 5.5) / 4.5, 0.0, 1.0)
    value = review_count * (0.16 + 0.22 * factor) * _jitter(f"wish|{seed}")
    return int(_clamp(round(value / 10) * 10, 500, 5_000_000))


CATEGORY_BOX_WEIGHTS = {
    "科幻": 1.6, "动作": 1.5, "动画": 1.35, "奇幻": 1.3, "战争": 1.15,
    "犯罪": 1.05, "剧情": 0.95, "悬疑": 0.95, "喜剧": 0.9, "爱情": 0.85, "其他": 0.8,
}


def estimate_box_office(review_count: int, rating: float, category: str, seed: str) -> int:
    factor = _clamp((rating - 5.5) / 4.5, 0.0, 1.0)
    weight = CATEGORY_BOX_WEIGHTS.get(category, 0.8)
    value = review_count * (0.04 + 0.12 * factor) * weight * _jitter(f"box|{seed}", 10)
    return int(_clamp(round(value / 10) * 10, 50, 600_000))


def build_movie_url(platform: str, title: str) -> str:
    from urllib.parse import quote

    keyword = quote(title.strip())
    mapping = {
        "豆瓣电影": f"https://search.douban.com/movie/subject_search?search_text={keyword}",
        "猫眼电影": f"https://www.maoyan.com/query?kw={keyword}",
        "淘票票": f"https://www.taopiaopiao.com/search?keyword={keyword}",
        "IMDb": f"https://www.imdb.com/find/?q={keyword}",
        "TMDb": f"https://www.themoviedb.org/search?query={keyword}",
    }
    return mapping.get(platform, mapping["豆瓣电影"])


def ensure_movie_url(raw: str | None, platform: str, title: str) -> str:
    text = str(raw or "").strip()
    if re.match(r"^https?://", text, flags=re.I) and len(text) > 12:
        return text
    return build_movie_url(platform, title)
