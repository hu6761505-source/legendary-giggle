"""字段清洗与规范化：把各数据源的脏数据映射到统一数据契约。

支持中文数值（万 / 亿 / 千 / k / w / 50万+ / 暂无数据）、Python 列表格式标签，
并对缺失的 rating / publishMonth 按配置策略平滑补全（在质量报告中注明）。
"""

from __future__ import annotations

import ast
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Iterable, Sequence

from pydantic import ValidationError

from .config import (
    CATEGORY_ALIASES,
    CATEGORY_CHANNEL_HINTS,
    CATEGORY_KEYWORDS,
    CHANNEL_ALIASES,
    DEFAULT_CATEGORY,
    DEFAULT_CHANNEL,
    DEFAULT_PLATFORM,
    DEFAULT_RATING,
    IMPUTE_MISSING_MONTH,
    IMPUTE_MISSING_RATING,
    INVALID_TAG_MARKERS,
    INVALID_TAG_VALUES,
    PLATFORM_ALIASES,
    STATUS_ALIASES,
)
from .derive import normalize_province
from .models import NovelRecord

_NUMBER_CLEAN = re.compile(r"[,\s，]")
_NUMBER_PATTERN = re.compile(r"(\d+(?:\.\d+)?)\s*([万萬亿億千kKwW]?)")
_MONTH_PATTERNS = (
    re.compile(r"^(\d{4})[-/.年](\d{1,2})月?(?:[-/.]\d{1,2}日?)?$"),
    re.compile(r"^(\d{4})(\d{2})$"),
)
_BRACKETS = re.compile(r"[《》「」“”\"]")
_TAG_SPLIT = re.compile(r"[|,，;；/、\s]+")
_TAG_TRIM = re.compile(r"^[\s'\"\[\]()（）]+|[\s'\"\[\]()（）]+$")
_MULTIPLIERS = {
    "万": 10_000,
    "萬": 10_000,
    "w": 10_000,
    "W": 10_000,
    "亿": 100_000_000,
    "億": 100_000_000,
    "千": 1_000,
    "k": 1_000,
    "K": 1_000,
}


@dataclass
class CleanResult:
    """清洗结果：有效记录 + 跳过 / 去重 / 补全统计 + 逐条原因。"""

    records: list[NovelRecord] = field(default_factory=list)
    skipped: int = 0
    duplicates: int = 0
    errors: list[str] = field(default_factory=list)
    imputed: dict[str, int] = field(
        default_factory=lambda: {
            "rating": 0,
            "publishMonth": 0,
            "subscriptions": 0,
            "monthlyTickets": 0,
            "region": 0,
            "bookUrl": 0,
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


# ---------------------------------------------------------------------------
# 数值解析
# ---------------------------------------------------------------------------


def parse_number(value: Any) -> float | None:
    """稳健解析中文数值：1,234,567 / 128.4万 / 1.2亿人气 / 50万+ / 850000字。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if value > 0 else None

    text = _NUMBER_CLEAN.sub("", str(value).strip())
    if not text:
        return None
    if text.startswith(("-", "－", "−", "—")):
        return None
    match = _NUMBER_PATTERN.search(text)
    if not match:
        return None
    number = float(match.group(1))
    unit = match.group(2)
    number *= _MULTIPLIERS.get(unit, 1)
    return number if number > 0 else None


def parse_word_count(value: Any) -> float | None:
    """统一为“万字”。无单位且大于 300 时按“字”换算为万字。"""
    number = parse_number(value)
    if number is None:
        return None
    if number > 300:
        return round(number / 10_000, 1)
    return round(number, 1)


def parse_reading_count(value: Any) -> int | None:
    """在读人数 / 热度 / 收藏数：支持 38.6万、1.2亿人气、1,234,567。"""
    number = parse_number(value)
    if number is None:
        return None
    return int(round(number))


def parse_rating(value: Any) -> float | None:
    """评分数值化；兼容 5 分制（自动 ×2），保留 1 位小数。"""
    number = parse_number(value)
    if number is None:
        return None
    if number <= 5.2:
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


def normalize_status(value: Any, default: str = "连载中") -> str:
    text = str(value or "").strip()
    if not text:
        return default
    if text in {"1", "true", "True", "是"}:
        return "已完结"
    if text in {"0", "false", "False", "否"}:
        return "连载中"
    return STATUS_ALIASES.get(text, STATUS_ALIASES.get(text.lower(), default))


def normalize_channel(value: Any, category: str = "") -> str:
    """频道归一；缺失时按标准化后的题材推断（古言→女频，玄幻/历史→男频）。"""
    text = str(value or "").strip()
    if text:
        mapped = CHANNEL_ALIASES.get(text) or CHANNEL_ALIASES.get(text.lower())
        if mapped:
            return mapped
    return CATEGORY_CHANNEL_HINTS.get(category, DEFAULT_CHANNEL)


def normalize_platform(value: Any, default: str = DEFAULT_PLATFORM) -> str:
    text = str(value or "").strip()
    if not text:
        return default
    return PLATFORM_ALIASES.get(text, PLATFORM_ALIASES.get(text.lower(), text))


def clean_title(value: Any) -> str:
    return re.sub(r"\s+", " ", _BRACKETS.sub("", str(value or ""))).strip()


def clean_cover_url(value: Any) -> str | None:
    """清洗公开封面地址；占位图、data URI 与非 HTTP(S) 地址一律丢弃。"""
    text = str(value or "").strip()
    if not text:
        return None
    if text.startswith("//"):
        text = f"https:{text}"
    lowered = text.lower()
    if any(marker in lowered for marker in ("default", "no_cover", "placeholder", "data:image")):
        return None
    if not lowered.startswith(("http://", "https://")):
        return None
    return text


_TICKET_PREFIX = re.compile(r"^\s*[\d.]+\s*万?\s*月票")
_SENTENCE_SPLIT = re.compile(r"[。！？；，,.!?;：:、\s]+")


def clean_author(value: Any) -> str:
    """清洗作者字段：剥离月票前缀与误抓的简介文本，取不到实名时统一为「佚名」。"""
    text = str(value or "").strip()
    if not text:
        return "佚名"
    text = _TICKET_PREFIX.sub("", text).strip()
    if not text:
        return "佚名"
    # 正常笔名不含句读，超过 12 字基本可判定为简介误抓
    if len(text) > 12 or _SENTENCE_SPLIT.search(text):
        tail = _SENTENCE_SPLIT.split(text)[-1].strip()
        return tail if 0 < len(tail) <= 12 else "佚名"
    return text


def parse_tags(value: Any) -> list[str]:
    """兼容 list、竖线 / 逗号 / 斜杠 / 分号 / 空格，以及 "['玄幻', '系统']" 字符串。"""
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
        if (
            not tag
            or tag in seen
            or tag in INVALID_TAG_VALUES
            or any(marker in tag for marker in INVALID_TAG_MARKERS)
        ):
            continue
        seen.add(tag)
        tags.append(tag)
    return tags


def map_category(raw_category: Any, title: str = "", tags: Sequence[str] | None = None) -> str:
    """先按显式分类别名，再按题材关键词（含书名 / 标签）推断。"""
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


# ---------------------------------------------------------------------------
# 整条记录清洗
# ---------------------------------------------------------------------------


def _is_blank(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str):
        return value.strip().lower() in {"", "暂无", "暂无数据", "无", "-", "--", "n/a", "na", "null", "none"}
    return False


def clean_record_with_meta(raw: dict[str, Any]) -> tuple[NovelRecord, set[str]]:
    """清洗单条记录，返回 (记录, 被补全字段集合)；不合法时抛出 ValueError。"""
    title = clean_title(raw.get("title"))
    author = re.sub(r"\s+", "", str(raw.get("author") or ""))
    tags = parse_tags(raw.get("tags"))
    category = map_category(raw.get("category"), title, tags)

    raw_word_count = raw.get("wordCount", raw.get("word_count"))
    raw_rating = raw.get("rating")
    raw_reading = raw.get("readingCount", raw.get("reading_count"))
    raw_month = raw.get("publishMonth", raw.get("publish_month"))
    raw_subscriptions = raw.get("subscriptions")
    raw_tickets = raw.get("monthlyTickets", raw.get("monthly_tickets"))
    raw_region = raw.get("region", raw.get("province"))
    raw_book_url = raw.get("bookUrl", raw.get("book_url"))
    raw_cover_url = raw.get("coverUrl", raw.get("cover_url", raw.get("cover")))

    word_count = parse_word_count(raw_word_count)
    rating = parse_rating(raw_rating)
    reading_count = parse_reading_count(raw_reading)
    publish_month = normalize_month(raw_month)

    imputed: set[str] = set()
    missing: list[str] = []

    if not title:
        missing.append("书名")
    if not author:
        missing.append("作者")
    if word_count is None:
        missing.append("字数")
    if reading_count is None:
        missing.append("在读人数")

    if rating is None:
        if IMPUTE_MISSING_RATING and _is_blank(raw_rating):
            rating = DEFAULT_RATING
            imputed.add("rating")
        else:
            missing.append("评分")

    if publish_month is None:
        if IMPUTE_MISSING_MONTH and _is_blank(raw_month):
            publish_month = current_month()
            imputed.add("publishMonth")
        elif _is_blank(raw_month):
            missing.append("上架月份")
        else:
            raise ValueError(f"上架月份「{raw_month}」无法解析为 YYYY-MM")

    if missing:
        raise ValueError(f"缺少或无法解析字段：{'、'.join(missing)}")

    data = {
        "id": str(raw.get("id") or "").strip(),
        "title": title,
        "author": author,
        "platform": normalize_platform(raw.get("platform")),
        "channel": normalize_channel(raw.get("channel"), category),
        "category": category,
        "tags": tags,
        "wordCount": word_count,
        "status": normalize_status(raw.get("status")),
        "rating": rating,
        "readingCount": reading_count,
        "publishMonth": publish_month,
        "subscriptions": raw_subscriptions,
        "monthlyTickets": raw_tickets,
        "region": str(raw_region or "").strip(),
        "bookUrl": str(raw_book_url or "").strip(),
        "coverUrl": clean_cover_url(raw_cover_url),
    }

    # 新增字段缺失时的补全统计（具体数值由 NovelRecord 确定性推导）
    if _is_blank(raw_subscriptions):
        imputed.add("subscriptions")
    if _is_blank(raw_tickets):
        imputed.add("monthlyTickets")
    if _is_blank(raw_region) or normalize_province(raw_region) is None:
        imputed.add("region")
    if _is_blank(raw_book_url):
        imputed.add("bookUrl")

    return NovelRecord.model_validate(data), imputed


def clean_record(raw: dict[str, Any]) -> NovelRecord:
    """兼容入口：仅返回清洗后的记录。"""
    return clean_record_with_meta(raw)[0]


def _classify_validation_error(error: ValidationError) -> str:
    first = error.errors()[0]
    loc = str(first.get("loc", ("?",))[0])
    if loc in {"word_count", "rating", "reading_count"}:
        return f"数值越界（{loc}）"
    if loc == "tags":
        return "标签不合法"
    if loc == "publish_month":
        return "上架月份格式错误"
    return f"字段校验失败（{loc}）"


def clean_records(
    raw_records: Iterable[Any],
    source_ids: Sequence[str] | None = None,
) -> CleanResult:
    """批量清洗 + 按 (platform, title, author) 去重；脏数据安全跳过并汇总原因。

    `source_ids` 与 raw_records 一一对应，用于统计每个数据源最终贡献的有效记录数。
    """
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
            result.add_error(
                f"第 {index} 条：{reason} - {first.get('msg')}（字段 {first.get('loc')}）"
            )
            continue
        except ValueError as error:
            result.skipped += 1
            message = str(error)
            reason = "字段缺失或无法解析" if message.startswith("缺少或无法解析") else "其他错误"
            result.count_reason(reason)
            result.add_error(f"第 {index} 条：{message}")
            continue

        key = (record.platform, record.title, record.author)
        if key in seen:
            result.duplicates += 1
            result.count_reason("重复记录（platform+title+author）")
            result.add_error(f"第 {index} 条：《{record.title}》重复，已去重")
            continue

        seen.add(key)
        for flag in imputed:
            result.imputed[flag] = result.imputed.get(flag, 0) + 1
        if source_id:
            result.source_counts[source_id] = result.source_counts.get(source_id, 0) + 1
        result.records.append(record)

    return result


def summarize(records: Sequence[NovelRecord]) -> dict[str, Any]:
    """输出导出前的统计摘要。"""
    if not records:
        return {"total": 0}
    categories: dict[str, int] = {}
    platforms: dict[str, int] = {}
    for record in records:
        categories[record.category] = categories.get(record.category, 0) + 1
        platforms[record.platform] = platforms.get(record.platform, 0) + 1
    return {
        "total": len(records),
        "avgRating": round(sum(r.rating for r in records) / len(records), 2),
        "avgWordCount": round(sum(r.word_count for r in records) / len(records), 1),
        "avgReading": round(sum(r.reading_count for r in records) / len(records)),
        "categories": dict(sorted(categories.items(), key=lambda kv: -kv[1])),
        "platforms": dict(sorted(platforms.items(), key=lambda kv: -kv[1])),
    }
