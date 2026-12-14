"""质量门禁单元测试：12 字段契约、数值范围、元信息、两期差分与前端一致性。"""

from __future__ import annotations

import json
from pathlib import Path

from scraper.exporter import export_dataset
from scraper.models import DatasetMeta, DatasetSourceCount, NovelRecord, SnapshotDiff
from scraper.validate_export import validate_export_dir

CURRENT_AT = "2026-12-14T00:00:00+00:00"


def build_records(count: int = 10) -> list[NovelRecord]:
    return [
        NovelRecord(
            title=f"测试作品{index}",
            author=f"作者{index}",
            platform="起点中文网",
            channel="男频",
            category="玄幻",
            tags=["热血", "升级流"],
            wordCount=120.5,
            status="连载中",
            rating=8.2,
            readingCount=100_000 + index * 1_000,
            publishMonth="2026-01",
        )
        for index in range(count)
    ]


def write_dataset(directory: Path, count: int = 10) -> list[NovelRecord]:
    records = build_records(count)
    meta = DatasetMeta(
        generated_at=CURRENT_AT,
        total_records=count,
        sources=[DatasetSourceCount(source_id="test_source", count=count)],
    )
    snapshot = SnapshotDiff(has_baseline=False, baseline_at=None, current_at=CURRENT_AT)
    export_dataset(records, meta, snapshot, out_dir=directory)
    return records


def patch_json(path: Path, mutate) -> None:
    payload = json.loads(path.read_text(encoding="utf-8"))
    mutate(payload)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def test_valid_export_passes(tmp_path: Path) -> None:
    write_dataset(tmp_path)
    assert validate_export_dir(tmp_path, min_records=10) == []


def test_cold_start_snapshot_is_valid(tmp_path: Path) -> None:
    write_dataset(tmp_path)
    snapshot = json.loads((tmp_path / "snapshot_diff.json").read_text(encoding="utf-8"))
    assert snapshot["hasBaseline"] is False
    assert snapshot["baselineAt"] is None
    assert snapshot["newEntries"] == []
    assert validate_export_dir(tmp_path, min_records=10) == []


def test_min_records_gate(tmp_path: Path) -> None:
    write_dataset(tmp_path, count=3)
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("低于质量下限" in message for message in errors)


def test_missing_and_extra_fields_are_rejected(tmp_path: Path) -> None:
    write_dataset(tmp_path)

    def drop_field(rows: list[dict]) -> None:
        rows[0].pop("publishMonth")

    def add_field(rows: list[dict]) -> None:
        rows[1]["unexpected"] = "x"

    patch_json(tmp_path / "novels.json", drop_field)
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("缺少字段" in message for message in errors)

    write_dataset(tmp_path)
    patch_json(tmp_path / "novels.json", add_field)
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("多余字段" in message for message in errors)


def test_out_of_range_values_are_rejected(tmp_path: Path) -> None:
    write_dataset(tmp_path)

    def break_values(rows: list[dict]) -> None:
        rows[0]["rating"] = 12.0
        rows[1]["wordCount"] = 999.0
        rows[2]["readingCount"] = 100

    patch_json(tmp_path / "novels.json", break_values)
    errors = validate_export_dir(tmp_path, min_records=10)
    joined = " ".join(errors)
    assert "rating" in joined
    assert "wordCount" in joined
    assert "readingCount" in joined


def test_meta_totals_must_match_records(tmp_path: Path) -> None:
    write_dataset(tmp_path)

    def break_meta(meta: dict) -> None:
        meta["totalRecords"] = 999
        meta["sources"][0]["count"] = 1

    patch_json(tmp_path / "dataset_meta.json", break_meta)
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("totalRecords" in message for message in errors)
    assert any("计数合计" in message for message in errors)


def test_snapshot_summary_must_match_lists(tmp_path: Path) -> None:
    write_dataset(tmp_path)

    def break_summary(snapshot: dict) -> None:
        snapshot["hasBaseline"] = True
        snapshot["baselineAt"] = "2026-12-13T00:00:00+00:00"
        snapshot["summary"]["surgingCount"] = 1

    patch_json(tmp_path / "snapshot_diff.json", break_summary)
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("surgingCount" in message for message in errors)


def test_snapshot_item_math_must_be_consistent(tmp_path: Path) -> None:
    records = write_dataset(tmp_path)
    item = {
        "id": records[0].id,
        "title": records[0].title,
        "author": records[0].author,
        "platform": records[0].platform,
        "channel": records[0].channel,
        "category": records[0].category,
        "changeType": "surging",
        "currentReadingCount": 110_000,
        "previousReadingCount": 100_000,
        "deltaReadingCount": 10_000,
        "deltaPercent": 10.0,
        "currentRank": 1,
        "previousRank": 2,
        "rankDelta": 1,
    }

    def add_valid_item(snapshot: dict) -> None:
        snapshot["hasBaseline"] = True
        snapshot["baselineAt"] = "2026-12-13T00:00:00+00:00"
        snapshot["summary"]["surgingCount"] = 1
        snapshot["surging"] = [item]

    patch_json(tmp_path / "snapshot_diff.json", add_valid_item)
    assert validate_export_dir(tmp_path, min_records=10) == []

    def break_delta(snapshot: dict) -> None:
        snapshot["surging"][0]["deltaReadingCount"] = 9_999

    patch_json(tmp_path / "snapshot_diff.json", break_delta)
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("deltaReadingCount" in message for message in errors)


def test_csv_requires_bom(tmp_path: Path) -> None:
    write_dataset(tmp_path)
    csv_path = tmp_path / "novels.csv"
    csv_path.write_bytes(csv_path.read_bytes()[3:])
    errors = validate_export_dir(tmp_path, min_records=10)
    assert any("BOM" in message for message in errors)


def test_frontend_consistency_check(tmp_path: Path) -> None:
    exported = tmp_path / "exported"
    frontend = tmp_path / "frontend"
    write_dataset(exported)
    frontend.mkdir()

    errors = validate_export_dir(
        exported, min_records=10, check_frontend=True, frontend_dir=frontend
    )
    assert any("前端内置数据缺失" in message for message in errors)

    (frontend / "novels.json").write_bytes((exported / "novels.json").read_bytes())
    assert (
        validate_export_dir(exported, min_records=10, check_frontend=True, frontend_dir=frontend)
        == []
    )

    (frontend / "novels.json").write_text("[]", encoding="utf-8")
    errors = validate_export_dir(
        exported, min_records=10, check_frontend=True, frontend_dir=frontend
    )
    assert any("不一致" in message for message in errors)
