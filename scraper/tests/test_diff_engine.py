from __future__ import annotations

from scraper.config import SNAPSHOT_TOP_N
from scraper.diff_engine import build_snapshot_diff
from scraper.models import NovelRecord


def make_record(
    novel_id: str,
    reading: int,
    title: str | None = None,
    rating: float = 8.0,
) -> NovelRecord:
    return NovelRecord(
        id=novel_id,
        title=title or f"作品{novel_id}",
        author=f"作者{novel_id}",
        platform="起点中文网",
        channel="男频",
        category="玄幻",
        tags=["热血", "升级流"],
        wordCount=120.0,
        status="连载中",
        rating=rating,
        readingCount=reading,
        publishMonth="2026-01",
    )


def test_first_run_has_no_baseline() -> None:
    diff = build_snapshot_diff(
        [make_record("a", 100_000)],
        previous=None,
        current_at="2026-12-14T08:00:00+00:00",
    )

    assert diff.has_baseline is False
    assert diff.baseline_at is None
    assert diff.current_at == "2026-12-14T08:00:00+00:00"
    assert diff.summary.new_count == 0
    assert diff.summary.surging_count == 0
    assert diff.summary.dropped_count == 0
    assert diff.summary.retained_count == 0
    assert diff.new_entries == []
    assert diff.surging == []
    assert diff.dropped == []


def test_diff_detects_new_surging_and_dropped() -> None:
    previous = [
        make_record("a", 100_000),
        make_record("b", 200_000),
        make_record("c", 300_000),
        make_record("d", 50_000),
    ]
    current = [
        make_record("a", 400_000),
        make_record("b", 150_000),
        make_record("c", 250_000),
        make_record("e", 80_000),
    ]

    diff = build_snapshot_diff(
        current,
        previous,
        current_at="2026-12-14T08:00:00+00:00",
        baseline_at="2026-12-13T08:00:00+00:00",
    )

    assert diff.has_baseline is True
    assert diff.baseline_at == "2026-12-13T08:00:00+00:00"

    assert [item.id for item in diff.new_entries] == ["e"]
    new_item = diff.new_entries[0]
    assert new_item.change_type == "new_entry"
    assert new_item.previous_reading_count == 0
    assert new_item.delta_reading_count == 80_000
    assert new_item.delta_percent == 100.0
    assert new_item.previous_rank is None
    assert new_item.current_rank == 4
    assert new_item.rank_delta == 0

    assert [item.id for item in diff.dropped] == ["d"]
    dropped = diff.dropped[0]
    assert dropped.change_type == "dropped"
    assert dropped.current_reading_count == 0
    assert dropped.delta_reading_count == -50_000
    assert dropped.delta_percent == -100.0
    assert dropped.current_rank is None
    assert dropped.previous_rank == 4

    # 只有 a 为正增长（100k → 400k）
    assert [item.id for item in diff.surging] == ["a"]
    surging = diff.surging[0]
    assert surging.delta_reading_count == 300_000
    assert surging.delta_percent == 300.0
    assert surging.previous_rank == 3
    assert surging.current_rank == 1
    assert surging.rank_delta == 2

    assert diff.summary.new_count == 1
    assert diff.summary.surging_count == 1
    assert diff.summary.dropped_count == 1
    assert diff.summary.retained_count == 3


def test_surging_sorted_by_growth_and_capped() -> None:
    previous = [make_record(f"n{i}", 100_000) for i in range(SNAPSHOT_TOP_N + 10)]
    current = [
        make_record(f"n{i}", 100_000 + (i + 1) * 10_000) for i in range(SNAPSHOT_TOP_N + 10)
    ]

    diff = build_snapshot_diff(
        current,
        previous,
        current_at="2026-12-14T08:00:00+00:00",
        top_n=SNAPSHOT_TOP_N,
    )

    assert diff.summary.surging_count == SNAPSHOT_TOP_N
    assert len(diff.surging) == SNAPSHOT_TOP_N
    percentages = [item.delta_percent for item in diff.surging]
    assert percentages == sorted(percentages, reverse=True)
    # 增长最强的是编号最大的作品
    assert diff.surging[0].id == f"n{SNAPSHOT_TOP_N + 9}"
    assert diff.summary.retained_count == SNAPSHOT_TOP_N + 10
