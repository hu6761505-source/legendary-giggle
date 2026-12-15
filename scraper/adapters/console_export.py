"""浏览器控制台人工导出 CSV 适配器（配套 `tools/ranking-console.js`）。

适用场景：目标榜单页存在字体加密、动态渲染或反爬挑战，服务端无法在「仅采公开榜单
元数据、不绕过加密」的合规前提下直采时，由人工在浏览器控制台运行导出脚本，得到
`novels_<平台>_<YYYY-MM-DD>.csv`，再交给本适配器纳入正式三层管道。

约定：
- 表头即 12 字段契约（tags 用 `|` 连接），同时兼容第三方表头别名与 `--column-map`；
- 平台名取值优先级：`platform` 列 → `--default-platform` → 文件名中的平台名；
- 原始文件原样落盘到 `raw/console_export/<timestamp>/`，解析完全离线，
  可随时 `process --raw-dirs` 重跑；
- 浏览器导出脚本对缺失字段会按排名估算（字数 / 热度 / 评分 / 上架月份），
  本适配器不做二次修正，数据真实性由导出环节负责，请在数据说明中注明。
"""

from __future__ import annotations

import csv
import io
import re
from pathlib import Path
from typing import Any, Mapping, Optional

from ..models import RawArtifact, RawNovelDraft
from ..storage import LayeredStorage
from .base import BaseSourceAdapter
from .registry import register_adapter
from .third_party_csv import build_header_mapping, decode_csv_bytes

# 浏览器脚本的下载命名：novels_<平台>_<YYYY-MM-DD>.csv（日期可缺省）
_FILENAME_PATTERN = re.compile(
    r"^novels_(?P<platform>.+?)(?:_\d{4}-\d{2}-\d{2})?$", re.IGNORECASE
)

FALLBACK_PLATFORM = "浏览器导出榜单"


def platform_from_filename(filename: str) -> str:
    """从 `novels_番茄小说_2026-12-15.csv` 推断平台名，失败返回空串。"""
    match = _FILENAME_PATTERN.match(Path(filename).stem)
    if not match:
        return ""
    return match.group("platform").strip()


@register_adapter(
    "console_export",
    "浏览器控制台人工导出 CSV（榜单页字体加密 / 动态渲染时的合规兜底）",
    aliases=("console", "browser_csv", "manual_csv"),
)
class ConsoleExportAdapter(BaseSourceAdapter):
    def __init__(
        self,
        path: Path | str = "",
        default_platform: str = "",
        channel: str = "",
        column_map: Optional[Mapping[str, Any]] = None,
    ) -> None:
        self.path = Path(path) if str(path) else None
        self.default_platform = default_platform
        self.channel = channel
        self.column_map = column_map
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
            raise FileNotFoundError(f"导出 CSV 不存在：{self.path or '(未指定 --input)'}")
        return storage.save_raw_snapshot(
            self.source_id,
            self.source_id,
            {self.path.name: self.path.read_bytes()},
            captured_at=kwargs.get("captured_at"),
            options=self.parse_options(),
        )

    def _resolve_target(self, artifact: RawArtifact) -> Path:
        directory = Path(artifact.path)
        names = list(artifact.files) or ["source.csv"]
        for name in names:
            candidate = directory / name
            if candidate.suffix.lower() == ".csv" and candidate.exists():
                return candidate
        legacy = directory / "source.csv"
        if legacy.exists():
            return legacy
        raise FileNotFoundError(f"raw 快照缺少 CSV 文件：{directory}")

    def parse_raw(self, artifact: RawArtifact) -> list[RawNovelDraft]:
        target = self._resolve_target(artifact)
        text, used = decode_csv_bytes(target.read_bytes())
        self.detected_encoding = used

        reader = csv.DictReader(io.StringIO(text, newline=""), dialect=csv.excel)
        self._header_mapping = build_header_mapping(reader.fieldnames or [], self.column_map)

        filename_platform = platform_from_filename(target.name)
        drafts: list[RawNovelDraft] = []
        for row in reader:
            values = {
                field: (row.get(raw_header) or "").strip()
                for raw_header, field in self._header_mapping.items()
            }
            if not any(values.values()):
                continue
            drafts.append(
                RawNovelDraft(
                    id=values.get("id", ""),
                    title=values.get("title", ""),
                    author=values.get("author", ""),
                    platform=(
                        values.get("platform", "")
                        or self.default_platform
                        or filename_platform
                        or FALLBACK_PLATFORM
                    ),
                    channel=values.get("channel", "") or self.channel,
                    category=values.get("category", ""),
                    tags=values.get("tags", ""),
                    word_count=values.get("wordCount", ""),
                    status=values.get("status", ""),
                    rating=values.get("rating", ""),
                    reading_count=values.get("readingCount", ""),
                    publish_month=values.get("publishMonth", ""),
                )
            )

        if not drafts:
            raise ValueError(
                f"未从 {target.name} 解析出作品行，请确认表头为 12 字段契约或传入 --column-map"
            )
        return drafts

    @property
    def header_mapping(self) -> Mapping[str, str]:
        return self._header_mapping
