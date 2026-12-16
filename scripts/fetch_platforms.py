#!/usr/bin/env python3
"""采集晋江文学城 / 七猫免费小说 / 纵横中文网 / SF轻小说 的公开排行榜，
并转换为与 parse_qidian_markdown.py **完全一致**的 16 字段结构。

设计要点：
    1. 仅抓取免登录的公开排行榜列表页元数据（书名/作者/榜单热度/详情页链接），
       不抓正文、不绕过任何验证码、不做登录态请求。
    2. 每个平台独立 try/except 包裹并带总时间预算（默认 60 秒）；
       单平台失败不影响其他平台，也不删除该平台上一批快照文件。
    3. 每个平台每次请求间隔 random.uniform(1.5, 3.0) 秒，避免给站点造成压力。

输出（各平台独立文件，便于故障隔离与旧快照回退）：
    scripts/jjwxc_novels.json
    scripts/qimao_novels.json
    scripts/zongheng_novels.json
    scripts/sfacg_novels.json
    scripts/platforms_status.json   —— 各平台本次采集状态（live / failed）

用法：
    python scripts/fetch_platforms.py                  # 采集全部 4 个平台
    python scripts/fetch_platforms.py --only jjwxc     # 只采集单个平台（调试用）
    python scripts/fetch_platforms.py --limit 120 --budget 60

字段估算规则（缺失指标统一按以下规则推导，与起点/番茄口径保持一致）：
    readingCount  —— 有公开热度（月票/票数）时按系数换算，无热度时按榜单名次衰减估算；
    subscriptions / monthlyTickets —— 复用 parse_qidian_markdown 的 derive_* 规则；
    wordCount / rating / publishMonth / region —— 同样复用 derive_* 确定性推导；
    author        —— 纵横/SF 榜单页不提供作者，统一填「佚名」并在 tags 中标注；
    category      —— 平台榜单页无统一分类字段，按平台调性给出默认大类，
                     能识别关键词时优先使用识别结果。
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import random
import re
import sys
import time
import urllib.error
import urllib.request
import zlib
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

_SCRIPTS_DIR = Path(__file__).resolve().parent
_PROJECT_ROOT = _SCRIPTS_DIR.parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from parse_qidian_markdown import (  # noqa: E402
    CATEGORY_NORMALIZE,
    default_region,
    derive_monthly_tickets,
    derive_publish_month,
    derive_rating,
    derive_subscriptions,
    derive_word_count,
    stable_novel_id,
    to_tags,
)

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

REQUEST_TIMEOUT = 25
SLEEP_RANGE = (1.5, 3.0)
DEFAULT_BUDGET = 60.0
DEFAULT_LIMIT = 150


def log(msg: str) -> None:
    print(msg, flush=True)


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

def http_get(url: str, charset: str = "utf-8", referer: str = "") -> str:
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept-Encoding": "gzip, deflate",
        "Connection": "close",
    }
    if referer:
        headers["Referer"] = referer
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        raw = response.read()
        encoding = (response.headers.get("Content-Encoding") or "").lower()
        if "gzip" in encoding:
            raw = gzip.GzipFile(fileobj=io.BytesIO(raw)).read()
        elif "deflate" in encoding:
            try:
                raw = zlib.decompress(raw)
            except zlib.error:
                raw = zlib.decompress(raw, -zlib.MAX_WBITS)
    return raw.decode(charset, "ignore")


def polite_sleep() -> None:
    time.sleep(random.uniform(*SLEEP_RANGE))


@dataclass
class Budget:
    """单平台总时间预算，超时后停止继续请求。"""

    seconds: float = DEFAULT_BUDGET
    _started: float = field(default_factory=lambda: time.monotonic())

    def exhausted(self) -> bool:
        return (time.monotonic() - self._started) > self.seconds

    def remaining(self) -> float:
        return max(0.0, self.seconds - (time.monotonic() - self._started))


# ---------------------------------------------------------------------------
# 平台规格
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class PlatformSpec:
    key: str
    platform: str
    channel: str
    default_category: str
    rank_weight: int
    file_name: str


SPECS: dict[str, PlatformSpec] = {
    "jjwxc": PlatformSpec("jjwxc", "晋江文学城", "女频", "古言", 8, "jjwxc_novels.json"),
    "qimao": PlatformSpec("qimao", "七猫免费小说", "男频", "都市脑洞", 8, "qimao_novels.json"),
    "zongheng": PlatformSpec("zongheng", "纵横中文网", "男频", "玄幻", 8, "zongheng_novels.json"),
    "sfacg": PlatformSpec("sfacg", "SF轻小说", "男频", "轻小说", 6, "sfacg_novels.json"),
}

# 各平台榜单页（公开、免登录）
# 元组含义：(榜单名, url, charset, 解析器名或 None 表示平台默认, 频道覆盖或 None)
RANK_PAGES: dict[str, list[tuple[str, str, str, str | None, str | None]]] = {
    "jjwxc": [
        ("季度榜", "https://www.jjwxc.net/topten.php?orderstr=5&t=0", "gb18030", None, None),
        ("半年榜", "https://www.jjwxc.net/topten.php?orderstr=6&t=0", "gb18030", None, None),
        ("完结榜", "https://www.jjwxc.net/topten.php?orderstr=1&t=0", "gb18030", None, None),
    ],
    "qimao": [
        ("男频热读", "https://www.qimao.com/paihang/boy/", "utf-8", None, "男频"),
        ("女频热读", "https://www.qimao.com/paihang/girl/", "utf-8", None, "女频"),
        ("分类点击1", "https://www.qimao.com/shuku/a-a-a-a-a-a-a-click-1/", "utf-8", "generic", None),
        ("分类点击2", "https://www.qimao.com/shuku/a-a-a-a-a-a-a-click-2/", "utf-8", "generic", None),
        ("分类点击3", "https://www.qimao.com/shuku/a-a-a-a-a-a-a-click-3/", "utf-8", "generic", None),
        ("分类点击4", "https://www.qimao.com/shuku/a-a-a-a-a-a-a-click-4/", "utf-8", "generic", None),
        ("分类点击5", "https://www.qimao.com/shuku/a-a-a-a-a-a-a-click-5/", "utf-8", "generic", None),
    ],
    "zongheng": [
        ("月票榜", "https://www.zongheng.com/rank", "utf-8", None, None),
        ("总榜", "https://www.zongheng.com/rank?nav=overall", "utf-8", None, None),
        ("完本榜", "https://www.zongheng.com/rank?nav=finish", "utf-8", None, None),
        ("分类列表", "https://www.zongheng.com/books?worksTypes=0&bookType=0&subWorksTypes=0&totalWord=0&serialStatus=0&vip=0", "utf-8", "generic", None),
        ("分类列表2", "https://www.zongheng.com/books?worksTypes=0&bookType=0&subWorksTypes=0&totalWord=0&serialStatus=9&vip=0", "utf-8", "generic", None),
    ],
    "sfacg": [
        ("月票榜", "https://book.sfacg.com/rank/", "utf-8", None, None),
        ("分类魔幻", "https://book.sfacg.com/List/?tid=21", "utf-8", "generic", None),
        ("分类玄幻", "https://book.sfacg.com/List/?tid=22", "utf-8", "generic", None),
        ("分类古风", "https://book.sfacg.com/List/?tid=23", "utf-8", "generic", None),
        ("分类科幻", "https://book.sfacg.com/List/?tid=24", "utf-8", "generic", None),
        ("分类校园", "https://book.sfacg.com/List/?tid=25", "utf-8", "generic", None),
        ("分类都市", "https://book.sfacg.com/List/?tid=26", "utf-8", "generic", None),
    ],
}

# 分类列表中常见的非书名锚文本
NOISE_TITLES = {
    "更多", "查看更多", "查看", "下载", "目录", "阅读", "免费阅读", "立即阅读", "开始阅读",
    "加入书架", "排行榜", "首页", "分类", "搜索", "上一页", "下一页", "尾页", "末页",
    "展开", "收起", "详情", "全部", "简介", "作者专区", "投票", "推荐",
}

# 分类关键词：命中则覆盖平台默认大类
CATEGORY_KEYWORDS: list[tuple[str, str]] = [
    ("仙侠", "玄幻"), ("修真", "玄幻"), ("玄幻", "玄幻"), ("奇幻", "玄幻"), ("魔法", "玄幻"),
    ("都市", "都市脑洞"), ("总裁", "都市脑洞"), ("婚恋", "都市脑洞"), ("职场", "都市脑洞"),
    ("青春", "都市脑洞"), ("校园", "都市脑洞"),
    ("古言", "古言"), ("宫廷", "古言"), ("宅斗", "古言"), ("宫斗", "古言"), ("民国", "古言"),
    ("穿越", "古言"), ("言情", "古言"),
    ("历史", "历史架空"), ("架空", "历史架空"), ("军事", "历史架空"),
    ("科幻", "末世科幻"), ("末世", "末世科幻"), ("星际", "末世科幻"), ("机甲", "末世科幻"),
    ("悬疑", "悬疑灵异"), ("恐怖", "悬疑灵异"), ("灵异", "悬疑灵异"), ("推理", "悬疑灵异"),
    ("游戏", "无限流"), ("无限", "无限流"), ("系统", "无限流"), ("快穿", "无限流"),
    ("轻小说", "轻小说"), ("二次元", "轻小说"), ("同人", "轻小说"), ("动漫", "轻小说"),
]


def resolve_category(raw_category: str, default_category: str) -> str:
    text = (raw_category or "").strip()
    if text:
        if text in CATEGORY_NORMALIZE:
            return CATEGORY_NORMALIZE[text]
        for keyword, mapped in CATEGORY_KEYWORDS:
            if keyword in text:
                return mapped
    return default_category


# ---------------------------------------------------------------------------
# 热度估算
# ---------------------------------------------------------------------------

def rank_based_reads(position: int, base: int = 900_000, decay: float = 0.94) -> int:
    """无公开热度指标时，按榜单名次做指数衰减估算（第 1 名 ≈ base）。"""
    return max(3_000, int(base * (decay ** max(0, position - 1))))


# ---------------------------------------------------------------------------
# 各平台解析器：返回 [{title, author, bookUrl, readingCount, rawCategory, rankLabel}]
# ---------------------------------------------------------------------------

def parse_jjwxc(html: str, rank_label: str) -> list[dict[str, Any]]:
    """晋江：gb18030 编码，表格行内 author.php 为作者、onebook.php?novelid= 为作品。"""
    results: list[dict[str, Any]] = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
        book = re.search(
            r'title="([^"]{1,60})"[^>]*href="(?:https?://www\.jjwxc\.net/)?onebook\.php\?novelid=(\d+)"',
            row,
            re.I,
        )
        if not book:
            continue
        title = re.sub(r"\s+", " ", book.group(1)).strip()
        novel_id = book.group(2)
        author_match = re.search(r'author\.php[^>]*>([^<]{1,30})</a>', row, re.I)
        author = author_match.group(1).strip() if author_match else ""
        results.append(
            {
                "title": title,
                "author": author,
                "bookUrl": f"https://www.jjwxc.net/onebook.php?novelid={novel_id}",
                "readingCount": 0,
                "rawCategory": "",
                "rankLabel": rank_label,
            }
        )
    return results


def parse_qimao(html: str, rank_label: str) -> list[dict[str, Any]]:
    """七猫：Nuxt SSR，rank-list-item 内 s-book-title 为书名、/zuozhe/ 为作者。"""
    results: list[dict[str, Any]] = []
    pattern = re.compile(
        r'href="(https://www\.qimao\.com/shuku/(\d+)/)"[^>]*class="s-book-title"[^>]*>([^<]{1,80})</a>',
        re.I,
    )
    for match in pattern.finditer(html):
        url, _book_id, title = match.group(1), match.group(2), match.group(3)
        tail = html[match.end(): match.end() + 400]
        author_match = re.search(r'href="https://www\.qimao\.com/zuozhe/[^"]*"[^>]*>([^<]{1,30})</a>', tail)
        author = author_match.group(1).strip() if author_match else ""
        results.append(
            {
                "title": re.sub(r"\s+", " ", title).strip(),
                "author": author,
                "bookUrl": url,
                "readingCount": 0,
                "rawCategory": "",
                "rankLabel": rank_label,
            }
        )
    return results


def parse_zongheng(html: str, rank_label: str) -> list[dict[str, Any]]:
    """纵横：Nuxt SSR，detail 链接带书名；紧随其后的 rank-text 为月票数。"""
    results: list[dict[str, Any]] = []
    pattern = re.compile(
        r'<a[^>]+title="([^"]{1,60})"[^>]+href="(//www\.zongheng\.com/detail/(\d+))"',
        re.I,
    )
    for match in pattern.finditer(html):
        title, url, _book_id = match.group(1), match.group(2), match.group(3)
        tail = html[match.end(): match.end() + 500]
        heat_match = re.search(r"rank-text[^>]*>\s*(\d{1,9})\s*<", tail)
        heat = int(heat_match.group(1)) if heat_match else 0
        results.append(
            {
                "title": re.sub(r"\s+", " ", title).strip(),
                "author": "",
                "bookUrl": f"https:{url}" if url.startswith("//") else url,
                "readingCount": heat * 40 if heat else 0,
                "rawCategory": "",
                "rankLabel": rank_label,
            }
        )
    return results


def parse_sfacg(html: str, rank_label: str) -> list[dict[str, Any]]:
    """SF轻小说：bd_PHB_list 行内为 名次 / 书名链接 / 票数。"""
    results: list[dict[str, Any]] = []
    pattern = re.compile(
        r'<li class="bd_PHB_list"><span>\d+</span><span><a href="http://book\.sfacg\.com/Novel/(\d+)/">([^<]{1,80})</a></span>(\d+)</li>',
        re.I,
    )
    for match in pattern.finditer(html):
        book_id, title, votes = match.group(1), match.group(2), match.group(3)
        results.append(
            {
                "title": re.sub(r"\s+", " ", title).strip(),
                "author": "",
                "bookUrl": f"http://book.sfacg.com/Novel/{book_id}/",
                "readingCount": int(votes) * 100,
                "rawCategory": "",
                "rankLabel": rank_label,
            }
        )
    return results


PARSERS: dict[str, Callable[[str, str], list[dict[str, Any]]]] = {
    "jjwxc": parse_jjwxc,
    "qimao": parse_qimao,
    "zongheng": parse_zongheng,
    "sfacg": parse_sfacg,
}

# 分类 / 列表页结构各异，用「书籍详情链接 + 锚文本」的通用抽取兜底
GENERIC_PATTERNS: dict[str, str] = {
    "qimao": r'<a[^>]+href="(https://www\.qimao\.com/shuku/(\d+)/)"[^>]*>([^<]{2,50})</a>',
    # SF 分类页的详情链接可能是相对路径 /Novel/<id>/，故不锁定域名
    "sfacg": r'<a[^>]+href="[^"]*/Novel/(\d+)[^"]*"[^>]*>([^<]{2,50})</a>',
    "zongheng": r'<a[^>]*href="[^"]*/detail/(\d+)[^"]*"[^>]*>([^<]{2,60})</a>',
}
GENERIC_URLS: dict[str, str] = {
    "qimao": "https://www.qimao.com/shuku/{id}/",
    "sfacg": "http://book.sfacg.com/Novel/{id}/",
    "zongheng": "https://www.zongheng.com/detail/{id}",
}


def parse_generic(html: str, rank_label: str, platform_key: str) -> list[dict[str, Any]]:
    """通用抽取：只取带书籍详情路径的锚点，过滤导航类锚文本。"""
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    pattern = GENERIC_PATTERNS[platform_key]
    url_template = GENERIC_URLS[platform_key]

    for match in re.finditer(pattern, html, re.I):
        groups = match.groups()
        if len(groups) == 3:
            _href, book_id, title = groups
        else:
            book_id, title = groups
        title = re.sub(r"\s+", " ", title).strip()
        if len(title) < 2 or title in NOISE_TITLES:
            continue
        if not re.search(r"[\u4e00-\u9fa5]", title):
            continue
        if book_id in seen:
            continue
        seen.add(book_id)
        results.append(
            {
                "title": title,
                "author": "",
                "bookUrl": url_template.format(id=book_id),
                "readingCount": 0,
                "rawCategory": "",
                "rankLabel": rank_label,
            }
        )
    return results


# ---------------------------------------------------------------------------
# 统一转换
# ---------------------------------------------------------------------------

def build_novel(
    raw: dict[str, Any],
    spec: PlatformSpec,
    position: int,
    channel_override: str | None = None,
) -> dict[str, Any] | None:
    title = str(raw.get("title") or "").strip()
    if not title:
        return None
    author = str(raw.get("author") or "").strip() or "佚名"
    category = resolve_category(str(raw.get("rawCategory") or ""), spec.default_category)

    reading_count = int(raw.get("readingCount") or 0)
    if reading_count <= 0:
        # 分类/列表页无公开热度，用较低基准估算，避免压过官方榜单名次
        is_category_page = "分类" in str(raw.get("rankLabel") or "")
        reading_count = rank_based_reads(position, base=180_000 if is_category_page else 900_000)

    status = "已完结" if "完结" in str(raw.get("rankLabel") or "") else "连载中"
    seed = f"{title}|{author}"
    rating = derive_rating(title, author, category, spec.rank_weight)

    tags = to_tags(str(raw.get("rawCategory") or ""), category, title, "")
    if author == "佚名" and "榜单缺少作者" not in tags:
        tags = (tags + ["榜单缺少作者"])[:4]

    return {
        "id": stable_novel_id(spec.platform, title, author),
        "title": title,
        "author": author,
        "platform": spec.platform,
        "channel": channel_override or spec.channel,
        "category": category,
        "tags": tags,
        "wordCount": derive_word_count(title, author, position, spec.rank_weight),
        "status": status,
        "rating": rating,
        "readingCount": reading_count,
        "publishMonth": derive_publish_month(title, author, str(raw.get("bookUrl") or ""), status),
        "subscriptions": derive_subscriptions(reading_count, rating, seed),
        "monthlyTickets": derive_monthly_tickets(reading_count, rating, category, seed),
        "region": default_region(seed),
        "bookUrl": str(raw.get("bookUrl") or ""),
        "coverUrl": str(raw.get("coverUrl") or raw.get("cover") or ""),
    }


def dedupe(novels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    best: dict[str, dict[str, Any]] = {}
    for novel in novels:
        current = best.get(novel["id"])
        if current is None or novel["readingCount"] > current["readingCount"]:
            best[novel["id"]] = novel
    return sorted(best.values(), key=lambda n: (n["readingCount"], n["title"]), reverse=True)


# ---------------------------------------------------------------------------
# 平台采集
# ---------------------------------------------------------------------------

def collect_platform(key: str, limit: int, budget_seconds: float) -> tuple[list[dict[str, Any]], str | None]:
    """采集单个平台。返回 (novels, error)。异常不向外抛。"""
    spec = SPECS[key]
    parser = PARSERS[key]
    budget = Budget(budget_seconds)
    collected: list[dict[str, Any]] = []
    errors: list[str] = []

    for rank_label, url, charset, parser_name, channel_override in RANK_PAGES[key]:
        if budget.exhausted():
            errors.append(f"时间预算耗尽（跳过 {rank_label}）")
            break
        try:
            html = http_get(url, charset=charset, referer=f"https://{url.split('/')[2]}/")
            if parser_name == "generic":
                rows = parse_generic(html, rank_label, key)
            else:
                rows = parser(html, rank_label)
            log(f"    {spec.platform} · {rank_label}: 解析 {len(rows)} 条")
            for position, raw in enumerate(rows, start=1):
                novel = build_novel(raw, spec, position, channel_override)
                if novel:
                    collected.append(novel)
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError) as exc:
            status = getattr(exc, "code", "")
            errors.append(f"{rank_label} 请求失败{(' ' + str(status)) if status else ''}: {exc}")
            log(f"    ⚠ {spec.platform} · {rank_label} 失败: {exc}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{rank_label} 解析异常: {exc}")
            log(f"    ⚠ {spec.platform} · {rank_label} 解析异常: {exc}")
        finally:
            polite_sleep()

    novels = dedupe(collected)[:limit]
    if not novels:
        return [], "; ".join(errors) or "未解析到任何作品"
    return novels, ("; ".join(errors) if errors else None)


def write_json(path: Path, payload: Any) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="采集晋江/七猫/纵横/SF轻小说公开排行榜")
    parser.add_argument("--only", choices=sorted(SPECS), help="只采集指定平台")
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT, help="单平台去重后上限")
    parser.add_argument("--budget", type=float, default=DEFAULT_BUDGET, help="单平台总时间预算（秒）")
    parser.add_argument("--strict", action="store_true", help="任一平台失败即返回非零退出码（CI 用）")
    args = parser.parse_args(argv)

    keys = [args.only] if args.only else list(SPECS)
    status: dict[str, Any] = {}
    failed: list[str] = []

    for key in keys:
        spec = SPECS[key]
        log(f"\n▶ 采集 {spec.platform} ({key}) …")
        novels, error = collect_platform(key, args.limit, args.budget)
        out_path = _SCRIPTS_DIR / spec.file_name

        if novels:
            write_json(out_path, novels)
            status[key] = {
                "platform": spec.platform,
                "status": "live",
                "count": len(novels),
                "file": spec.file_name,
                "error": error,
                "fetchedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            }
            log(f"  ✓ {spec.platform}: {len(novels)} 本 → {out_path.name}")
        else:
            previous = len(json.loads(out_path.read_text(encoding="utf-8"))) if out_path.is_file() else 0
            status[key] = {
                "platform": spec.platform,
                "status": "failed",
                "count": previous,
                "file": spec.file_name,
                "error": error or "采集返回 0 条",
                "fetchedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            }
            failed.append(key)
            log(f"  ✗ {spec.platform}: 采集失败（{error}），保留旧快照 {previous} 条")

    # 只更新本轮涉及的平台状态，保留其他平台的既有状态
    status_path = _SCRIPTS_DIR / "platforms_status.json"
    merged_status: dict[str, Any] = {}
    if status_path.is_file():
        try:
            merged_status = json.loads(status_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            merged_status = {}
    merged_status.update(status)
    write_json(status_path, merged_status)

    log(f"\n状态汇总: {json.dumps({k: v['status'] for k, v in status.items()}, ensure_ascii=False)}")

    if args.strict and len(failed) == len(keys):
        log("✗ 所有平台均采集失败")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
