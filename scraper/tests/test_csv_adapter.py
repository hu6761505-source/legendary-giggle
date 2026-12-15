from __future__ import annotations

import json
import os
from pathlib import Path

from scraper.adapters.local_html import LocalHtmlAdapter
from scraper.adapters.public_ranking import PublicRankingAdapter
from scraper.adapters.registry import adapter_registry, list_adapters
from scraper.adapters.third_party_csv import (
    ThirdPartyCsvAdapter,
    build_header_mapping,
    decode_csv_bytes,
    normalize_header,
)
from scraper.cleaner import clean_records, current_month
from scraper.config import FIXTURES_DIR, MIN_EXPORT_RECORDS
from scraper.exporter import export_all, verify_export
from scraper.main import main as cli_main
from scraper.models import NovelRecord
from scraper.storage import LayeredStorage
from scraper.validate_export import validate_frontend_sync

FIXTURE_CSV = FIXTURES_DIR / "sample_third_party.csv"
FIXTURE_HTML = FIXTURES_DIR / "sample_ranking.html"


def _drafts(adapter, tmp_path: Path):
    """fetch_raw（落盘 raw 快照）+ parse_raw（纯离线解析）。"""
    storage = LayeredStorage(tmp_path / "pipeline")
    artifact = adapter.fetch_raw(storage)
    return adapter.parse_raw(artifact)


# ---------------------------------------------------------------------------
# 表头映射与编码
# ---------------------------------------------------------------------------


def test_normalize_header_removes_noise() -> None:
    assert normalize_header(" Word_Count ") == "wordcount"
    assert normalize_header("字数(万字)") == "字数万字"
    assert normalize_header("  Book Name ") == "bookname"


def test_build_header_mapping_supports_chinese_and_english_aliases() -> None:
    mapping = build_header_mapping(
        [
            "书籍名称",
            "作者",
            "平台",
            "频道",
            "分类",
            "标签",
            "字数",
            "状态",
            "评分",
            "阅读量",
            "上架时间",
            "无关列",
        ]
    )
    # “书籍名称”不在默认别名中，仅能通过 --column-map 映射
    assert "书籍名称" not in mapping
    assert mapping["作者"] == "author"
    assert mapping["阅读量"] == "readingCount"
    assert mapping["上架时间"] == "publishMonth"
    assert "无关列" not in mapping


def test_build_header_mapping_custom_column_map_both_forms() -> None:
    direct = build_header_mapping(["书籍名称", "words"], {"书籍名称": "title"})
    assert direct["书籍名称"] == "title"
    assert direct["words"] == "wordCount"

    aliases = build_header_mapping(["book", "writer"], {"title": ["book"]})
    assert aliases["book"] == "title"
    assert aliases["writer"] == "author"


def test_decode_csv_bytes_falls_back_to_gb18030() -> None:
    text = "书名,作者\n测试之书,作者甲\n"
    decoded, encoding = decode_csv_bytes(text.encode("gb18030"))
    assert "测试之书" in decoded
    assert encoding in {"gb18030", "gbk"}

    utf8_text, utf8_encoding = decode_csv_bytes(text.encode("utf-8-sig"))
    assert utf8_text == text
    assert utf8_encoding == "utf-8-sig"


# ---------------------------------------------------------------------------
# 适配器注册中心
# ---------------------------------------------------------------------------


def test_register_adapter_auto_discovers_builtin_sources() -> None:
    assert set(list_adapters()) == {
        "console_export",
        "local_html",
        "public_ranking",
        "third_party_csv",
    }
    assert adapter_registry.get("csv").source_id == "third_party_csv"
    assert adapter_registry.get("live").source_id == "public_ranking"
    assert LocalHtmlAdapter.source_id == "local_html"


# ---------------------------------------------------------------------------
# 第三方 CSV 适配器
# ---------------------------------------------------------------------------


def test_third_party_csv_adapter_reads_all_rows(tmp_path: Path) -> None:
    adapter = ThirdPartyCsvAdapter(FIXTURE_CSV)
    raw = _drafts(adapter, tmp_path)

    assert len(raw) == 10
    assert {item.title for item in raw} >= {"星海拾荒者", "汉末烽烟", "镜中人"}
    assert adapter.header_mapping["标签"] == "tags"
    assert adapter.header_mapping["views"] == "readingCount"
    assert adapter.detected_encoding.startswith("utf-8")
    # raw 层保存原始 CSV 原文件，而不是解析后的记录
    raw_files = list((tmp_path / "pipeline" / "raw" / "third_party_csv").glob("*/source.csv"))
    assert len(raw_files) == 1
    assert raw_files[0].read_bytes() == FIXTURE_CSV.read_bytes()


def test_third_party_csv_end_to_end_cleaning(tmp_path: Path) -> None:
    raw = _drafts(ThirdPartyCsvAdapter(FIXTURE_CSV), tmp_path)
    result = clean_records(raw)

    assert result.raw_count == 10
    assert len(result.records) == 8
    assert result.skipped == 1
    assert result.duplicates == 1
    assert result.imputed["rating"] == 1
    assert result.imputed["publishMonth"] == 1
    assert any("上架月份" in message or "数值越界" in message for message in result.errors)

    by_title = {record.title: record for record in result.records}
    assert len(by_title) == len(result.records)

    star = by_title["星海拾荒者"]
    assert isinstance(star, NovelRecord)
    assert star.platform == "番茄小说"
    assert star.channel == "男频"
    assert star.category == "末世科幻"
    assert star.word_count == 128.0
    assert star.reading_count == 386000
    assert star.publish_month == "2026-01"
    assert star.rating == 8.7

    changan = by_title["长安食肆手札"]
    assert changan.platform == "晋江文学城"
    assert changan.channel == "女频"
    assert changan.category == "古言"
    assert changan.tags == ["古言", "美食", "治愈"]
    assert changan.rating == 9.1
    assert changan.reading_count == 254000
    assert changan.status == "已完结"

    noisy = by_title["我能听见它们的抱怨"]
    assert noisy.rating == 8.6  # 5 分制 4.3 自动换算
    assert noisy.publish_month == "2026-03"

    hanmo = by_title["汉末烽烟"]
    assert hanmo.platform == "起点中文网"
    assert hanmo.word_count == 186.0
    assert hanmo.status == "已完结"
    assert hanmo.category == "历史架空"

    mirror = by_title["镜中人"]
    assert mirror.channel == "女频"
    assert mirror.status == "已完结"

    coach = by_title["足球教练的第九十九场"]
    assert coach.rating == 7.8  # 缺失评分按策略补全
    assert coach.publish_month == "2026-06"

    reborn = by_title["转生成为背景板路人"]
    assert reborn.publish_month == current_month()  # 缺失月份回退当前月

    empire = by_title["帝国黄昏"]
    assert empire.publish_month == "2025-12"
    assert empire.rating == 9.2


def test_csv_default_platform_and_channel_inference(tmp_path: Path) -> None:
    csv_path = tmp_path / "no_platform.csv"
    csv_path.write_text(
        "title,author,words,rating,views,publish_month\n"
        "平台缺失之书,作者乙,88,8.1,23000,2026-03\n",
        encoding="utf-8-sig",
    )

    adapter = ThirdPartyCsvAdapter(csv_path, default_platform="起点中文网")
    records = clean_records(_drafts(adapter, tmp_path)).records

    assert len(records) == 1
    assert records[0].platform == "起点中文网"
    assert records[0].channel == "男频"
    assert len(records[0].tags) >= 2


def test_csv_gb18030_file_is_decoded(tmp_path: Path) -> None:
    csv_path = tmp_path / "gbk_dataset.csv"
    content = (
        "书名,作者,平台,频道,分类,标签,字数,状态,评分,阅读量,上架时间\n"
        "测试之书,作者甲,番茄小说,男频,玄幻,热血|升级流,80万,连载中,8.2,5.6万,2026-02\n"
    )
    csv_path.write_bytes(content.encode("gb18030"))

    adapter = ThirdPartyCsvAdapter(csv_path)
    records = clean_records(_drafts(adapter, tmp_path)).records

    assert adapter.detected_encoding in {"gb18030", "gbk"}
    assert len(records) == 1
    assert records[0].title == "测试之书"
    assert records[0].reading_count == 56000


# ---------------------------------------------------------------------------
# 导出 / 离线 HTML / 在线适配器
# ---------------------------------------------------------------------------


def test_export_all_matches_frontend_contract(tmp_path: Path) -> None:
    records = clean_records(_drafts(ThirdPartyCsvAdapter(FIXTURE_CSV), tmp_path)).records

    paths = export_all(records, out_dir=tmp_path, stem="novels")
    verify_export(paths["json"], expected=len(records))

    csv_text = paths["csv"].read_text(encoding="utf-8-sig")
    header = csv_text.splitlines()[0]
    assert header == (
        "id,title,author,platform,channel,category,tags,wordCount,status,rating,readingCount,"
        "publishMonth,subscriptions,monthlyTickets,region,bookUrl"
    )
    assert "末世|生存|群像" in csv_text
    assert paths["csv"].read_bytes().startswith(b"\xef\xbb\xbf")


def test_local_html_fixture_parses_cards(tmp_path: Path) -> None:
    adapter = LocalHtmlAdapter(FIXTURE_HTML, platform="番茄小说", channel="男频")
    raw = _drafts(adapter, tmp_path)

    assert len(raw) == 8
    result = clean_records(raw)
    assert len(result.records) == 6
    assert result.skipped == 2

    by_title = {record.title: record for record in result.records}
    assert "万古神帝录" in by_title
    assert by_title["春闱后我嫁了探花郎"].platform == "七猫免费小说"
    assert by_title["春闱后我嫁了探花郎"].channel == "女频"


def test_public_ranking_parser_reads_data_fields() -> None:
    html = FIXTURE_HTML.read_text(encoding="utf-8")
    novels = PublicRankingAdapter.parse_html(html, platform="番茄小说", channel="男频")

    first = novels[0]
    # 解析层保留原始书名，书名号在 cleaner 阶段去除
    assert first.title == "《万古神帝录》"
    assert first.author == "天蚕月下"
    assert first.word_count == "254.5万字"
    assert first.publish_month == "2026-01"


class _DenyGuard:
    def check(self, url: str) -> tuple[bool, str]:
        return False, "robots.txt 禁止采集该路径"


def test_public_ranking_skips_when_robots_disallowed(tmp_path: Path) -> None:
    adapter = PublicRankingAdapter(
        "https://example.com/ranking",
        platform="示例平台",
        guard=_DenyGuard(),  # type: ignore[arg-type]
        fetch_html=lambda url: (_ for _ in ()).throw(AssertionError("不应发起请求")),
    )
    storage = LayeredStorage(tmp_path / "pipeline")
    artifact = adapter.fetch_raw(storage)

    assert artifact.files == []
    assert adapter.parse_raw(artifact) == []


def test_public_ranking_parse_raw_is_offline(tmp_path: Path) -> None:
    html = FIXTURE_HTML.read_text(encoding="utf-8")

    class _AllowGuard:
        def check(self, url: str) -> tuple[bool, str]:
            return True, "robots.txt 允许采集"

    adapter = PublicRankingAdapter(
        "https://example.com/ranking",
        platform="番茄小说",
        guard=_AllowGuard(),  # type: ignore[arg-type]
        fetch_html=lambda url: html,
    )
    storage = LayeredStorage(tmp_path / "pipeline")
    artifact = adapter.fetch_raw(storage)
    assert artifact.files == ["page-1.html"]

    offline = PublicRankingAdapter.from_artifact(artifact)
    offline.guard = _DenyGuard()  # type: ignore[assignment]
    drafts = offline.parse_raw(artifact)
    assert len(drafts) == 8


# ---------------------------------------------------------------------------
# 前端一致性
# ---------------------------------------------------------------------------


def test_validate_frontend_sync_requires_identical_payload(tmp_path: Path) -> None:
    records = clean_records(_drafts(ThirdPartyCsvAdapter(FIXTURE_CSV), tmp_path)).records
    exported = tmp_path / "exported"
    export_all(records, out_dir=exported)

    frontend = tmp_path / "frontend"
    frontend.mkdir()
    assert validate_frontend_sync(exported, frontend) != []

    (frontend / "novels.json").write_bytes((exported / "novels.json").read_bytes())
    assert validate_frontend_sync(exported, frontend) == []

    (frontend / "novels.json").write_text("[]", encoding="utf-8")
    assert validate_frontend_sync(exported, frontend) != []


def test_min_export_records_default_is_ten() -> None:
    if os.getenv("MIN_EXPORT_RECORDS") is None:
        assert MIN_EXPORT_RECORDS == 10


# ---------------------------------------------------------------------------
# CLI 子命令
# ---------------------------------------------------------------------------


def test_cli_list_sources(capsys) -> None:
    assert cli_main(["list-sources"]) == 0
    output = capsys.readouterr().out
    assert "local_html" in output
    assert "third_party_csv" in output
    assert "public_ranking" in output


def test_cli_run_local_html(capsys, tmp_path: Path) -> None:
    pipeline_dir = tmp_path / "pipeline"
    output_dir = tmp_path / "exported"

    code = cli_main(
        [
            "run",
            "--source",
            "local_html",
            "--input",
            str(FIXTURE_HTML),
            "--pipeline-dir",
            str(pipeline_dir),
            "--output-dir",
            str(output_dir),
            "--min-records",
            "1",
        ]
    )
    capsys.readouterr()

    assert code == 0
    payload = json.loads((output_dir / "novels.json").read_text(encoding="utf-8"))
    assert len(payload) == 6
    assert (output_dir / "novels.csv").exists()
    assert (pipeline_dir / "raw" / "local_html").exists()


def test_cli_run_csv_import(capsys, tmp_path: Path) -> None:
    output_dir = tmp_path / "exported"

    code = cli_main(
        [
            "run",
            "--source",
            "third_party_csv",
            "--input",
            str(FIXTURE_CSV),
            "--default-platform",
            "起点中文网",
            "--pipeline-dir",
            str(tmp_path / "pipeline"),
            "--output-dir",
            str(output_dir),
            "--min-records",
            "1",
        ]
    )
    capsys.readouterr()

    assert code == 0
    payload = json.loads((output_dir / "novels.json").read_text(encoding="utf-8"))
    assert len(payload) == 8
    assert all(
        set(record)
        == {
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
        for record in payload
    )


def test_cli_unknown_source_returns_error(capsys) -> None:
    code = cli_main(["run", "--source", "no_such_source", "--input", "x.csv"])
    assert code == 2
    assert "未知数据源" in capsys.readouterr().err


def test_cli_process_and_export_reuse_raw(capsys, tmp_path: Path) -> None:
    pipeline_dir = tmp_path / "pipeline"
    output_dir = tmp_path / "exported"

    assert (
        cli_main(
            [
                "run",
                "--source",
                "local_html",
                "--input",
                str(FIXTURE_HTML),
                "--pipeline-dir",
                str(pipeline_dir),
                "--output-dir",
                str(output_dir),
                "--min-records",
                "1",
            ]
        )
        == 0
    )
    raw_dir = next((pipeline_dir / "raw" / "local_html").iterdir())

    # 基于 raw 快照离线重跑：不重新读原始 HTML，直接复用 raw 层文件
    assert (
        cli_main(
            [
                "process",
                "--raw-dirs",
                str(raw_dir),
                "--pipeline-dir",
                str(pipeline_dir),
                "--output-dir",
                str(output_dir),
                "--min-records",
                "1",
            ]
        )
        == 0
    )
    snapshot = json.loads((output_dir / "snapshot_diff.json").read_text(encoding="utf-8"))
    assert snapshot["hasBaseline"] is True
    assert snapshot["summary"]["retainedCount"] == 6

    # 仅从 processed 层重新导出
    assert (
        cli_main(
            [
                "export",
                "--pipeline-dir",
                str(pipeline_dir),
                "--output-dir",
                str(output_dir),
                "--min-records",
                "1",
            ]
        )
        == 0
    )
    payload = json.loads((output_dir / "novels.json").read_text(encoding="utf-8"))
    assert len(payload) == 6
    capsys.readouterr()
