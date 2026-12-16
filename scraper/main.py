"""数据管道 CLI（argparse 子命令）。

用法示例（项目根目录）：

    python -m scraper.main list-sources
    python -m scraper.main run --source local_html --input scraper/fixtures/sample_ranking.html --sync-frontend
    python -m scraper.main run --source third_party_csv --input scraper/fixtures/sample_third_party.csv --default-platform 起点中文网 --sync-frontend
    python -m scraper.main run --source public_ranking --url https://example.com/ranking --platform 起点中文网 --limit 100
    python -m scraper.main process --raw-dirs data_pipeline/raw/local_html/20261214_080000
    python -m scraper.main export --sync-frontend

所有模式统一走：raw 快照 → 离线解析 → 清洗 → processed 基线 → 两期差分 → exported / 前端同步 → 质量门禁。
"""

from __future__ import annotations

import argparse
import inspect
import json
import logging
import sys
from pathlib import Path
from urllib.parse import urlparse

from .adapters.base import BaseSourceAdapter
from .adapters.registry import adapter_registry
from .cleaner import clean_records
from .compliance import RateLimiter
from .config import MAX_PAGES_PER_SOURCE, MIN_EXPORT_RECORDS, OUTPUT_DIR
from .diff_engine import build_snapshot_diff
from .exporter import export_dataset
from .master_pool import MasterPool, canonicalize_records
from .models import DatasetMeta, DatasetSourceCount, RawArtifact
from .pipeline import PipelineReport, run_pipeline
from .storage import LayeredStorage, now_iso, to_beijing_iso
from .validate_export import validate_export_dir


def _add_common_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--output-dir", type=Path, default=OUTPUT_DIR, help="导出目录")
    parser.add_argument(
        "--pipeline-dir",
        type=Path,
        default=None,
        help="三层存储根目录（默认 data_pipeline/）",
    )
    parser.add_argument(
        "--min-records",
        type=int,
        default=MIN_EXPORT_RECORDS,
        help=f"质量门禁：有效记录数下限（默认 {MIN_EXPORT_RECORDS}）",
    )
    parser.add_argument(
        "--no-baseline",
        action="store_true",
        help="忽略历史基线且不轮转基线（用于首次调试）",
    )
    parser.add_argument("--no-validate", action="store_true", help="跳过导出后的质量门禁校验")
    parser.add_argument(
        "--sync-frontend",
        action="store_true",
        help="原子同步 novels.json / dataset_meta.json / snapshot_diff.json 到 public/data/", 
    )
    parser.add_argument("--verbose", action="store_true", help="输出采集日志")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m scraper.main",
        description="网络小说数据采集与多源清洗管道（合规、离线优先、两期差分）",
    )
    parser.add_argument(
        "--merge-csv",
        type=Path,
        default=None,
        help="先把外部 CSV 清洗并 upsert 到 master_pool；可单独使用",
    )
    subparsers = parser.add_subparsers(dest="command", required=False)

    subparsers.add_parser("list-sources", help="列出所有已注册的数据源适配器")

    run_parser = subparsers.add_parser("run", help="采集 / 解析一个数据源并执行完整管道")
    _add_common_arguments(run_parser)
    run_parser.add_argument("--source", required=True, help="数据源 source_id（见 list-sources）")
    run_parser.add_argument(
        "--input",
        type=Path,
        action="append",
        default=[],
        help="输入文件路径（可重复传入多个 CSV / HTML）",
    )
    run_parser.add_argument("--url", default="", help="在线榜单 URL（需通过 robots.txt 校验）")
    run_parser.add_argument("--platform", default="", help="平台名（在线模式可留空自动取域名）")
    run_parser.add_argument("--channel", default="", help="频道：男频 / 女频（可留空自动推断）")
    run_parser.add_argument(
        "--pages",
        type=int,
        default=1,
        help=f"在线模式翻页数（上限 {MAX_PAGES_PER_SOURCE}）",
    )
    run_parser.add_argument(
        "--limit", type=int, default=None, help="记录上限（六平台默认 8000，其他来源默认 100）"
    )
    run_parser.add_argument(
        "--default-platform",
        default="",
        help="CSV 缺失平台名时的兜底平台（例如 起点中文网）",
    )
    run_parser.add_argument(
        "--column-map",
        type=Path,
        help="自定义表头映射 JSON：{\"书名\":\"title\"} 或 {\"title\":[\"书籍名称\"]}",
    )
    run_parser.add_argument("--min-delay", type=float, default=None, help="在线模式最小限速秒数")
    run_parser.add_argument("--max-delay", type=float, default=None, help="在线模式最大限速秒数")

    process_parser = subparsers.add_parser(
        "process", help="复用已有 raw 快照离线重跑（多源合并 + 重新生成差分）"
    )
    _add_common_arguments(process_parser)
    process_parser.add_argument(
        "--raw-dirs",
        type=Path,
        nargs="+",
        required=True,
        help="raw 快照目录（可传多个；也可传来源目录批量匹配子目录）",
    )

    export_parser = subparsers.add_parser("export", help="从 processed 层重新导出并可选同步前端")
    _add_common_arguments(export_parser)

    return parser


def load_column_map(path: Path | None) -> dict[str, object]:
    if not path:
        return {}
    if not path.exists():
        raise FileNotFoundError(f"column-map 文件不存在：{path}")
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("column-map 顶层必须是 JSON 对象")
    return payload


def _accepted_kwargs(adapter_class: type[BaseSourceAdapter]) -> set[str]:
    return {
        name
        for name, parameter in inspect.signature(adapter_class.__init__).parameters.items()
        if name != "self"
        and parameter.kind
        in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
    }


def build_adapters(args: argparse.Namespace) -> list[BaseSourceAdapter]:
    limiter = RateLimiter()
    if args.min_delay is not None:
        limiter.min_delay = max(1.5, args.min_delay)
    if args.max_delay is not None:
        limiter.max_delay = max(limiter.min_delay, args.max_delay)

    if args.source in {"six_platforms", "six"}:
        from .adapters.six_platforms import SixPlatformsAdapter

        return [
            SixPlatformsAdapter(
                pages=min(5, max(1, args.pages)),
                limit=min(8_000, args.limit or 8_000),
                limiter=limiter,
            )
        ]

    spec = adapter_registry.get(args.source)
    if spec is None:
        raise ValueError(
            f"未知数据源 {args.source!r}，可选：six_platforms, {', '.join(adapter_registry.available())}"
        )

    adapter_class = spec.factory
    accepted = _accepted_kwargs(adapter_class)
    candidates: dict[str, object] = {
        "platform": args.platform,
        "channel": args.channel,
        "default_platform": args.default_platform,
        "column_map": load_column_map(args.column_map),
        "url": args.url,
        "pages": min(max(1, args.pages), MAX_PAGES_PER_SOURCE),
        "limit": args.limit if args.limit is not None else 100,
        "limiter": limiter,
    }
    kwargs = {key: value for key, value in candidates.items() if key in accepted}

    if "path" in accepted:
        if not args.input:
            raise ValueError(f"{args.source} 需要 --input <文件路径>")
        return [adapter_class(path=path, **kwargs) for path in args.input]

    if "url" in accepted:
        if not args.url:
            raise ValueError(f"{args.source} 需要 --url <公开榜单地址>")
        if not kwargs.get("platform"):
            kwargs["platform"] = urlparse(args.url).netloc or "公开榜单"
        return [adapter_class(**kwargs)]

    return [adapter_class(**kwargs)]


def collect_artifacts(raw_dirs: list[Path]) -> list[RawArtifact]:
    artifacts: list[RawArtifact] = []
    for directory in raw_dirs:
        directory = Path(directory)
        manifests = (
            [directory / "manifest.json"]
            if (directory / "manifest.json").exists()
            else sorted(directory.glob("*/manifest.json"))
        )
        if not manifests:
            raise FileNotFoundError(f"未找到 raw manifest：{directory}")
        for manifest in manifests:
            artifact = RawArtifact.model_validate_json(manifest.read_text(encoding="utf-8"))
            if not artifact.path or not artifact.files:
                print(f"[跳过] 旧版 raw 快照缺少原始文件：{manifest}", file=sys.stderr)
                continue
            artifacts.append(artifact)
    if not artifacts:
        raise FileNotFoundError("没有可复用的 raw 快照")
    return artifacts


def build_adapters_from_artifacts(artifacts: list[RawArtifact]) -> list[BaseSourceAdapter]:
    adapters: list[BaseSourceAdapter] = []
    for artifact in artifacts:
        if artifact.source_id == "six_platforms":
            from .adapters.six_platforms import SixPlatformsAdapter

            adapters.append(SixPlatformsAdapter.from_artifact(artifact))
            continue
        spec = adapter_registry.get(artifact.source_id)
        if spec is None:
            raise ValueError(f"raw 快照来源 {artifact.source_id!r} 未注册适配器")
        adapters.append(spec.factory.from_artifact(artifact))
    return adapters


def export_processed_layer(
    store: LayeredStorage,
    output_dir: Path,
    sync_frontend: bool,
) -> dict[str, Path]:
    pool = MasterPool(store.processed_dir / "master_pool.jsonl")
    pool.load_pool()
    deduped = pool.dedupe_identities()
    collapsed = pool.collapse_cross_platform()
    rebalanced = pool.recompute_truncated_metrics()
    if pool.enforce_platform_quotas() or rebalanced or deduped or collapsed:
        pool.save_pool()
    records = pool.records or store.load_processed()
    if not records:
        raise RuntimeError("processed 层没有可导出的记录，请先执行 run / process")

    quality = store.load_quality_report()
    captured_at = now_iso()
    previous_at = store.previous_snapshot_at() or to_beijing_iso(quality.get("generatedAt"))
    snapshot = build_snapshot_diff(
        records,
        canonicalize_records(store.load_previous_records()),
        current_at=captured_at,
        baseline_at=previous_at,
    )
    sources = quality.get("sources") or []
    source_total = sum(
        int(item.get("count", 0)) for item in sources if isinstance(item, dict)
    )
    if not sources or source_total != len(records):
        counts: dict[str, int] = {}
        for record in records:
            counts[record.platform] = counts.get(record.platform, 0) + 1
        sources = [
            {
                "sourceId": "master_pool",
                "platform": platform,
                "count": count,
                "status": "fallback",
            }
            for platform, count in sorted(counts.items())
        ]
    meta = DatasetMeta(
        generated_at=captured_at,
        total_records=len(records),
        sources=[DatasetSourceCount.model_validate(item) for item in sources],
    )
    result = export_dataset(
        records, meta, snapshot, out_dir=output_dir, sync_frontend=sync_frontend
    )
    # 发布即固化基线：下次差分与本次线上快照对比，而不是与更早的中间产物对比。
    store.save_processed(records, rotate=True)
    return result


def merge_csv_into_pool(path: Path, storage: LayeredStorage) -> tuple[int, int, int]:
    from .adapters.third_party_csv import ThirdPartyCsvAdapter

    adapter = ThirdPartyCsvAdapter(path)
    artifact = adapter.fetch_raw(storage)
    result = clean_records(adapter.parse_raw(artifact))
    if not result.records:
        raise ValueError("CSV 清洗后没有有效记录，历史池未修改")
    pool = MasterPool(storage.processed_dir / "master_pool.jsonl")
    pool.load_pool()
    inserted, updated = pool.upsert(result.records)
    pool.enforce_platform_quotas()
    pool.save_pool()
    return len(pool), inserted, updated


def print_pipeline_report(report: PipelineReport) -> None:
    line = "=" * 56
    print(f"\n{line}\n数据质量报告\n{line}")
    print(f"原始记录：{report.raw_count} 条")
    if report.mapping:
        mapped = "、".join(f"{source} → {field}" for source, field in report.mapping.items())
        print(f"字段映射：{mapped}")
    print(f"通过校验：{report.passed} 条")
    print(f"去重剔除：{report.duplicates} 条")
    print(f"校验失败：{report.skipped} 条")

    imputed = {key: value for key, value in report.imputed.items() if value}
    if imputed:
        print("补全字段：" + "、".join(f"{key} × {value}" for key, value in imputed.items()))
    if report.reasons:
        print("丢弃原因统计：")
        for reason, count in sorted(report.reasons.items(), key=lambda kv: -kv[1]):
            print(f"  - {reason}：{count} 条")

    if report.summary:
        print(
            f"数据概览：平均评分 {report.summary.get('avgRating')} · "
            f"平均字数 {report.summary.get('avgWordCount')} 万字 · "
            f"平均热度 {report.summary.get('avgReading')}"
        )
        print(f"题材分布：{report.summary.get('categories')}")
        print(f"平台分布：{report.summary.get('platforms')}")

    if report.snapshot.has_baseline:
        summary = report.snapshot.summary
        print(
            f"榜单异动：新增 {summary.new_count} · 飙升 {summary.surging_count} · "
            f"掉榜 {summary.dropped_count} · 留存 {summary.retained_count}"
        )
    else:
        print("榜单异动：首次运行，暂无历史基线")

    print("输出文件：")
    for label, path in report.outputs.items():
        print(f"  - {label}: {path}")
    if report.quality_path:
        print(f"  - quality: {report.quality_path}")
    print(line)


def print_outputs(paths: dict[str, Path]) -> None:
    print("输出文件：")
    for label, path in paths.items():
        print(f"  - {label}: {path}")


def run_quality_gate(args: argparse.Namespace) -> int:
    if args.no_validate:
        return 0
    errors = validate_export_dir(
        args.output_dir,
        min_records=args.min_records,
        check_frontend=args.sync_frontend,
    )
    if errors:
        print(f"\n[质量门禁] 未通过（{len(errors)} 项）：", file=sys.stderr)
        for message in errors[:30]:
            print(f"  - {message}", file=sys.stderr)
        return 1
    print("[质量门禁] 通过：16 字段契约 / 元信息 / 两期差分 / CSV BOM 一致")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.INFO if getattr(args, "verbose", False) else logging.WARNING,
        format="%(levelname)s %(message)s",
    )

    if args.command == "list-sources":
        specs = adapter_registry.specs()
        print(f"可用数据源（{len(specs) + 1} 个）：")
        print("  - six_platforms（别名：six）：六平台多榜单 + 封面 + 历史池")
        for spec in specs:
            alias = f"（别名：{', '.join(spec.aliases)}）" if spec.aliases else ""
            print(f"  - {spec.source_id}{alias}：{spec.description}")
        return 0

    pipeline_dir = getattr(args, "pipeline_dir", None)
    storage = LayeredStorage(pipeline_dir) if pipeline_dir else LayeredStorage()

    if args.merge_csv:
        try:
            total, inserted, updated = merge_csv_into_pool(args.merge_csv, storage)
        except (RuntimeError, ValueError, FileNotFoundError) as error:
            print(f"CSV 合并失败：{error}", file=sys.stderr)
            return 1
        print(f"CSV 已合并：新增 {inserted}，更新 {updated}，历史池共 {total} 条")
        if not args.command:
            return 0

    if not args.command:
        parser.print_help()
        return 2

    if args.command == "export":
        try:
            paths = export_processed_layer(storage, args.output_dir, args.sync_frontend)
        except (RuntimeError, ValueError, FileNotFoundError) as error:
            print(f"导出失败：{error}", file=sys.stderr)
            return 1
        print_outputs(paths)
        return run_quality_gate(args)

    try:
        if args.command == "process":
            artifacts = collect_artifacts(args.raw_dirs)
            adapters = build_adapters_from_artifacts(artifacts)
        else:
            artifacts = None
            adapters = build_adapters(args)
    except (ValueError, FileNotFoundError) as error:
        print(f"参数错误：{error}", file=sys.stderr)
        return 2

    try:
        report = run_pipeline(
            adapters,
            export_dir=args.output_dir,
            sync_frontend=args.sync_frontend,
            storage=storage,
            min_records=args.min_records,
            use_baseline=not args.no_baseline,
            artifacts=artifacts,
        )
    except (RuntimeError, ValueError) as error:
        print(f"管道终止：{error}", file=sys.stderr)
        return 1

    print_pipeline_report(report)

    if report.warnings:
        print(f"\n[警告] {len(report.warnings)} 个数据源异常，其余数据已正常导出：", file=sys.stderr)
        for message in report.warnings:
            print(f"  - {message}", file=sys.stderr)

    code = run_quality_gate(args)
    if code != 0:
        return code

    print("\n[完成] JSON / CSV 字段与前端数据契约（16 字段）完全一致。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
