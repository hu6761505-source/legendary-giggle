"""第三方 CSV 数据集适配器（Kaggle / 天池等公开网文数据集）。

特性：
- 多编码自动回退：utf-8-sig → utf-8 → gb18030 → gbk
- 字段名模糊映射（忽略大小写 / 前后空白 / 下划线 / 括号），支持自定义 --column-map
- 原始 CSV 原样落盘到 raw 层，解析完全离线，可随时 `process --raw-dirs` 重跑
"""

from __future__ import annotations

import csv
import io
import re
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional

from ..config import COLUMN_ALIASES, CSV_ENCODINGS
from ..models import RawArtifact, RawNovelDraft
from ..storage import LayeredStorage
from .base import BaseSourceAdapter
from .registry import register_adapter

_HEADER_CLEAN = re.compile(r"[\s_\-()（）\[\]【】]")


def normalize_header(header: str) -> str:
    return _HEADER_CLEAN.sub("", str(header).strip().lower())


def build_header_mapping(
    fieldnames: Iterable[str],
    column_map: Optional[Mapping[str, Any]] = None,
) -> dict[str, str]:
    """原始列名 → 数据契约字段名。未识别的列将被忽略。

    column_map 支持两种写法：
    - {"书籍名称": "title"}            原始表头 → 契约字段
    - {"title": ["书籍名称", "book"]}  契约字段 → 额外别名列表
    """
    alias_lookup: dict[str, str] = {}
    for field, aliases in COLUMN_ALIASES.items():
        alias_lookup[normalize_header(field)] = field
        for alias in aliases:
            alias_lookup[normalize_header(alias)] = field

    direct_map: dict[str, str] = {}
    if column_map:
        for key, value in column_map.items():
            if isinstance(value, str) and value in COLUMN_ALIASES:
                direct_map[normalize_header(key)] = value
            elif isinstance(value, (list, tuple, set)):
                for alias in value:
                    alias_lookup[normalize_header(str(alias))] = str(key)

    mapping: dict[str, str] = {}
    assigned: set[str] = set()
    for raw_header in fieldnames:
        if raw_header is None:
            continue
        field = direct_map.get(normalize_header(raw_header)) or alias_lookup.get(
            normalize_header(raw_header)
        )
        if field and field not in assigned:
            mapping[raw_header] = field
            assigned.add(field)
    return mapping


def decode_csv_bytes(data: bytes) -> tuple[str, str]:
    """按 utf-8-sig → utf-8 → gb18030 → gbk 顺序解码，返回 (文本, 实际编码)。"""
    for encoding in CSV_ENCODINGS:
        try:
            return data.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace"), "utf-8(replace)"


def _sniff_dialect(sample: str) -> type[csv.Dialect] | csv.Dialect:
    if not sample.strip():
        return csv.excel
    try:
        return csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        return csv.excel


@register_adapter(
    "third_party_csv",
    "第三方 CSV 数据集（Kaggle / 天池：多编码回退 + 表头模糊映射）",
    aliases=("csv", "csv-import", "kaggle", "tianchi"),
)
class ThirdPartyCsvAdapter(BaseSourceAdapter):
    def __init__(
        self,
        path: Path | str = "",
        default_platform: str = "",
        channel: str = "",
        column_map: Optional[Mapping[str, Any]] = None,
        encoding: Optional[str] = None,
    ) -> None:
        self.path = Path(path) if str(path) else None
        self.default_platform = default_platform
        self.channel = channel
        self.column_map = column_map
        self.encoding = encoding
        self.detected_encoding = ""
        self._header_mapping: dict[str, str] = {}

    def parse_options(self) -> dict[str, Any]:
        return {
            "path": str(self.path) if self.path else "",
            "default_platform": self.default_platform,
            "channel": self.channel,
            "column_map": dict(self.column_map or {}),
        }

    def fetch_raw(self, storage: LayeredStorage, **kwargs: Any) -> RawArtifact:
        if self.path is None or not self.path.exists():
            raise FileNotFoundError(f"CSV 文件不存在：{self.path or '(未指定 --input)'}")
        return storage.save_raw_snapshot(
            self.source_id,
            self.source_id,
            {"source.csv": self.path.read_bytes()},
            captured_at=kwargs.get("captured_at"),
            options=self.parse_options(),
        )

    def parse_raw(self, artifact: RawArtifact) -> list[RawNovelDraft]:
        target = Path(artifact.path) / "source.csv"
        if not target.exists():
            raise FileNotFoundError(f"raw 快照缺少 CSV 文件：{target}")
        data = target.read_bytes()

        if self.encoding:
            try:
                text, used = data.decode(self.encoding), self.encoding
            except UnicodeDecodeError:
                text, used = decode_csv_bytes(data)
        else:
            text, used = decode_csv_bytes(data)
        self.detected_encoding = used

        reader = csv.DictReader(
            io.StringIO(text, newline=""), dialect=_sniff_dialect(text[:4096])
        )
        self._header_mapping = build_header_mapping(reader.fieldnames or [], self.column_map)

        novels: list[RawNovelDraft] = []
        for row in reader:
            values = {
                field: (row.get(raw_header) or "").strip()
                for raw_header, field in self._header_mapping.items()
            }
            if not any(values.values()):
                continue
            novels.append(
                RawNovelDraft(
                    id=values.get("id", ""),
                    title=values.get("title", ""),
                    author=values.get("author", ""),
                    platform=values.get("platform", "") or self.default_platform,
                    channel=values.get("channel", "") or self.channel,
                    category=values.get("category", ""),
                    tags=values.get("tags", ""),
                    word_count=values.get("wordCount", ""),
                    status=values.get("status", ""),
                    rating=values.get("rating", ""),
                    reading_count=values.get("readingCount", ""),
                    publish_month=values.get("publishMonth", ""),
                    subscriptions=values.get("subscriptions", ""),
                    monthly_tickets=values.get("monthlyTickets", ""),
                    region=values.get("region", ""),
                    book_url=values.get("bookUrl", ""),
                    cover_url=values.get("coverUrl", ""),
                )
            )
        return novels

    @property
    def header_mapping(self) -> Mapping[str, str]:
        return self._header_mapping
