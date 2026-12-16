"""Pydantic 数据校验模型：16 字段基础契约 + 可选 coverUrl。"""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

from .config import INVALID_TAG_MARKERS, INVALID_TAG_VALUES
from .derive import (
    default_region,
    ensure_book_url,
    estimate_monthly_tickets,
    estimate_subscriptions,
    normalize_province,
)

Category = Literal[
    "玄幻",
    "都市脑洞",
    "末世科幻",
    "悬疑灵异",
    "无限流",
    "古言",
    "轻小说",
    "历史架空",
    "其他",
]
Channel = Literal["男频", "女频"]
NovelStatus = Literal["连载中", "已完结"]

DATASET_FIELDS: tuple[str, ...] = (
    "id",
    "title",
    "author",
    "platform",
    "channel",
    "category",
    "tags",
    "wordCount",
    "status",
    "rating",
    "readingCount",
    "publishMonth",
    "subscriptions",
    "monthlyTickets",
    "region",
    "bookUrl",
)
OPTIONAL_DATASET_FIELDS: tuple[str, ...] = ("coverUrl",)

_BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz"
_TITLE_BRACKETS = re.compile(r"[《》「」“”\"]")
_MONTH_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _to_base36(number: int) -> str:
    if number == 0:
        return "0"
    digits: list[str] = []
    while number:
        number, remainder = divmod(number, 36)
        digits.append(_BASE36[remainder])
    return "".join(reversed(digits))


def stable_novel_id(platform: str, title: str, author: str) -> str:
    """与前端 `stableNovelId` 完全一致的 FNV-1a 32bit + base36 短哈希。"""
    data = f"{platform}|{title}|{author}".encode("utf-8")
    digest = 0x811C9DC5
    for byte in data:
        digest ^= byte
        digest = (digest * 0x01000193) & 0xFFFFFFFF
    return f"nv_{_to_base36(digest)}"


class NovelRecord(BaseModel):
    """16 字段契约模型（导出时使用 camelCase 别名）。"""

    model_config = ConfigDict(
        populate_by_name=True,
        alias_generator=to_camel,
        str_strip_whitespace=True,
        extra="ignore",
    )

    id: str = ""
    title: str
    author: str
    platform: str
    channel: Channel
    category: Category = "其他"
    tags: list[str]
    word_count: Annotated[float, Field(ge=5, le=300)]
    status: NovelStatus = "连载中"
    rating: Annotated[float, Field(ge=6.5, le=9.8)]
    reading_count: Annotated[int, Field(ge=5_000, le=20_000_000)]
    publish_month: str
    # 新增字段：缺失时按确定性规则补全（旧版 12 字段数据同样可直接通过）
    subscriptions: Optional[int] = None
    monthly_tickets: Optional[int] = None
    region: str = ""
    book_url: str = ""
    cover_url: Optional[str] = None

    # ---------------------------------------------------------------- 字段清洗

    @field_validator("title")
    @classmethod
    def _clean_title(cls, value: str) -> str:
        cleaned = _TITLE_BRACKETS.sub("", value)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if not cleaned:
            raise ValueError("书名不能为空")
        return cleaned

    @field_validator("author")
    @classmethod
    def _clean_author(cls, value: str) -> str:
        cleaned = re.sub(r"\s+", "", value)
        if not cleaned:
            raise ValueError("作者不能为空")
        return cleaned

    @field_validator("platform")
    @classmethod
    def _clean_platform(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("平台不能为空")
        return cleaned

    @field_validator("tags", mode="before")
    @classmethod
    def _split_tags(cls, value: object) -> object:
        if isinstance(value, str):
            parts = re.split(r"[|,，;；、/]", value)
            return [part.strip() for part in parts if part.strip()]
        return value

    @field_validator("tags")
    @classmethod
    def _dedupe_tags(cls, value: list[str]) -> list[str]:
        seen: set[str] = set()
        tags: list[str] = []
        for tag in value:
            cleaned = re.sub(r"\s+", "", str(tag))
            if (
                not cleaned
                or cleaned in seen
                or cleaned in INVALID_TAG_VALUES
                or any(marker in cleaned for marker in INVALID_TAG_MARKERS)
            ):
                continue
            seen.add(cleaned)
            tags.append(cleaned)
        return tags

    @field_validator("word_count", "rating", mode="after")
    @classmethod
    def _round_one_decimal(cls, value: float) -> float:
        return round(float(value), 1)

    @field_validator("reading_count", mode="before")
    @classmethod
    def _coerce_reading_count(cls, value: object) -> object:
        if isinstance(value, str):
            cleaned = value.replace(",", "").replace("，", "").strip()
            if cleaned.endswith("万"):
                return int(float(cleaned[:-1]) * 10_000)
            return int(float(cleaned)) if cleaned else value
        return value

    @field_validator("publish_month")
    @classmethod
    def _validate_month(cls, value: str) -> str:
        cleaned = value.strip()
        if not _MONTH_PATTERN.match(cleaned):
            raise ValueError("publishMonth 必须为 YYYY-MM 格式")
        return cleaned

    @field_validator("subscriptions", "monthly_tickets", mode="before")
    @classmethod
    def _coerce_optional_count(cls, value: object) -> object:
        """容错解析新增计数字段：空值 / 脏值统一返回 None，交由模型级补全。"""
        if value is None or isinstance(value, bool):
            return None
        if isinstance(value, (int, float)):
            return int(value)
        text = str(value).replace(",", "").replace("，", "").strip()
        if not text or text.lower() in {"暂无", "暂无数据", "无", "-", "--", "n/a", "na", "null", "none"}:
            return None
        try:
            if text.endswith("万"):
                return int(float(text[:-1]) * 10_000)
            return int(float(text))
        except ValueError:
            return None

    # ---------------------------------------------------------------- 模型级约束

    @model_validator(mode="after")
    def _finalize(self) -> "NovelRecord":
        if not self.id:
            self.id = stable_novel_id(self.platform, self.title, self.author)

        # 数据契约要求每本书 2-4 个标签：使用具体流派词，而非营销或泛化占位词。
        fallback_by_category = {
            "玄幻": ("玄幻", "修仙"),
            "都市脑洞": ("都市脑洞", "都市"),
            "末世科幻": ("末世科幻", "末世"),
            "悬疑灵异": ("悬疑灵异", "悬疑"),
            "无限流": ("无限流", "无限"),
            "古言": ("古言", "古代言情"),
            "轻小说": ("轻小说", "二次元"),
            "历史架空": ("历史架空", "架空"),
            "其他": ("剧情", "群像"),
        }
        tags = list(self.tags)
        if len(tags) < 2:
            for fallback in fallback_by_category[self.category]:
                if fallback not in tags:
                    tags.append(fallback)
                if len(tags) >= 2:
                    break
        self.tags = tags[:4]

        # 新增字段：缺失按确定性规则补全，越界自动收敛到合法区间
        seed = f"{self.title}|{self.author}"
        subscriptions = self.subscriptions
        self.subscriptions = (
            estimate_subscriptions(self.reading_count, self.rating, seed)
            if subscriptions is None
            else min(5_000_000, max(1_000, subscriptions))
        )
        tickets = self.monthly_tickets
        self.monthly_tickets = (
            estimate_monthly_tickets(self.reading_count, self.rating, self.category, seed)
            if tickets is None
            else min(2_000_000, max(500, tickets))
        )
        self.region = normalize_province(self.region) or default_region(seed)
        self.book_url = ensure_book_url(self.book_url, self.platform, self.title)
        return self

    # ---------------------------------------------------------------- 序列化

    def to_export_dict(self) -> dict[str, object]:
        """按 camelCase 别名导出；封面有有效值时追加可选字段。"""
        data = self.model_dump(by_alias=True)
        result = {field: data[field] for field in DATASET_FIELDS}
        if self.cover_url:
            result["coverUrl"] = self.cover_url
        return result

    def to_csv_row(self) -> list[str]:
        data = self.to_export_dict()
        row: list[str] = []
        for field in DATASET_FIELDS:
            value = data[field]
            if field == "tags":
                row.append("|".join(self.tags))
            else:
                row.append(str(value))
        return row


# ---------------------------------------------------------------------------
# raw 层：适配器输出草稿 + 原始快照清单
# ---------------------------------------------------------------------------


class RawNovelDraft(BaseModel):
    """raw 层草稿：允许脏值与缺失字段，由 cleaner 统一校验清洗。"""

    model_config = ConfigDict(
        populate_by_name=True,
        alias_generator=to_camel,
        str_strip_whitespace=True,
        extra="ignore",
    )

    id: str = ""
    title: str = ""
    author: str = ""
    platform: str = ""
    channel: str = ""
    category: str = ""
    tags: Any = None
    word_count: Any = None
    status: str = ""
    rating: Any = None
    reading_count: Any = None
    publish_month: Any = ""
    subscriptions: Any = None
    monthly_tickets: Any = None
    region: Any = ""
    book_url: Any = ""
    cover_url: Any = None
    source_id: str = ""

    @classmethod
    def from_any(cls, value: object) -> "RawNovelDraft":
        """兼容适配器输出对象 / dict / 已是草稿三种输入。"""
        if isinstance(value, cls):
            return value
        as_dict = getattr(value, "as_dict", None)
        if callable(as_dict):
            return cls.model_validate(as_dict())
        if isinstance(value, dict):
            return cls.model_validate(value)
        raise TypeError(f"无法转换为 RawNovelDraft：{type(value)!r}")

    def as_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


class RawArtifact(BaseModel):
    """一次采集落盘的原始快照清单（manifest.json）。

    字段覆盖数据来源、采集时间、落盘路径与 SHA-256，供离线 `parse_raw` 与
    `process --raw-dirs` 重跑使用。
    """

    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    source_id: str
    adapter: str
    captured_at: str
    path: str = ""
    files: list[str] = Field(default_factory=list)
    sha256: str = ""
    record_count: int = 0
    # 反序列化 raw 快照时重建适配器实例所需的构造参数（platform / channel 等）
    options: dict[str, Any] = Field(default_factory=dict)

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


# ---------------------------------------------------------------------------
# 数据集元信息（dataset_meta.json）
# ---------------------------------------------------------------------------


class DatasetSourceCount(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    source_id: str
    count: int
    platform: str = ""
    status: str = ""
    note: str = ""

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


class DatasetMeta(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    generated_at: str
    total_records: int
    sources: list[DatasetSourceCount]

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


# ---------------------------------------------------------------------------
# 两期快照差分（snapshot_diff.json）
# ---------------------------------------------------------------------------

ChangeType = Literal["new_entry", "surging", "dropped"]


class SnapshotDiffItem(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    id: str
    title: str
    author: str
    platform: str
    channel: Channel
    category: Category
    change_type: ChangeType
    current_reading_count: int
    previous_reading_count: int
    delta_reading_count: int
    delta_percent: float
    current_rank: Optional[int] = None
    previous_rank: Optional[int] = None
    rank_delta: int = 0
    cover_url: Optional[str] = None

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


class SnapshotDiffSummary(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    new_count: int = 0
    surging_count: int = 0
    dropped_count: int = 0
    retained_count: int = 0


class SnapshotDiff(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    has_baseline: bool
    baseline_at: Optional[str] = None
    current_at: str
    summary: SnapshotDiffSummary = SnapshotDiffSummary()
    new_entries: list[SnapshotDiffItem] = []
    surging: list[SnapshotDiffItem] = []
    dropped: list[SnapshotDiffItem] = []

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)
