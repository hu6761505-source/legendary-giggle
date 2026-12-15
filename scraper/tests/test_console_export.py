from __future__ import annotations

import json
import socket
from pathlib import Path

import pytest

from scraper.adapters.console_export import (
    ConsoleExportAdapter,
    platform_from_filename,
)
from scraper.adapters.registry import adapter_registry
from scraper.cleaner import clean_records
from scraper.config import FIXTURES_DIR
from scraper.main import main as cli_main
from scraper.pipeline import run_pipeline
from scraper.storage import LayeredStorage

FIXTURE_CSV = FIXTURES_DIR / "novels_番茄小说_2026-12-15.csv"

HEADER = [
    "id",
    "title",
    "author",
    "platform",
    "channel",
    "category",
    "tags",
    "wordCount",
    "status",
    "rating",
    "readingCount",
    "publishMonth",
]


def _write_csv(
    path: Path,
    header: list[str],
    rows: list[list[object]],
    bom: bool = True,
) -> Path:
    lines = [",".join(header)] + [",".join(str(value) for value in row) for row in rows]
    data = ("\r\n".join(lines) + "\r\n").encode("utf-8")
    path.write_bytes((b"\xef\xbb\xbf" + data) if bom else data)
    return path


def _row(index: int, **overrides: object) -> list[object]:
    base: dict[str, object] = {
        "id": f"nov_{index:08x}",
        "title": f"测试作品{index}",
        "author": "测试作者",
        "platform": "番茄小说",
        "channel": "男频",
        "category": "玄幻",
        "tags": "系统|无敌流",
        "wordCount": 88.0 + index,
        "status": "连载中",
        "rating": 8.5,
        "readingCount": 100000 + index * 1000,
        "publishMonth": "2026-05",
    }
    base.update(overrides)
    return [base[name] for name in HEADER]


# ---------------------------------------------------------------------------
# 注册中心
# ---------------------------------------------------------------------------


def test_source_registered_with_aliases() -> None:
    spec = adapter_registry.get("console_export")
    assert spec is not None
    assert spec.source_id == "console_export"
    for alias in ("console", "browser_csv", "manual_csv"):
        assert adapter_registry.get(alias) is spec
    assert "console_export" in adapter_registry.available()


def test_platform_from_filename_variants() -> None:
    assert platform_from_filename("novels_番茄小说_2026-12-15.csv") == "番茄小说"
    assert platform_from_filename("novels_晋江文学城.csv") == "晋江文学城"
    assert platform_from_filename("sample_third_party.csv") == ""


# ---------------------------------------------------------------------------
# 平台名解析优先级
# ---------------------------------------------------------------------------


def test_platform_inferred_from_filename(tmp_path: Path) -> None:
    csv_path = _write_csv(
        tmp_path / "novels_七猫免费小说_2026-12-15.csv",
        [name for name in HEADER if name != "platform"],
        [
            [
                value
                for name, value in zip(HEADER, _row(1, **{"platform": ""}))
                if name != "platform"
            ]
        ],
    )
    adapter = ConsoleExportAdapter(csv_path)
    storage = LayeredStorage(tmp_path / "pipeline")
    drafts = adapter.parse_raw(adapter.fetch_raw(storage))

    assert len(drafts) == 1
    assert drafts[0].platform == "七猫免费小说"


def test_default_platform_beats_filename(tmp_path: Path) -> None:
    csv_path = _write_csv(
        tmp_path / "novels_番茄小说_2026-12-15.csv",
        [name for name in HEADER if name != "platform"],
        [
            [
                value
                for name, value in zip(HEADER, _row(2, **{"platform": ""}))
                if name != "platform"
            ]
        ],
    )
    adapter = ConsoleExportAdapter(csv_path, default_platform="起点中文网")
    storage = LayeredStorage(tmp_path / "pipeline")
    drafts = adapter.parse_raw(adapter.fetch_raw(storage))

    assert drafts[0].platform == "起点中文网"


# ---------------------------------------------------------------------------
# raw 快照与离线解析
# ---------------------------------------------------------------------------


def test_fetch_raw_writes_manifest_with_sha256(tmp_path: Path) -> None:
    adapter = ConsoleExportAdapter(FIXTURE_CSV)
    storage = LayeredStorage(tmp_path / "pipeline")
    artifact = adapter.fetch_raw(storage)

    manifest = Path(artifact.path) / "manifest.json"
    assert manifest.exists()
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    assert payload["sourceId"] == "console_export"
    assert payload["files"] == [FIXTURE_CSV.name]
    assert len(payload["sha256"]) == 64
    assert payload["options"]["path"].endswith(FIXTURE_CSV.name)
    assert (Path(artifact.path) / FIXTURE_CSV.name).exists()


def test_parse_raw_strips_bom_and_splits_pipe_tags(tmp_path: Path) -> None:
    adapter = ConsoleExportAdapter(FIXTURE_CSV)
    storage = LayeredStorage(tmp_path / "pipeline")
    drafts = adapter.parse_raw(adapter.fetch_raw(storage))

    assert len(drafts) == 6
    assert drafts[0].title == "开局签到荒古圣体"
    assert not drafts[0].title.startswith("\ufeff")
    assert drafts[0].tags == "系统|无敌流|爽文"

    records = clean_records(drafts, ["console_export"] * len(drafts)).records
    assert len(records) == 6
    assert records[0].tags[:3] == ["系统", "无敌流", "爽文"]
    assert {record.platform for record in records} == {"番茄小说"}


def test_parse_raw_is_offline(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class _BlockedSocket(socket.socket):
        def __init__(self, *args: object, **kwargs: object) -> None:
            raise AssertionError("parse_raw 严禁发起网络请求")

    monkeypatch.setattr(socket, "socket", _BlockedSocket)

    adapter = ConsoleExportAdapter(FIXTURE_CSV)
    storage = LayeredStorage(tmp_path / "pipeline")
    drafts = adapter.parse_raw(adapter.fetch_raw(storage))
    assert len(drafts) == 6


def test_from_artifact_restores_options(tmp_path: Path) -> None:
    adapter = ConsoleExportAdapter(FIXTURE_CSV, default_platform="起点中文网", channel="男频")
    storage = LayeredStorage(tmp_path / "pipeline")
    artifact = adapter.fetch_raw(storage)

    restored = ConsoleExportAdapter.from_artifact(artifact)
    assert restored.default_platform == "起点中文网"
    assert restored.channel == "男频"
    assert restored.parse_raw(artifact)[0].platform == "番茄小说"


# ---------------------------------------------------------------------------
# 管道与 CLI 集成
# ---------------------------------------------------------------------------


def test_pipeline_roundtrip_produces_snapshot_diff(tmp_path: Path) -> None:
    storage = LayeredStorage(tmp_path / "pipeline")
    export_dir = tmp_path / "exported"

    titles = [
        ("开局签到荒古圣体", "老鹰吃小鸡", "男频", 856000),
        ("我在废土捡属性", "黑山老鬼", "男频", 412000),
        ("惊！我的影子会说话", "一只大榴莲", "男频", 233000),
        ("侯门嫡女掌家日常", "夜微凉", "女频", 671000),
        ("副本通关后我成了管理员", "会说话的肘子", "男频", 1024000),
        ("二次元室友有点怪", "猫猫头", "女频", 61000),
    ]
    first_path = tmp_path / "novels_番茄小说_2026-12-15.csv"
    _write_csv(
        first_path,
        HEADER,
        [
            _row(
                index,
                title=title,
                author=author,
                channel=channel,
                readingCount=reading,
            )
            for index, (title, author, channel, reading) in enumerate(titles, start=1)
        ],
    )

    first = run_pipeline(
        [ConsoleExportAdapter(first_path)],
        export_dir=export_dir,
        storage=storage,
        min_records=3,
    )
    assert first.passed == 6
    assert first.snapshot.has_baseline is False

    second_path = tmp_path / "novels_番茄小说_2026-12-16.csv"
    _write_csv(
        second_path,
        HEADER,
        [
            _row(
                index,
                title=title,
                author=author,
                channel=channel,
                readingCount=1_100_000 if index == 1 else reading,
            )
            for index, (title, author, channel, reading) in enumerate(titles, start=1)
        ],
    )

    second = run_pipeline(
        [ConsoleExportAdapter(second_path)],
        export_dir=export_dir,
        storage=storage,
        min_records=3,
    )
    assert second.snapshot.has_baseline is True
    assert second.snapshot.surging, "热度上涨应产出飙升条目"
    assert second.snapshot.summary.retained_count == 6
    assert (export_dir / "novels.json").exists()
    assert (export_dir / "snapshot_diff.json").exists()


def test_cli_run_console_export(tmp_path: Path) -> None:
    exit_code = cli_main(
        [
            "run",
            "--source",
            "console_export",
            "--input",
            str(FIXTURE_CSV),
            "--pipeline-dir",
            str(tmp_path / "pipeline"),
            "--output-dir",
            str(tmp_path / "exported"),
            "--min-records",
            "3",
            "--no-baseline",
        ]
    )
    assert exit_code == 0
    exported = json.loads((tmp_path / "exported" / "novels.json").read_text(encoding="utf-8"))
    assert len(exported) == 6
    assert exported[0]["platform"] == "番茄小说"
