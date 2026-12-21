"""电影数据契约、清洗、差分、导出与质量门禁测试。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from scraper.cleaner import (
    clean_record,
    clean_records,
    clean_poster_url,
    map_category,
    normalize_month,
    parse_number,
    parse_rating,
    parse_tags,
)
from scraper.diff_engine import build_snapshot_diff
from scraper.exporter import export_dataset
from scraper.models import (
    DATASET_FIELDS,
    DatasetMeta,
    MovieRecord,
    stable_movie_id,
)
from scraper.derive import (
    build_movie_url,
    default_country,
    estimate_box_office,
    estimate_wish_count,
    normalize_country,
    region_group_of,
)
from scraper.pipeline import PipelineError, run_pipeline
from scraper.seed_movies import build_records
from scraper.validate_export import validate_movies


def _raw(**overrides: object) -> dict:
    base = {
        "title": "肖申克的救赎",
        "director": "弗兰克·德拉邦特",
        "platform": "豆瓣电影",
        "regionGroup": "欧美",
        "category": "剧情",
        "tags": ["越狱", "希望", "友情"],
        "duration": 142,
        "status": "经典佳作",
        "rating": 9.7,
        "reviewCount": 3_200_000,
        "releaseMonth": "1994-10",
        "country": "美国",
    }
    base.update(overrides)
    return base


def test_stable_id_is_deterministic_and_prefixed():
    first = stable_movie_id("豆瓣电影", "霸王别姬", "陈凯歌")
    assert first == stable_movie_id("豆瓣电影", "霸王别姬", "陈凯歌")
    assert first.startswith("mv_")
    assert first != stable_movie_id("IMDb", "霸王别姬", "陈凯歌")


def test_record_fills_optional_fields_deterministically():
    record = MovieRecord.model_validate(_raw(wishCount=None, boxOffice=None, movieUrl=""))
    assert record.release_year == 1994
    assert record.wish_count == estimate_wish_count(3_200_000, 9.7, "肖申克的救赎|弗兰克·德拉邦特")
    assert record.box_office == estimate_box_office(3_200_000, 9.7, "剧情", "肖申克的救赎|弗兰克·德拉邦特")
    assert record.movie_url.startswith("https://search.douban.com/movie/")
    assert len(record.tags) >= 2


def test_tags_deduplicate_and_filter_noise():
    tags = parse_tags("越狱|越狱|热门|推荐|高分|未知|缺少|希望")
    assert tags == ["越狱", "希望"]
    record = MovieRecord.model_validate(_raw(tags=tags))
    assert record.tags == ["越狱", "希望"]


def test_poster_filter_and_url_builder():
    assert clean_poster_url("https://img.example.com/p.jpg") == "https://img.example.com/p.jpg"
    assert clean_poster_url("//img.example.com/p.jpg") == "https://img.example.com/p.jpg"
    assert clean_poster_url("https://img.example.com/default_poster.jpg") is None
    assert clean_poster_url("data:image/png;base64,xxx") is None
    assert build_movie_url("IMDb", "Dune").startswith("https://www.imdb.com/find/")


def test_numeric_parsing_and_normalizers():
    assert parse_number("128.4万") == 1_284_000
    assert parse_number("1.2亿") == 120_000_000
    assert parse_rating("4.8") == 9.6
    assert normalize_month("1994年10月") == "1994-10"
    assert normalize_month("199410") == "1994-10"
    assert normalize_country("香港") == "中国香港"
    assert region_group_of("美国") == "欧美"
    assert default_country("seed") in {"中国大陆", "美国", "日本", "英国"}
    assert map_category("动画") == "动画"
    assert map_category("unknown", "星际穿越", ["太空"]) == "科幻"


def test_clean_record_maps_legacy_aliases_and_imputes():
    raw = {
        "title": "《千与千寻》",
        "author": "宫崎骏",
        "platform": "豆瓣",
        "category": "动画",
        "tags": "奇幻、成长、宫崎骏",
        "wordCount": "125",
        "rating": "9.4",
        "readingCount": "190万",
        "publishMonth": "2001-07",
        "region": "日本",
        "status": "已完结",
    }
    record = clean_record(raw)
    assert record.title == "千与千寻"
    assert record.director == "宫崎骏"
    assert record.platform == "豆瓣电影"
    assert record.duration == 125
    assert record.review_count == 1_900_000
    assert record.status == "经典佳作"
    assert record.region_group == "日韩"
    assert record.country == "日本"
    assert record.wish_count and record.box_office


def test_clean_records_skips_invalid_and_dedupes():
    good = _raw()
    duplicate = _raw()
    bad = _raw(title="", director="")
    result = clean_records([good, duplicate, bad])
    assert result.raw_count == 3
    assert len(result.records) == 1
    assert result.duplicates == 1
    assert result.skipped == 1


def test_snapshot_diff_new_surging_dropped():
    base = MovieRecord.model_validate(_raw())
    newcomer = MovieRecord.model_validate(_raw(title="好东西", director="邵艺辉", reviewCount=520_000, status="院线热映"))
    previous = MovieRecord.model_validate(_raw(reviewCount=3_000_000))
    diff = build_snapshot_diff([base, newcomer], [previous], current_at="2026-12-20T00:00:00Z")
    assert diff.has_baseline is True
    assert diff.summary.new_count == 1
    assert diff.summary.surging_count == 1
    assert diff.surging[0].delta_review_count == 200_000
    assert diff.new_entries[0].title == "好东西"

    diff_drop = build_snapshot_diff([base], [base, newcomer])
    assert diff_drop.summary.dropped_count == 1
    assert diff_drop.dropped[0].title == "好东西"


def test_seed_dataset_contract_and_export(tmp_path: Path):
    records = build_records()
    assert len(records) >= 200
    payload = [MovieRecord.model_validate(item) for item in records]
    rows = [record.to_export_dict() for record in payload]
    assert validate_movies(rows, min_records=10) == []
    assert all(set(DATASET_FIELDS) - {"movieUrl"} <= set(row) for row in rows)
    assert all(row["releaseYear"] == int(row["releaseMonth"][:4]) for row in rows)
    assert all(row["regionGroup"] in {"华语", "欧美", "日韩", "其他地区"} for row in rows)


def test_export_and_validate_roundtrip(tmp_path: Path):
    records = [MovieRecord.model_validate(item) for item in build_records()[:12]]
    meta = {
        "generatedAt": "2026-12-20T00:00:00Z",
        "totalRecords": len(records),
        "sources": [{"sourceId": "豆瓣电影", "count": len(records)}],
    }
    dataset_meta = DatasetMeta.model_validate(meta)
    diff = build_snapshot_diff(records, records, current_at="2026-12-20T00:00:00Z")
    export_dataset(records, dataset_meta, diff, out_dir=tmp_path, sync_frontend=False)
    assert (tmp_path / "movies.json").exists()
    assert (tmp_path / "movies.csv").exists()
    assert (tmp_path / "dataset_meta.json").exists()
    assert (tmp_path / "snapshot_diff.json").exists()
    from scraper.validate_export import validate_directory

    assert validate_directory(tmp_path, min_records=10) == []


def test_pipeline_rejects_too_few_records(tmp_path: Path):
    with pytest.raises(PipelineError):
        run_pipeline([], out_dir=tmp_path, sync_frontend=False, min_records=10)


def test_pipeline_runs_with_tmp_output(tmp_path: Path):
    report = run_pipeline(out_dir=tmp_path, sync_frontend=False)
    assert report.passed >= 200
    assert (tmp_path / "movies.json").exists()
    assert report.quality_path and report.quality_path.exists()
