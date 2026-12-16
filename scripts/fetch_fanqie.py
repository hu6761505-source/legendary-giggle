#!/usr/bin/env python3
"""接入 WindXRan/fanqie-radar，抓取番茄男频/女频 × 阅读榜/新书榜快照，
并转换为与 parse_qidian_markdown.py **完全一致**的 16 字段结构。

上游项目：https://github.com/WindXRan/fanqie-radar （MIT，纯标准库，零第三方依赖）
上游数据格式：<data>/fanqie_{gender}_{rank}_ranks_{YYYYMMDD}.json

用法：
    python scripts/fetch_fanqie.py                              # 自动定位/克隆仓库 → 采集 → 转换
    python scripts/fetch_fanqie.py --from-dir <快照目录>          # 跳过采集，直接转换现有快照
    python scripts/fetch_fanqie.py --repo <fanqie-radar 路径>    # 指定仓库位置
    python scripts/fetch_fanqie.py --limit 30 --sleep 1          # 控制每分类上限与采集间隔

输出：默认 scripts/fanqie_novels.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# 复用起点脚本的同一套规则，确保 16 字段口径一致
# ---------------------------------------------------------------------------

_SCRIPTS_DIR = Path(__file__).resolve().parent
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

# ---------------------------------------------------------------------------
# 常量
# ---------------------------------------------------------------------------

PLATFORM = "番茄"
UPSTREAM_REPO = "https://github.com/WindXRan/fanqie-radar.git"

# 番茄品类（34 个）→ 项目统一大类
# 统一大类取值：玄幻 / 都市脑洞 / 末世科幻 / 悬疑灵异 / 轻小说 / 历史架空 / 无限流 / 古言 / 其他
FANQIE_CATEGORY_MAP: dict[str, str] = {
    # —— 男频 · 玄幻向 ——
    "西方奇幻": "玄幻",
    "东方仙侠": "玄幻",
    "传统玄幻": "玄幻",
    "玄幻脑洞": "玄幻",
    "都市修真": "玄幻",
    "都市高武": "玄幻",
    # —— 男频 · 都市向 ——
    "都市日常": "都市脑洞",
    "都市种田": "都市脑洞",
    "都市脑洞": "都市脑洞",
    "战神赘婿": "都市脑洞",
    # —— 历史向 ——
    "历史古代": "历史架空",
    "历史脑洞": "历史架空",
    "抗战谍战": "历史架空",
    "年代": "历史架空",
    # —— 科幻 ——
    "科幻末世": "末世科幻",
    # —— 悬疑 ——
    "悬疑灵异": "悬疑灵异",
    "悬疑脑洞": "悬疑灵异",
    "女频悬疑": "悬疑灵异",
    # —— 无限流 ——
    "游戏体育": "无限流",
    "快穿": "无限流",
    # —— 轻小说 ——
    "动漫衍生": "轻小说",
    "男频衍生": "轻小说",
    "女频衍生": "轻小说",
    # —— 女频 · 古言向 ——
    "古风世情": "古言",
    "古言脑洞": "古言",
    "宫斗宅斗": "古言",
    "民国言情": "古言",
    "玄幻言情": "古言",
    # —— 女频 · 现代向 ——
    "豪门总裁": "都市脑洞",
    "现言脑洞": "都市脑洞",
    "职场婚恋": "都市脑洞",
    "青春甜宠": "都市脑洞",
    "星光璀璨": "都市脑洞",
    "种田": "都市脑洞",
}

# 榜型 → 评分/字数权重（阅读榜对标起点畅销榜，新书榜对标潜力榜）
FANQIE_RANK_WEIGHT: dict[str, int] = {"阅读榜": 8, "新书榜": 4, "巅峰榜": 9, "完结池": 6}

# 状态归一化：与起点 STATUS_MAP 的输出保持一致
FANQIE_STATUS_MAP: dict[str, str] = {
    "完结": "已完结",
    "已完成": "已完结",
    "已完结": "已完结",
    "连载": "连载中",
    "连载中": "连载中",
    "连载中...": "连载中",
}

_SNAPSHOT_RE = re.compile(r"^fanqie_(female|male)_(read|new|peak|completed)_ranks_(\d{8})\.json$")
_GENDER_LABEL = {"female": "女频", "male": "男频"}
_RANK_LABEL = {"read": "阅读榜", "new": "新书榜", "peak": "巅峰榜", "completed": "完结池"}


# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------

def log(msg: str) -> None:
    print(msg, flush=True)


def parse_reads(raw: Any) -> int:
    """把番茄 reads 统一转为整数：支持 238054 / "24.1万" / "1.2亿" / 带逗号。"""
    if raw is None:
        return 0
    if isinstance(raw, (int, float)):
        return max(0, int(raw))

    text = str(raw).strip().replace(",", "").replace("，", "").replace(" ", "")
    if not text:
        return 0

    unit = 1
    if text.endswith("亿"):
        unit = 100_000_000
        text = text[:-1]
    elif text.endswith("万"):
        unit = 10_000
        text = text[:-1]
    elif text.endswith("千"):
        unit = 1_000
        text = text[:-1]

    try:
        value = float(text)
    except ValueError:
        digits = re.sub(r"[^\d.]", "", text)
        if not digits:
            return 0
        try:
            value = float(digits)
        except ValueError:
            return 0

    return max(0, int(round(value * unit)))


def map_category(raw_cat: str) -> str:
    """番茄品类 → 统一大类；兜底走起点映射表，再不中归「其他」。"""
    cat = (raw_cat or "").strip()
    if not cat:
        return "其他"
    if cat in FANQIE_CATEGORY_MAP:
        return FANQIE_CATEGORY_MAP[cat]
    return CATEGORY_NORMALIZE.get(cat, "其他")


def to_status(raw: str) -> str:
    status = FANQIE_STATUS_MAP.get((raw or "").strip())
    return status or "连载中"


# ---------------------------------------------------------------------------
# 定位 / 克隆上游仓库
# ---------------------------------------------------------------------------

def _is_repo(path: Path) -> bool:
    return (path / "src" / "fanqie_index" / "scraper.py").is_file()


def locate_repo(explicit: str, cache_dir: Path) -> Path:
    """依次尝试：显式参数 → 环境变量 → vendor/ → 本地缓存 → 临时克隆。"""
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    env_dir = os.environ.get("FANQIE_RADAR_DIR", "").strip()
    if env_dir:
        candidates.append(Path(env_dir))
    candidates.append(_SCRIPTS_DIR.parent / "vendor" / "fanqie-radar")
    candidates.append(cache_dir)

    for candidate in candidates:
        if candidate.is_dir() and _is_repo(candidate):
            log(f"✓ 使用本地 fanqie-radar：{candidate}")
            return candidate

    # 都没有 → 克隆
    target = cache_dir if cache_dir.name == "fanqie-radar" else cache_dir / "fanqie-radar"
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)

    git_exe = shutil.which("git") or r"C:\Users\21308\.local\bin\git\cmd\git.exe"
    log(f"⇣ 克隆 fanqie-radar → {target}")
    result = subprocess.run(
        [git_exe, "clone", "--depth", "1", UPSTREAM_REPO, str(target)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0 or not _is_repo(target):
        raise RuntimeError(
            "克隆 fanqie-radar 失败，请检查网络，或用 --repo 指定本地仓库路径。\n"
            f"git stderr: {result.stderr.strip()[:500]}"
        )
    return target


# ---------------------------------------------------------------------------
# 采集
# ---------------------------------------------------------------------------

def run_scraper(repo: Path, data_dir: Path, limit: int, sleep_sec: float) -> None:
    """调用上游 fanqie_index.scraper 采集 4 个榜（纯标准库 urllib）。"""
    # 上游在 cwd=repo 下解析 --data，必须传绝对路径，否则会落到仓库目录内
    data_dir = data_dir.resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    sleep_sec = max(1.5, sleep_sec)
    env = os.environ.copy()
    src_dir = str(repo / "src")
    env["PYTHONPATH"] = src_dir + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")

    log(f"⇣ 采集番茄榜单 → {data_dir}（每分类上限 {limit}，间隔 {sleep_sec}s）")
    cmd = [
        sys.executable,
        "-m",
        "fanqie_index.scraper",
        "--data",
        str(data_dir),
        "--limit",
        str(limit),
        "--sleep",
        str(sleep_sec),
    ]
    result = subprocess.run(
        cmd,
        cwd=str(repo),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.stdout:
        for line in result.stdout.splitlines():
            if line.strip():
                log(f"  {line}")
    if result.returncode != 0:
        raise RuntimeError(
            "番茄采集失败（上游脚本返回非 0）。\n"
            f"stdout: {result.stdout[-800:]}\nstderr: {result.stderr[-800:]}"
        )


# ---------------------------------------------------------------------------
# 读取快照
# ---------------------------------------------------------------------------

def collect_snapshots(data_dir: Path) -> list[tuple[Path, str, str]]:
    """每个 (gender, rank) 组合只保留日期最新的一份快照。"""
    best: dict[tuple[str, str], tuple[str, Path]] = {}
    for path in sorted(data_dir.glob("fanqie_*_ranks_*.json")):
        m = _SNAPSHOT_RE.match(path.name)
        if not m:
            continue
        gender, rank, date_str = m.group(1), m.group(2), m.group(3)
        if rank not in ("read", "new", "peak", "completed"):
            continue
        key = (gender, rank)
        if key not in best or date_str > best[key][0]:
            best[key] = (date_str, path)

    if not best:
        raise RuntimeError(f"在 {data_dir} 未找到 fanqie_{{gender}}_{{rank}}_ranks_*.json 快照")

    return [(p, g, r) for (g, r), (_d, p) in sorted(best.items())]


def iter_books(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    """兼容 categories 分组格式与平铺 books 格式。"""
    raws: list[dict[str, Any]] = []
    categories = snapshot.get("categories")
    if isinstance(categories, list):
        for cat in categories:
            cat_name = str(cat.get("name") or "")
            for book in cat.get("books") or []:
                if isinstance(book, dict):
                    item = dict(book)
                    item.setdefault("category", cat_name)
                    if not item.get("category"):
                        item["category"] = cat_name
                    raws.append(item)
    for book in snapshot.get("books") or []:
        if isinstance(book, dict):
            raws.append(dict(book))
    return raws


# ---------------------------------------------------------------------------
# 转换：番茄书目 → 16 字段
# ---------------------------------------------------------------------------

def build_novel(
    raw: dict[str, Any],
    channel: str,
    rank_label: str,
    position: int,
    snapshot_date: str,
) -> dict[str, Any] | None:
    title = str(raw.get("title") or "").strip()
    author = str(raw.get("author") or "").strip() or "佚名"
    if not title:
        return None

    raw_cat = str(raw.get("category") or "").strip()
    category = map_category(raw_cat)
    intro = str(raw.get("intro") or "").strip()
    status = to_status(str(raw.get("status") or ""))
    book_url = str(raw.get("url") or "").strip()
    if not book_url:
        book_id = str(raw.get("bookid") or "").strip()
        if book_id:
            book_url = f"https://fanqienovel.com/page/{book_id}"

    reading_count = parse_reads(raw.get("reads"))
    if reading_count <= 0:
        reading_count = 1000  # 极少数缺失读取量，给下限避免除零

    rank_weight = FANQIE_RANK_WEIGHT.get(rank_label, 5)
    seed = f"{title}|{author}"

    word_count = derive_word_count(title, author, position, rank_weight)
    rating = derive_rating(title, author, category, rank_weight)

    return {
        "id": stable_novel_id(PLATFORM, title, author),
        "title": title,
        "author": author,
        "platform": PLATFORM,
        "channel": channel,
        "category": category,
        "tags": to_tags(raw_cat, category, title, intro),
        "wordCount": word_count,
        "status": status,
        "rating": rating,
        "readingCount": reading_count,
        "publishMonth": derive_publish_month(title, author, book_url, status),
        "subscriptions": derive_subscriptions(reading_count, rating, seed),
        "monthlyTickets": derive_monthly_tickets(reading_count, rating, category, seed),
        "region": default_region(seed),
        "bookUrl": book_url,
        "coverUrl": str(raw.get("cover") or raw.get("coverUrl") or "").strip(),
    }


def snapshot_to_novels(snapshot: dict[str, Any], channel: str, rank_label: str, date_str: str) -> list[dict[str, Any]]:
    novels: list[dict[str, Any]] = []
    for position, raw in enumerate(iter_books(snapshot), start=1):
        novel = build_novel(raw, channel, rank_label, position, date_str)
        if novel:
            novels.append(novel)
    return novels


def dedupe(novels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按 id 去重，保留 readingCount 更高的那条（阅读榜优先于新书榜）。"""
    best: dict[str, dict[str, Any]] = {}
    for novel in novels:
        nid = novel["id"]
        current = best.get(nid)
        if current is None or novel["readingCount"] > current["readingCount"]:
            best[nid] = novel
    return list(best.values())


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="接入 fanqie-radar，抓取并转换番茄榜单为项目 16 字段结构")
    parser.add_argument("--repo", default="", help="fanqie-radar 本地仓库路径（省略则自动定位/克隆）")
    parser.add_argument("--from-dir", default="", help="已有快照目录（指定后跳过采集）")
    parser.add_argument("--data-dir", default="", help="采集输出目录（默认 scripts/.cache/fanqie_data）")
    parser.add_argument("--out", default="", help="输出 JSON（默认 scripts/fanqie_novels.json）")
    parser.add_argument("--limit", type=int, default=30, help="每个分类抓取上限（默认 30）")
    parser.add_argument("--sleep", type=float, default=1.5, help="每分类采集间隔秒数（默认 1.5，最低合规间隔）")
    parser.add_argument("--no-scrape", action="store_true", help="不采集，只转换已有快照")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="采集失败时直接以非 0 退出（不回退上游示例快照），适合 CI 定时任务",
    )
    args = parser.parse_args(argv)

    cache_dir = _SCRIPTS_DIR / ".cache" / "fanqie-radar"
    data_dir = Path(args.data_dir) if args.data_dir else _SCRIPTS_DIR / ".cache" / "fanqie_data"
    out_path = Path(args.out) if args.out else _SCRIPTS_DIR / "fanqie_novels.json"

    if args.from_dir:
        snapshot_dir = Path(args.from_dir)
        if not snapshot_dir.is_dir():
            log(f"✗ 快照目录不存在：{snapshot_dir}")
            return 1
        log(f"✓ 直接使用快照目录：{snapshot_dir}")
    else:
        snapshot_dir = data_dir
        if not args.no_scrape:
            try:
                repo = locate_repo(args.repo, cache_dir)
                run_scraper(repo, data_dir, args.limit, args.sleep)
            except Exception as exc:  # noqa: BLE001
                log(f"✗ 采集失败：{exc}")
                if args.strict:
                    log("✗ --strict 模式：不回退上游示例快照，直接失败")
                    return 1
                try:
                    repo = locate_repo(args.repo, cache_dir)
                    sample_dir = repo / "src" / "fanqie_index" / "sample_data"
                    if sample_dir.is_dir():
                        log(f"⚠ 回退到上游自带快照：{sample_dir}")
                        snapshot_dir = sample_dir
                    else:
                        return 1
                except Exception:  # noqa: BLE001
                    return 1
        else:
            log("✓ --no-scrape：仅转换现有快照")
            if not any(data_dir.glob("fanqie_*_ranks_*.json")):
                try:
                    repo = locate_repo(args.repo, cache_dir)
                except Exception as exc:  # noqa: BLE001
                    log(f"✗ 无可用快照，且无法获取上游仓库：{exc}")
                    return 1
                snapshot_dir = repo / "src" / "fanqie_index" / "sample_data"

    snapshots = collect_snapshots(snapshot_dir)
    log(f"✓ 发现 {len(snapshots)} 份榜单快照")

    all_novels: list[dict[str, Any]] = []
    for path, gender, rank in snapshots:
        snapshot = json.loads(path.read_text(encoding="utf-8"))
        channel = _GENDER_LABEL.get(gender, "男频")
        rank_label = _RANK_LABEL.get(rank, "阅读榜")
        date_str = str(snapshot.get("date") or path.stem.split("_")[-1])
        novels = snapshot_to_novels(snapshot, channel, rank_label, date_str)
        log(f"  {path.name}: {channel}{rank_label} → {len(novels)} 本")
        all_novels.extend(novels)

    unique = dedupe(all_novels)
    unique.sort(key=lambda n: n["readingCount"], reverse=True)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(unique, ensure_ascii=False, indent=2), encoding="utf-8")

    from collections import Counter

    log(f"\n✓ 导出 {len(unique)} 本番茄书目 → {out_path}")
    log(f"  频道分布：{dict(Counter(n['channel'] for n in unique))}")
    log(f"  题材分布：{dict(Counter(n['category'] for n in unique))}")
    log(f"  状态分布：{dict(Counter(n['status'] for n in unique))}")
    if unique:
        top = unique[0]
        log(f"  在读区间：{min(n['readingCount'] for n in unique):,} ~ {max(n['readingCount'] for n in unique):,}")
        log(f"  热度第一：{top['title']} / {top['author']} / {top['category']} / {top['readingCount']:,}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
