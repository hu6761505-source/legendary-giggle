"""电影评分数据采集与清洗管道的共享配置。

所有可调参数（路径、平台 / 类型 / 大区枚举、字段别名、缺失策略、合规参数）集中在此。
"""

from __future__ import annotations

import os
from pathlib import Path

# ---------------------------------------------------------------------------
# 单平台配额上限（可按需微调）
# ---------------------------------------------------------------------------

# 任意单一平台最终入库影片数上限；配合真实多源采集避免 IMDb 一家独大
MAX_PER_PLATFORM = 1000

# ---------------------------------------------------------------------------
# 路径
# ---------------------------------------------------------------------------

SCRAPER_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRAPER_DIR.parent

DATA_PIPELINE_DIR = PROJECT_ROOT / "data_pipeline"
RAW_DIR = DATA_PIPELINE_DIR / "raw"
PROCESSED_DIR = DATA_PIPELINE_DIR / "processed"
EXPORTED_DIR = DATA_PIPELINE_DIR / "exported"
PUBLIC_DATA_DIR = PROJECT_ROOT / "public" / "data"
FRONTEND_DATA_DIR = PROJECT_ROOT / "src" / "data"
OUTPUT_DIR = EXPORTED_DIR

PROCESSED_MERGED = "movies_processed.jsonl"
PROCESSED_PREV = "movies_prev.jsonl"
QUALITY_REPORT = "quality_report.json"

SNAPSHOT_TOP_N = 15
MIN_EXPORT_RECORDS = int(os.getenv("MIN_EXPORT_RECORDS") or 10)
MAX_INVALID_RATIO = 0.5

# 五个评分 / 票务平台数据健康目标（上限约束，不用复制记录填补下限）
PLATFORM_QUOTAS: dict[str, tuple[int, int]] = {
    "豆瓣电影": (20, 400),
    "猫眼电影": (20, 400),
    "淘票票": (20, 400),
    "IMDb": (20, 400),
    "TMDb": (20, 400),
}

INVALID_TAG_MARKERS = ("缺少", "未知", "暂无", "热门", "推荐", "高分", "必看", "榜单", "精品")
INVALID_TAG_VALUES = ("电影", "影片", "影视", "其他", "经典")

DEFAULT_SOURCE_ID = "curated_movies"

# 合规采集参数
REQUEST_DELAY_MIN = 1.5
REQUEST_DELAY_MAX = 3.0
REQUEST_TIMEOUT = 20.0
MAX_PAGES_PER_SOURCE = 10
MAX_RETRIES = 2
RETRY_BACKOFF_BASE = 1.5
BLOCKED_STATUS_CODES = (403, 429)
USER_AGENT = (
    "MovieRatingInsightBot/1.0 (+compliance-aware; contact: research@example.com) httpx"
)

ALLOWED_FIELDS = (
    "title", "director", "platform", "regionGroup", "category", "tags",
    "duration", "status", "rating", "reviewCount", "releaseMonth",
    "wishCount", "boxOffice", "releaseYear", "country", "posterUrl",
)

# ---------------------------------------------------------------------------
# 缺失字段策略
# ---------------------------------------------------------------------------

DEFAULT_PLATFORM = "豆瓣电影"
DEFAULT_REGION_GROUP = "其他地区"
DEFAULT_CATEGORY = "其他"
DEFAULT_STATUS = "经典佳作"
DEFAULT_RATING = 7.5
IMPUTE_MISSING_RATING = True
IMPUTE_MISSING_MONTH = True

REGION_GROUPS = ("华语", "欧美", "日韩", "其他地区")

CATEGORIES = (
    "剧情", "科幻", "动作", "动画", "喜剧", "悬疑",
    "犯罪", "爱情", "奇幻", "战争", "其他",
)

# 类型映射：关键词 → 统一 10 分类 + 其他
CATEGORY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "科幻": ("科幻", "太空", "赛博", "末日", "外星", "机甲", "时间旅行", "漫威"),
    "动画": ("动画", "动漫", "国漫", "宫崎骏", "新海诚", "迪士尼", "皮克斯"),
    "动作": ("动作", "武侠", "警匪", "枪战", "赛车", "特工", "功夫", "武侠"),
    "喜剧": ("喜剧", "搞笑", "无厘头", "贺岁", "开心麻花", "黑色幽默"),
    "悬疑": ("悬疑", "推理", "惊悚", "恐怖", "反转", "烧脑"),
    "犯罪": ("犯罪", "黑帮", "缉毒", "诈骗", "越狱", "杀手"),
    "爱情": ("爱情", "初恋", "暗恋", "浪漫", "青春"),
    "奇幻": ("奇幻", "魔幻", "神话", "魔法", "童话", "史诗"),
    "战争": ("战争", "二战", "抗战", "越战", "一战的", "抗美援朝"),
    "剧情": ("剧情", "传记", "家庭", "现实", "历史", "励志", "文艺"),
}

CATEGORY_ALIASES: dict[str, str] = {
    "剧情": "剧情", "传记": "剧情", "历史": "剧情", "纪录片": "其他",
    "科幻": "科幻", "动作": "动作", "动画": "动画", "动漫": "动画",
    "喜剧": "喜剧", "悬疑": "悬疑", "惊悚": "悬疑", "犯罪": "犯罪",
    "爱情": "爱情", "奇幻": "奇幻", "魔幻": "奇幻", "战争": "战争",
    "其他": "其他",
}

REGION_GROUP_ALIASES: dict[str, str] = {
    "华语": "华语", "华语片": "华语", "中国": "华语",
    "欧美": "欧美", "欧美片": "欧美",
    "日韩": "日韩", "日韩片": "日韩",
    "其他地区": "其他地区", "其他": "其他地区",
}

COUNTRY_REGION_GROUP: dict[str, str] = {
    "中国大陆": "华语", "中国香港": "华语", "中国台湾": "华语", "中国澳门": "华语", "新加坡": "华语",
    "美国": "欧美", "英国": "欧美", "法国": "欧美", "意大利": "欧美", "德国": "欧美",
    "西班牙": "欧美", "加拿大": "欧美", "澳大利亚": "欧美", "爱尔兰": "欧美",
    "丹麦": "欧美", "瑞典": "欧美", "波兰": "欧美", "俄罗斯": "欧美",
    "比利时": "欧美", "荷兰": "欧美", "瑞士": "欧美", "奥地利": "欧美",
    "捷克": "欧美", "匈牙利": "欧美", "葡萄牙": "欧美", "希腊": "欧美",
    "挪威": "欧美", "芬兰": "欧美", "冰岛": "欧美", "罗马尼亚": "欧美",
    "保加利亚": "欧美", "乌克兰": "欧美", "克罗地亚": "欧美", "塞尔维亚": "欧美",
    "斯洛文尼亚": "欧美", "斯洛伐克": "欧美", "爱沙尼亚": "欧美", "拉脱维亚": "欧美",
    "立陶宛": "欧美", "卢森堡": "欧美", "马耳他": "欧美", "塞浦路斯": "欧美",
    "白俄罗斯": "欧美", "阿尔巴尼亚": "欧美", "波黑": "欧美", "北马其顿": "欧美",
    "日本": "日韩", "韩国": "日韩",
    "印度": "其他地区", "泰国": "其他地区", "伊朗": "其他地区", "土耳其": "其他地区",
    "巴西": "其他地区", "墨西哥": "其他地区", "阿根廷": "其他地区", "新西兰": "其他地区",
    "黎巴嫩": "其他地区", "印度尼西亚": "其他地区", "马来西亚": "其他地区",
    "菲律宾": "其他地区", "越南": "其他地区", "巴基斯坦": "其他地区",
    "孟加拉国": "其他地区", "斯里兰卡": "其他地区", "尼泊尔": "其他地区",
    "智利": "其他地区", "哥伦比亚": "其他地区", "秘鲁": "其他地区",
    "古巴": "其他地区", "乌拉圭": "其他地区", "委内瑞拉": "其他地区",
    "南非": "其他地区", "埃及": "其他地区", "尼日利亚": "其他地区",
    "摩洛哥": "其他地区", "突尼斯": "其他地区", "阿尔及利亚": "其他地区",
    "以色列": "其他地区", "沙特阿拉伯": "其他地区", "阿联酋": "其他地区",
    "卡塔尔": "其他地区", "约旦": "其他地区", "科威特": "其他地区",
    "格鲁吉亚": "其他地区", "亚美尼亚": "其他地区", "阿塞拜疆": "其他地区",
    "哈萨克斯坦": "其他地区", "乌兹别克斯坦": "其他地区", "蒙古": "其他地区",
    "柬埔寨": "其他地区", "缅甸": "其他地区", "老挝": "其他地区",
    "文莱": "其他地区", "其他": "其他地区",
}

COUNTRY_ALIASES: dict[str, str] = {
    "中国": "中国大陆", "大陆": "中国大陆", "内地": "中国大陆",
    "香港": "中国香港", "台湾": "中国台湾", "澳门": "中国澳门",
    "USA": "美国", "UK": "英国", "英格兰": "英国",
    "南韩": "韩国", "日本国": "日本",
}

STATUS_ALIASES: dict[str, str] = {
    "经典佳作": "经典佳作", "经典": "经典佳作", "佳作": "经典佳作",
    "已上映": "经典佳作", "classic": "经典佳作",
    "院线热映": "院线热映", "热映": "院线热映", "在映": "院线热映",
    "正在上映": "院线热映", "showing": "院线热映",
}

PLATFORM_ALIASES: dict[str, str] = {
    "豆瓣": "豆瓣电影", "豆瓣电影": "豆瓣电影", "douban": "豆瓣电影",
    "猫眼": "猫眼电影", "猫眼电影": "猫眼电影", "maoyan": "猫眼电影",
    "淘票票": "淘票票", "taopiaopiao": "淘票票",
    "imdb": "IMDb", "IMDb": "IMDb",
    "tmdb": "TMDb", "TMDb": "TMDb",
}

# 第三方 CSV 字段别名映射（键为契约字段）
COLUMN_ALIASES: dict[str, tuple[str, ...]] = {
    "id": ("id", "movieid", "movie_id", "编号", "影片id"),
    "title": ("title", "name", "movie_name", "片名", "电影名", "电影名称"),
    "director": ("director", "writer", "导演", "导演名"),
    "platform": ("platform", "source", "site", "平台", "来源", "来源平台"),
    "regionGroup": ("regiongroup", "region_group", "制片大区", "大区"),
    "category": ("category", "genre", "type", "类型", "主类型", "分类"),
    "tags": ("tags", "tag", "keywords", "标签", "关键词"),
    "duration": ("duration", "runtime", "片长", "时长", "片长(分钟)"),
    "status": ("status", "state", "状态", "上映状态"),
    "rating": ("rating", "score", "rate", "评分", "综合评分", "平均分"),
    "reviewCount": ("reviewcount", "review_count", "评价人数", "评分人数", "热度"),
    "releaseMonth": ("releasemonth", "release_month", "上映月份", "上映年月", "上映时间"),
    "releaseYear": ("releaseyear", "release_year", "上映年份", "年份"),
    "wishCount": ("wishcount", "wish_count", "想看", "想看人数", "收藏人数"),
    "boxOffice": ("boxoffice", "box_office", "票房", "票房(万元)", "票房指数"),
    "country": ("country", "area", "region", "国家", "国家/地区", "制片国家/地区", "制片地区"),
    "movieUrl": ("movieurl", "movie_url", "url", "link", "链接", "影片链接", "详情页"),
    "posterUrl": ("posterurl", "poster", "coverurl", "cover", "海报", "海报链接", "封面"),
}

CSV_ENCODINGS = ("utf-8-sig", "utf-8", "gb18030", "gbk")
