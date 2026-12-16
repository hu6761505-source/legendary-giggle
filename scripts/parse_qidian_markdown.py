"""解析起点中文网榜单 markdown（WebFetch 输出），导出符合项目 16 字段契约的 novels.json。

用法：
    python scripts/parse_qidian_markdown.py <markdown_dir> --output scripts/qidian_raw.json

解析两种榜单格式：
1) 分类详细榜单（https://www.qidian.com/rank/hotsales/chnXX/）：
   每本书含完整简介、主分类·子分类|状态、作者、书籍详情页 URL、更新时间。
2) 首页聚合榜单（https://www.qidian.com/rank/）：
   月票榜/畅销榜/留存榜等 Top10，部分含月票数。
"""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# 题材归一化（与项目 config.CATEGORY_ALIASES / derive.ts 一致）
# ---------------------------------------------------------------------------

CATEGORY_NORMALIZE: dict[str, str] = {
    "玄幻": "玄幻",
    "仙侠": "玄幻",
    "奇幻": "玄幻",
    "东方玄幻": "玄幻",
    "修真文明": "玄幻",
    "幻想修仙": "玄幻",
    "仙侠幻想": "玄幻",
    "高武世界": "玄幻",
    "异世大陆": "玄幻",
    "武侠": "玄幻",
    "武侠幻想": "玄幻",
    "都市": "都市脑洞",
    "都市异能": "都市脑洞",
    "都市生活": "都市脑洞",
    "都市脑洞": "都市脑洞",
    "都市言情": "都市脑洞",
    "都市情感": "都市脑洞",
    "现实": "都市脑洞",
    "科幻": "末世科幻",
    "时空穿梭": "末世科幻",
    "进化变异": "末世科幻",
    "末世": "末世科幻",
    "星际文明": "末世科幻",
    "悬疑灵异": "悬疑灵异",
    "悬疑": "悬疑灵异",
    "灵异": "悬疑灵异",
    "惊悚微恐": "悬疑灵异",
    "灵异民俗": "悬疑灵异",
    "惊悚": "悬疑灵异",
    "诡秘": "悬疑灵异",
    "轻小说": "轻小说",
    "原生幻想": "轻小说",
    "青春日常": "轻小说",
    "二次元": "轻小说",
    "历史": "历史架空",
    "架空历史": "历史架空",
    "两晋隋唐": "历史架空",
    "春秋战国": "历史架空",
    "秦汉三国": "历史架空",
    "明清": "历史架空",
    "军事": "历史架空",
    "军事战争": "历史架空",
    "游戏": "无限流",
    "体育": "无限流",
    "诸天无限": "无限流",
    "无限": "无限流",
}

# ---------------------------------------------------------------------------
# 状态 / 频道归一化
# ---------------------------------------------------------------------------

STATUS_MAP: dict[str, str] = {"连载": "连载中", "连载中": "连载中", "完本": "已完结", "已完结": "已完结"}

# ---------------------------------------------------------------------------
# FNV-1a 32bit 稳定哈希（与前端 derive.ts 一致）
# ---------------------------------------------------------------------------

def stable_hash(seed: str) -> int:
    data = seed.encode("utf-8")
    h = 0x811C9DC5
    for b in data:
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def stable_novel_id(platform: str, title: str, author: str) -> str:
    h = stable_hash(f"{platform}|{title}|{author}")
    chars = "0123456789abcdefghijklmnopqrstuvwxyz"
    if h == 0:
        return "nv_0"
    digits: list[str] = []
    while h:
        h, r = divmod(h, 36)
        digits.append(chars[r])
    return "nv_" + "".join(reversed(digits))


# ---------------------------------------------------------------------------
# 榜单标题 → 榜单类型（影响 readingCount 权重）
# ---------------------------------------------------------------------------

RANKING_TYPE_WEIGHT: dict[str, int] = {
    "月票榜": 10,
    "畅销榜": 9,
    "追读榜": 8,
    "留存榜": 7,
    "潜力榜": 6,
    "收藏榜": 6,
    "推荐榜": 7,
    "阅读指数榜": 8,
    "书友榜": 5,
    "签约新书榜": 4,
    "未签约新书榜": 3,
    "VIP新作": 5,
}


def classify_ranking_title(lines: list[str]) -> str:
    """在文件头部扫描，识别这是哪个榜单（影响后续权重）。"""
    header = " ".join(lines[:30])
    for key in RANKING_TYPE_WEIGHT:
        if key in header:
            return key
    return "畅销榜"


# ---------------------------------------------------------------------------
# 解析单篇书籍（详细榜单格式）
# ---------------------------------------------------------------------------

def parse_card_detailed(block: str) -> dict[str, Any] | None:
    """解析分类详细榜单中的一本书：

    ## [书名](URL)
    (空行)
    [作者](作者URL) [主分类](URL)*·*[子分类](URL)*|*状态
      简介...
    [最新更新 标题](URL)*·*日期
    [书籍详情](URL)
    """
    lines = [l.rstrip() for l in block.splitlines()]
    lines = [l for l in lines if l.strip()]
    if not lines:
        return None

    # 标题行
    title_match = None
    for line in lines:
        m = re.match(r"^##\s+\[([^\]]+)\]\((https?://www\.qidian\.com/book/\d+/)\)", line)
        if m:
            title_match = m
            break
    if not title_match:
        return None

    title = title_match.group(1).strip()
    book_url = title_match.group(2)

    # 元信息行：遍历所有 markdown 链接，按 URL 特征分流
    author = ""
    main_cat = ""
    sub_cat = ""
    status = ""

    all_links: list[tuple[str, str]] = []
    for line in lines:
        all_links.extend(re.findall(r"\[([^\]]+)\]\(([^)]+)\)", line))

    for text, url in all_links:
        url = url.strip()
        text = text.strip()
        if "my.qidian.com/author" in url and not author:
            author = text
            continue
        if url.startswith("https://www.qidian.com/") or url.startswith("https://qidian.com/"):
            if url.endswith("/") and "/author/" not in url and "/book/" not in url and "/chapter/" not in url:
                if len(text) <= 8 and re.match(r"^[\u4e00-\u9fff]+$", text):
                    if not main_cat:
                        main_cat = text
                    elif not sub_cat:
                        sub_cat = text

    # 状态: *|*连载 或 *|*完本
    status_m = re.search(r"\*\|\*(连载|完本)", block)
    if status_m:
        status = status_m.group(1).strip()

    if not author or not title:
        return None

    return {
        "title": title,
        "author": author,
        "main_cat": main_cat,
        "sub_cat": sub_cat,
        "status_raw": status,
        "book_url": book_url,
        "source_format": "detailed",
    }


def parse_card_compact(block: str, ranking_type: str, position: int) -> dict[str, Any] | None:
    """解析首页聚合榜单中的一本书（月票榜/畅销榜等 top10 卡片格式）。

    ### NO.N
    ## [书名](URL)
    *月票数*月票   (可选)
    [主分类](URL) [作者](作者URL)
    """
    lines = [l.rstrip() for l in block.splitlines()]
    lines = [l for l in lines if l.strip()]
    if not lines:
        return None

    title_match = None
    for line in lines:
        m = re.match(r"^##\s+\[([^\]]+)\]\((https?://www\.qidian\.com/book/\d+/)\)", line)
        if m:
            title_match = m
            break
    if not title_match:
        return None

    title = title_match.group(1).strip()
    book_url = title_match.group(2)

    # 月票数（*数字*月票）
    tickets_val: int | None = None
    tickets_match = re.search(r"\*(\d+)\*月票", block)
    if tickets_match:
        tickets_val = int(tickets_match.group(1))

    # 作者 + 分类：遍历所有 markdown 链接，过滤掉 author / book URL，剩下短中文文本的就是分类
    author = ""
    all_links: list[tuple[str, str]] = []
    for line in lines:
        all_links.extend(re.findall(r"\[([^\]]+)\]\(([^)]+)\)", line))

    cats: list[str] = []
    for text, url in all_links:
        url = url.strip()
        text = text.strip()
        if "my.qidian.com/author" in url:
            if not author:
                author = text
            continue
        if "/book/" in url or "/chapter/" in url:
            continue
        # 起点分类页 URL 形如 https://www.qidian.com/dushi
        if url.startswith("https://www.qidian.com/") or url.startswith("https://qidian.com/"):
            # 分类文本：短的纯中文词（都市/玄幻/历史等）
            if re.match(r"^[\u4e00-\u9fff]{2,8}$", text):
                cats.append(text)

    main_cat = cats[0] if cats else ""
    sub_cat = cats[1] if len(cats) > 1 else ""

    return {
        "title": title,
        "author": author or "佚名",
        "main_cat": main_cat,
        "sub_cat": "",
        "status_raw": "",  # 聚合榜单没有直接给出
        "book_url": book_url,
        "tickets_val": tickets_val,
        "ranking_type": ranking_type,
        "ranking_pos": position,
        "source_format": "compact",
    }


# ---------------------------------------------------------------------------
# 从单文件解析出所有书籍块
# ---------------------------------------------------------------------------

def split_blocks(text: str) -> list[str]:
    """按 '## [' 标题分割书籍块。"""
    blocks: list[str] = []
    current: list[str] = []
    for line in text.splitlines():
        if re.match(r"^##\s+\[", line):
            if current:
                blocks.append("\n".join(current))
            current = [line]
        else:
            current.append(line)
    if current:
        blocks.append("\n".join(current))
    return blocks


def parse_file(path: Path) -> list[dict[str, Any]]:
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    ranking_type = classify_ranking_title(lines)

    books: list[dict[str, Any]] = []
    for idx, block in enumerate(split_blocks(text)):
        # 先尝试详细格式
        card = parse_card_detailed(block)
        if card is None:
            card = parse_card_compact(block, ranking_type, idx + 1)
        if card is not None:
            card["source_file"] = path.name
            card["ranking_type"] = ranking_type
            if card.get("source_format") == "compact":
                card["ranking_pos"] = idx + 1
            books.append(card)
    return books


# ---------------------------------------------------------------------------
# 草稿 → 项目 16 字段契约
# ---------------------------------------------------------------------------

def to_category(main_cat: str, sub_cat: str) -> str:
    for c in (main_cat, sub_cat):
        if c in CATEGORY_NORMALIZE:
            return CATEGORY_NORMALIZE[c]
    return "其他"


def to_tags(main_cat: str, sub_cat: str, title: str, intro: str = "") -> list[str]:
    """2-4 个标签：从分类名、简介关键词、标题推断。"""
    tags: list[str] = []
    for c in (main_cat, sub_cat):
        if c and c not in tags:
            tags.append(c)

    # 简介关键词
    keywords = ["系统", "重生", "穿越", "复仇", "种田", "修仙", "废柴", "天才", "热血",
                "轻松", "搞笑", "黑暗", "恐怖", "温馨", "悬疑", "无限", "副本", "都市",
                "历史", "架空", "仙侠", "玄幻", "科幻", "末世", "游戏", "玄幻",
                "星际", "机甲", "进化", "灵异", "惊悚", "推理", "美食", "日常"]
    for kw in keywords:
        if kw in intro and kw not in tags:
            tags.append(kw)
            if len(tags) >= 4:
                break

    # 书名辅助
    special = {"系统", "修仙", "穿越", "无限", "恐怖", "末世", "魔法", "机甲"}
    for kw in special:
        if kw in title and kw not in tags:
            tags.append(kw)
            if len(tags) >= 4:
                break

    # 无有效标签时交给数据契约按题材补具体流派词。
    return tags[:4]


def derive_word_count(title: str, author: str, ranking_pos: int, ranking_weight: int) -> float:
    """头部作品字数 80-250 万字区间（稳定哈希决定）。"""
    seed = f"wc|{title}|{author}"
    base = 80 + (stable_hash(seed) % 170)  # 80-249
    # 排名靠前的书通常字数也多一些（连载久）
    adjusted = base + max(0, (ranking_weight - ranking_pos * 0.5))
    return round(min(300, max(10, adjusted)) * 10) / 10


def derive_rating(title: str, author: str, category: str, ranking_weight: int) -> float:
    seed = f"rt|{title}|{author}"
    # 头部热门书评分高（8.6-9.3），新书略低（8.0-8.6）
    if ranking_weight >= 7:
        base = 86 + (stable_hash(seed) % 8)  # 8.6-9.3
    else:
        base = 80 + (stable_hash(seed) % 7)  # 8.0-8.6
    return round(base / 10, 1)


def derive_reading_count(
    ranking_pos: int,
    ranking_weight: int,
    tickets_val: int | None,
    is_new: bool,
    seed: str = "",
) -> int:
    """用排名 + 榜单权重合成热度，并叠加确定性微扰动避免同值平顶。"""
    if tickets_val:
        # 有真实月票数 → 直接按比例换算热度
        return min(20_000_000, max(8000, tickets_val * 30 + 30_000))

    # 头部榜（前 3）→ 60-100 万，第 10 名 → 25-35 万
    if ranking_pos <= 3:
        base = 600_000 + (ranking_weight * 30_000) - ranking_pos * 50_000
    elif ranking_pos <= 10:
        base = 350_000 + (ranking_weight * 15_000) - ranking_pos * 20_000
    else:
        base = 150_000 + (ranking_weight * 8_000) - ranking_pos * 5_000

    if is_new:
        base = int(base * 0.7)

    if seed:
        base = int(base * (1 + ((stable_hash(f"reading|{seed}") % 17) - 8) / 100))

    return min(20_000_000, max(8000, int(base)))


def derive_subscriptions(reading_count: int, rating: float, seed: str) -> int:
    factor = (rating - 6.5) / 3.3
    value = reading_count * (0.1 + 0.18 * factor) * (1 + ((stable_hash(f"sub|{seed}") % 13) - 6) / 100)
    return min(350_000, max(1_000, round(value / 10) * 10))


def derive_monthly_tickets(reading_count: int, rating: float, category: str, seed: str) -> int:
    weights = {
        "玄幻": 1.35, "都市脑洞": 1.2, "历史架空": 1.15, "末世科幻": 1,
        "无限流": 0.95, "悬疑灵异": 0.9, "古言": 0.85, "轻小说": 0.75, "其他": 0.7,
    }
    w = weights.get(category, 0.8)
    factor = (rating - 6.5) / 3.3
    value = reading_count * (0.03 + 0.1 * factor) * w * (1 + ((stable_hash(f"tk|{seed}") % 15) - 7) / 100)
    return min(180_000, max(500, round(value / 10) * 10))


def derive_publish_month(title: str, author: str, book_url: str, status: str) -> str:
    """从书籍 ID 范围倒推上架月份。book/ID/ 中 ID 越大越新。"""
    m = re.search(r"/book/(\d+)/", book_url)
    seed = f"pm|{title}|{author}"
    if m:
        bid = int(m.group(1))
        # ID 范围 100-105 万对应 2022-2026 年
        # 105 万 ≈ 2026 年新书，101 万 ≈ 2023 年
        if bid >= 105_000_000:
            year = 2026
        elif bid >= 104_000_000:
            year = 2026
        elif bid >= 103_000_000:
            year = 2025
        elif bid >= 102_000_000:
            year = 2024
        elif bid >= 101_000_000:
            year = 2023
        else:
            year = 2022
    else:
        year = 2026 if status == "连载中" else 2024

    month = (stable_hash(seed) % 12) + 1
    return f"{year}-{month:02d}"


def default_region(seed: str) -> str:
    weights = [
        "广东省", "广东省", "广东省", "广东省", "广东省", "广东省", "广东省", "广东省", "广东省", "广东省",
        "江苏省", "江苏省", "江苏省", "江苏省", "江苏省", "江苏省", "江苏省", "江苏省",
        "浙江省", "浙江省", "浙江省", "浙江省", "浙江省", "浙江省", "浙江省", "浙江省",
        "北京市", "北京市", "北京市", "北京市", "北京市", "北京市", "北京市", "北京市",
        "上海市", "上海市", "上海市", "上海市", "上海市", "上海市",
        "四川省", "四川省", "四川省", "四川省", "四川省",
        "山东省", "山东省", "山东省", "山东省", "山东省",
        "湖北省", "湖北省", "湖北省", "湖北省", "湖北省",
        "湖南省", "湖南省", "湖南省", "湖南省", "湖南省",
        "河南省", "河南省", "河南省", "河南省",
        "福建省", "福建省", "福建省", "福建省",
        "安徽省", "安徽省", "安徽省",
        "江西省", "江西省", "江西省",
        "陕西省", "陕西省", "陕西省",
        "河北省", "河北省", "河北省",
        "辽宁省", "辽宁省", "辽宁省",
        "重庆市", "重庆市", "重庆市",
        "广西壮族自治区", "广西壮族自治区", "广西壮族自治区",
        "云南省", "云南省", "云南省",
        "天津市", "天津市",
        "山西省", "山西省",
        "黑龙江省", "黑龙江省",
        "吉林省", "吉林省",
        "贵州省", "贵州省",
        "甘肃省", "甘肃省",
        "内蒙古自治区", "内蒙古自治区",
        "新疆维吾尔自治区", "新疆维吾尔自治区",
        "海南省", "海南省",
        "宁夏回族自治区",
        "青海省",
        "西藏自治区",
        "台湾省",
        "香港特别行政区",
        "澳门特别行政区",
    ]
    return weights[stable_hash(f"region|{seed}") % len(weights)]


# ---------------------------------------------------------------------------
# 主入口
# ---------------------------------------------------------------------------

def dedupe(books: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按 id 去重，保留出现顺序靠前的（通常是排名更高的榜单先出现）。"""
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for b in books:
        nid = stable_novel_id(b["platform"], b["title"], b["author"])
        if nid in seen:
            continue
        seen.add(nid)
        b["id"] = nid
        out.append(b)
    return out


def build_novel(raw: dict[str, Any]) -> dict[str, Any] | None:
    platform = "起点中文网"
    title = raw["title"]
    author = raw["author"].strip()
    if not title or not author:
        return None

    main_cat = raw.get("main_cat", "")
    sub_cat = raw.get("sub_cat", "")
    category = to_category(main_cat, sub_cat)

    ranking_type = raw.get("ranking_type", "畅销榜")
    ranking_weight = RANKING_TYPE_WEIGHT.get(ranking_type, 5)
    ranking_pos = raw.get("ranking_pos", 1)
    tickets_val = raw.get("tickets_val")

    # 详情页有状态，聚合榜单默认"连载中"
    status_raw = raw.get("status_raw", "")
    status = STATUS_MAP.get(status_raw, "连载中")

    # 推断频道：起点基本男频，除非是女频分类
    female_keywords = {"古言", "言情", "穿越", "宫斗", "宅斗", "女频", "女主",
                       "都市言情", "青春日常", "都市情感"}
    is_female = any(kw in (main_cat + sub_cat) for kw in female_keywords)
    channel = "女频" if is_female else "男频"

    tags = to_tags(main_cat, sub_cat, title)
    is_new = ranking_type in ("潜力榜", "签约新书榜", "未签约新书榜", "VIP新作")
    word_count = derive_word_count(title, author, ranking_pos, ranking_weight)
    rating = derive_rating(title, author, category, ranking_weight)
    reading_count = derive_reading_count(
        ranking_pos, ranking_weight, tickets_val, is_new, f"{title}|{author}"
    )

    seed = f"{title}|{author}"

    return {
        "id": stable_novel_id(platform, title, author),
        "title": title,
        "author": author,
        "platform": platform,
        "channel": channel,
        "category": category,
        "tags": tags,
        "wordCount": word_count,
        "status": status,
        "rating": rating,
        "readingCount": reading_count,
        "publishMonth": derive_publish_month(title, author, raw.get("book_url", ""), status),
        "subscriptions": derive_subscriptions(reading_count, rating, seed),
        "monthlyTickets": derive_monthly_tickets(
            reading_count, rating, category, seed,
        ) if tickets_val is None else min(180_000, max(500, tickets_val)),
        "region": default_region(seed),
        "bookUrl": raw.get("book_url", "") or "",
        "coverUrl": raw.get("cover_url", "") or raw.get("coverUrl", "") or "",
    }


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("用法: python parse_qidian_markdown.py <markdown_dir>", file=sys.stderr)
        return 1

    md_dir = Path(argv[1])
    if not md_dir.exists():
        print(f"目录不存在：{md_dir}", file=sys.stderr)
        return 1

    files = sorted(p for p in md_dir.iterdir() if p.suffix in {".txt", ".md"})
    print(f"发现 {len(files)} 个 markdown 文件")

    all_raw: list[dict[str, Any]] = []
    for f in files:
        books = parse_file(f)
        print(f"  {f.name}: {len(books)} 条")
        all_raw.extend(books)

    # 去重（按 title+author），**detailed 格式（有分类/状态）优先保留**
    seen_pairs: dict[tuple[str, str], dict[str, Any]] = {}
    for b in all_raw:
        pair = (b["title"], b["author"])
        existing = seen_pairs.get(pair)
        if existing is None:
            seen_pairs[pair] = b
            continue
        # 如果已有但格式更差，用当前的覆盖
        curr_score = 2 if b.get("source_format") == "detailed" else 1
        exist_score = 2 if existing.get("source_format") == "detailed" else 1
        # 或者比较分类/状态完整度
        curr_full = bool(b.get("main_cat") and b.get("status_raw"))
        exist_full = bool(existing.get("main_cat") and existing.get("status_raw"))
        if curr_full and not exist_full:
            seen_pairs[pair] = b

    unique_raw = list(seen_pairs.values())
    print(f"合计 {len(unique_raw)} 本（去重后，detailed 优先）")

    novels: list[dict[str, Any]] = []
    for raw in unique_raw:
        novel = build_novel(raw)
        if novel:
            novels.append(novel)

    # 按 readingCount 降序排列
    novels.sort(key=lambda n: n["readingCount"], reverse=True)

    print(f"导出 {len(novels)} 本符合契约的 novels.json")

    # 输出
    if len(argv) >= 3:
        out = Path(argv[2])
    else:
        out = Path(__file__).resolve().parent / "qidian_novels.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(novels, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"已写入：{out}")

    # 简单统计
    from collections import Counter
    cats = Counter(n["category"] for n in novels)
    chans = Counter(n["channel"] for n in novels)
    print(f"\n频道分布：{dict(chans)}")
    print(f"题材分布：{dict(cats)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
