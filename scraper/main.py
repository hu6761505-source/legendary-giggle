"""电影评分数据管道 CLI。

用法：
    python -m scraper.main run              # 清洗 + 差分 + 导出 + 同步前端 + 门禁校验
    python -m scraper.main seed             # 仅重建种子数据到 public/data、src/data
    python -m scraper.main validate         # 只执行导出质量门禁
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .config import EXPORTED_DIR
from .exporter import print_quality_report, build_quality_report
from .pipeline import PipelineError, run_pipeline
from .validate_export import validate_directory


def _cmd_run(args: argparse.Namespace) -> int:
    raw_records = None
    if args.input:
        payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
        if not isinstance(payload, list):
            print("输入文件顶层必须为 JSON 数组")
            return 2
        raw_records = payload
    try:
        report = run_pipeline(
            raw_records,
            out_dir=args.out_dir,
            sync_frontend=not args.no_sync,
            min_records=args.min_records,
        )
    except PipelineError as error:
        print(f"管道终止：{error}")
        return 1

    from .cleaner import CleanResult

    clean_result = CleanResult(
        records=[], skipped=report.skipped, duplicates=report.duplicates,
        errors=[], reason_counts=report.reasons, raw_count=report.raw_count,
    )
    clean_result.records = []  # 质量报告只需统计摘要
    print(
        f"管道完成：原始 {report.raw_count} 条 · 通过 {report.passed} 条 · "
        f"去重 {report.duplicates} 条 · 跳过 {report.skipped} 条"
    )
    print(f"类型分布：{report.summary.get('categories')}")
    print(f"平台分布：{report.summary.get('platforms')}")
    print(f"导出路径：{', '.join(str(path) for path in report.outputs.values())}")
    if report.quality_path:
        print(f"质量报告：{report.quality_path}")
    return 0


def _cmd_validate(args: argparse.Namespace) -> int:
    errors = validate_directory(args.out_dir, args.min_records)
    if errors:
        print(f"校验失败（{len(errors)} 项）：")
        for error in errors[:50]:
            print(f"  - {error}")
        return 1
    print(f"校验通过：{args.out_dir}")
    return 0


def _cmd_seed(_args: argparse.Namespace) -> int:
    from .seed_movies import main as seed_main

    seed_main()
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m scraper.main", description="电影评分数据管道")
    sub = parser.add_subparsers(dest="command", required=True)

    run_parser = sub.add_parser("run", help="运行完整管道")
    run_parser.add_argument("--input", help="可选：原始 JSON 数组文件；缺省使用内置电影种子")
    run_parser.add_argument("--out-dir", default=str(EXPORTED_DIR))
    run_parser.add_argument("--min-records", type=int, default=10)
    run_parser.add_argument("--no-sync", action="store_true", help="不同步 public/data 与 src/data")
    run_parser.set_defaults(func=_cmd_run)

    validate_parser = sub.add_parser("validate", help="执行导出质量门禁")
    validate_parser.add_argument("--out-dir", default=str(EXPORTED_DIR))
    validate_parser.add_argument("--min-records", type=int, default=10)
    validate_parser.set_defaults(func=_cmd_validate)

    seed_parser = sub.add_parser("seed", help="重建电影种子数据集")
    seed_parser.set_defaults(func=_cmd_seed)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
