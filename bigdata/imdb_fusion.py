"""IMDb 官方公开数据集流式融合模块（MovieLens 32M ∩ IMDb）。

只读取公开非商业数据文件（title.basics / title.ratings / title.crew /
name.basics / title.akas），全程按行流式过滤，绝不一次性载入内存，
也不生成任何随机评分或虚构电影。

输出候选电影全部来自真实 IMDb 条目与真实 MovieLens 评分聚合。
"""

from __future__ import annotations

import gc
import gzip
import json
import math
import re
import ssl
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIGDATA = ROOT / "bigdata"
if str(BIGDATA) not in sys.path:
    sys.path.insert(0, str(BIGDATA))

from dataset_meta import write_dataset_meta  # noqa: E402

RAW_IMDB = BIGDATA / "raw" / "imdb"
CACHE_DIR = BIGDATA / "cache"
DATA_DIR = BIGDATA / "data"

IMDB_FILES = {
    "basics": ("title.basics.tsv.gz", "https://datasets.imdbws.com/title.basics.tsv.gz", 100_000_000),
    "ratings": ("title.ratings.tsv.gz", "https://datasets.imdbws.com/title.ratings.tsv.gz", 5_000_000),
    "crew": ("title.crew.tsv.gz", "https://datasets.imdbws.com/title.crew.tsv.gz", 30_000_000),
    "names": ("name.basics.tsv.gz", "https://datasets.imdbws.com/name.basics.tsv.gz", 100_000_000),
    "akas": ("title.akas.tsv.gz", "https://datasets.imdbws.com/title.akas.tsv.gz", 200_000_000),
}

UA_DESKTOP = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

# 目标扩张规模（不含 292 部爬虫精品）
POPULAR_TARGET = 4300   # mrRatingCount >= 10 的真实热门/经典电影
COLD_TARGET = 320       # 1 <= mrRatingCount <= 9 的真实冷门电影
POSTER_FETCH_LIMIT = 520  # 为头部高人气新增影片抓取 IMDb 真实海报
MOVIES_JSON_TARGET_BYTES = 2_200_000

CJK_RE = re.compile(r"[\u4e00-\u9fff]")
YEAR_RE = re.compile(r"\((\d{4})\)\s*$")

REGION_INFO: dict[str, tuple[str, str]] = {
    "CN": ("中国大陆", "华语"), "HK": ("中国香港", "华语"), "TW": ("中国台湾", "华语"),
    "MO": ("中国澳门", "华语"), "SG": ("新加坡", "华语"),
    "US": ("美国", "欧美"), "GB": ("英国", "欧美"), "UK": ("英国", "欧美"),
    "FR": ("法国", "欧美"), "DE": ("德国", "欧美"), "IT": ("意大利", "欧美"),
    "ES": ("西班牙", "欧美"), "CA": ("加拿大", "欧美"), "AU": ("澳大利亚", "欧美"),
    "IE": ("爱尔兰", "欧美"), "DK": ("丹麦", "欧美"), "SE": ("瑞典", "欧美"),
    "PL": ("波兰", "欧美"), "RU": ("俄罗斯", "欧美"), "SU": ("俄罗斯", "欧美"),
    "BE": ("比利时", "欧美"), "NL": ("荷兰", "欧美"), "CH": ("瑞士", "欧美"),
    "AT": ("奥地利", "欧美"), "CZ": ("捷克", "欧美"), "CS": ("捷克", "欧美"),
    "HU": ("匈牙利", "欧美"), "PT": ("葡萄牙", "欧美"), "GR": ("希腊", "欧美"),
    "NO": ("挪威", "欧美"), "FI": ("芬兰", "欧美"), "IS": ("冰岛", "欧美"),
    "RO": ("罗马尼亚", "欧美"), "BG": ("保加利亚", "欧美"), "UA": ("乌克兰", "欧美"),
    "HR": ("克罗地亚", "欧美"), "RS": ("塞尔维亚", "欧美"), "YU": ("塞尔维亚", "欧美"),
    "SI": ("斯洛文尼亚", "欧美"), "SK": ("斯洛伐克", "欧美"), "EE": ("爱沙尼亚", "欧美"),
    "LV": ("拉脱维亚", "欧美"), "LT": ("立陶宛", "欧美"), "LU": ("卢森堡", "欧美"),
    "MT": ("马耳他", "欧美"), "CY": ("塞浦路斯", "欧美"), "BY": ("白俄罗斯", "欧美"),
    "AL": ("阿尔巴尼亚", "欧美"), "BA": ("波黑", "欧美"), "MK": ("北马其顿", "欧美"),
    "JP": ("日本", "日韩"), "KR": ("韩国", "日韩"),
    "IN": ("印度", "其他地区"), "TH": ("泰国", "其他地区"), "IR": ("伊朗", "其他地区"),
    "TR": ("土耳其", "其他地区"), "BR": ("巴西", "其他地区"), "MX": ("墨西哥", "其他地区"),
    "AR": ("阿根廷", "其他地区"), "NZ": ("新西兰", "其他地区"), "LB": ("黎巴嫩", "其他地区"),
    "ID": ("印度尼西亚", "其他地区"), "MY": ("马来西亚", "其他地区"), "PH": ("菲律宾", "其他地区"),
    "VN": ("越南", "其他地区"), "PK": ("巴基斯坦", "其他地区"), "BD": ("孟加拉国", "其他地区"),
    "LK": ("斯里兰卡", "其他地区"), "NP": ("尼泊尔", "其他地区"), "CL": ("智利", "其他地区"),
    "CO": ("哥伦比亚", "其他地区"), "PE": ("秘鲁", "其他地区"), "CU": ("古巴", "其他地区"),
    "UY": ("乌拉圭", "其他地区"), "VE": ("委内瑞拉", "其他地区"), "ZA": ("南非", "其他地区"),
    "EG": ("埃及", "其他地区"), "NG": ("尼日利亚", "其他地区"), "MA": ("摩洛哥", "其他地区"),
    "TN": ("突尼斯", "其他地区"), "DZ": ("阿尔及利亚", "其他地区"), "IL": ("以色列", "其他地区"),
    "SA": ("沙特阿拉伯", "其他地区"), "AE": ("阿联酋", "其他地区"), "QA": ("卡塔尔", "其他地区"),
    "JO": ("约旦", "其他地区"), "KW": ("科威特", "其他地区"), "GE": ("格鲁吉亚", "其他地区"),
    "AM": ("亚美尼亚", "其他地区"), "AZ": ("阿塞拜疆", "其他地区"), "KZ": ("哈萨克斯坦", "其他地区"),
    "UZ": ("乌兹别克斯坦", "其他地区"), "MN": ("蒙古", "其他地区"), "KH": ("柬埔寨", "其他地区"),
    "MM": ("缅甸", "其他地区"), "LA": ("老挝", "其他地区"), "BN": ("文莱", "其他地区"),
    "其他": ("其他", "其他地区"),
}
REGION_COUNTRY = {code: info[0] for code, info in REGION_INFO.items()}

GENRE_ZH = {
    "Action": "动作", "Adventure": "冒险", "Animation": "动画", "Biography": "传记",
    "Comedy": "喜剧", "Crime": "犯罪", "Documentary": "纪录片", "Drama": "剧情",
    "Family": "家庭", "Fantasy": "奇幻", "Film-Noir": "黑色电影", "History": "历史",
    "Horror": "惊悚", "Music": "音乐", "Musical": "歌舞", "Mystery": "悬疑",
    "Romance": "爱情", "Sci-Fi": "科幻", "Short": "短片", "Sport": "运动",
    "Thriller": "悬疑", "War": "战争", "Western": "西部", "Adult": "成人",
    "News": "新闻", "Talk-Show": "脱口秀", "Reality-TV": "真人秀", "Game-Show": "游戏节目",
}
GENRE_CATEGORY = [
    ("Sci-Fi", "科幻"), ("Animation", "动画"), ("Action", "动作"), ("Comedy", "喜剧"),
    ("Thriller", "悬疑"), ("Mystery", "悬疑"), ("Horror", "悬疑"), ("Crime", "犯罪"),
    ("Romance", "爱情"), ("Fantasy", "奇幻"), ("War", "战争"), ("Drama", "剧情"),
    ("History", "剧情"), ("Biography", "剧情"), ("Adventure", "动作"), ("Family", "剧情"),
    ("Music", "剧情"), ("Documentary", "其他"),
]

QUALITY_FALLBACK_DIRECTOR = "未署名导演"
ERA_BUCKETS = [
    ("1920s前", 0, 1929, 0.20),
    ("1930s", 1930, 1939, 0.40),
    ("1940s", 1940, 1949, 0.55),
    ("1950s", 1950, 1959, 0.75),
    ("1960s", 1960, 1969, 1.00),
    ("1970s", 1970, 1979, 1.20),
    ("1980s", 1980, 1989, 1.45),
    ("1990s", 1990, 1999, 1.75),
    ("2000s", 2000, 2009, 1.75),
    ("2010s", 2010, 2019, 1.45),
    ("2020s", 2020, 2030, 0.70),
]


def load_json(path: Path) -> object | None:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return None


def save_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def download_gz(url: str, dest: Path, timeout: float = 90.0) -> None:
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    request = urllib.request.Request(url, headers={"User-Agent": UA_DESKTOP})
    tmp = dest.with_suffix(dest.suffix + ".part")
    tmp.unlink(missing_ok=True)
    downloaded = 0
    last_report = 0
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response, tmp.open("wb") as out:
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)
            downloaded += len(chunk)
            if downloaded - last_report >= 64 * 1024 * 1024:
                last_report = downloaded
                print(f"[imdb] downloading {dest.name}: {downloaded / 1048576:.0f} MB", flush=True)
    # 校验 gzip 头部
    with gzip.open(tmp, "rb") as probe:
        probe.read(16)
    tmp.replace(dest)


def ensure_imdb_files() -> dict[str, Path]:
    RAW_IMDB.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}
    for key, (filename, url, min_size) in IMDB_FILES.items():
        path = RAW_IMDB / filename
        if not path.exists() or path.stat().st_size < min_size:
            print(f"[imdb] missing/incomplete {filename}; downloading ...", flush=True)
            download_gz(url, path)
            print(f"[imdb] downloaded {filename}: {path.stat().st_size / 1048576:.1f} MB", flush=True)
        paths[key] = path
    return paths


def iter_gz_lines(path: Path, encoding: str = "utf-8"):
    with gzip.open(path, "rt", encoding=encoding, errors="replace", newline="") as handle:
        handle.readline()  # header
        for line in handle:
            yield line.rstrip("\r\n")


def stream_ratings(path: Path, wanted: set[str]) -> dict[str, tuple[float, int]]:
    result: dict[str, tuple[float, int]] = {}
    for line in iter_gz_lines(path):
        tab = line.find("\t")
        if tab < 0:
            continue
        tid = line[:tab]
        if tid not in wanted:
            continue
        parts = line[tab + 1 :].split("\t")
        if len(parts) < 2:
            continue
        try:
            avg = float(parts[0])
            votes = int(parts[1])
        except ValueError:
            continue
        if votes >= 10:
            result[tid] = (avg, votes)
    return result


def stream_basics(
    path: Path,
    wanted: set[str],
    allowed_types: set[str] = {"movie", "tvMovie"},
) -> dict[str, tuple[str, int, int, str]]:
    """返回 tconst -> (primaryTitle, startYear, runtimeMinutes, genres)。"""
    result: dict[str, tuple[str, int, int, str]] = {}
    for line in iter_gz_lines(path):
        tab = line.find("\t")
        if tab < 0:
            continue
        tid = line[:tab]
        if tid not in wanted:
            continue
        parts = line[tab + 1 :].split("\t")
        if len(parts) < 8:
            continue
        title_type, primary, _original, adult, start_year, _end_year, runtime, genres = parts[:8]
        if title_type not in allowed_types or adult == "1" or primary == "\\N":
            continue
        if not start_year.isdigit() or not runtime.isdigit() or genres == "\\N":
            continue
        year = int(start_year)
        minutes = int(runtime)
        if not (1888 <= year <= 2026 and 40 <= minutes <= 360):
            continue
        title = primary.strip().replace("\t", " ")
        if not title:
            continue
        result[tid] = (title, year, minutes, genres[:120])
    return result


# 候选轻量元组（避免为 7 万+ 候选创建大量 dict，降低流式融合峰值内存）
# (imdbId, mlId, primaryTitle, year, runtime, genres, category, imdbAvg, imdbVotes, mlCount, mlSum)
Candidate = tuple[str, int, str, int, int, str, str, float, int, int, int]


def build_candidates(
    basics: dict[str, tuple[str, int, int, str]],
    ratings: dict[str, tuple[float, int]],
    imdb_to_ml: dict[str, int],
    aggregates: dict[int, list[int]],
    exclude_ml: set[int],
    exclude_imdb: set[str],
) -> list[Candidate]:
    candidates: list[Candidate] = []
    for tid, (title, year, minutes, genres) in basics.items():
        if tid in exclude_imdb:
            continue
        ml_id = imdb_to_ml.get(tid)
        if ml_id is None or ml_id in exclude_ml:
            continue
        entry = aggregates.get(ml_id)
        rating = ratings.get(tid)
        if not entry or not rating or entry[1] <= 0:
            continue
        ml_sum, ml_count = entry
        imdb_avg, imdb_votes = rating
        if imdb_votes < 10:
            continue
        genre_list = [g.strip() for g in genres.split(",") if g.strip()]
        category = "其他"
        for genre_key, category_zh in GENRE_CATEGORY:
            if genre_key in genre_list:
                category = category_zh
                break
        candidates.append(
            (tid, ml_id, title, year, minutes, genres, category, imdb_avg, imdb_votes, ml_count, ml_sum)
        )
    return candidates


def to_candidate_dict(c: Candidate) -> dict:
    return {
        "imdbId": c[0],
        "mlId": c[1],
        "primaryTitle": c[2],
        "year": c[3],
        "runtime": c[4],
        "genres": [g.strip() for g in c[5].split(",") if g.strip()],
        "category": c[6],
        "imdbAvg": c[7],
        "imdbVotes": c[8],
        "mlCount": c[9],
        "mlSum": c[10],
        "mlAvg": c[10] / c[9],
    }


def _score(candidate: Candidate, max_ml: float, max_votes: float) -> float:
    ml_part = math.log1p(candidate[9]) / max_ml if max_ml > 0 else 0.0
    vote_part = math.log1p(candidate[8]) / max_votes if max_votes > 0 else 0.0
    return round(0.62 * ml_part + 0.28 * vote_part + 0.10 * (candidate[7] / 10.0), 6)


def _era_of(year: int) -> str:
    for label, low, high, _weight in ERA_BUCKETS:
        if low <= year <= high:
            return label
    return "2020s"


def select_balanced(candidates: list[Candidate], target: int) -> list[Candidate]:
    """按真实热度 + 年代 / 类型分层配额均衡选取（全程轻量元组，控制内存）。"""
    if target <= 0 or not candidates:
        return []
    max_ml = max(math.log1p(c[9]) for c in candidates)
    max_votes = max(math.log1p(c[8]) for c in candidates)
    score = lambda c: _score(c, max_ml, max_votes)

    by_era: dict[str, dict[str, list[Candidate]]] = defaultdict(lambda: defaultdict(list))
    for c in candidates:
        by_era[_era_of(c[3])][c[6]].append(c)
    for era_map in by_era.values():
        for queue in era_map.values():
            queue.sort(key=lambda x: (-score(x), -x[9], -x[8], x[0]))

    weight_sum = sum(w for *_, w in ERA_BUCKETS)
    selected: list[Candidate] = []
    selected_ids: set[str] = set()
    era_quotas = {
        label: int(round(target * weight / weight_sum))
        for label, _low, _high, weight in ERA_BUCKETS
    }

    for label, *_rest in ERA_BUCKETS:
        quota = era_quotas[label]
        era_map = by_era.get(label, {})
        queues = [q for q in era_map.values() if q]
        # 每轮按当前队首分数优先轮转，兼顾类型均衡与热度
        while quota > 0 and queues:
            queues.sort(key=lambda q: (-score(q[0]), -q[0][9], q[0][0]))
            progressed = False
            for queue in queues:
                if quota <= 0:
                    break
                if not queue:
                    continue
                item = queue.pop(0)
                selected.append(item)
                selected_ids.add(item[0])
                quota -= 1
                progressed = True
            queues = [q for q in queues if q]
            if not progressed:
                break

    if len(selected) < target:
        remaining = [c for c in candidates if c[0] not in selected_ids]
        remaining.sort(key=lambda x: (-score(x), -x[9], -x[8], x[0]))
        selected.extend(remaining[: target - len(selected)])
    del by_era
    return selected[:target]


def select_cold(candidates: list[Candidate], target: int) -> list[Candidate]:
    """从 1-9 人真实冷门片中优先选高分代表作，并用普通冷门片补足类型多样性。"""
    pool = [c for c in candidates if 1 <= c[9] <= 9 and c[8] >= 10]
    if target <= 0 or not pool:
        return []
    high_target = min(target, int(round(target * 0.55)))
    high = sorted(
        pool,
        key=lambda x: (-(x[10] / x[9]), -x[7], -x[8], -x[9], x[0]),
    )[:high_target]
    selected = list(high)
    chosen = {c[0] for c in selected}
    rest_needed = target - len(selected)
    if rest_needed > 0:
        rest = sorted(
            (c for c in pool if c[0] not in chosen),
            key=lambda x: (-x[9], -x[8], -(x[10] / x[9]), x[0]),
        )
        selected.extend(rest[:rest_needed])
    return selected[:target]


def stream_directors(paths: dict[str, Path], selected: list[dict]) -> dict[str, str]:
    """流式读取 title.crew + name.basics，返回 imdbId -> 真实导演姓名。"""
    selected_ids = {c["imdbId"] for c in selected}
    director_ids: dict[str, list[str]] = {}
    needed: set[str] = set()
    for line in iter_gz_lines(paths["crew"]):
        tab = line.find("\t")
        if tab < 0:
            continue
        tid = line[:tab]
        if tid not in selected_ids:
            continue
        rest = line[tab + 1 :].split("\t")
        raw = rest[0] if rest else ""
        if not raw or raw == "\\N":
            continue
        ids = [n.strip() for n in raw.split(",") if n.strip() and n.strip() != "\\N"]
        if ids:
            director_ids[tid] = ids[:2]
            needed.update(ids[:2])
    names: dict[str, str] = {}
    if needed:
        for line in iter_gz_lines(paths["names"]):
            tab = line.find("\t")
            if tab < 0:
                continue
            nid = line[:tab]
            if nid not in needed:
                continue
            rest = line[tab + 1 :].split("\t")
            if rest and rest[0] and rest[0] != "\\N":
                names[nid] = rest[0].strip()
    result: dict[str, str] = {}
    for tid in selected_ids:
        people = [names[i] for i in director_ids.get(tid, []) if names.get(i)]
        result[tid] = "、".join(dict.fromkeys(people)) if people else QUALITY_FALLBACK_DIRECTOR
    return result


def stream_akas(paths: dict[str, Path], selected: list[dict]) -> dict[str, dict]:
    """流式过滤 title.akas，提取真实中文译名与制片国家/地区。

    title.akas 不含独立 country 字段：优先使用与原始片名一致的发行地区，
    按语言/文字与主要电影生产地区优先级判断（避免把好莱坞片误判为小语种发行区）。
    """
    selected_ids = {c["imdbId"] for c in selected}
    title_by_id = {c["imdbId"]: c["primaryTitle"].strip().lower() for c in selected}
    chinese: dict[str, tuple[int, str]] = {}
    region_counter: dict[str, Counter] = {}
    same_title_regions: dict[str, set[str]] = defaultdict(set)
    original_region: dict[str, str] = {}
    zh_priority = {"CN": 0, "HK": 1, "TW": 2, "SG": 3}
    latin_priority = [
        "US", "GB", "CA", "AU", "IE", "NZ", "ZA", "IN", "FR", "DE", "IT", "ES", "MX",
        "BR", "AR", "SE", "DK", "NO", "FI", "NL", "BE", "CH", "AT", "PL", "RU", "TR",
        "IR", "TH", "ID", "MY", "PH", "VN", "GR", "HU", "CZ", "PT", "RO", "BG", "IL",
        "SA", "AE", "CL", "CO", "PE", "CU", "HR", "RS", "SI", "SK", "EE", "LV", "LT", "IS",
    ]
    cjk_priority = ["CN", "HK", "TW", "SG"]
    hangul_priority = ["KR"]
    kana_priority = ["JP"]
    devanagari_priority = ["IN"]
    cyrillic_priority = ["RU", "UA", "BY", "KZ"]
    for line in iter_gz_lines(paths["akas"]):
        tab = line.find("\t")
        if tab < 0:
            continue
        tid = line[:tab]
        if tid not in selected_ids:
            continue
        parts = line[tab + 1 :].split("\t")
        if len(parts) < 7:
            continue
        _ordering, title, region, language, _types, _attrs, is_original = parts[:7]
        region = "" if region == "\\N" else region.strip()
        language = "" if language == "\\N" else language.strip().lower()
        if title == "\\N" or not title.strip():
            continue
        clean_title = title.strip()
        if region:
            region_counter.setdefault(tid, Counter())[region] += 1
            if is_original == "1" and tid not in original_region:
                original_region[tid] = region
            if clean_title.lower() == title_by_id.get(tid, ""):
                same_title_regions[tid].add(region)
        is_chinese = bool(CJK_RE.search(title)) and (
            region in zh_priority or language in {"zh", "cn", "yue", "cmn"}
        )
        if not is_chinese:
            continue
        priority = zh_priority.get(region, 9 if language in {"zh", "cn", "yue", "cmn"} else 99)
        if priority >= 99:
            continue
        current = chinese.get(tid)
        if current is None or priority < current[0] or (priority == current[0] and len(title) < len(current[1])):
            chinese[tid] = (priority, clean_title)

    def choose_region(candidate: dict) -> str:
        tid = candidate["imdbId"]
        options = same_title_regions.get(tid, set())
        original = candidate["primaryTitle"]
        if CJK_RE.search(original):
            priority = cjk_priority
        elif any("\uac00" <= ch <= "\ud7af" for ch in original):
            priority = hangul_priority
        elif any(("\u3040" <= ch <= "\u30ff") for ch in original):
            priority = kana_priority
        elif any("\u0900" <= ch <= "\u097f" for ch in original):
            priority = devanagari_priority
        elif any("\u0400" <= ch <= "\u04ff" for ch in original):
            priority = cyrillic_priority
        else:
            priority = latin_priority
        for code in priority:
            if code in options:
                return code
        if original_region.get(tid) in REGION_COUNTRY:
            return original_region[tid]
        counter = region_counter.get(tid)
        if counter:
            for code in priority:
                if counter.get(code, 0) > 0:
                    return code
            for code, _count in counter.most_common():
                if code in REGION_COUNTRY:
                    return code
        return ""

    result: dict[str, dict] = {}
    for c in selected:
        tid = c["imdbId"]
        region = choose_region(c)
        country, region_group = REGION_INFO.get(region or "", ("其他", "其他地区"))
        result[tid] = {
            "chineseTitle": chinese[tid][1] if tid in chinese else "",
            "country": country,
            "regionGroup": region_group,
            "region": region or "",
        }
    return result


def pick_leader_candidates(selected: list[dict], directors: dict[str, str], akas: dict[str, dict]) -> list[dict]:
    """挑选单片 / 类型 / 导演 / 国家 / 年代各维度榜首代表片，确保 TOP 10 与维度榜首优先配备真实海报。"""
    eligible = [c for c in selected if c["mlCount"] >= 10]
    picked: dict[str, dict] = {}

    def add(c: dict) -> None:
        picked.setdefault(c["imdbId"], c)

    for c in sorted(eligible, key=lambda x: (-x["mlAvg"], -x["mlCount"], -x["imdbVotes"], x["imdbId"]))[:10]:
        add(c)
    # 不过滤视图下的真实冷门高分代表
    for c in sorted((c for c in selected if 1 <= c["mlCount"] <= 9), key=lambda x: (-x["mlAvg"], -x["imdbAvg"], x["imdbId"]))[:10]:
        add(c)

    def ten_digits(year: int) -> str:
        return f"{int(year // 10 * 10)}s"

    dim_getters = [
        lambda c: c["category"],
        lambda c: directors.get(c["imdbId"], ""),
        lambda c: akas.get(c["imdbId"], {}).get("regionGroup", ""),
        lambda c: ten_digits(c["year"]),
    ]
    for getter in dim_getters:
        groups: dict[str, list[dict]] = defaultdict(list)
        for c in eligible:
            key = getter(c)
            if key:
                groups[key].append(c)
        ranked: list[tuple[float, int, list[dict]]] = []
        for _key, arr in groups.items():
            total_count = sum(x["mlCount"] for x in arr)
            if total_count <= 0:
                continue
            avg = sum(x["mlSum"] for x in arr) / total_count
            ranked.append((avg, total_count, arr))
        ranked.sort(key=lambda item: (-item[0], -item[1]))
        for _avg, _count, arr in ranked[:10]:
            # 导演维度自动排除作品数 < 2 部的分组（与前端 computeTopBoard 一致）
            if len(arr) < 2 and getter is dim_getters[1]:
                continue
            rep = max(arr, key=lambda x: (x["mlAvg"], x["mlCount"], x["imdbVotes"], x["imdbId"]))
            add(rep)
    return list(picked.values())


def fetch_posters(
    selected: list[dict],
    limit: int = POSTER_FETCH_LIMIT,
    extra: list[dict] | None = None,
) -> dict[str, str]:
    """为头部高人气新增影片与维度榜首匹配 IMDb 官方建议接口中的真实海报 URL（带本地缓存）。"""
    cache_path = CACHE_DIR / "imdb_posters.json"
    cached = load_json(cache_path)
    cache: dict[str, str] = dict(cached) if isinstance(cached, dict) else {}
    target_map: dict[str, dict] = {
        c["imdbId"]: c
        for c in sorted(selected, key=lambda c: (-c["mlCount"], -c["imdbVotes"], c["imdbId"]))[:limit]
    }
    for c in extra or []:
        target_map.setdefault(c["imdbId"], c)
    targets = list(target_map.values())
    pending = [c for c in targets if c["imdbId"] not in cache]
    if not pending:
        return cache

    def lookup(candidate: dict) -> tuple[str, str]:
        query = urllib.parse.quote(candidate["primaryTitle"])
        url = f"https://v3.sg.media-imdb.com/suggestion/x/{query}.json?includeArtwork=true"
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        req = urllib.request.Request(url, headers={"User-Agent": UA_DESKTOP, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=8.0, context=ctx) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except Exception:
            return candidate["imdbId"], ""
        for item in payload.get("d", []) if isinstance(payload, dict) else []:
            if not isinstance(item, dict) or item.get("id") != candidate["imdbId"]:
                continue
            image_url = str((item.get("i") or {}).get("imageUrl") or "")
            if image_url.startswith("https://") and "media-amazon.com" in image_url:
                return candidate["imdbId"], image_url
        return candidate["imdbId"], ""

    print(f"[imdb] fetching real posters for top {len(pending)} new movies ...", flush=True)
    consecutive_failures = 0
    saved_counter = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(lookup, c): c for c in pending}
        for future in as_completed(futures):
            imdb_id, poster = future.result()
            cache[imdb_id] = poster
            saved_counter += 1
            if poster:
                consecutive_failures = 0
            else:
                consecutive_failures += 1
            if saved_counter % 80 == 0:
                save_json(cache_path, cache)
            if consecutive_failures >= 16 and saved_counter >= 24:
                print("[imdb] poster endpoint unavailable; using fallback covers for remaining", flush=True)
                for pending_future in futures:
                    pending_future.cancel()
                break
    save_json(cache_path, cache)
    success = sum(1 for c in targets if cache.get(c["imdbId"]))
    print(f"[imdb] posters ready: {success}/{len(targets)} matched (incl. dimension leaders)", flush=True)
    return cache


def build_new_movie_record(
    candidate: dict,
    meta: dict,
    director: str,
    poster: str,
    dim_id: str,
) -> dict:
    year = candidate["year"]
    genres_zh: list[str] = []
    for genre in candidate["genres"]:
        zh = GENRE_ZH.get(genre)
        if zh and zh not in genres_zh and zh != "成人":
            genres_zh.append(zh)
    decade_tag = f"{int(year // 10 * 10)}年代"
    tags = genres_zh[:3]
    if len(tags) < 2:
        for extra in (candidate["category"], decade_tag, "剧情"):
            if extra and extra not in tags:
                tags.append(extra)
            if len(tags) >= 2:
                break
    if len(tags) < 2:
        tags.append(decade_tag)
    tags = tags[:4]
    title = meta.get("chineseTitle") or candidate["primaryTitle"]
    ml_avg = round(candidate["mlAvg"], 4)
    record = {
        "id": f"ml_{candidate['mlId']}",
        "title": title,
        "director": director or QUALITY_FALLBACK_DIRECTOR,
        "platform": "IMDb",
        "regionGroup": meta.get("regionGroup", "其他地区"),
        "category": candidate["category"],
        "tags": tags,
        "duration": candidate["runtime"],
        "status": "院线热映" if year >= 2023 else "经典佳作",
        "rating": round(candidate["imdbAvg"], 1),
        "reviewCount": candidate["imdbVotes"],
        "releaseMonth": f"{year}-01",
        "releaseYear": year,
        "country": meta.get("country", "其他"),
        "dimMovieId": dim_id,
        "mrRatingCount": candidate["mlCount"],
        "mrAvgRating": ml_avg,
        "mrRatingSum": candidate["mlSum"],
    }
    if poster:
        record["posterUrl"] = poster
    return record


def compact_movie(movie: dict) -> dict:
    """压缩导出：省略默认 movieUrl、剔除空值与非必要字段，tags 限制 2-4 个。"""
    result: dict = {}
    for key, value in movie.items():
        if key in {"movieUrl", "realRatingCount", "realAvgRating", "realRatingSum", "tmdbId", "originalTitle", "imdbId"}:
            continue
        if value is None or value == "" or value == []:
            continue
        result[key] = value
    tags = [t for t in result.get("tags", []) if isinstance(t, str) and t.strip()]
    cleaned: list[str] = []
    for tag in tags:
        if tag not in cleaned:
            cleaned.append(tag)
    result["tags"] = cleaned[:4] if len(cleaned) >= 2 else (cleaned + ["剧情"])[:3]
    return result


def fuse_imdb_library(
    curated: list[dict],
    aggregates: dict[int, list[int]],
    imdb_to_ml: dict[str, int],
    core_dim_to_ml: dict[str, int],
    core_dim_to_imdb: dict[str, str],
) -> dict:
    """三源融合：保留 292 部爬虫精品 + IMDb ∩ MovieLens 拓展至 4,500-5,500 部。"""
    ensure_imdb_files()
    paths = {key: RAW_IMDB / info[0] for key, info in IMDB_FILES.items()}
    exclude_ml = set(core_dim_to_ml.values())
    exclude_imdb = {v for v in core_dim_to_imdb.values() if v}
    candidate_ids = {
        imdb_id
        for imdb_id, ml_id in imdb_to_ml.items()
        if ml_id in aggregates and ml_id not in exclude_ml and imdb_id not in exclude_imdb
    }
    print(f"[imdb] candidate IMDb ids = {len(candidate_ids):,}", flush=True)
    ratings = stream_ratings(paths["ratings"], candidate_ids)
    print(f"[imdb] title.ratings filtered = {len(ratings):,} (votes >= 10)", flush=True)
    basics = stream_basics(paths["basics"], set(ratings.keys()))
    print(f"[imdb] title.basics filtered = {len(basics):,} (movie/tvMovie with real runtime)", flush=True)
    candidates = build_candidates(
        basics,
        ratings,
        imdb_to_ml,
        aggregates,
        exclude_ml,
        exclude_imdb,
    )
    popular_pool = [c for c in candidates if c[9] >= 10]
    cold_pool = [c for c in candidates if 1 <= c[9] <= 9]
    print(f"[imdb] eligible popular(>=10)={len(popular_pool):,} cold(1-9)={len(cold_pool):,}", flush=True)
    popular_tuples = select_balanced(popular_pool, POPULAR_TARGET)
    cold_tuples = select_cold(cold_pool, COLD_TARGET)
    popular = [to_candidate_dict(c) for c in popular_tuples]
    cold = [to_candidate_dict(c) for c in cold_tuples]
    selected = popular + cold
    print(f"[imdb] selected new={len(selected):,} (popular={len(popular):,}, cold={len(cold):,})", flush=True)
    del basics, ratings, candidates, popular_pool, cold_pool, popular_tuples, cold_tuples
    gc.collect()

    directors = stream_directors(paths, selected)
    akas = stream_akas(paths, selected)
    leaders = pick_leader_candidates(selected, directors, akas)
    posters = fetch_posters(popular, extra=leaders)
    print(f"[imdb] enriched directors/akas; poster cache={len(posters):,}", flush=True)
    gc.collect()

    # 稳定排序：新增热门按真实热度降序，冷门按 ML 均分降序，保证 dim ID 可重复生成
    popular.sort(key=lambda c: (-c["mlCount"], -c["imdbVotes"], c["imdbId"]))
    cold.sort(key=lambda c: (-c["mlAvg"], -c["mlCount"], c["imdbId"]))

    core_count = len(curated)
    core_records = [compact_movie(dict(movie)) for movie in curated]
    ordered = popular + cold
    popular_count = len(popular)
    new_records: list[dict] = []
    for candidate in ordered:
        tid = candidate["imdbId"]
        new_records.append(
            build_new_movie_record(
                candidate,
                akas.get(tid, {}),
                directors.get(tid, QUALITY_FALLBACK_DIRECTOR),
                posters.get(tid, ""),
                "",
            )
        )
    serialized = json.dumps(core_records + new_records, ensure_ascii=False, separators=(",", ":"))
    # 若体积超 2.2MB，仅从新增热门片尾部裁剪（优先保留冷门片与整体热度顺序），并重排 dim ID
    min_new_total = 4200 + 300
    while len(serialized.encode("utf-8")) > MOVIES_JSON_TARGET_BYTES and len(new_records) > min_new_total:
        if popular_count > 4200:
            new_records.pop(popular_count - 1)
            ordered.pop(popular_count - 1)
            popular_count -= 1
        else:
            break
        serialized = json.dumps(core_records + new_records, ensure_ascii=False, separators=(",", ":"))
    new_dim_to_ml: dict[str, int] = {}
    new_ml_to_dim: dict[int, str] = {}
    new_dim_to_imdb: dict[str, str] = {}
    for offset, record in enumerate(new_records):
        candidate = ordered[offset]
        dim_id = f"M{core_count + offset + 1:03d}"
        record["dimMovieId"] = dim_id
        new_dim_to_ml[dim_id] = candidate["mlId"]
        new_ml_to_dim[candidate["mlId"]] = dim_id
        new_dim_to_imdb[dim_id] = candidate["imdbId"]
    combined = core_records + new_records
    serialized = json.dumps(combined, ensure_ascii=False, separators=(",", ":"))
    bytes_size = len(serialized.encode("utf-8"))
    public_json = ROOT / "public" / "data" / "movies.json"
    provider_json = ROOT / "src" / "data" / "movies.json"
    public_json.write_text(serialized + "\n", encoding="utf-8")
    provider_json.write_text(serialized + "\n", encoding="utf-8")
    # 同步刷新 dataset_meta.json：东八区真实生成时间 + 最新影片总数
    write_dataset_meta(combined)

    new_selected_popular = [m for m in new_records if (m.get("mrRatingCount") or 0) >= 10]
    new_selected_cold = [m for m in new_records if 1 <= (m.get("mrRatingCount") or 0) <= 9]
    poster_count = sum(1 for m in combined if m.get("posterUrl"))
    lib_stats = {
        "moviesJsonTotal": len(combined),
        "moviesJsonBytes": bytes_size,
        "moviesJsonMB": round(bytes_size / 1048576, 3),
        "curatedCore": core_count,
        "popularNew": len(new_selected_popular),
        "coldNew": len(new_selected_cold),
        "posterMovies": poster_count,
        "newMoviesWithPoster": sum(1 for m in new_records if m.get("posterUrl")),
        "imdbCandidates": len(ordered),
        "targetRange": "4500-5500",
    }
    print(
        f"[imdb] movies.json -> {len(combined):,} movies / {bytes_size / 1048576:.3f} MB "
        f"(curated={core_count}, popularNew={len(new_selected_popular):,}, "
        f"coldNew={len(new_selected_cold):,}, posters={poster_count:,})",
        flush=True,
    )
    return {
        "movies": combined,
        "new_records": new_records,
        "new_dim_to_ml": new_dim_to_ml,
        "new_ml_to_dim": new_ml_to_dim,
        "new_dim_to_imdb": new_dim_to_imdb,
        "new_popular_count": len(new_selected_popular),
        "new_cold_count": len(new_selected_cold),
        "library_stats": lib_stats,
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
    }
