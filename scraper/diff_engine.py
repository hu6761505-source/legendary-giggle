"""两期快照差分引擎：新增上榜 / 热度飙升 / 掉出榜单。

名次依据在读人数降序；rankDelta = 上期名次 - 本期名次，正数表示排名上升。
"""

from __future__ import annotations

from typing import Sequence

from .config import SNAPSHOT_TOP_N
from .models import ChangeType, NovelRecord, SnapshotDiff, SnapshotDiffItem, SnapshotDiffSummary
from .storage import utc_now_iso


def _rank_map(records: Sequence[NovelRecord]) -> dict[str, int]:
    ordered = sorted(records, key=lambda item: item.reading_count, reverse=True)
    return {record.id: index + 1 for index, record in enumerate(ordered)}


def _round_percent(value: float) -> float:
    return round(value, 1)


def _base_item(record: NovelRecord, change_type: ChangeType) -> SnapshotDiffItem:
    return SnapshotDiffItem(
        id=record.id,
        title=record.title,
        author=record.author,
        platform=record.platform,
        channel=record.channel,
        category=record.category,
        change_type=change_type,
        current_reading_count=record.reading_count,
        previous_reading_count=0,
        delta_reading_count=record.reading_count,
        delta_percent=100.0,
        current_rank=None,
        previous_rank=None,
        rank_delta=0,
        cover_url=record.cover_url,
    )


def build_snapshot_diff(
    current: Sequence[NovelRecord],
    previous: Sequence[NovelRecord] | None = None,
    current_at: str | None = None,
    baseline_at: str | None = None,
    top_n: int = SNAPSHOT_TOP_N,
) -> SnapshotDiff:
    now = current_at or utc_now_iso()

    if not previous:
        return SnapshotDiff(
            has_baseline=False,
            baseline_at=None,
            current_at=now,
            summary=SnapshotDiffSummary(),
            new_entries=[],
            surging=[],
            dropped=[],
        )

    current_ranks = _rank_map(current)
    previous_ranks = _rank_map(previous)
    previous_map = {record.id: record for record in previous}
    current_map = {record.id: record for record in current}

    new_entries: list[SnapshotDiffItem] = []
    dropped: list[SnapshotDiffItem] = []
    surging: list[SnapshotDiffItem] = []
    retained = 0

    # 新增上榜
    for record in current:
        if record.id in previous_map:
            continue
        item = _base_item(record, "new_entry")
        item.current_rank = current_ranks.get(record.id)
        item.previous_rank = None
        item.previous_reading_count = 0
        item.delta_reading_count = record.reading_count
        item.delta_percent = 100.0
        item.rank_delta = 0
        new_entries.append(item)
    new_entries.sort(key=lambda item: item.current_rank or 10**9)

    # 掉出榜单
    for record in previous:
        if record.id in current_map:
            continue
        item = _base_item(record, "dropped")
        item.current_reading_count = 0
        item.previous_reading_count = record.reading_count
        item.delta_reading_count = -record.reading_count
        item.delta_percent = -100.0
        item.current_rank = None
        item.previous_rank = previous_ranks.get(record.id)
        item.rank_delta = 0
        dropped.append(item)
    dropped.sort(key=lambda item: item.previous_reading_count, reverse=True)

    # 两期均在榜：正增长即为飙升候选
    for record in current:
        before = previous_map.get(record.id)
        if before is None:
            continue
        retained += 1
        delta = record.reading_count - before.reading_count
        if delta <= 0:
            continue
        item = _base_item(record, "surging")
        item.current_reading_count = record.reading_count
        item.previous_reading_count = before.reading_count
        item.delta_reading_count = delta
        item.delta_percent = (
            _round_percent(delta / before.reading_count * 100) if before.reading_count else 100.0
        )
        item.current_rank = current_ranks.get(record.id)
        item.previous_rank = previous_ranks.get(record.id)
        if item.current_rank is not None and item.previous_rank is not None:
            item.rank_delta = item.previous_rank - item.current_rank
        surging.append(item)

    surging.sort(
        key=lambda item: (item.delta_percent, item.delta_reading_count),
        reverse=True,
    )

    top_surging = surging[:top_n]
    top_dropped = dropped[:top_n]

    return SnapshotDiff(
        has_baseline=True,
        baseline_at=baseline_at or now,
        current_at=now,
        summary=SnapshotDiffSummary(
            new_count=len(new_entries),
            surging_count=len(top_surging),
            dropped_count=len(top_dropped),
            retained_count=retained,
        ),
        new_entries=new_entries,
        surging=top_surging,
        dropped=top_dropped,
    )
