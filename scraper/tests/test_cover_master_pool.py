from __future__ import annotations

import json

from scraper import exporter
from scraper.adapters.six_platforms import PAGE_CONFIGS, SixPlatformsAdapter, parse_sfacg_home
from scraper.cleaner import clean_cover_url, clean_record
from scraper.master_pool import MasterPool
from scraper.models import DatasetMeta, DatasetSourceCount, SnapshotDiff
from scraper.validate_export import validate_export_dir, validate_frontend_sync


def _record(**overrides):
    raw = {
        "title": "封面测试",
        "author": "作者",
        "platform": "番茄小说",
        "channel": "男频",
        "category": "玄幻",
        "tags": ["热血", "升级流"],
        "wordCount": 100,
        "rating": 8.8,
        "readingCount": 100000,
        "publishMonth": "2026-01",
    }
    raw.update(overrides)
    return clean_record(raw)


def test_cover_cleaning_rules() -> None:
    assert clean_cover_url("//img.example.com/a.jpg") == "https://img.example.com/a.jpg"
    assert clean_cover_url("https://img.example.com/Default.jpg") is None
    assert clean_cover_url("https://img.example.com/no_cover.jpg") is None
    assert clean_cover_url("data:image/png;base64,abc") is None
    assert clean_cover_url("ftp://img.example.com/a.jpg") is None
    assert clean_cover_url("") is None


def test_master_pool_accumulates_and_preserves_cover(tmp_path) -> None:
    path = tmp_path / "master_pool.jsonl"
    pool = MasterPool(path)
    pool.load_pool()
    covered = _record(coverUrl="https://img.example.com/book.jpg")
    assert pool.upsert([covered]) == (1, 0)
    pool.save_pool()

    second = MasterPool(path)
    second.load_pool()
    updated = _record(readingCount=120000, coverUrl="")
    assert second.upsert([updated, _record(title="新增作品")]) == (1, 1)
    second.save_pool()

    third = MasterPool(path)
    records = third.load_pool()
    assert len(records) == 2
    current = next(record for record in records if record.title == "封面测试")
    assert current.reading_count == 120000
    assert current.cover_url == "https://img.example.com/book.jpg"


def test_public_export_omits_default_url_and_keeps_cover(tmp_path, monkeypatch) -> None:
    public = tmp_path / "public"
    monkeypatch.setattr(exporter, "FRONTEND_DATA_DIR", public)
    monkeypatch.setattr(exporter, "BUILTIN_FALLBACK_PATH", tmp_path / "src" / "fallback_novels.json")
    record = _record(coverUrl="https://img.example.com/book.jpg")
    exported = tmp_path / "exported"
    meta = DatasetMeta(
        generated_at="2026-12-16T00:00:00+00:00",
        total_records=1,
        sources=[DatasetSourceCount(source_id="test", count=1)],
    )
    diff = SnapshotDiff(has_baseline=False, current_at="2026-12-16T00:00:00+00:00")
    exporter.export_dataset([record], meta, diff, out_dir=exported, sync_frontend=True)

    public_rows = json.loads((public / "novels.json").read_text(encoding="utf-8"))
    assert public_rows[0]["coverUrl"] == "https://img.example.com/book.jpg"
    assert "bookUrl" not in public_rows[0]
    assert len(json.loads((public / "fallback_novels.json").read_text(encoding="utf-8"))) == 1
    assert validate_frontend_sync(exported, public) == []
    assert validate_export_dir(exported, min_records=1) == []


def test_sfacg_public_rankings_and_list_pagination() -> None:
    html = """
    <div class="tab"><div class="common-title"><span class="main-title">轻小说热榜</span></div>
      <a href="/Novel/101/"><img data-src="//img.example.com/hot.jpg" alt="热读作品"></a>
      <a href="/Novel/101/">热读作品</a></div>
    <div class="tab"><div class="common-title"><span class="main-title">VIP热销榜</span></div>
      <a href="/Novel/102/">畅销作品</a></div>
    <div class="tab"><div class="common-title"><span class="main-title">新书榜</span></div>
      <a href="/Novel/103/">新书作品</a></div>
    """
    rows = parse_sfacg_home(html)
    assert [(row["title"], row["rankLabel"]) for row in rows] == [
        ("热读作品", "热读榜"),
        ("畅销作品", "畅销榜"),
        ("新书作品", "新书榜"),
    ]

    specs = {spec.slug: spec for spec in PAGE_CONFIGS["sfacg"]}
    assert specs["finished"].url.endswith("?if=1")
    assert specs["cat21_finished"].url.endswith("?tid=21&if=1")
    assert SixPlatformsAdapter._page_url("sfacg", specs["finished"], 2).endswith(
        "?if=1&PageIndex=2"
    )
    assert SixPlatformsAdapter._page_url("sfacg", specs["all"], 2).endswith(
        "?PageIndex=2"
    )
