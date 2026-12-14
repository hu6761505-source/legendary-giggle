"""离线 HTML 快照适配器：把本地保存的榜单页面落盘到 raw 层后离线解析。

用于离线调试、页面结构变更回归，以及在无网络环境下复现完整三层管道。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Optional

from ..models import RawArtifact, RawNovelDraft
from ..storage import LayeredStorage
from .base import BaseSourceAdapter
from .public_ranking import DEFAULT_SELECTORS, PublicRankingAdapter, RankingSelectors
from .registry import register_adapter


@register_adapter(
    "local_html",
    "离线 HTML 榜单快照（调试 / 结构回归）",
    aliases=("html", "offline"),
)
class LocalHtmlAdapter(BaseSourceAdapter):
    def __init__(
        self,
        path: Path | str = "",
        platform: str = "",
        channel: str = "",
        selectors: Optional[RankingSelectors] = None,
    ) -> None:
        self.path = Path(path) if str(path) else None
        self.platform = platform
        self.channel = channel
        self.selectors = selectors or DEFAULT_SELECTORS

    def parse_options(self) -> dict[str, Any]:
        return {
            "path": str(self.path) if self.path else "",
            "platform": self.platform,
            "channel": self.channel,
        }

    def fetch_raw(self, storage: LayeredStorage, **kwargs: Any) -> RawArtifact:
        if self.path is None or not self.path.exists():
            raise FileNotFoundError(f"离线 HTML 样本不存在：{self.path or '(未指定 --input)'}")
        return storage.save_raw_snapshot(
            self.source_id,
            self.source_id,
            {"source.html": self.path.read_bytes()},
            captured_at=kwargs.get("captured_at"),
            options=self.parse_options(),
        )

    def parse_raw(self, artifact: RawArtifact) -> list[RawNovelDraft]:
        target = Path(artifact.path) / "source.html"
        if not target.exists():
            raise FileNotFoundError(f"raw 快照缺少 HTML 文件：{target}")
        html = target.read_text(encoding="utf-8", errors="replace")
        cards = PublicRankingAdapter.parse_html(
            html, self.platform, self.channel, self.selectors
        )
        if not cards:
            raise ValueError(
                f"未能从 {target.name} 解析出作品卡片，请检查 card 选择器 / data-field 标记"
            )
        return cards
