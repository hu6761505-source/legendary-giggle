"""网络小说数据采集与清洗管道的共享配置。

所有可调参数（限速、字段别名、题材映射、缺失字段策略）集中在此文件，便于审计与调整。
"""

from __future__ import annotations

import os
from pathlib import Path

# ---------------------------------------------------------------------------
# 路径
# ---------------------------------------------------------------------------

SCRAPER_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRAPER_DIR.parent
FIXTURES_DIR = SCRAPER_DIR / "fixtures"

# 三层存储：raw（原始快照）→ processed（清洗后 JSONL + 基线）→ exported（前端消费）
DATA_PIPELINE_DIR = PROJECT_ROOT / "data_pipeline"
RAW_DIR = DATA_PIPELINE_DIR / "raw"
PROCESSED_DIR = DATA_PIPELINE_DIR / "processed"
EXPORTED_DIR = DATA_PIPELINE_DIR / "exported"
PUBLIC_DATA_DIR = PROJECT_ROOT / "public" / "data"
# 兼容既有导入名；新链路只写 public/data，不修改 src/。
FRONTEND_DATA_DIR = PUBLIC_DATA_DIR
MASTER_POOL = DATA_PIPELINE_DIR / "processed" / "master_pool.jsonl"

# 向后兼容：旧入口默认输出到 exported
OUTPUT_DIR = EXPORTED_DIR

PROCESSED_MERGED = "merged_processed.jsonl"
PROCESSED_PREV = "prev_processed.jsonl"
QUALITY_REPORT = "quality_report.json"

# 导出与质量门禁
SNAPSHOT_TOP_N = 15
# 最低导出条数：默认 10 条，可通过 MIN_EXPORT_RECORDS 环境变量覆盖（CI / 本地调试）
MIN_EXPORT_RECORDS = int(os.getenv("MIN_EXPORT_RECORDS") or 10)
MAX_INVALID_RATIO = 0.5

# 六平台健康目标区间；入库只强制执行上限，不用复制记录填补下限。
PLATFORM_QUOTAS: dict[str, tuple[int, int]] = {
    "起点中文网": (450, 700),
    "番茄小说": (500, 800),
    "晋江文学城": (350, 500),
    "七猫免费小说": (250, 400),
    "纵横中文网": (200, 350),
    "SF轻小说": (0, 250),
}

INVALID_TAG_MARKERS = ("缺少", "未知", "暂无", "热门", "推荐", "精品", "完本", "连载")
INVALID_TAG_VALUES = ("网文", "其他", "小说")

# 适配器注册中心默认 source_id
DEFAULT_SOURCE_ID = "public_ranking"

# 合规采集参数：单线程串行 + 随机抖动限速 + robots.txt 校验
REQUEST_DELAY_MIN = 1.5  # 秒
REQUEST_DELAY_MAX = 3.0  # 秒
REQUEST_TIMEOUT = 20.0  # 秒
MAX_PAGES_PER_SOURCE = 3
MAX_RETRIES = 2
RETRY_BACKOFF_BASE = 1.5
BLOCKED_STATUS_CODES = (403, 429)

USER_AGENT = (
    "NovelInsightResearchBot/1.0 (+compliance-aware; contact: research@example.com) "
    "httpx"
)

# 仅采集免登录公开榜单列表页的元数据，不抓取正文、VIP 章节、评论，
# 不尝试绕过登录 / 验证码 / 字体加密。
ALLOWED_FIELDS = (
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
    "coverUrl",
)

# ---------------------------------------------------------------------------
# 缺失字段策略（在清洗质量报告中注明）
# ---------------------------------------------------------------------------

DEFAULT_PLATFORM = "第三方数据集"
DEFAULT_CHANNEL = "男频"
DEFAULT_RATING = 7.8
IMPUTE_MISSING_RATING = True
IMPUTE_MISSING_MONTH = True

# 题材 → 频道推断：未提供 channel 时按标准化后的 category 兜底
CATEGORY_CHANNEL_HINTS: dict[str, str] = {
    "古言": "女频",
    "玄幻": "男频",
    "历史架空": "男频",
    "末世科幻": "男频",
    "无限流": "男频",
}

# ---------------------------------------------------------------------------
# 题材映射：关键词 → 统一 9 分类
# ---------------------------------------------------------------------------

CATEGORY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "玄幻": ("玄幻", "仙侠", "修真", "奇幻", "剑修", "武道", "洪荒", "神魔", "灵根"),
    "都市脑洞": ("都市", "脑洞", "职场", "重生", "商战", "娱乐圈", "系统", "异能", "日常"),
    "末世科幻": ("末世", "废土", "科幻", "星际", "丧尸", "生存", "赛博", "太空"),
    "悬疑灵异": ("悬疑", "灵异", "惊悚", "推理", "民俗", "诡", "怪谈", "刑侦"),
    "无限流": ("无限", "副本", "轮回", "规则怪谈", "生存游戏", "闯关"),
    "古言": ("古言", "古代言情", "宫斗", "宅斗", "宫廷", "侯门", "嫡女", "探花"),
    "轻小说": ("轻小说", "二次元", "校园", "社团", "转生", "魔法", "恋爱喜剧"),
    "历史架空": ("历史", "架空", "三国", "大明", "大唐", "宋朝", "战国", "王朝"),
}

DEFAULT_CATEGORY = "其他"

CATEGORY_ALIASES: dict[str, str] = {
    "玄幻": "玄幻",
    "仙侠": "玄幻",
    "奇幻": "玄幻",
    "都市脑洞": "都市脑洞",
    "都市": "都市脑洞",
    "都市异能": "都市脑洞",
    "脑洞": "都市脑洞",
    "古代言情": "古言",
    "言情": "古言",
    "古言": "古言",
    "宫斗": "古言",
    "末世科幻": "末世科幻",
    "科幻": "末世科幻",
    "末世": "末世科幻",
    "悬疑灵异": "悬疑灵异",
    "悬疑": "悬疑灵异",
    "灵异": "悬疑灵异",
    "惊悚": "悬疑灵异",
    "无限流": "无限流",
    "无限": "无限流",
    "轻小说": "轻小说",
    "二次元": "轻小说",
    "历史": "历史架空",
    "架空历史": "历史架空",
    "历史架空": "历史架空",
    "其他": "其他",
}

CHANNEL_ALIASES: dict[str, str] = {
    "男频": "男频",
    "男生": "男频",
    "男": "男频",
    "male": "男频",
    "男频频道": "男频",
    "女频": "女频",
    "女生": "女频",
    "女": "女频",
    "female": "女频",
    "女频频道": "女频",
}

STATUS_ALIASES: dict[str, str] = {
    "连载中": "连载中",
    "连载": "连载中",
    "未完": "连载中",
    "未完本": "连载中",
    "在更": "连载中",
    "ongoing": "连载中",
    "serializing": "连载中",
    "已完结": "已完结",
    "完结": "已完结",
    "完本": "已完结",
    "已完本": "已完结",
    "finished": "已完结",
    "completed": "已完结",
}

# ---------------------------------------------------------------------------
# 第三方 CSV 字段别名映射（Kaggle / 天池等公开数据集）
# 键为数据契约字段，值为可能出现的列名；匹配时忽略大小写、空格与下划线
# ---------------------------------------------------------------------------

COLUMN_ALIASES: dict[str, tuple[str, ...]] = {
    "id": ("id", "novelid", "novel_id", "works_id", "作品id", "书籍id", "编号"),
    "title": (
        "title",
        "name",
        "book_name",
        "bookname",
        "novel_name",
        "novelname",
        "书名",
        "作品名称",
        "作品名",
        "小说名",
    ),
    "author": ("author", "writer", "author_name", "作者", "作者名", "笔名"),
    "platform": ("platform", "source", "site", "platform_name", "平台", "来源", "来源平台", "网站"),
    "channel": ("channel", "target", "audience", "gender", "频道", "受众", "男女频", "分类频道"),
    "category": ("category", "genre", "type", "main_category", "分类", "题材", "类型", "主类别"),
    "tags": ("tags", "tag", "keywords", "keyword", "标签", "关键词", "关键字"),
    "wordCount": (
        "wordcount",
        "word_count",
        "words",
        "word",
        "length",
        "字数",
        "总字数",
        "字数(万字)",
        "万字",
    ),
    "status": ("status", "state", "is_finished", "状态", "连载状态", "是否完结"),
    "rating": ("rating", "score", "rate", "豆瓣评分", "读者评分", "评分", "得分", "评价"),
    "readingCount": (
        "readingcount",
        "reading_count",
        "clicks",
        "click",
        "views",
        "view",
        "reads",
        "read",
        "popularity",
        "favorites",
        "在读",
        "在读人数",
        "阅读量",
        "热度",
        "点击量",
        "人气",
        "收藏数",
    ),
    "publishMonth": (
        "publishmonth",
        "publish_month",
        "publishdate",
        "publish_date",
        "date",
        "month",
        "上架月份",
        "上架时间",
        "发布时间",
        "月份",
    ),
    "subscriptions": ("subscriptions", "subscribers", "订阅", "订阅人数", "订阅数"),
    "monthlyTickets": ("monthlytickets", "monthly_tickets", "tickets", "月票", "月票数"),
    "region": ("region", "province", "area", "地域", "省份", "地区", "所属地域", "受众地域"),
    "bookUrl": ("bookurl", "book_url", "booklink", "url", "link", "链接", "作品链接", "详情页"),
    "coverUrl": ("coverurl", "cover_url", "cover", "image", "imageurl", "封面", "封面链接", "封面地址"),
}

# 第三方数据集常见平台名归一化
PLATFORM_ALIASES: dict[str, str] = {
    "番茄": "番茄小说",
    "番茄小说": "番茄小说",
    "fanqie": "番茄小说",
    "fanqienovel": "番茄小说",
    "起点": "起点中文网",
    "起点中文网": "起点中文网",
    "qidian": "起点中文网",
    "晋江": "晋江文学城",
    "晋江文学城": "晋江文学城",
    "jjwxc": "晋江文学城",
    "七猫": "七猫免费小说",
    "七猫免费小说": "七猫免费小说",
    "qimao": "七猫免费小说",
}

# CSV 多编码回退顺序（国内公开数据集常见 GBK / GB18030）
CSV_ENCODINGS = ("utf-8-sig", "utf-8", "gb18030", "gbk")
