from __future__ import annotations

import json
from pathlib import Path

from scraper.adapters.local_html import LocalHtmlAdapter
from scraper.pipeline import run_pipeline
from scraper.storage import LayeredStorage
from scraper.validate_export import validate_export_dir

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "sample_ranking.html"


def _adapter() -> LocalHtmlAdapter:
    return LocalHtmlAdapter(FIXTURE, platform="起点中文网", channel="男频")


def test_pipeline_writes_layers_and_exports(tmp_path: Path) -> None:
    storage = LayeredStorage(tmp_path / "pipeline")
    exported = tmp_path / "exported"
    adapter = _adapter()

    report = run_pipeline(
        [adapter],
        export_dir=exported,
        storage=storage,
        current_at="2026-12-14T08:00:00+00:00",
        min_records=1,
    )

    # raw 层：带时间戳的原始文件快照 + manifest.json（含路径与 SHA-256）
    raw_dirs = list((storage.raw_dir / "local_html").iterdir())
    assert len(raw_dirs) == 1
    assert raw_dirs[0].name == "20261214_080000"
    assert (raw_dirs[0] / "source.html").exists()
    manifest = json.loads((raw_dirs[0] / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["sourceId"] == "local_html"
    assert manifest["capturedAt"] == "2026-12-14T08:00:00+00:00"
    assert manifest["path"] == str(raw_dirs[0].resolve())
    assert manifest["files"] == ["source.html"]
    assert len(manifest["sha256"]) == 64

    # processed 层：本期 merged + 基线 + 质量报告
    assert (storage.processed_dir / "merged_processed.jsonl").exists()
    assert (storage.processed_dir / "prev_processed.jsonl").exists()
    assert (storage.processed_dir / "quality_report.json").exists()

    # exported 层：四件套齐全
    for name in ("novels.json", "novels.csv", "dataset_meta.json", "snapshot_diff.json"):
        assert (exported / name).exists(), name

    assert report.passed > 0
    assert report.snapshot.has_baseline is False
    assert report.meta.total_records == report.passed

    errors = validate_export_dir(exported, min_records=1)
    assert errors == []


def test_second_run_uses_baseline_and_rotates(tmp_path: Path) -> None:
    storage = LayeredStorage(tmp_path / "pipeline")
    exported = tmp_path / "exported"

    first = run_pipeline(
        [_adapter()],
        export_dir=exported,
        storage=storage,
        current_at="2026-12-13T08:00:00+00:00",
        min_records=1,
    )
    assert first.snapshot.has_baseline is False

    second = run_pipeline(
        [_adapter()],
        export_dir=exported,
        storage=storage,
        current_at="2026-12-14T08:00:00+00:00",
        min_records=1,
    )

    assert second.snapshot.has_baseline is True
    assert second.snapshot.baseline_at == "2026-12-13T08:00:00+00:00"
    # 两期数据完全相同：无新增 / 无掉榜 / 无飙升，全部留存
    assert second.snapshot.summary.new_count == 0
    assert second.snapshot.summary.surging_count == 0
    assert second.snapshot.summary.dropped_count == 0
    assert second.snapshot.summary.retained_count == second.passed

    assert validate_export_dir(exported, min_records=1) == []


def test_repeated_identical_run_does_not_overwrite_baseline(tmp_path: Path) -> None:
    storage = LayeredStorage(tmp_path / "pipeline")
    exported = tmp_path / "exported"

    run_pipeline(
        [_adapter()],
        export_dir=exported,
        storage=storage,
        current_at="2026-12-12T08:00:00+00:00",
        min_records=1,
    )
    merged = storage.processed_dir / "merged_processed.jsonl"
    previous = storage.processed_dir / "prev_processed.jsonl"
    first_snapshot = merged.read_bytes()

    # 第二期：改写一条评分，制造真实差异
    changed_html = FIXTURE.read_text(encoding="utf-8").replace(">8.4<", ">9.4<")
    changed_path = tmp_path / "changed_ranking.html"
    changed_path.write_text(changed_html, encoding="utf-8")
    changed_adapter = LocalHtmlAdapter(changed_path, platform="起点中文网", channel="男频")

    second = run_pipeline(
        [changed_adapter],
        export_dir=exported,
        storage=storage,
        current_at="2026-12-13T08:00:00+00:00",
        min_records=1,
    )
    assert second.snapshot.baseline_at == "2026-12-12T08:00:00+00:00"
    assert merged.read_bytes() != first_snapshot
    second_snapshot = merged.read_bytes()
    baseline_after_change = previous.read_bytes()
    assert baseline_after_change == second_snapshot

    # 重复跑同一份第二期数据：内容未变，基线不应被覆盖
    third = run_pipeline(
        [changed_adapter],
        export_dir=exported,
        storage=storage,
        current_at="2026-12-14T08:00:00+00:00",
        min_records=1,
    )
    assert third.snapshot.has_baseline is True
    assert third.snapshot.summary.retained_count == third.passed
    assert previous.read_bytes() == baseline_after_change
    assert merged.read_bytes() == second_snapshot


def test_quality_gate_rejects_too_few_records(tmp_path: Path) -> None:
    storage = LayeredStorage(tmp_path / "pipeline")

    try:
        run_pipeline(
            [_adapter()],
            export_dir=tmp_path / "exported",
            storage=storage,
            min_records=10_000,
        )
    except ValueError as error:
        assert "质量门禁" in str(error)
    else:  # pragma: no cover - 门禁失效时才执行
        raise AssertionError("应当触发质量门禁")
