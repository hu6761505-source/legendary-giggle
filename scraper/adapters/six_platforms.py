"""六平台公开榜单采集：复用 scripts 已验证解析器，补充多榜、分页与封面。"""

from __future__ import annotations

import json
import logging
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from bs4 import BeautifulSoup, Tag

from ..compliance import RateLimiter, RobotsGuard
from ..config import PROJECT_ROOT
from ..models import RawArtifact, RawNovelDraft
from ..storage import LayeredStorage
from .base import BaseSourceAdapter

logger = logging.getLogger(__name__)

_SCRIPTS_DIR = PROJECT_ROOT / "scripts"
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

import fetch_fanqie  # noqa: E402
import fetch_platforms as legacy_platforms  # noqa: E402
import parse_qidian_markdown as qidian_parser  # noqa: E402

PLATFORM_NAMES = {
    "fanqie": "番茄小说",
    "qidian": "起点中文网",
    "jjwxc": "晋江文学城",
    "qimao": "七猫免费小说",
    "zongheng": "纵横中文网",
    "sfacg": "SF轻小说",
}


@dataclass(frozen=True)
class PageSpec:
    slug: str
    label: str
    url: str
    charset: str = "utf-8"
    parser: str | None = None
    channel: str | None = None


QIDIAN_PAGES = (
    PageSpec("yuepiao", "月票榜", "https://www.qidian.com/rank/yuepiao/"),
    PageSpec("hotsales", "畅销榜", "https://www.qidian.com/rank/hotsales/"),
    PageSpec("recom", "推荐榜", "https://www.qidian.com/rank/recom/"),
    PageSpec("finish", "完本榜", "https://www.qidian.com/rank/finish/"),
    PageSpec("mobile_home", "移动公开榜", "https://m.qidian.com/rank/", parser="mobile"),
    *(
        PageSpec(f"mobile_{slug}", label, f"https://m.qidian.com/rank/{slug}/", parser="mobile")
        for slug, label in (
            ("yuepiao", "月票榜"),
            ("hotsales", "畅销榜"),
            ("readindex", "阅读指数榜"),
            ("rec", "推荐榜"),
            ("newbook", "新书榜"),
            ("newauthor", "新人作者榜"),
            ("newfans", "新书粉丝榜"),
            ("sign", "签约新书榜"),
            ("update", "更新榜"),
        )
    ),
)
JJWXC_PAGES = (
    PageSpec("quarter", "季度榜", "https://www.jjwxc.net/topten.php?orderstr=4&t=0", "gb18030"),
    PageSpec("half", "半年榜", "https://www.jjwxc.net/topten.php?orderstr=6&t=0", "gb18030"),
    PageSpec("total", "总分榜", "https://www.jjwxc.net/topten.php?orderstr=7&t=0", "gb18030"),
    PageSpec("finished", "完结金榜", "https://www.jjwxc.net/topten.php?orderstr=16&t=0", "gb18030"),
)
ZONGHENG_PAGES = (
    PageSpec("monthly", "月票榜", "https://www.zongheng.com/rank"),
    PageSpec("sales", "24小时畅销榜", "https://www.zongheng.com/rank?nav=one-day&rankType=3"),
    PageSpec("new", "新书榜", "https://www.zongheng.com/rank?nav=new-book&rankType=4"),
    PageSpec("finished", "完结榜", "https://www.zongheng.com/rank?nav=end&rankType=8"),
    PageSpec("click", "点击榜", "https://www.zongheng.com/rank?nav=click&rankType=5"),
    PageSpec("recommend", "推荐榜", "https://www.zongheng.com/rank?nav=recommend&rankType=6"),
    PageSpec("claque", "捧场榜", "https://www.zongheng.com/rank?nav=claque&rankType=7"),
    PageSpec(
        "new_subscribe",
        "新书订阅榜",
        "https://www.zongheng.com/rank?nav=new-book-subscribe&rankType=9",
    ),
    PageSpec(
        "daily_update",
        "日更榜",
        "https://www.zongheng.com/rank?nav=one-day-update&rankType=10",
    ),
    PageSpec(
        "author_popularity",
        "作者人气榜",
        "https://www.zongheng.com/rank?nav=author-popularity&rankType=12",
    ),
    PageSpec(
        "books",
        "公开书库",
        "https://www.zongheng.com/books?worksTypes=0&bookType=0&subWorksTypes=0&totalWord=0&serialStatus=0&vip=0",
        parser="generic",
    ),
    PageSpec(
        "books_finished",
        "公开完结书库",
        "https://www.zongheng.com/books?worksTypes=0&bookType=0&subWorksTypes=0&totalWord=0&serialStatus=9&vip=0",
        parser="generic",
    ),
)
QIMAO_PAGES = tuple(
    PageSpec(f"rank{index}", label, url, charset, parser, channel)
    for index, (label, url, charset, parser, channel) in enumerate(
        legacy_platforms.RANK_PAGES["qimao"], start=1
    )
)
SFACG_CATEGORIES = (
    (21, "魔幻"),
    (22, "玄幻"),
    (23, "古风"),
    (24, "科幻"),
    (25, "校园"),
    (26, "都市"),
    (27, "游戏"),
    (28, "同人"),
    (29, "悬疑"),
)
SFACG_PAGES = (
    PageSpec("home", "首页热读畅销新书榜", "https://book.sfacg.com/", parser="home"),
    PageSpec("rank", "月票榜", "https://book.sfacg.com/rank/"),
    PageSpec(
        "finished",
        "完结榜",
        "https://book.sfacg.com/List/default.aspx?if=1",
        parser="generic",
    ),
    PageSpec("all", "全库更新", "https://book.sfacg.com/List/default.aspx", parser="generic"),
    *(
        PageSpec(
            f"cat{category_id}",
            f"分类{label}",
            f"https://book.sfacg.com/List/default.aspx?tid={category_id}",
            parser="generic",
        )
        for category_id, label in SFACG_CATEGORIES
    ),
    *(
        PageSpec(
            f"cat{category_id}_finished",
            f"分类{label}完结榜",
            f"https://book.sfacg.com/List/default.aspx?tid={category_id}&if=1",
            parser="generic",
        )
        for category_id, label in SFACG_CATEGORIES
    ),
)
PAGE_CONFIGS = {
    "qidian": QIDIAN_PAGES,
    "jjwxc": JJWXC_PAGES,
    "qimao": QIMAO_PAGES,
    "zongheng": ZONGHENG_PAGES,
    "sfacg": SFACG_PAGES,
}

_FANQIE_SNAPSHOT = re.compile(
    r"^fanqie_(female|male)_(read|new|peak|completed)_ranks_(\d{8})\.json$"
)
_BOOK_ID_PATTERNS = {
    "qidian": re.compile(r"/book/(\d+)", re.I),
    "qimao": re.compile(r"/shuku/(\d+)", re.I),
    "zongheng": re.compile(r"/detail/(\d+)", re.I),
    "sfacg": re.compile(r"/Novel/(\d+)", re.I),
}


def _plain(value: object) -> str:
    return re.sub(r"\s+", "", str(value or ""))


def _image_url(image: Tag, platform: str) -> str:
    for attribute in ("data-original", "data-src", "data-echo", "src"):
        value = image.get(attribute)
        if isinstance(value, str) and value.strip():
            url = value.strip()
            if platform == "qidian":
                url = re.sub(r"/(?:90|120|150)(?=\?|$)", "/180", url)
            return url
    return ""


def _attach_covers(html: str, rows: list[dict[str, Any]], platform: str) -> None:
    """从列表卡片提取懒加载封面，不改写无法确认的图片地址。"""
    soup = BeautifulSoup(html, "html.parser")
    by_title: dict[str, str] = {}
    for image in soup.find_all("img"):
        if not isinstance(image, Tag):
            continue
        title = _plain(image.get("alt"))
        url = _image_url(image, platform)
        if title and url:
            by_title.setdefault(title, url)

    by_id: dict[str, str] = {}
    id_pattern = _BOOK_ID_PATTERNS.get(platform)
    if id_pattern:
        for anchor in soup.find_all("a", href=True):
            if not isinstance(anchor, Tag):
                continue
            match = id_pattern.search(str(anchor.get("href") or ""))
            if not match:
                continue
            book_id = match.group(1)
            if book_id in by_id:
                continue
            node: Tag | None = anchor
            for _depth in range(6):
                node = node.parent if isinstance(node, Tag) else None
                if node is None:
                    break
                images = [image for image in node.find_all("img") if isinstance(image, Tag)]
                if not images:
                    continue
                title = _plain(anchor.get("title") or anchor.get_text(" ", strip=True))
                selected = next(
                    (image for image in images if _plain(image.get("alt")) == title and title),
                    images[0],
                )
                url = _image_url(selected, platform)
                if url:
                    by_id[book_id] = url
                    break

    for row in rows:
        cover = by_title.get(_plain(row.get("title")), "")
        if not cover and id_pattern:
            match = id_pattern.search(str(row.get("bookUrl") or row.get("book_url") or ""))
            if match:
                cover = by_id.get(match.group(1), "")
        if cover:
            row["coverUrl"] = cover


def _attach_sfacg_metadata(html: str, rows: list[dict[str, Any]]) -> None:
    """从 SF 书库卡片提取真实笔名与公开分类。"""
    soup = BeautifulSoup(html, "html.parser")
    by_id: dict[str, dict[str, str]] = {}
    for author_link in soup.select("a[href*='/Club/']"):
        container = author_link.find_parent("ul") or author_link.find_parent("li")
        if not isinstance(container, Tag):
            continue
        book_link = container.find("a", href=_BOOK_ID_PATTERNS["sfacg"])
        if not isinstance(book_link, Tag):
            continue
        match = _BOOK_ID_PATTERNS["sfacg"].search(str(book_link.get("href") or ""))
        author = _plain(author_link.get_text(" ", strip=True))
        category_link = container.select_one("a[href*='/List/'][href*='tid=']")
        category = _plain(category_link.get_text(" ", strip=True)) if category_link else ""
        if match and (author or category):
            by_id.setdefault(match.group(1), {"author": author, "category": category})
    for row in rows:
        match = _BOOK_ID_PATTERNS["sfacg"].search(str(row.get("bookUrl") or ""))
        metadata = by_id.get(match.group(1)) if match else None
        if not metadata:
            continue
        if metadata["author"]:
            row["author"] = metadata["author"]
        if metadata["category"]:
            row["rawCategory"] = metadata["category"]


def _parse_zongheng_nuxt(html: str, rank_label: str) -> list[dict[str, Any]]:
    """补充解析 Nuxt 中直接展开的公开书目；引用压缩项不猜测还原。"""
    json_string = r'"(?:\\.|[^"\\])*"'
    pattern = re.compile(
        r"\{bookId:(\d+),bookName:(" + json_string + r"),authorId:\d+,authorName:("
        + json_string + r"),imageUrl:(" + json_string + r")(.*?)\}",
        re.S,
    )
    rows: list[dict[str, Any]] = []
    for match in pattern.finditer(html):
        book_id, raw_title, raw_author, raw_cover, tail = match.groups()
        try:
            title = json.loads(raw_title)
            author = json.loads(raw_author)
            cover = json.loads(raw_cover)
        except json.JSONDecodeError:
            continue
        heat = re.search(r"(?:^|,)number:(\d+)(?:,|$)", tail)
        rows.append(
            {
                "title": title,
                "author": author,
                "bookUrl": f"https://www.zongheng.com/detail/{book_id}",
                "readingCount": int(heat.group(1)) * 40 if heat else 0,
                "rawCategory": "",
                "rankLabel": rank_label,
                "coverUrl": cover,
            }
        )
    return rows


def parse_sfacg_home(html: str) -> list[dict[str, Any]]:
    """提取 SF 首页公开展示的热读、畅销与新书榜，不补造其他榜单。"""
    records: list[dict[str, Any]] = []
    soup = BeautifulSoup(html, "html.parser")
    for heading, rank_label in (
        ("轻小说热榜", "热读榜"),
        ("VIP热销榜", "畅销榜"),
        ("新书榜", "新书榜"),
    ):
        title = next(
            (
                node
                for node in soup.select("span.main-title")
                if node.get_text(strip=True) == heading
            ),
            None,
        )
        container = title.find_parent("div", class_="tab") if title else None
        if container is None:
            continue
        records.extend(legacy_platforms.parse_generic(str(container), rank_label, "sfacg"))
    return records


def parse_qidian_mobile(html: str, rank_label: str) -> list[dict[str, Any]]:
    """解析起点移动公开榜的真实书名、作者、分类与详情链接。"""
    soup = BeautifulSoup(html, "html.parser")
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    pattern = re.compile(r"^(\d+)\s+(.+?)\s+([^·]+?)\s*·\s*([^·]+?)\s*·\s*([\d.]+)万字$")
    for anchor in soup.find_all("a", href=re.compile(r"/book/\d+", re.I)):
        if not isinstance(anchor, Tag):
            continue
        match_text = pattern.match(anchor.get_text(" ", strip=True))
        if not match_text:
            continue
        href = str(anchor.get("href") or "")
        id_match = re.search(r"/book/(\d+)", href)
        if not id_match or id_match.group(1) in seen:
            continue
        seen.add(id_match.group(1))
        _position, title, author, category, _words = match_text.groups()
        if href.startswith("//"):
            href = f"https:{href}"
        rows.append(
            {
                "title": title.strip(),
                "author": author.strip(),
                "main_cat": category.strip(),
                "sub_cat": "",
                "status_raw": "连载",
                "book_url": href,
                "ranking_type": rank_label,
                "ranking_pos": len(rows) + 1,
                "tickets_val": None,
            }
        )
    _attach_covers(html, rows, "qidian")
    for row in rows:
        row["cover_url"] = row.pop("coverUrl", "")
    return rows


def parse_qidian_html(html: str, rank_label: str) -> list[dict[str, Any]]:
    """解析起点 SSR 榜单卡片；安全校验页会自然返回空列表。"""
    soup = BeautifulSoup(html, "html.parser")
    rows: list[dict[str, Any]] = []
    for position, card in enumerate(soup.select(".book-mid-info"), start=1):
        title_link = card.select_one("h2 a[href*='/book/'], h4 a[href*='/book/']")
        if title_link is None:
            continue
        title = title_link.get_text(" ", strip=True)
        href = str(title_link.get("href") or "")
        if href.startswith("//"):
            href = f"https:{href}"
        author_node = card.select_one(".author a.name, a[href*='author']")
        category_nodes = [
            node.get_text(" ", strip=True)
            for node in card.select(".author a")
            if "author" not in str(node.get("href") or "")
        ]
        card_text = card.get_text(" ", strip=True)
        status = "完本" if "完本" in card_text or "已完结" in card_text or rank_label == "完本榜" else "连载"
        rows.append(
            {
                "title": title,
                "author": author_node.get_text(" ", strip=True) if author_node else "佚名",
                "main_cat": category_nodes[0] if category_nodes else "",
                "sub_cat": category_nodes[1] if len(category_nodes) > 1 else "",
                "status_raw": status,
                "book_url": href,
                "ranking_type": rank_label,
                "ranking_pos": position,
                "tickets_val": None,
            }
        )
    _attach_covers(html, rows, "qidian")
    for row in rows:
        row["cover_url"] = row.pop("coverUrl", "")
    return rows


def _dedupe(records: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    best: dict[tuple[str, str, str], dict[str, Any]] = {}
    for record in records:
        key = (
            str(record.get("platform") or ""),
            str(record.get("title") or ""),
            str(record.get("author") or ""),
        )
        current = best.get(key)
        if current is None:
            best[key] = dict(record)
            continue
        old_cover = str(current.get("coverUrl") or "")
        new_cover = str(record.get("coverUrl") or "")
        if int(record.get("readingCount") or 0) > int(current.get("readingCount") or 0):
            merged = dict(record)
            merged["coverUrl"] = new_cover or old_cover
            best[key] = merged
        elif not old_cover and new_cover:
            current["coverUrl"] = new_cover
    return list(best.values())


def _draft(record: dict[str, Any]) -> RawNovelDraft:
    value = dict(record)
    try:
        reading = int(float(value.get("readingCount") or 0))
    except (TypeError, ValueError):
        reading = 5_000
    value["readingCount"] = min(20_000_000, max(5_000, reading))
    return RawNovelDraft.model_validate(value)


class SixPlatformsAdapter(BaseSourceAdapter):
    """单次运行六平台，平台内独立容错，总量最多 8000 条。"""

    source_id = "six_platforms"

    def __init__(
        self,
        pages: int = 3,
        limit: int = 8_000,
        guard: RobotsGuard | None = None,
        limiter: RateLimiter | None = None,
        fetch_fanqie_live: bool = True,
    ) -> None:
        self.pages = min(5, max(1, pages))
        self.limit = min(8_000, max(1, limit))
        self.guard = guard or RobotsGuard()
        self.limiter = limiter or RateLimiter()
        self.fetch_fanqie_live = fetch_fanqie_live
        self.warnings: list[str] = []
        self.live_counts: dict[str, int] = {}
        self.fallback_counts: dict[str, int] = {}
        self.platforms = dict(PLATFORM_NAMES)

    def parse_options(self) -> dict[str, Any]:
        return {
            "pages": self.pages,
            "limit": self.limit,
            "fetch_fanqie_live": self.fetch_fanqie_live,
        }

    @staticmethod
    def _page_url(platform: str, spec: PageSpec, page: int) -> str:
        if page <= 1:
            return spec.url
        if platform == "qidian":
            return f"{spec.url}page{page}/"
        if platform == "sfacg":
            separator = "&" if "?" in spec.url else "?"
            return f"{spec.url}{separator}PageIndex={page}"
        return spec.url

    @staticmethod
    def _is_challenge(html: str) -> bool:
        lowered = html.lower()
        return any(marker in lowered for marker in ("aliyuncaptcha", "aliyun_waf", "/probe.js"))

    def _fetch_html_platform(self, platform: str) -> dict[str, bytes]:
        files: dict[str, bytes] = {}
        # 晋江和纵横的 page 参数经实测不改变榜单；SF 仅书库列表分页。
        for spec in PAGE_CONFIGS[platform]:
            page_count = (
                self.pages
                if (platform == "qidian" and spec.slug != "mobile_home") or (platform == "sfacg" and spec.parser == "generic")
                else 1
            )
            for page in range(1, page_count + 1):
                url = self._page_url(platform, spec, page)
                try:
                    self.guard.ensure_allowed(url)
                    self.limiter.wait()
                    html = legacy_platforms.http_get(url, charset=spec.charset)
                except Exception as error:  # noqa: BLE001 - 保留本平台已成功页面
                    self.warnings.append(
                        f"{PLATFORM_NAMES[platform]} · {spec.label} 第 {page} 页失败：{error}"
                    )
                    break
                if self._is_challenge(html):
                    self.warnings.append(
                        f"{PLATFORM_NAMES[platform]} · {spec.label} 返回安全校验，跳过该榜单"
                    )
                    break
                name = f"{platform}_{spec.slug}_p{page}.html"
                files[name] = html.encode("utf-8")
        return files

    def _fetch_fanqie(self) -> dict[str, bytes]:
        files: dict[str, bytes] = {}
        cache_dir = _SCRIPTS_DIR / ".cache" / "fanqie_data"
        for path in cache_dir.glob("fanqie_*_ranks_*.json"):
            if _FANQIE_SNAPSHOT.match(path.name):
                files[path.name] = path.read_bytes()
        if not self.fetch_fanqie_live:
            return files

        live_dir = PROJECT_ROOT / "data_pipeline" / "cache" / "fanqie_live"
        try:
            # 上游目前只支持男/女频 × 阅读/新书榜；未知榜型不伪造请求结果。
            for gender in (1, 0):
                for rank_type in (1, 2):
                    self.guard.ensure_allowed(
                        f"https://fanqienovel.com/rank/{gender}_{rank_type}_1141"
                    )
            repo = fetch_fanqie.locate_repo(
                "", PROJECT_ROOT / "data_pipeline" / "cache" / "fanqie-radar"
            )
            self.limiter.wait()
            fetch_fanqie.run_scraper(
                repo,
                live_dir,
                limit=8_000,
                sleep_sec=max(1.5, self.limiter.min_delay),
            )
        except Exception as error:  # noqa: BLE001 - 缓存快照始终保留
            self.warnings.append(f"番茄小说 实时采集失败：{error}")
        for path in live_dir.glob("fanqie_*_ranks_*.json"):
            if _FANQIE_SNAPSHOT.match(path.name):
                files[f"live_{path.name}"] = path.read_bytes()
        return files

    def fetch_raw(self, storage: LayeredStorage, **kwargs: Any) -> RawArtifact:
        self.warnings = []
        files: dict[str, bytes] = {}
        for platform in PLATFORM_NAMES:
            try:
                if platform == "fanqie":
                    files.update(self._fetch_fanqie())
                else:
                    files.update(self._fetch_html_platform(platform))
            except Exception as error:  # noqa: BLE001 - 平台故障隔离
                message = f"{PLATFORM_NAMES[platform]} 实时采集失败：{error}"
                self.warnings.append(message)
                logger.warning(message)

            legacy_path = _SCRIPTS_DIR / f"{platform}_novels.json"
            if legacy_path.exists():
                files[f"legacy_{platform}.json"] = legacy_path.read_bytes()

        return storage.save_raw_snapshot(
            self.source_id,
            self.source_id,
            files,
            captured_at=kwargs.get("captured_at"),
            options=self.parse_options(),
        )

    def _parse_fanqie_file(self, path: Path, original_name: str) -> list[dict[str, Any]]:
        match = _FANQIE_SNAPSHOT.match(original_name)
        if not match:
            return []
        snapshot = json.loads(path.read_text(encoding="utf-8"))
        gender, rank, date_str = match.groups()
        return fetch_fanqie.snapshot_to_novels(
            snapshot,
            fetch_fanqie._GENDER_LABEL.get(gender, "男频"),
            fetch_fanqie._RANK_LABEL.get(rank, "阅读榜"),
            str(snapshot.get("date") or date_str),
        )

    def _parse_fanqie(self, root: Path) -> tuple[list[dict[str, Any]], int, int]:
        cached: list[dict[str, Any]] = []
        for path, gender, rank in fetch_fanqie.collect_snapshots(root):
            snapshot = json.loads(path.read_text(encoding="utf-8"))
            cached.extend(
                fetch_fanqie.snapshot_to_novels(
                    snapshot,
                    fetch_fanqie._GENDER_LABEL.get(gender, "男频"),
                    fetch_fanqie._RANK_LABEL.get(rank, "阅读榜"),
                    str(snapshot.get("date") or path.stem.split("_")[-1]),
                )
            )
        live: list[dict[str, Any]] = []
        for path in root.glob("live_fanqie_*_ranks_*.json"):
            live.extend(self._parse_fanqie_file(path, path.name[len("live_"):]))
        return _dedupe([*cached, *live]), len(live), len(cached)

    def _parse_html_platform(self, platform: str, root: Path) -> list[dict[str, Any]]:
        records: list[dict[str, Any]] = []
        for spec in PAGE_CONFIGS[platform]:
            page_count = (
                self.pages
                if (platform == "qidian" and spec.slug != "mobile_home") or (platform == "sfacg" and spec.parser == "generic")
                else 1
            )
            for page in range(1, page_count + 1):
                path = root / f"{platform}_{spec.slug}_p{page}.html"
                if not path.exists():
                    continue
                html = path.read_text(encoding="utf-8", errors="replace")
                if platform == "qidian":
                    raw_rows = (
                        parse_qidian_mobile(html, spec.label)
                        if spec.parser == "mobile"
                        else parse_qidian_html(html, spec.label)
                    )
                    for raw in raw_rows:
                        raw["ranking_pos"] = int(raw.get("ranking_pos") or 1) + (page - 1) * 20
                    built = [qidian_parser.build_novel(row) for row in raw_rows]
                    records.extend(row for row in built if row)
                    continue
                if spec.parser == "generic":
                    raw_rows = legacy_platforms.parse_generic(html, spec.label, platform)
                elif spec.parser == "home":
                    raw_rows = parse_sfacg_home(html)
                else:
                    raw_rows = legacy_platforms.PARSERS[platform](html, spec.label)
                if platform == "zongheng" and not raw_rows:
                    raw_rows = _parse_zongheng_nuxt(html, spec.label)
                if platform == "sfacg":
                    _attach_sfacg_metadata(html, raw_rows)
                _attach_covers(html, raw_rows, platform)
                if platform == "jjwxc":
                    for row in raw_rows:
                        match = re.search(r"novelid=(\d+)", str(row.get("bookUrl") or ""))
                        if match:
                            row["coverUrl"] = (
                                "https://s9-static.jjwxc.net/novelimage.php?novelid="
                                + match.group(1)
                            )
                spec_info = legacy_platforms.SPECS[platform]
                page_offset = (page - 1) * 20 if platform == "sfacg" and spec.parser == "generic" else 0
                for position, raw in enumerate(raw_rows, start=1):
                    built = legacy_platforms.build_novel(
                        raw, spec_info, page_offset + position, spec.channel
                    )
                    if built:
                        records.append(built)
        return records

    @staticmethod
    def _parse_legacy(path: Path) -> list[dict[str, Any]]:
        if not path.exists():
            return []
        payload = json.loads(path.read_text(encoding="utf-8"))
        return [dict(item) for item in payload if isinstance(item, dict)] if isinstance(payload, list) else []

    def parse_raw(self, artifact: RawArtifact) -> list[RawNovelDraft]:
        root = Path(artifact.path)
        self.live_counts = {}
        self.fallback_counts = {}
        output: list[RawNovelDraft] = []
        for platform in PLATFORM_NAMES:
            try:
                legacy = self._parse_legacy(root / f"legacy_{platform}.json")
                if platform == "fanqie":
                    current, live_count, cache_count = self._parse_fanqie(root)
                    legacy_count = len(legacy) + cache_count
                else:
                    live = self._parse_html_platform(platform, root)
                    live_count = len(live)
                    legacy_count = len(legacy)
                    current = _dedupe([*live, *legacy])
                # 缓存/旧文件也参与累积，封面优先合并后再交给 cleaner。
                current = _dedupe([*current, *legacy])
                self.live_counts[platform] = live_count
                self.fallback_counts[platform] = legacy_count
                output.extend(_draft(record) for record in current)
            except Exception as error:  # noqa: BLE001 - 平台解析故障隔离
                self.warnings.append(f"{PLATFORM_NAMES[platform]} 快照解析失败：{error}")
                self.live_counts[platform] = 0
                self.fallback_counts[platform] = 0
            if len(output) >= self.limit:
                break
        return output[: self.limit]
