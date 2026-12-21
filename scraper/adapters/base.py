"""多平台真实数据采集适配器公共工具：限速、重试、本地缓存、字段规范化。"""

from __future__ import annotations

import json
import random
import ssl
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

try:
    from ..config import (
        CATEGORY_ALIASES,
        COUNTRY_ALIASES,
        COUNTRY_REGION_GROUP,
        INVALID_TAG_MARKERS,
        INVALID_TAG_VALUES,
        PROJECT_ROOT,
    )
except ImportError:  # 直接以脚本方式执行时
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
    from scraper.config import (  # type: ignore
        CATEGORY_ALIASES,
        COUNTRY_ALIASES,
        COUNTRY_REGION_GROUP,
        INVALID_TAG_MARKERS,
        INVALID_TAG_VALUES,
        PROJECT_ROOT,
    )

CACHE_ROOT = PROJECT_ROOT / "bigdata" / "cache"
POOL_DIR = CACHE_ROOT / "platform_pools"
LAYERED_CACHE_DIR = CACHE_ROOT / "scraper_cache"

UA_DESKTOP = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
UA_MOBILE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
)

GENRE_TO_CATEGORY: tuple[tuple[tuple[str, ...], str], ...] = (
    (("Sci-Fi", "Science Fiction", "科幻"), "科幻"),
    (("Animation", "动画", "动漫"), "动画"),
    (("Action", "Adventure", "动作", "冒险", "武侠"), "动作"),
    (("Comedy", "喜剧"), "喜剧"),
    (("Thriller", "Mystery", "Horror", "悬疑", "惊悚", "恐怖"), "悬疑"),
    (("Crime", "犯罪"), "犯罪"),
    (("Romance", "爱情"), "爱情"),
    (("Fantasy", "奇幻", "魔幻"), "奇幻"),
    (("War", "战争"), "战争"),
    (("Drama", "Biography", "History", "Family", "剧情", "传记", "历史", "家庭"), "剧情"),
)


class RateLimiter:
    """礼貌限速器：每次请求前随机等待 min_delay - max_delay 秒。"""

    def __init__(self, min_delay: float = 1.2, max_delay: float = 2.0) -> None:
        self.min_delay = min_delay
        self.max_delay = max_delay
        self._last = 0.0

    def wait(self) -> None:
        delay = random.uniform(self.min_delay, self.max_delay)
        now = time.monotonic()
        gap = delay - (now - self._last)
        if gap > 0:
            time.sleep(gap)
        self._last = time.monotonic()


def http_get(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 20.0,
    retries: int = 2,
    backoff: float = 1.6,
) -> bytes:
    """带重试的 GET（SSL 容错）；失败抛出最后一次异常。"""
    merged_headers = {"User-Agent": UA_DESKTOP, "Accept": "*/*"}
    if headers:
        merged_headers.update(headers)
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    last_error: Exception | None = None
    for attempt in range(retries + 1):
        try:
            request = urllib.request.Request(url, headers=merged_headers)
            with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            last_error = error
            if attempt < retries:
                time.sleep(backoff ** attempt)
    assert last_error is not None
    raise last_error


def load_json_cache(path: Path) -> Any:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return None


def save_json_cache(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def save_pool(platform_slug: str, records: list[dict]) -> Path:
    POOL_DIR.mkdir(parents=True, exist_ok=True)
    path = POOL_DIR / f"source_{platform_slug}.json"
    save_json_cache(path, records)
    return path


def normalize_country(raw: Any) -> str:
    if isinstance(raw, (list, tuple)):
        for item in raw:
            country = normalize_country(item)
            if country:
                return country
        return ""
    text = str(raw or "").strip()
    if not text:
        return ""
    for part in text.replace("，", ",").replace("/", ",").replace("、", ",").split(","):
        part = part.strip()
        if not part:
            continue
        part = COUNTRY_ALIASES.get(part, part)
        if part in COUNTRY_REGION_GROUP:
            return part
    return ""


def region_group_of(country: str) -> str:
    return COUNTRY_REGION_GROUP.get(country, "其他地区")


def category_from_genres(genres: list[str]) -> str:
    for genre in genres:
        for keywords, category in GENRE_TO_CATEGORY:
            if any(keyword.lower() in str(genre).lower() for keyword in keywords):
                return category
        mapped = CATEGORY_ALIASES.get(str(genre).strip())
        if mapped and mapped != "其他":
            return mapped
    return "其他"


def clean_tags(raw_tags: list[str], fallback_category: str = "剧情") -> list[str]:
    tags: list[str] = []
    for raw in raw_tags:
        tag = str(raw or "").strip()
        if not tag or len(tag) > 12:
            continue
        if tag in INVALID_TAG_VALUES or any(marker in tag for marker in INVALID_TAG_MARKERS):
            continue
        if tag not in tags:
            tags.append(tag)
    if len(tags) < 2:
        for extra in (fallback_category, "剧情"):
            if extra and extra not in tags:
                tags.append(extra)
            if len(tags) >= 2:
                break
    return tags[:4]


def parse_int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip().replace(",", "")
    if not text:
        return default
    try:
        if text.endswith("万"):
            return int(float(text[:-1]) * 10_000)
        return int(float(text))
    except ValueError:
        return default


def parse_float(value: Any, default: float = 0.0) -> float:
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    if not text:
        return default
    try:
        return float(text)
    except ValueError:
        return default
