"""统一站点适配器注册中心。

新增数据源只需继承 `BaseSourceAdapter` 并加上装饰器：

    @register_adapter("my_source", "来源说明", aliases=("my",))
    class MySourceAdapter(BaseSourceAdapter):
        ...

`main.py` / `pipeline.py` 均通过 source_id 动态查找，无需新增任何分支逻辑。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterator

from .base import BaseSourceAdapter

AdapterClass = type[BaseSourceAdapter]
Decorator = Callable[[AdapterClass], AdapterClass]


@dataclass(frozen=True)
class AdapterSpec:
    source_id: str
    description: str
    factory: AdapterClass
    aliases: tuple[str, ...] = ()


class AdapterRegistry:
    """source_id / alias → 适配器类 的注册表。"""

    def __init__(self) -> None:
        self._specs: dict[str, AdapterSpec] = {}

    def register(
        self,
        source_id: str,
        description: str = "",
        aliases: tuple[str, ...] = (),
    ) -> Decorator:
        def decorator(adapter_class: AdapterClass) -> AdapterClass:
            adapter_class.source_id = source_id
            spec = AdapterSpec(
                source_id=source_id,
                description=description,
                factory=adapter_class,
                aliases=tuple(aliases),
            )
            for key in (source_id, *aliases):
                self._specs[key] = spec
            return adapter_class

        return decorator

    def create(self, source_id: str, **kwargs: object) -> BaseSourceAdapter:
        spec = self._specs.get(source_id)
        if spec is None:
            available = ", ".join(self.available())
            raise KeyError(f"未注册的数据源 {source_id!r}，可选：{available}")
        return spec.factory(**kwargs)

    def get(self, source_id: str) -> AdapterSpec | None:
        return self._specs.get(source_id)

    def available(self) -> list[str]:
        return sorted({spec.source_id for spec in self._specs.values()})

    def specs(self) -> list[AdapterSpec]:
        return [self._specs[source_id] for source_id in self.available()]

    def describe(self) -> dict[str, str]:
        return {spec.source_id: spec.description for spec in self.specs()}

    def __iter__(self) -> Iterator[AdapterSpec]:
        return iter(self.specs())


adapter_registry = AdapterRegistry()


def register_adapter(
    source_id: str,
    description: str = "",
    aliases: tuple[str, ...] = (),
) -> Decorator:
    """模块级注册装饰器：`@register_adapter("local_html")`。"""
    return adapter_registry.register(source_id, description, aliases)


def get_adapter(source_id: str, **kwargs: object) -> BaseSourceAdapter:
    return adapter_registry.create(source_id, **kwargs)


def list_adapters() -> dict[str, str]:
    return adapter_registry.describe()
