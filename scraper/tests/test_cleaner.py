from __future__ import annotations

import csv
import json
from datetime import date

import pytest

from scraper.cleaner import (
    clean_record,
    clean_record_with_meta,
    clean_records,
    current_month,
    map_category,
    normalize_channel,
    normalize_month,
    normalize_status,
    parse_rating,
    parse_reading_count,
    parse_tags,
    parse_word_count,
)
from scraper.exporter import export_csv, export_json, verify_export
from scraper.models import NovelRecord, stable_novel_id


def _valid_raw(**overrides: object) -> dict[str, object]:
    data: dict[str, object] = {
        "title": "《星海拾荒者》",
        "author": " 荒原信使 ",
        "platform": "番茄",
        "channel": "男生",
        "category": "末世",
        "tags": "末世|生存|群像|废土|多余标签",
        "wordCount": "128.6万字",
        "status": "连载",
        "rating": "8.7",
        "readingCount": "38.6万",
        "publishMonth": "2026/1",
    }
    data.update(overrides)
    return data


# ---------------------------------------------------------------------------
# 中文数值解析
# ---------------------------------------------------------------------------


def test_parse_word_count_variants() -> None:
    assert parse_word_count("128.4万字") == 128.4
    assert parse_word_count("850000字") == 85.0
    assert parse_word_count("50万+") == 50.0
    assert parse_word_count("1,860,000") == 186.0
    assert parse_word_count(128.6) == 128.6
    assert parse_word_count("暂无数据") is None
    assert parse_word_count(None) is None


def test_parse_reading_count_variants() -> None:
    assert parse_reading_count("1.2亿人气") == 120_000_000
    assert parse_reading_count("50万+") == 500_000
    assert parse_reading_count("1,234,567") == 1_234_567
    assert parse_reading_count("38.6万") == 386_000
    assert parse_reading_count("38.6k") == 38_600
    assert parse_reading_count("暂无数据") is None
    assert parse_reading_count("-100") is None


def test_parse_rating_supports_five_star_scale() -> None:
    assert parse_rating("4.3") == 8.6
    assert parse_rating("8.7") == 8.7
    assert parse_rating("暂无数据") is None


# ---------------------------------------------------------------------------
# 枚举 / 月份 / 标签
# ---------------------------------------------------------------------------


def test_normalize_month_formats() -> None:
    assert normalize_month("2026/1") == "2026-01"
    assert normalize_month("2026年3月") == "2026-03"
    assert normalize_month("2026.11") == "2026-11"
    assert normalize_month("202601") == "2026-01"
    assert normalize_month("2026-13") is None
    assert normalize_month("") is None


def test_status_and_channel_normalization() -> None:
    assert normalize_status("完结") == "已完结"
    assert normalize_status("ongoing") == "连载中"
    assert normalize_status("") == "连载中"
    assert normalize_channel("女生") == "女频"
    assert normalize_channel("", category="古言") == "女频"
    assert normalize_channel("", category="玄幻") == "男频"
    assert normalize_channel("", category="历史架空") == "男频"


def test_category_mapping_uses_keywords() -> None:
    assert map_category("仙侠") == "玄幻"
    assert map_category("") == "其他"
    assert map_category("", title="我在末世养猫", tags=["末世"]) == "末世科幻"
    assert map_category("未知分类", title="春闱后我嫁了探花郎") == "古言"


def test_tags_support_pipe_comma_slash_and_python_list() -> None:
    assert parse_tags("都市, 暴富 | 都市|爽文；") == ["都市", "暴富", "爽文"]
    assert parse_tags("系统/群像;智斗") == ["系统", "群像", "智斗"]
    assert parse_tags("['玄幻', '系统']") == ["玄幻", "系统"]
    assert parse_tags('["群像", "智斗"]') == ["群像", "智斗"]
    assert parse_tags(["系统", "系统", "群像"]) == ["系统", "群像"]
    assert parse_tags("玄幻|榜单缺少作者|热门|书荒推荐|精品完本|连载中|未知|暂无") == ["玄幻"]
    assert parse_tags("网文|其他|小说|修仙") == ["修仙"]
    assert parse_tags("") == []


def test_stable_id_matches_frontend_vector() -> None:
    assert stable_novel_id("番茄小说", "星海拾荒者", "荒原信使") == "nv_oak2gz"


# ---------------------------------------------------------------------------
# 单条清洗 / 缺失补全 / 去重
# ---------------------------------------------------------------------------


def test_clean_record_normalizes_all_fields() -> None:
    record = clean_record(_valid_raw())

    assert record.title == "星海拾荒者"
    assert record.author == "荒原信使"
    assert record.platform == "番茄小说"
    assert record.channel == "男频"
    assert record.category == "末世科幻"
    assert record.status == "连载中"
    assert record.word_count == 128.6
    assert record.reading_count == 386000
    assert record.publish_month == "2026-01"
    assert 2 <= len(record.tags) <= 4
    assert record.id.startswith("nv_")


def test_clean_record_pads_tags_to_two() -> None:
    record = clean_record(_valid_raw(tags="末世"))
    assert len(record.tags) >= 2
    assert not any("推荐" in tag or "热门" in tag for tag in record.tags)


def test_clean_record_neutral_fallback_drops_noise_tags() -> None:
    record = clean_record(_valid_raw(tags="榜单缺少作者|热门|推荐"))
    assert record.tags == ["末世科幻", "末世"]


def test_missing_rating_is_imputed_with_meta() -> None:
    record, imputed = clean_record_with_meta(_valid_raw(rating="暂无数据"))
    assert record.rating == 7.8
    assert "rating" in imputed


def test_missing_month_falls_back_to_current_month() -> None:
    record, imputed = clean_record_with_meta(_valid_raw(publishMonth=""))
    assert record.publish_month == current_month()
    assert record.publish_month == date.today().strftime("%Y-%m")
    assert "publishMonth" in imputed


@pytest.mark.parametrize(
    "overrides",
    [
        {"wordCount": "800万字"},
        {"rating": "11"},
        {"readingCount": "200"},
        {"publishMonth": "2026-13"},
        {"author": ""},
        {"title": "《》"},
        {"wordCount": "暂无数据"},
    ],
)
def test_clean_record_rejects_invalid(overrides: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        clean_record(_valid_raw(**overrides))


def test_clean_records_dedupes_by_platform_title_author() -> None:
    duplicate = _valid_raw(id="different-id", wordCount="90万字")
    result = clean_records([_valid_raw(), _valid_raw(title="", author=""), duplicate])

    assert result.raw_count == 3
    assert len(result.records) == 1
    assert result.skipped == 1
    assert result.duplicates == 1
    assert result.total == 3
    assert any("重复" in message for message in result.errors)
    assert result.reason_counts["重复记录（platform+title+author）"] == 1


def test_clean_records_tracks_imputations() -> None:
    result = clean_records([_valid_raw(rating="暂无数据", publishMonth="")])

    assert result.imputed["rating"] == 1
    assert result.imputed["publishMonth"] == 1
    assert result.records[0].rating == 7.8


# ---------------------------------------------------------------------------
# 导出契约
# ---------------------------------------------------------------------------


def test_csv_and_json_export_contract(tmp_path) -> None:
    record = clean_record(_valid_raw())
    csv_path = export_csv([record], tmp_path / "novels.csv")
    json_path = export_json([record], tmp_path / "novels.json")

    raw_bytes = csv_path.read_bytes()
    assert raw_bytes.startswith(b"\xef\xbb\xbf"), "CSV 必须带 UTF-8 BOM"

    with csv_path.open("r", encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 1
    assert rows[0]["tags"] == "末世|生存|群像|废土"
    assert rows[0]["wordCount"] == "128.6"

    payload = json.loads(json_path.read_text(encoding="utf-8"))
    assert set(payload[0]) == {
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
        "subscriptions",
        "monthlyTickets",
        "region",
        "bookUrl",
    }
    verify_export(json_path, expected=1)


def test_novel_record_accepts_camel_and_snake_keys() -> None:
    record = NovelRecord.model_validate(
        {
            "title": "测试之书",
            "author": "测试者",
            "platform": "番茄小说",
            "channel": "男频",
            "category": "玄幻",
            "tags": ["热血", "升级流"],
            "word_count": 66.6,
            "status": "连载中",
            "rating": 8.1,
            "reading_count": 120000,
            "publish_month": "2026-02",
        }
    )

    dumped = record.to_export_dict()
    assert dumped["wordCount"] == 66.6
    assert dumped["readingCount"] == 120000
    assert dumped["publishMonth"] == "2026-02"
