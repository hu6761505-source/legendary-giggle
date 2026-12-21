"""电影字段清洗与规范化：把各数据源的脏数据映射到统一电影数据契约。"""

from __future__ import annotations

import ast
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Iterable, Sequence

from pydantic import ValidationError

from .config import (
    CATEGORY_ALIASES,
    CATEGORY_KEYWORDS,
    COUNTRY_REGION_GROUP,
    DEFAULT_CATEGORY,
    DEFAULT_PLATFORM,
    DEFAULT_RATING,
    IMPUTE_MISSING_MONTH,
    IMPUTE_MISSING_RATING,
    INVALID_TAG_MARKERS,
    INVALID_TAG_VALUES,
    PLATFORM_ALIASES,
    REGION_GROUP_ALIASES,
    STATUS_ALIASES,
)
from .derive import normalize_country, region_group_of
from .models import MovieRecord

_NUMBER_CLEAN = re.compile(r"[,\s，]")
_NUMBER_PATTERN = re.compile(r"(\d+(?:\.\d+)?)\s*([万萬亿億千kKwW]?)")
_MONTH_PATTERNS = (
    re.compile(r"^(\d{4})[-/.年](\d{1,2})月?(?:[-/.]\d{1,2}日?)?$"),
    re.compile(r"^(\d{4})(\d{2})$"),
)
_BRACKETS = re.compile(r"[《》「」“”\"]")
_TAG_SPLIT = re.compile(r"[|,，;；/、\s]+")
_TAG_TRIM = re.compile(r"^[\s'\"\[\]()（）]+|[\s'\"\[\]()（）]+$")
_MULTIPLIERS = {"万": 10_000, "萬": 10_000, "w": 10_000, "W": 10_000, "亿": 100_000_000, "億": 100_000_000, "千": 1_000, "k": 1_000, "K": 1_000}


@dataclass
class CleanResult:
    """清洗结果：有效记录 + 跳过 / 去重 / 补全统计 + 逐条原因。"""

    records: list[MovieRecord] = field(default_factory=list)
    skipped: int = 0
    duplicates: int = 0
    errors: list[str] = field(default_factory=list)
    imputed: dict[str, int] = field(
        default_factory=lambda: {
            "rating": 0, "releaseMonth": 0, "wishCount": 0,
            "boxOffice": 0, "country": 0, "movieUrl": 0,
        }
    )
    reason_counts: dict[str, int] = field(default_factory=dict)
    source_counts: dict[str, int] = field(default_factory=dict)
    raw_count: int = 0

    @property
    def total(self) -> int:
        return self.raw_count

    def add_error(self, message: str, limit: int = 80) -> None:
        if len(self.errors) < limit:
            self.errors.append(message)

    def count_reason(self, reason: str) -> None:
        self.reason_counts[reason] = self.reason_counts.get(reason, 0) + 1


def parse_number(value: Any) -> float | None:
    """稳健解析中文数值：1,234,567 / 128.4万 / 1.2亿 / 50万+ / 850000。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if value >= 0 else None
    text = _NUMBER_CLEAN.sub("", str(value).strip())
    if not text or text.startswith(("-", "－", "−", "—")):
        return None
    match = _NUMBER_PATTERN.search(text)
    if not match:
        return None
    number = float(match.group(1)) * _MULTIPLIERS.get(match.group(2), 1)
    return number if number >= 0 else None


def parse_rating(value: Any) -> float | None:
    """评分数值化；兼容 5 分制（自动 ×2），保留 1 位小数。"""
    number = parse_number(value)
    if number is None:
        return None
    if 0 < number <= 5.2:
        number *= 2
    return round(number, 1)


def normalize_month(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    for pattern in _MONTH_PATTERNS:
        match = pattern.match(text)
        if match:
            year, month = int(match.group(1)), int(match.group(2))
            if 1 <= month <= 12:
                return f"{year:04d}-{month:02d}"
    return None


def normalize_status(value: Any, default: str = "经典佳作") -> str:
    text = str(value or "").strip()
    if not text:
        return default
    if text in {"1", "true", "True", "是"}:
        return "经典佳作"
    if text in {"0", "false", "False", "否"}:
        return "院线热映"
    return STATUS_ALIASES.get(text, STATUS_ALIASES.get(text.lower(), default))


def normalize_region_group(value: Any, country: str = "") -> str:
    text = str(value or "").strip()
    if text:
        mapped = REGION_GROUP_ALIASES.get(text)
        if mapped:
            return mapped
    if country in COUNTRY_REGION_GROUP:
        return region_group_of(country)
    return "其他地区"


def normalize_platform(value: Any, default: str = DEFAULT_PLATFORM) -> str:
    text = str(value or "").strip()
    if not text:
        return default
    return PLATFORM_ALIASES.get(text, PLATFORM_ALIASES.get(text.lower(), text))


def clean_title(value: Any) -> str:
    return re.sub(r"\s+", " ", _BRACKETS.sub("", str(value or ""))).strip()


def clean_poster_url(value: Any) -> str | None:
    text = str(value or "").strip()
    if not text:
        return None
    if text.startswith("//"):
        text = f"https:{text}"
    lowered = text.lower()
    if any(marker in lowered for marker in ("default", "no_cover", "no_poster", "placeholder", "data:image")):
        return None
    if not lowered.startswith(("http://", "https://")):
        return None
    return text


def parse_tags(value: Any) -> list[str]:
    """兼容 list、竖线 / 逗号 / 斜杠 / 分号 / 空格，以及 Python 列表字符串。"""
    if isinstance(value, (list, tuple, set)):
        parts = [str(item) for item in value]
    else:
        text = str(value or "").strip()
        if not text:
            return []
        parts = []
        if text.startswith("[") and text.endswith("]"):
            try:
                parsed = ast.literal_eval(text)
            except (ValueError, SyntaxError):
                parsed = None
            if isinstance(parsed, (list, tuple, set)):
                parts = [str(item) for item in parsed]
            else:
                parts = _TAG_SPLIT.split(text.strip("[]"))
        else:
            parts = _TAG_SPLIT.split(text)
    seen: set[str] = set()
    tags: list[str] = []
    for part in parts:
        tag = _TAG_TRIM.sub("", str(part))
        if not tag or tag in seen or tag in INVALID_TAG_VALUES or any(marker in tag for marker in INVALID_TAG_MARKERS):
            continue
        seen.add(tag)
        tags.append(tag)
    return tags


def map_category(raw_category: Any, title: str = "", tags: Sequence[str] | None = None) -> str:
    raw = str(raw_category or "").strip()
    if raw in CATEGORY_ALIASES:
        return CATEGORY_ALIASES[raw]
    corpus = " ".join([raw, title, " ".join(tags or [])])
    for category, keywords in CATEGORY_KEYWORDS.items():
        if any(keyword in corpus for keyword in keywords):
            return category
    return DEFAULT_CATEGORY


def current_month() -> str:
    return date.today().strftime("%Y-%m")


def _is_blank(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str):
        return value.strip().lower() in {"", "暂无", "暂无数据", "无", "-", "--", "n/a", "na", "null", "none"}
    return False


def _first(raw: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in raw and raw[key] not in (None, ""):
            return raw[key]
    return None


def clean_record_with_meta(raw: dict[str, Any]) -> tuple[MovieRecord, set[str]]:
    """清洗单条电影记录，返回 (记录, 被补全字段集合)；不合法时抛出 ValueError。"""
    title = clean_title(raw.get("title"))
    director = re.sub(r"\s+", "", str(raw.get("director") or raw.get("author") or ""))
    tags = parse_tags(raw.get("tags"))
    category = map_category(raw.get("category"), title, tags)
    country = normalize_country(_first(raw, "country", "region", "province", "area"))
    region_group = normalize_region_group(raw.get("regionGroup") or raw.get("channel"), country or "")

    duration = parse_number(_first(raw, "duration", "wordCount", "runtime"))
    rating = parse_rating(raw.get("rating"))
    review_count = parse_number(_first(raw, "reviewCount", "readingCount"))
    release_month = normalize_month(_first(raw, "releaseMonth", "publishMonth", "releaseDate"))
    raw_wish = _first(raw, "wishCount", "subscriptions")
    raw_box = _first(raw, "boxOffice", "monthlyTickets")
    raw_url = _first(raw, "movieUrl", "bookUrl")
    raw_poster = _first(raw, "posterUrl", "coverUrl", "poster", "cover")

    imputed: set[str] = set()
    missing: list[str] = []

    if not title:
        missing.append("片名")
    if not director:
        missing.append("导演")
    if duration is None or duration < 5 or duration > 400:
        missing.append("片长")
    if review_count is None or review_count < 10:
        missing.append("评价人数")

    if rating is None:
        if IMPUTE_MISSING_RATING and _is_blank(raw.get("rating")):
            rating = DEFAULT_RATING
            imputed.add("rating")
        else:
            missing.append("评分")

    if release_month is None:
        if IMPUTE_MISSING_MONTH and _is_blank(_first(raw, "releaseMonth", "publishMonth")):
            release_month = current_month()
            imputed.add("releaseMonth")
        elif _is_blank(_first(raw, "releaseMonth", "publishMonth")):
            missing.append("上映年月")
        else:
            raise ValueError(f"上映年月「{raw.get('releaseMonth')}」无法解析为 YYYY-MM")

    if missing:
        raise ValueError(f"缺少或无法解析字段：{'、'.join(missing)}")

    data = {
        "id": str(raw.get("id") or "").strip(),
        "title": title,
        "director": director,
        "platform": normalize_platform(raw.get("platform")),
        "regionGroup": region_group,
        "category": category,
        "tags": tags,
        "duration": round(float(duration), 1),
        "status": normalize_status(raw.get("status")),
        "rating": rating,
        "reviewCount": int(round(float(review_count))),
        "releaseMonth": release_month,
        "releaseYear": raw.get("releaseYear") or int(release_month[:4]),
        "wishCount": raw_wish,
        "boxOffice": raw_box,
        "country": country or "",
        "movieUrl": str(raw_url or "").strip(),
        "posterUrl": clean_poster_url(raw_poster),
    }

    if _is_blank(raw_wish):
        imputed.add("wishCount")
    if _is_blank(raw_box):
        imputed.add("boxOffice")
    if country is None:
        imputed.add("country")
    if _is_blank(raw_url):
        imputed.add("movieUrl")

    return MovieRecord.model_validate(data), imputed


def clean_record(raw: dict[str, Any]) -> MovieRecord:
    return clean_record_with_meta(raw)[0]


def _classify_validation_error(error: ValidationError) -> str:
    first = error.errors()[0]
    loc = str(first.get("loc", ("?",))[0])
    if loc in {"duration", "rating", "review_count"}:
        return f"数值越界（{loc}）"
    if loc == "tags":
        return "标签不合法"
    if loc == "release_month":
        return "上映年月格式错误"
    return f"字段校验失败（{loc}）"


def clean_records(raw_records: Iterable[Any], source_ids: Sequence[str] | None = None) -> CleanResult:
    """批量清洗 + 按 (platform, title, director) 去重；脏数据安全跳过并汇总原因。"""
    result = CleanResult()
    seen: set[tuple[str, str, str]] = set()
    raw_list = list(raw_records)
    result.raw_count = len(raw_list)

    for index, item in enumerate(raw_list, start=1):
        raw = item.as_dict() if hasattr(item, "as_dict") else dict(item)
        source_id = ""
        if source_ids is not None and index - 1 < len(source_ids):
            source_id = source_ids[index - 1]
        try:
            record, imputed = clean_record_with_meta(raw)
        except ValidationError as error:
            result.skipped += 1
            reason = _classify_validation_error(error)
            result.count_reason(reason)
            first = error.errors()[0]
            result.add_error(f"第 {index} 条：{reason} - {first.get('msg')}（字段 {first.get('loc')}）")
            continue
        except ValueError as error:
            result.skipped += 1
            message = str(error)
            reason = "字段缺失或无法解析" if message.startswith("缺少或无法解析") else "其他错误"
            result.count_reason(reason)
            result.add_error(f"第 {index} 条：{message}")
            continue

        key = (record.platform, record.title, record.director)
        if key in seen:
            result.duplicates += 1
            result.count_reason("重复记录（platform+title+director）")
            result.add_error(f"第 {index} 条：《{record.title}》重复，已去重")
            continue

        seen.add(key)
        for flag in imputed:
            result.imputed[flag] = result.imputed.get(flag, 0) + 1
        if source_id:
            result.source_counts[source_id] = result.source_counts.get(source_id, 0) + 1
        result.records.append(record)

    return result


def summarize(records: Sequence[MovieRecord]) -> dict[str, Any]:
    """输出导出前的统计摘要。"""
    if not records:
        return {"total": 0}
    categories: dict[str, int] = {}
    platforms: dict[str, int] = {}
    countries: dict[str, int] = {}
    for record in records:
        categories[record.category] = categories.get(record.category, 0) + 1
        platforms[record.platform] = platforms.get(record.platform, 0) + 1
        countries[record.country] = countries.get(record.country, 0) + 1
    return {
        "total": len(records),
        "avgRating": round(sum(r.rating for r in records) / len(records), 2),
        "avgDuration": round(sum(r.duration for r in records) / len(records), 1),
        "avgReviewCount": round(sum(r.review_count for r in records) / len(records)),
        "categories": dict(sorted(categories.items(), key=lambda kv: -kv[1])),
        "platforms": dict(sorted(platforms.items(), key=lambda kv: -kv[1])),
        "countries": dict(sorted(countries.items(), key=lambda kv: -kv[1])[:10]),
    }
