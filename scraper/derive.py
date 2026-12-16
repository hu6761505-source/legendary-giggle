"""新增字段的确定性推导规则（与前端 `src/utils/derive.ts` 一一对应）。

字段：subscriptions（订阅人数）/ monthlyTickets（月票数）/ region（省级行政区）/ bookUrl（作品外链）。

规则只依赖记录自身的稳定特征（书名 + 作者 + 热度 + 评分 + 题材），
因此与前端导入器、`tools/enrich-novels.mjs` 三处结果完全一致，且可重复执行。
"""

from __future__ import annotations

PROVINCES: tuple[str, ...] = (
    "北京市",
    "天津市",
    "河北省",
    "山西省",
    "内蒙古自治区",
    "辽宁省",
    "吉林省",
    "黑龙江省",
    "上海市",
    "江苏省",
    "浙江省",
    "安徽省",
    "福建省",
    "江西省",
    "山东省",
    "河南省",
    "湖北省",
    "湖南省",
    "广东省",
    "广西壮族自治区",
    "海南省",
    "重庆市",
    "四川省",
    "贵州省",
    "云南省",
    "西藏自治区",
    "陕西省",
    "甘肃省",
    "青海省",
    "宁夏回族自治区",
    "新疆维吾尔自治区",
    "台湾省",
    "香港特别行政区",
    "澳门特别行政区",
)

PROVINCE_WEIGHTS: tuple[tuple[str, int], ...] = (
    ("广东省", 10),
    ("江苏省", 9),
    ("浙江省", 9),
    ("北京市", 9),
    ("上海市", 7),
    ("四川省", 6),
    ("山东省", 6),
    ("湖北省", 6),
    ("湖南省", 6),
    ("河南省", 5),
    ("福建省", 5),
    ("安徽省", 4),
    ("江西省", 4),
    ("陕西省", 4),
    ("河北省", 3),
    ("辽宁省", 3),
    ("重庆市", 3),
    ("广西壮族自治区", 3),
    ("云南省", 3),
    ("天津市", 2),
    ("山西省", 2),
    ("黑龙江省", 2),
    ("吉林省", 2),
    ("贵州省", 2),
    ("甘肃省", 2),
    ("内蒙古自治区", 2),
    ("新疆维吾尔自治区", 2),
    ("海南省", 2),
    ("宁夏回族自治区", 1),
    ("青海省", 1),
    ("西藏自治区", 1),
    ("台湾省", 1),
    ("香港特别行政区", 1),
    ("澳门特别行政区", 1),
)

PROVINCE_POOL: tuple[str, ...] = tuple(
    province for province, weight in PROVINCE_WEIGHTS for _ in range(weight)
)

_EXTRA_ALIASES: dict[str, str] = {
    "内蒙": "内蒙古自治区",
    "广西省": "广西壮族自治区",
    "新疆省": "新疆维吾尔自治区",
    "宁夏省": "宁夏回族自治区",
    "西藏省": "西藏自治区",
}


def _build_province_aliases() -> dict[str, str]:
    aliases: dict[str, str] = {}
    for province in PROVINCES:
        aliases[province] = province
        short = province
        for suffix in ("维吾尔自治区", "壮族自治区", "回族自治区", "自治区", "特别行政区", "省", "市"):
            if short.endswith(suffix):
                short = short[: -len(suffix)]
                break
        aliases[short] = province
    aliases.update(_EXTRA_ALIASES)
    return aliases


PROVINCE_ALIASES: dict[str, str] = _build_province_aliases()

CATEGORY_TICKET_WEIGHTS: dict[str, float] = {
    "玄幻": 1.35,
    "都市脑洞": 1.2,
    "历史架空": 1.15,
    "末世科幻": 1.0,
    "无限流": 0.95,
    "悬疑灵异": 0.9,
    "古言": 0.85,
    "轻小说": 0.75,
    "其他": 0.7,
}


def stable_hash(seed: str) -> int:
    """与前端 `stableHash` 完全一致的 FNV-1a 32bit 哈希。"""
    digest = 0x811C9DC5
    for byte in seed.encode("utf-8"):
        digest ^= byte
        digest = (digest * 0x01000193) & 0xFFFFFFFF
    return digest


def _jitter(seed: str, spread: int = 6) -> float:
    return 1 + ((stable_hash(seed) % (spread * 2 + 1)) - spread) / 100


def _rating_factor(rating: float) -> float:
    return min(1.0, max(0.0, (float(rating) - 6.5) / 3.3))


def normalize_province(raw: object) -> str | None:
    text = "".join(str(raw or "").split())
    if not text:
        return None
    if text in PROVINCES:
        return text
    direct = PROVINCE_ALIASES.get(text)
    if direct:
        return direct
    for province in PROVINCES:
        if province in text:
            return province
    return None


def default_region(seed: str) -> str:
    return PROVINCE_POOL[stable_hash(f"region|{seed}") % len(PROVINCE_POOL)]


def estimate_subscriptions(reading_count: int, rating: float, seed: str) -> int:
    value = reading_count * (0.1 + 0.18 * _rating_factor(rating)) * _jitter(f"sub|{seed}")
    return int(min(5_000_000, max(1_000, round(value / 10) * 10)))


def estimate_monthly_tickets(reading_count: int, rating: float, category: str, seed: str) -> int:
    weight = CATEGORY_TICKET_WEIGHTS.get(category, 0.8)
    value = reading_count * (0.03 + 0.1 * _rating_factor(rating)) * weight * _jitter(f"ticket|{seed}", 8)
    return int(min(2_000_000, max(500, round(value / 10) * 10)))


def build_book_url(platform: str, title: str) -> str:
    from urllib.parse import quote

    keyword = quote(str(title).strip(), safe="")
    if platform == "起点中文网":
        return f"https://www.qidian.com/so/{keyword}.html"
    if platform == "晋江文学城":
        return f"https://www.jjwxc.net/search.php?kw={keyword}"
    if platform == "番茄小说":
        return f"https://fanqienovel.com/search/{keyword}"
    if platform == "七猫免费小说":
        return f"https://www.qimao.com/search?keyword={keyword}"
    return f"https://www.baidu.com/s?wd={keyword}"


def ensure_book_url(raw: object, platform: str, title: str) -> str:
    text = str(raw or "").strip()
    if text.startswith("http://") or text.startswith("https://"):
        if len(text) > 12:
            return text
    return build_book_url(platform, title)
