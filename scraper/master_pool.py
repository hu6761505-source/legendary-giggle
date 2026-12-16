"""跨采集批次的历史作品池：按平台、书名、作者执行幂等 upsert。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable

from .cleaner import clean_cover_url
from .config import MASTER_POOL, PLATFORM_QUOTAS
from .models import NovelRecord
from .storage import atomic_write_bytes

PoolKey = tuple[str, str, str]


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
