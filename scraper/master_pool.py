"""跨采集批次的历史作品池：按平台、书名、作者执行幂等 upsert。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Iterable

from .cleaner import clean_cover_url
from .config import MASTER_POOL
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
            cover = clean_cover_url(record.cover_url)
            if cover is None and previous is not None:
                cover = clean_cover_url(previous.cover_url)
            self._records[key] = record.model_copy(update={"cover_url": cover})
            if previous is None:
                inserted += 1
            else:
                updated += 1
        return inserted, updated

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
