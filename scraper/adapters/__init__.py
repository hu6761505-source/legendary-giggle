"""数据源适配器集合。

导入本包即触发所有内置适配器的 `@register_adapter` 自动注册，
`main.py` / `pipeline.py` 无需硬编码任何 source_id 分支。
"""

from .base import BaseAdapter, BaseSourceAdapter
from .console_export import ConsoleExportAdapter, platform_from_filename
from .registry import (
    AdapterSpec,
    adapter_registry,
    get_adapter,
    list_adapters,
    register_adapter,
)
from .local_html import LocalHtmlAdapter
from .public_ranking import (
    DEFAULT_SELECTORS,
    PublicRankingAdapter,
    RankingSelectors,
    SiteBlockedError,
)
from .third_party_csv import ThirdPartyCsvAdapter

__all__ = [
    "AdapterSpec",
    "BaseAdapter",
    "BaseSourceAdapter",
    "ConsoleExportAdapter",
    "DEFAULT_SELECTORS",
    "LocalHtmlAdapter",
    "PublicRankingAdapter",
    "RankingSelectors",
    "SiteBlockedError",
    "ThirdPartyCsvAdapter",
    "adapter_registry",
    "get_adapter",
    "list_adapters",
    "platform_from_filename",
    "register_adapter",
]
