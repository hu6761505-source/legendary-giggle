"""Pydantic 数据校验模型：电影 17 字段契约 + 可选 posterUrl。"""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from pydantic.alias_generators import to_camel

from .config import (
    CATEGORIES,
    INVALID_TAG_MARKERS,
    INVALID_TAG_VALUES,
    REGION_GROUPS,
)
from .derive import (
    default_country,
    ensure_movie_url,
    estimate_box_office,
    estimate_wish_count,
    normalize_country,
    region_group_of,
)

Category = Literal[
    "剧情", "科幻", "动作", "动画", "喜剧", "悬疑",
    "犯罪", "爱情", "奇幻", "战争", "其他",
]
RegionGroup = Literal["华语", "欧美", "日韩", "其他地区"]
MovieStatus = Literal["经典佳作", "院线热映"]

DATASET_FIELDS: tuple[str, ...] = (
    "id",
    "title",
    "director",
    "platform",
    "regionGroup",
    "category",
    "tags",
    "duration",
    "status",
    "rating",
    "reviewCount",
    "releaseMonth",
    "releaseYear",
    "wishCount",
    "boxOffice",
    "country",
    "movieUrl",
)
OPTIONAL_DATASET_FIELDS: tuple[str, ...] = ("posterUrl",)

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


def stable_movie_id(platform: str, title: str, director: str) -> str:
    """与前端 `stableMovieId` 完全一致的 FNV-1a 32bit + base36 短哈希。"""
    data = f"{platform}|{title}|{director}".encode("utf-8")
    digest = 0x811C9DC5
    for byte in data:
        digest ^= byte
        digest = (digest * 0x01000193) & 0xFFFFFFFF
    return f"mv_{_to_base36(digest)}"


class MovieRecord(BaseModel):
    """电影统一数据契约模型（导出时使用 camelCase 别名）。"""

    model_config = ConfigDict(
        populate_by_name=True,
        alias_generator=to_camel,
        str_strip_whitespace=True,
        extra="ignore",
    )

    id: str = ""
    title: str
    director: str
    platform: str
    region_group: RegionGroup = "其他地区"
    category: Category = "其他"
    tags: list[str]
    duration: Annotated[float, Field(ge=5, le=400)]
    status: MovieStatus = "经典佳作"
    rating: Annotated[float, Field(ge=0, le=10)]
    review_count: Annotated[int, Field(ge=10, le=50_000_000)]
    release_month: str
    release_year: Optional[int] = None
    wish_count: Optional[int] = None
    box_office: Optional[int] = None
    country: str = ""
    movie_url: str = ""
    poster_url: Optional[str] = None

    @field_validator("title")
    @classmethod
    def _clean_title(cls, value: str) -> str:
        cleaned = re.sub(r"\s+", " ", _TITLE_BRACKETS.sub("", value)).strip()
        if not cleaned:
            raise ValueError("片名不能为空")
        return cleaned

    @field_validator("director")
    @classmethod
    def _clean_director(cls, value: str) -> str:
        cleaned = re.sub(r"\s+", "", value)
        if not cleaned:
            raise ValueError("导演不能为空")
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
            parts = re.split(r"[|,，;；、/\s]+", value)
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

    @field_validator("duration", "rating", mode="after")
    @classmethod
    def _round_one_decimal(cls, value: float) -> float:
        return round(float(value), 1)

    @field_validator("review_count", "wish_count", "box_office", mode="before")
    @classmethod
    def _coerce_count(cls, value: object) -> object:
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
            if text.endswith("亿"):
                return int(float(text[:-1]) * 100_000_000)
            return int(float(text))
        except ValueError:
            return None

    @field_validator("release_month")
    @classmethod
    def _validate_month(cls, value: str) -> str:
        cleaned = value.strip()
        if not _MONTH_PATTERN.match(cleaned):
            raise ValueError("releaseMonth 必须为 YYYY-MM 格式")
        return cleaned

    @model_validator(mode="after")
    def _finalize(self) -> "MovieRecord":
        if not self.id:
            self.id = stable_movie_id(self.platform, self.title, self.director)

        fallback_by_category = {
            "剧情": ("剧情", "人生"), "科幻": ("科幻", "未来"), "动作": ("动作", "冒险"),
            "动画": ("动画", "治愈"), "喜剧": ("喜剧", "轻松"), "悬疑": ("悬疑", "反转"),
            "犯罪": ("犯罪", "人性"), "爱情": ("爱情", "浪漫"), "奇幻": ("奇幻", "冒险"),
            "战争": ("战争", "历史"), "其他": ("剧情", "群像"),
        }
        tags = list(self.tags)
        if len(tags) < 2:
            for fallback in fallback_by_category.get(self.category, ("剧情", "群像")):
                if fallback not in tags:
                    tags.append(fallback)
                if len(tags) >= 2:
                    break
        self.tags = tags[:4]

        seed = f"{self.title}|{self.director}"
        self.country = normalize_country(self.country) or default_country(seed)
        self.region_group = region_group_of(self.country)
        self.release_year = self.release_year or int(self.release_month[:4])
        self.wish_count = (
            estimate_wish_count(self.review_count, self.rating, seed)
            if self.wish_count is None
            else min(5_000_000, max(100, self.wish_count))
        )
        self.box_office = (
            estimate_box_office(self.review_count, self.rating, self.category, seed)
            if self.box_office is None
            else min(5_000_000, max(10, self.box_office))
        )
        self.movie_url = ensure_movie_url(self.movie_url, self.platform, self.title)
        return self

    def to_export_dict(self) -> dict[str, object]:
        data = self.model_dump(by_alias=True)
        result = {field: data[field] for field in DATASET_FIELDS}
        if self.poster_url:
            result["posterUrl"] = self.poster_url
        return result

    def to_csv_row(self) -> list[str]:
        data = self.to_export_dict()
        return [
            "|".join(self.tags) if field == "tags" else str(data.get(field, ""))
            for field in DATASET_FIELDS
        ]


class RawMovieDraft(BaseModel):
    """raw 层草稿：允许脏值与缺失字段，由 cleaner 统一校验清洗。"""

    model_config = ConfigDict(
        populate_by_name=True,
        alias_generator=to_camel,
        str_strip_whitespace=True,
        extra="ignore",
    )

    id: str = ""
    title: str = ""
    director: str = ""
    platform: str = ""
    region_group: str = ""
    category: str = ""
    tags: Any = None
    duration: Any = None
    status: str = ""
    rating: Any = None
    review_count: Any = None
    release_month: Any = ""
    release_year: Any = None
    wish_count: Any = None
    box_office: Any = None
    country: Any = ""
    movie_url: Any = ""
    poster_url: Any = None
    source_id: str = ""

    @classmethod
    def from_any(cls, value: object) -> "RawMovieDraft":
        if isinstance(value, cls):
            return value
        if isinstance(value, dict):
            return cls.model_validate(value)
        raise TypeError(f"无法转换为 RawMovieDraft：{type(value)!r}")

    def as_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


class DatasetSourceCount(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    source_id: str
    count: int

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


class DatasetMeta(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    generated_at: str
    total_records: int
    sources: list[DatasetSourceCount]

    def to_export_dict(self) -> dict[str, Any]:
        return self.model_dump(by_alias=True)


ChangeType = Literal["new_entry", "surging", "dropped"]


class SnapshotDiffItem(BaseModel):
    model_config = ConfigDict(populate_by_name=True, alias_generator=to_camel)

    id: str
    title: str
    director: str
    platform: str
    region_group: str
    category: str
    change_type: ChangeType
    current_review_count: int
    previous_review_count: int
    delta_review_count: int
    delta_percent: float
    current_rank: Optional[int] = None
    previous_rank: Optional[int] = None
    rank_delta: int = 0
    poster_url: Optional[str] = None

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
