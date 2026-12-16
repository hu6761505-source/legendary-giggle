"""跨采集批次的历史作品池：按平台、书名、作者执行幂等 upsert。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable

from .cleaner import clean_cover_url
from .config import MASTER_POOL, PLATFORM_QUOTAS
from .derive import estimate_monthly_tickets, estimate_subscriptions, stable_hash
from .models import NovelRecord
from .storage import atomic_write_bytes

PoolKey = tuple[str, str, str]

# 旧版硬上限：历史池中等于这些值的记录属于被削平的平顶数据。
LEGACY_READING_CAP = 1_200_000
LEGACY_SUB_CAP = 350_000
LEGACY_TICKET_CAP = 180_000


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
