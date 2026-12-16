"""三层存储与历史基线管理。

目录约定：
    data_pipeline/raw/<source_id>/<YYYYMMDD_HHMMSS>/<原始文件> + manifest.json
    data_pipeline/processed/merged_processed.jsonl / prev_processed.jsonl / quality_report.json
    data_pipeline/exported/novels.json / novels.csv / dataset_meta.json / snapshot_diff.json

基线规则：覆盖 `merged_processed.jsonl` 前先比对内容哈希，只有内容确实变化才把上一期
备份为 `prev_processed.jsonl`；重复跑同一份数据不会覆盖有效基线。
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Mapping, Sequence

from .config import (
    DATA_PIPELINE_DIR,
    PROCESSED_MERGED,
    PROCESSED_PREV,
    QUALITY_REPORT,
)
from .models import NovelRecord, RawArtifact


BEIJING_TZ = timezone(timedelta(hours=8))


def now_iso() -> str:
    """统一输出北京时间（UTC+8），避免 UTC 环境产生 8 小时偏差。"""
    return datetime.now(BEIJING_TZ).replace(microsecond=0).isoformat()


def to_beijing_iso(value: str | None) -> str | None:
    """把历史 UTC 时间戳换算为北京时间，保证全链路时区一致。"""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return value
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(BEIJING_TZ).replace(microsecond=0).isoformat()


def atomic_write_bytes(path: Path, data: bytes) -> Path:
    """同目录临时文件 + `os.replace` 原子落盘，避免半截文件被前端读到。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle_fd, temp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp"
    )
    temp_path = Path(temp_name)
    try:
        with os.fdopen(handle_fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, path)
    except BaseException:
        temp_path.unlink(missing_ok=True)
        raise
    return path


class LayeredStorage:
    """raw → processed → exported 三层存储管理器。"""

    def __init__(self, root: Path | str = DATA_PIPELINE_DIR) -> None:
        self.root = Path(root)
        self.raw_dir = self.root / "raw"
        self.processed_dir = self.root / "processed"
        self.exported_dir = self.root / "exported"
        for directory in (self.raw_dir, self.processed_dir, self.exported_dir):
            directory.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------ raw
    def save_raw_snapshot(
        self,
        source_id: str,
        adapter: str,
        files: Mapping[str, bytes | str],
        captured_at: str | None = None,
        options: Mapping[str, Any] | None = None,
    ) -> RawArtifact:
        """把原始文件原样落盘到 `raw/<source_id>/<timestamp>/` 并生成 manifest.json。

        仅保存原始文件（HTML 页面 / CSV 原文件），解析逻辑全部留给 `parse_raw`。
        """
        captured = captured_at or now_iso()
        stamp = datetime.fromisoformat(captured).strftime("%Y%m%d_%H%M%S")
        target = self.raw_dir / source_id / stamp
        suffix = 1
        while target.exists():
            target = self.raw_dir / source_id / f"{stamp}_{suffix}"
            suffix += 1
        target.mkdir(parents=True, exist_ok=True)

        names: list[str] = []
        digests: list[str] = []
        for name in sorted(files):
            payload = files[name]
            raw = payload.encode("utf-8") if isinstance(payload, str) else payload
            (target / name).write_bytes(raw)
            names.append(name)
            digests.append(hashlib.sha256(raw).hexdigest())

        combined = hashlib.sha256("".join(digests).encode("utf-8")).hexdigest()
        artifact = RawArtifact(
            source_id=source_id,
            adapter=adapter,
            captured_at=captured,
            path=str(target.resolve()),
            files=names,
            sha256=combined,
            record_count=0,
            options=dict(options or {}),
        )
        atomic_write_bytes(
            target / "manifest.json",
            (json.dumps(artifact.to_export_dict(), ensure_ascii=False, indent=2) + "\n").encode(
                "utf-8"
            ),
        )
        return artifact

    def list_raw_artifacts(self, source_id: str | None = None) -> list[RawArtifact]:
        pattern = self.raw_dir / (source_id or "*") / "*" / "manifest.json"
        artifacts: list[RawArtifact] = []
        for path in sorted(pattern.parent.glob(pattern.name)):
            artifacts.append(RawArtifact.model_validate_json(path.read_text(encoding="utf-8")))
        return artifacts

    # ------------------------------------------------------------- processed
    def save_processed(
        self,
        records: Sequence[NovelRecord],
        name: str = PROCESSED_MERGED,
        rotate: bool = True,
    ) -> Path:
        """写入 processed JSONL，并按内容哈希维护历史基线。

        - 覆盖 `merged_processed.jsonl` 前先比对内容哈希；
        - 首次写入或内容确实变化时，把本期快照固化为 `prev_processed.jsonl`
          （即下一期差分的「上一期」基线）；
        - 若与现有内容完全一致（重复跑同一份数据），保留既有基线不被覆盖。
        """
        path = self.processed_dir / name
        content = "".join(
            json.dumps(record.to_export_dict(), ensure_ascii=False) + "\n" for record in records
        )
        payload = content.encode("utf-8")
        digest = hashlib.sha256(payload).hexdigest()

        if rotate and name == PROCESSED_MERGED:
            unchanged = path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == digest
            if not unchanged:
                atomic_write_bytes(self.processed_dir / PROCESSED_PREV, payload)

        return atomic_write_bytes(path, payload)

    def load_processed(self, name: str = PROCESSED_MERGED) -> list[NovelRecord]:
        path = self.processed_dir / name
        if not path.exists():
            return []
        records: list[NovelRecord] = []
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                records.append(NovelRecord.model_validate_json(line))
            except ValueError:
                continue
        return records

    def load_previous_records(self) -> list[NovelRecord]:
        return self.load_processed(PROCESSED_PREV)

    def previous_snapshot_at(self) -> str | None:
        """上一期基线的落地时间（北京时间），用于准确标注对比窗口。"""
        path = self.processed_dir / PROCESSED_PREV
        if not path.exists():
            return None
        stamp = path.stat().st_mtime
        return datetime.fromtimestamp(stamp, BEIJING_TZ).replace(microsecond=0).isoformat()

    # ------------------------------------------------------------- quality
    def save_quality_report(self, report: dict[str, Any]) -> Path:
        path = self.processed_dir / QUALITY_REPORT
        payload = (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        return atomic_write_bytes(path, payload)

    def load_quality_report(self) -> dict[str, Any]:
        path = self.processed_dir / QUALITY_REPORT
        if not path.exists():
            return {}
        return json.loads(path.read_text(encoding="utf-8"))
