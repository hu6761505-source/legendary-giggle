"""采集适配器基类：统一 raw 采集契约 + 纯离线解析契约。

所有数据源适配器必须：
1. `fetch_raw(storage, **kwargs) -> RawArtifact`：只负责把原始文件（HTML / CSV）落盘到
   `data_pipeline/raw/<source_id>/<timestamp>/`，并生成含来源、时间、路径、SHA-256 的
   `manifest.json`；不做任何字段清洗。
2. `parse_raw(artifact) -> list[RawNovelDraft]`：只读本地快照，**严禁发起任何网络请求**，
   解析失败抛异常由管道统一兜底。
"""

from __future__ import annotations

import inspect
from abc import ABC, abstractmethod
from typing import TYPE_CHECKING, Any

from ..models import RawArtifact, RawNovelDraft

if TYPE_CHECKING:  # pragma: no cover - 仅用于类型检查，避免循环导入
    from ..storage import LayeredStorage


class BaseSourceAdapter(ABC):
    """所有数据源适配器的统一父类。"""

    # 由 `@register_adapter("source_id")` 在注册时写入
    source_id: str = "base"

    @property
    def name(self) -> str:
        return self.source_id

    def parse_options(self) -> dict[str, Any]:
        """重建实例所需的构造参数，写入 raw manifest 供 `process --raw-dirs` 复用。"""
        return {}

    @abstractmethod
    def fetch_raw(self, storage: "LayeredStorage", **kwargs: Any) -> RawArtifact:
        """获取原始文件并落盘，返回快照清单。"""
        raise NotImplementedError

    @abstractmethod
    def parse_raw(self, artifact: RawArtifact) -> list[RawNovelDraft]:
        """离线解析 raw 快照，返回未经清洗的原始草稿。"""
        raise NotImplementedError

    @classmethod
    def from_artifact(cls, artifact: RawArtifact) -> "BaseSourceAdapter":
        """用 manifest 中的 options 重建适配器实例（不发起网络请求）。"""
        accepted = {
            name
            for name, parameter in inspect.signature(cls.__init__).parameters.items()
            if name != "self"
            and parameter.kind
            in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
        }
        options = dict(artifact.options or {})
        return cls(**{key: value for key, value in options.items() if key in accepted})


# 向后兼容别名
BaseAdapter = BaseSourceAdapter
