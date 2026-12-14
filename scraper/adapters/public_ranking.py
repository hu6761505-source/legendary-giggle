"""公开榜单页采集适配器：robots.txt 校验 + 随机限速 + 熔断 + 选择器解析。

只采集免登录公开榜单列表页的作品元数据（书名/作者/题材/标签/字数/评分等），
不抓取正文、VIP 章节、评论，不尝试绕过登录 / 验证码 / 字体加密。

`fetch_raw` 仅把页面 HTML 原样落盘到 raw 层；`parse_raw` 完全离线解析，
两者严格分离，便于复盘与调试。
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from bs4 import BeautifulSoup, FeatureNotFound, Tag

from ..compliance import POLITE_HEADERS, ComplianceError, RateLimiter, RobotsGuard
from ..config import (
    BLOCKED_STATUS_CODES,
    MAX_RETRIES,
    REQUEST_TIMEOUT,
    RETRY_BACKOFF_BASE,
)
from ..models import RawArtifact, RawNovelDraft
from ..storage import LayeredStorage
from .base import BaseSourceAdapter
from .registry import register_adapter

logger = logging.getLogger(__name__)


class SiteBlockedError(ComplianceError):
    """目标站点返回 403 / 429，立即熔断该站点。"""


@dataclass(frozen=True)
class RankingSelectors:
    """榜单页面选择器配置，页面结构变更时可整体覆盖。

    解析优先级：`[data-field="xxx"]` 标记 → 下方 CSS 选择器 → 卡片 `data-xxx` 属性。
    因此站点改版时通常只需调整这里的 CSS 选择器，无需改动解析逻辑。
    """

    card: str = "article.book-card"  # 榜单卡片容器（每张卡片 = 一本书）
    title: str = ".book-title"  # 书名节点
    author: str = ".book-author"  # 作者节点
    category: str = ".book-category"  # 题材 / 分类
    tags: str = ".book-tags"  # 标签（`|` 或 `,` 分隔）
    word_count: str = ".book-wordcount"  # 字数（如 128.4万字）
    status: str = ".book-status"  # 连载状态
    rating: str = ".book-rating"  # 评分（5 分制会自动换算为 10 分制）
    reading_count: str = ".book-reading"  # 在读人数 / 热度
    publish_month: str = ".book-publish"  # 上架月份（YYYY-MM）


DEFAULT_SELECTORS = RankingSelectors()


def _make_soup(html: str) -> BeautifulSoup:
    try:
        return BeautifulSoup(html, "lxml")
    except FeatureNotFound:  # 未安装 lxml 时回退到标准库解析器
        return BeautifulSoup(html, "html.parser")


def _extract_text(card: Tag, selector: str, field: str) -> str:
    """优先读取 data-field 标记，其次按选择器读取；最后回退到卡片 data-* 属性。"""
    node = card.select_one(f'[data-field="{field}"]')
    if node is None and selector:
        node = card.select_one(selector)
    if node is not None:
        text = " ".join(node.get_text(" ", strip=True).split())
        if text:
            return text

    attribute = card.get(f"data-{field}")
    if isinstance(attribute, str):
        return attribute.strip()
    return ""


@register_adapter(
    "public_ranking",
    "在线公开榜单（robots.txt 校验 + 随机限速 + 403/429 熔断）",
    aliases=("live", "public"),
)
class PublicRankingAdapter(BaseSourceAdapter):
    def __init__(
        self,
        url: str,
        platform: str,
        channel: str = "",
        pages: int = 1,
        limit: Optional[int] = None,
        selectors: Optional[RankingSelectors] = None,
        guard: Optional[RobotsGuard] = None,
        limiter: Optional[RateLimiter] = None,
        fetch_html: Optional[Callable[[str], str]] = None,
    ) -> None:
        self.url = url
        self.platform = platform
        self.channel = channel
        self.pages = max(1, pages)
        self.limit = limit
        self.selectors = selectors or DEFAULT_SELECTORS
        self.guard = guard or RobotsGuard()
        self.limiter = limiter or RateLimiter()
        self._fetch_html = fetch_html

    def _page_url(self, page: int) -> str:
        if page <= 1:
            return self.url
        parsed = urlparse(self.url)
        query = dict(parse_qsl(parsed.query))
        query["page"] = str(page)
        return urlunparse(parsed._replace(query=urlencode(query)))

    def _request(self, url: str) -> str:
        """单线程串行请求：随机限速 → 5xx 指数退避（最多 2 次）→ 403/429 熔断。"""
        import httpx  # 延迟导入，离线模式无需安装 httpx

        last_error: Optional[BaseException] = None
        for attempt in range(MAX_RETRIES + 1):
            self.limiter.wait()
            try:
                with httpx.Client(
                    headers=POLITE_HEADERS,
                    timeout=REQUEST_TIMEOUT,
                    follow_redirects=True,
                ) as client:
                    response = client.get(url)
            except httpx.HTTPError as error:
                last_error = error
                if attempt < MAX_RETRIES:
                    time.sleep(RETRY_BACKOFF_BASE * (2**attempt))
                    continue
                raise RuntimeError(f"请求失败：{url} - {error}") from error

            if response.status_code in BLOCKED_STATUS_CODES:
                logger.warning("[熔断] %s 返回 HTTP %s，停止该站点采集", url, response.status_code)
                raise SiteBlockedError(
                    f"目标站点返回 HTTP {response.status_code}，已按合规策略停止采集"
                )

            if response.status_code >= 500:
                last_error = RuntimeError(f"HTTP {response.status_code}")
                logger.warning(
                    "[重试] %s 返回 HTTP %s（第 %s 次）", url, response.status_code, attempt + 1
                )
                if attempt < MAX_RETRIES:
                    time.sleep(RETRY_BACKOFF_BASE * (2**attempt))
                    continue
                raise RuntimeError(f"服务端持续异常（HTTP {response.status_code}）：{url}")

            response.raise_for_status()
            return response.text

        raise RuntimeError(f"请求失败：{url} - {last_error}")

    def parse_options(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "platform": self.platform,
            "channel": self.channel,
            "pages": self.pages,
            "limit": self.limit,
        }

    def fetch_raw(self, storage: LayeredStorage, **kwargs: Any) -> RawArtifact:
        """逐页串行抓取榜单 HTML 并原样落盘；robots.txt 禁止的路径直接跳过并记日志。"""
        captured_at = kwargs.get("captured_at")
        pages: dict[str, bytes] = {}
        for page in range(1, self.pages + 1):
            page_url = self._page_url(page)
            allowed, reason = self.guard.check(page_url)
            if not allowed:
                logger.warning("[跳过] %s：%s", page_url, reason)
                break

            html = (self._fetch_html or self._request)(page_url)
            pages[f"page-{page}.html"] = html.encode("utf-8")
            logger.info("[采集] %s 第 %s 页 HTML 已落盘", page_url, page)

        return storage.save_raw_snapshot(
            self.source_id,
            self.source_id,
            pages,
            captured_at=captured_at,
            options=self.parse_options(),
        )

    def parse_raw(self, artifact: RawArtifact) -> list[RawNovelDraft]:
        """离线解析 raw 层已保存的榜单页面，绝不发起网络请求。"""
        records: list[RawNovelDraft] = []
        for name in artifact.files:
            path = Path(artifact.path) / name
            if not path.exists():
                continue
            html = path.read_text(encoding="utf-8", errors="replace")
            records.extend(self.parse_html(html, self.platform, self.channel, self.selectors))
            if self.limit is not None and len(records) >= self.limit:
                return records[: self.limit]
        return records[: self.limit] if self.limit is not None else records

    @staticmethod
    def parse_html(
        html: str,
        platform: str = "",
        channel: str = "",
        selectors: RankingSelectors = DEFAULT_SELECTORS,
    ) -> list[RawNovelDraft]:
        soup = _make_soup(html)
        novels: list[RawNovelDraft] = []

        for card in soup.select(selectors.card):
            if not isinstance(card, Tag):
                continue

            card_platform = str(card.get("data-platform") or "").strip()
            card_channel = str(card.get("data-channel") or "").strip()

            novels.append(
                RawNovelDraft(
                    title=_extract_text(card, selectors.title, "title"),
                    author=_extract_text(card, selectors.author, "author"),
                    platform=card_platform or platform,
                    channel=card_channel or channel,
                    category=_extract_text(card, selectors.category, "category"),
                    tags=_extract_text(card, selectors.tags, "tags"),
                    word_count=_extract_text(card, selectors.word_count, "wordCount"),
                    status=_extract_text(card, selectors.status, "status"),
                    rating=_extract_text(card, selectors.rating, "rating"),
                    reading_count=_extract_text(card, selectors.reading_count, "readingCount"),
                    publish_month=_extract_text(card, selectors.publish_month, "publishMonth"),
                )
            )

        return novels
