"""两期快照差分引擎：新增上榜 / 热度飙升 / 掉出榜单（评价人数口径）。"""

from __future__ import annotations

from typing import Sequence

from .config import SNAPSHOT_TOP_N
from .models import ChangeType, MovieRecord, SnapshotDiff, SnapshotDiffItem, SnapshotDiffSummary
from .storage import now_iso


def _rank_map(records: Sequence[MovieRecord]) -> dict[str, int]:
    ordered = sorted(records, key=lambda item: item.review_count, reverse=True)
    return {record.id: index + 1 for index, record in enumerate(ordered)}


def _round_percent(value: float) -> float:
    return round(value, 1)


def _base_item(record: MovieRecord, change_type: ChangeType) -> SnapshotDiffItem:
    return SnapshotDiffItem(
        id=record.id,
        title=record.title,
        director=record.director,
        platform=record.platform,
        region_group=record.region_group,
        category=record.category,
        change_type=change_type,
        current_review_count=record.review_count,
        previous_review_count=0,
        delta_review_count=record.review_count,
        delta_percent=100.0,
        current_rank=None,
        previous_rank=None,
        rank_delta=0,
        poster_url=record.poster_url,
    )


def build_snapshot_diff(
    current: Sequence[MovieRecord],
    previous: Sequence[MovieRecord] | None = None,
    current_at: str | None = None,
    baseline_at: str | None = None,
    top_n: int = SNAPSHOT_TOP_N,
) -> SnapshotDiff:
    now = current_at or now_iso()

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

    for record in current:
        if record.id in previous_map:
            continue
        item = _base_item(record, "new_entry")
        item.current_rank = current_ranks.get(record.id)
        new_entries.append(item)
    new_entries.sort(key=lambda item: item.current_rank or 10**9)

    for record in previous:
        if record.id in current_map:
            continue
        item = _base_item(record, "dropped")
        item.current_review_count = 0
        item.previous_review_count = record.review_count
        item.delta_review_count = -record.review_count
        item.delta_percent = -100.0
        item.previous_rank = previous_ranks.get(record.id)
        dropped.append(item)
    dropped.sort(key=lambda item: item.previous_review_count, reverse=True)

    for record in current:
        before = previous_map.get(record.id)
        if before is None:
            continue
        retained += 1
        delta = record.review_count - before.review_count
        if delta <= 0:
            continue
        item = _base_item(record, "surging")
        item.current_review_count = record.review_count
        item.previous_review_count = before.review_count
        item.delta_review_count = delta
        item.delta_percent = (
            _round_percent(delta / before.review_count * 100) if before.review_count else 100.0
        )
        item.current_rank = current_ranks.get(record.id)
        item.previous_rank = previous_ranks.get(record.id)
        if item.current_rank is not None and item.previous_rank is not None:
            item.rank_delta = item.previous_rank - item.current_rank
        surging.append(item)

    surging.sort(key=lambda item: (item.delta_percent, item.delta_review_count), reverse=True)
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
