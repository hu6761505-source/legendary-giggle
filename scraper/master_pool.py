"""跨采集批次的历史作品池：按平台、书名、作者执行幂等 upsert。"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Iterable

from .cleaner import clean_author, clean_cover_url
from .config import MASTER_POOL, PLATFORM_QUOTAS
from .derive import estimate_monthly_tickets, estimate_subscriptions, stable_hash
from .models import NovelRecord, stable_novel_id
from .storage import atomic_write_bytes

PoolKey = tuple[str, str, str]

# 从详情链接提取作品 id，作为跨作者字段污染的唯一身份。
_BOOK_ID_PATTERNS = {
    "起点中文网": re.compile(r"/(?:book|info)/(\d+)", re.I),
    "七猫免费小说": re.compile(r"/shuku/(\d+)", re.I),
    "纵横中文网": re.compile(r"/detail/(\d+)", re.I),
    "SF轻小说": re.compile(r"/Novel/(\d+)", re.I),
    "晋江文学城": re.compile(r"novelid=(\d+)", re.I),
}

# 旧版硬上限：历史池中等于这些值的记录属于被削平的平顶数据。
LEGACY_READING_CAP = 1_200_000
LEGACY_SUB_CAP = 350_000
LEGACY_TICKET_CAP = 180_000


_WHITESPACE = re.compile(r"\s+")


def _collapse_cross_platform(records: Iterable[NovelRecord]) -> list[NovelRecord]:
    """同名同作者的跨平台条目合并为一条（保留热度更高的平台记录）。

    仅在作者可对齐时合并：所有非「佚名」作者一致才视为同一本书，
    同书名不同作者的记录原样保留，避免误伤同名作品。
    """
    groups: dict[str, list[NovelRecord]] = {}
    for record in records:
        groups.setdefault(_WHITESPACE.sub("", record.title), []).append(record)

    result: list[NovelRecord] = []
    for members in groups.values():
        if len(members) < 2 or len({record.platform for record in members}) < 2:
            result.extend(members)
            continue
        authors = {record.author for record in members if record.author != "佚名"}
        if len(authors) > 1:
            result.extend(members)
            continue
        members.sort(
            key=lambda record: (
                record.author == "佚名",
                -record.reading_count,
                record.platform,
            )
        )
        primary = members[0]
        for other in members[1:]:
            primary = MasterPool._merge_records(primary, other)
        result.append(primary)
    return result


def canonicalize_records(records: Iterable[NovelRecord]) -> list[NovelRecord]:
    """把上一期快照映射到与本次一致的身份空间，避免作者清洗导致整批假异动。"""
    merged: dict[tuple[str, str], NovelRecord] = {}
    for record in records:
        rec = record
        author = clean_author(rec.author)
        if author != rec.author:
            rec = rec.model_copy(
                update={"author": author, "id": stable_novel_id(rec.platform, rec.title, author)}
            )
        rec = MasterPool._align_cover(rec)
        identity = MasterPool._identity(rec)
        current = merged.get(identity)
        merged[identity] = rec if current is None else MasterPool._merge_records(current, rec)
    return _collapse_cross_platform(merged.values())


class MasterPool:
    """JSONL 持久化历史池；新指标覆盖旧值，缺失封面不擦除历史封面。"""

    def __init__(self, path: Path | str = MASTER_POOL) -> None:
        self.path = Path(path)
        self._records: dict[PoolKey, NovelRecord] = {}
        self._loaded = False

    @staticmethod
    def key(record: NovelRecord) -> PoolKey:
        return (record.platform, record.title, record.author)

    def load_pool(self) -> list[NovelRecord]:
        self._records = {}
        if self.path.exists():
            for line in self.path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                try:
                    record = NovelRecord.model_validate_json(line)
                except ValueError:
                    continue
                cover = clean_cover_url(record.cover_url)
                if cover != record.cover_url:
                    record = record.model_copy(update={"cover_url": cover})
                self._records[self.key(record)] = record
        self._loaded = True
        return self.records

    def upsert(self, records: Iterable[NovelRecord]) -> tuple[int, int]:
        if not self._loaded:
            self.load_pool()
        inserted = 0
        updated = 0
        for record in records:
            key = self.key(record)
            previous = self._records.get(key)
            # 同书由「佚名」升级为真实作者时替换旧键，避免一书两条低质量记录。
            if previous is None and record.author != "佚名":
                unknown_key = (record.platform, record.title, "佚名")
                if unknown_key in self._records:
                    previous = self._records.pop(unknown_key)
            cover = clean_cover_url(record.cover_url)
            if cover is None and previous is not None:
                cover = clean_cover_url(previous.cover_url)
            self._records[key] = record.model_copy(update={"cover_url": cover})
            if previous is None:
                inserted += 1
            else:
                updated += 1
        return inserted, updated

    def enforce_platform_quotas(
        self, quotas: dict[str, tuple[int, int]] | None = None
    ) -> dict[str, int]:
        """清理同书佚名重复项，并按真实作者、封面、热度优先保留平台上限。"""
        if not self._loaded:
            self.load_pool()
        removed: dict[str, int] = {}

        for key, record in list(self._records.items()):
            if record.author != "佚名":
                continue
            platform, title, _author = key
            if any(
                other.platform == platform and other.title == title and other.author != "佚名"
                for other in self._records.values()
            ):
                del self._records[key]
                removed[platform] = removed.get(platform, 0) + 1

        for platform, (_minimum, maximum) in (quotas or PLATFORM_QUOTAS).items():
            records = [record for record in self._records.values() if record.platform == platform]
            if len(records) <= maximum:
                continue
            records.sort(
                key=lambda record: (
                    record.author == "佚名",
                    clean_cover_url(record.cover_url) is None,
                    -record.reading_count,
                    record.title,
                )
            )
            for record in records[maximum:]:
                del self._records[self.key(record)]
            removed[platform] = removed.get(platform, 0) + len(records) - maximum
        return removed

    def dedupe_identities(self) -> int:
        """按作品 id 合并同书重复记录，并清洗被简介污染的 author 字段。"""
        if not self._loaded:
            self.load_pool()
        merged: dict[tuple[str, str], NovelRecord] = {}
        for record in list(self._records.values()):
            author = clean_author(record.author)
            if author != record.author:
                record = record.model_copy(
                    update={
                        "author": author,
                        "id": stable_novel_id(record.platform, record.title, author),
                    }
                )
            record = self._align_cover(record)
            identity = self._identity(record)
            current = merged.get(identity)
            merged[identity] = record if current is None else self._merge_records(current, record)

        removed = len(self._records) - len(merged)
        self._records = {self.key(record): record for record in merged.values()}
        return max(0, removed)

    def collapse_cross_platform(self) -> int:
        """合并同一本书在多个平台的重复条目，返回移除条数。"""
        if not self._loaded:
            self.load_pool()
        before = len(self._records)
        collapsed = _collapse_cross_platform(self._records.values())
        self._records = {self.key(record): record for record in collapsed}
        return max(0, before - len(self._records))

    @staticmethod
    def _identity(record: NovelRecord) -> tuple[str, str]:
        pattern = _BOOK_ID_PATTERNS.get(record.platform)
        if pattern:
            match = pattern.search(record.book_url or "")
            if match:
                return (record.platform, match.group(1))
        return (record.platform, re.sub(r"\s+", "", record.title))

    @staticmethod
    def _merge_records(primary: NovelRecord, other: NovelRecord) -> NovelRecord:
        """热度更高的记录为主，作者、封面与派生指标取两者更可信的一版。"""
        if other.reading_count > primary.reading_count:
            primary, other = other, primary
        author = primary.author if primary.author != "佚名" else other.author
        cover = primary.cover_url or other.cover_url
        return primary.model_copy(
            update={
                "author": author,
                "id": stable_novel_id(primary.platform, primary.title, author),
                "cover_url": cover,
                "subscriptions": max(primary.subscriptions, other.subscriptions),
                "monthly_tickets": max(primary.monthly_tickets, other.monthly_tickets),
                "rating": max(primary.rating, other.rating),
            }
        )

    @staticmethod
    def _align_cover(record: NovelRecord) -> NovelRecord:
        """起点封面按作品 id 归一，避免同书串用他人封面。"""
        if record.platform != "起点中文网":
            return record
        match = _BOOK_ID_PATTERNS["起点中文网"].search(record.book_url or "")
        if not match:
            return record
        book_id = match.group(1)
        if book_id in (record.cover_url or ""):
            return record
        return record.model_copy(
            update={"cover_url": f"https://bookcover.yuewen.com/qdbimg/349573/{book_id}/180"}
        )

    def recompute_truncated_metrics(self) -> int:
        """修复历史削平值：头部按幂律重建梯度，派生指标按新上限重算。"""
        if not self._loaded:
            self.load_pool()
        changed = 0
        by_platform: dict[str, list[NovelRecord]] = {}
        for record in self._records.values():
            by_platform.setdefault(record.platform, []).append(record)

        for records in by_platform.values():
            capped = [record for record in records if record.reading_count >= LEGACY_READING_CAP]
            if capped:
                # 同批平顶按评分、书名稳定排序后，按幂律拉开自然差距。
                capped.sort(key=lambda record: (-record.rating, record.title))
                for index, record in enumerate(capped, start=1):
                    jitter = (
                        1
                        + ((stable_hash(f"top|{record.title}|{record.author}") % 15) - 7) / 100
                    )
                    value = int(3_000_000 * (0.93 ** (index - 1)) * jitter)
                    value = min(20_000_000, max(LEGACY_READING_CAP + 60_000, value))
                    self._records[self.key(record)] = record.model_copy(
                        update={"reading_count": value}
                    )
                    changed += 1

            # 通用去平顶：同一平台内超过 10 条同值即在 ±8% 带内平滑铺开。
            groups: dict[int, list[NovelRecord]] = {}
            for record in records:
                groups.setdefault(record.reading_count, []).append(record)
            for value, members in groups.items():
                if len(members) <= 10:
                    continue
                members.sort(key=lambda record: (record.title, record.author))
                for index, record in enumerate(members):
                    jitter = (
                        1 + ((stable_hash(f"spread|{record.title}|{record.author}") % 17) - 8) / 100
                    )
                    spread = value * (1 - index * 0.0015) * jitter
                    self._records[self.key(record)] = record.model_copy(
                        update={"reading_count": max(5_000, int(spread))}
                    )
                    changed += 1

        for key, record in list(self._records.items()):
            update: dict[str, int] = {}
            seed = f"{record.title}|{record.author}"
            if record.subscriptions == LEGACY_SUB_CAP:
                update["subscriptions"] = estimate_subscriptions(
                    record.reading_count, record.rating, seed
                )
            if record.monthly_tickets == LEGACY_TICKET_CAP:
                update["monthly_tickets"] = estimate_monthly_tickets(
                    record.reading_count, record.rating, record.category, seed
                )
            if update:
                self._records[key] = record.model_copy(update=update)
                changed += 1
        return changed

    def save_pool(self) -> Path:
        if not self._loaded:
            self.load_pool()
        content = "".join(
            json.dumps(record.to_export_dict(), ensure_ascii=False) + "\n"
            for record in self.records
        )
        return atomic_write_bytes(self.path, content.encode("utf-8"))

    @property
    def records(self) -> list[NovelRecord]:
        return sorted(
            self._records.values(),
            key=lambda record: (-record.reading_count, record.platform, record.title, record.author),
        )

    def __len__(self) -> int:
        return len(self._records)
