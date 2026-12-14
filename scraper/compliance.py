"""合规支撑：robots.txt 校验 + 随机抖动限速。"""

from __future__ import annotations

import random
import time
import urllib.robotparser
from dataclasses import dataclass, field
from typing import Callable, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse
from urllib.request import Request, urlopen

from .config import REQUEST_DELAY_MAX, REQUEST_DELAY_MIN, REQUEST_TIMEOUT, USER_AGENT


class ComplianceError(RuntimeError):
    """robots.txt 明确禁止采集时抛出。"""


@dataclass
class RobotsGuard:
    """按域名缓存 robots.txt 解析结果，默认保守策略。

    - 2xx：按规则判断
    - 404/410：视为无限制（允许）
    - 其他错误（网络/5xx）：拒绝采集，避免误闯
    """

    user_agent: str = USER_AGENT
    timeout: int = REQUEST_TIMEOUT
    _cache: dict[str, tuple[Optional[urllib.robotparser.RobotFileParser], str]] = field(
        default_factory=dict
    )

    def _load(self, origin: str) -> tuple[Optional[urllib.robotparser.RobotFileParser], str]:
        if origin in self._cache:
            return self._cache[origin]

        robots_url = urljoin(origin, "/robots.txt")
        parser = urllib.robotparser.RobotFileParser()
        parser.set_url(robots_url)
        reason = "已加载 robots.txt"
        try:
            request = Request(robots_url, headers={"User-Agent": self.user_agent})
            with urlopen(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8", errors="replace")
            parser.parse(raw.splitlines())
            result: Optional[urllib.robotparser.RobotFileParser] = parser
        except HTTPError as error:
            if error.code in (404, 410):
                result = None
                reason = f"robots.txt 不存在（HTTP {error.code}），按允许处理"
            else:
                result = None
                reason = f"robots.txt 获取失败（HTTP {error.code}），保守拒绝"
                self._cache[origin] = (None, reason)
                return self._cache[origin]
        except URLError as error:
            result = None
            reason = f"robots.txt 网络错误（{error.reason}），保守拒绝"
            self._cache[origin] = (None, reason)
            return self._cache[origin]

        self._cache[origin] = (result, reason)
        return self._cache[origin]

    def check(self, url: str) -> tuple[bool, str]:
        parsed = urlparse(url)
        if not parsed.scheme or not parsed.netloc:
            return False, "URL 非法"
        origin = f"{parsed.scheme}://{parsed.netloc}"
        parser, reason = self._load(origin)
        if parser is None:
            allowed = "保守拒绝" not in reason
            return allowed, reason
        allowed = parser.can_fetch(self.user_agent, url)
        return allowed, "robots.txt 允许采集" if allowed else "robots.txt 禁止采集该路径"

    def ensure_allowed(self, url: str) -> None:
        allowed, reason = self.check(url)
        if not allowed:
            raise ComplianceError(f"拒绝采集 {url}：{reason}")


@dataclass
class RateLimiter:
    """随机抖动限速器，避免固定频率对目标站点造成压力。"""

    min_delay: float = REQUEST_DELAY_MIN
    max_delay: float = REQUEST_DELAY_MAX
    sleep: Callable[[float], None] = time.sleep
    rng: random.Random = field(default_factory=random.Random)
    _last_call: Optional[float] = None

    def wait(self) -> float:
        if self.min_delay <= 0 and self.max_delay <= 0:
            return 0.0
        delay = self.rng.uniform(max(0.0, self.min_delay), max(0.0, self.max_delay))
        if self._last_call is not None:
            elapsed = time.monotonic() - self._last_call
            remaining = delay - elapsed
            if remaining > 0:
                self.sleep(remaining)
        else:
            self.sleep(delay)
        self._last_call = time.monotonic()
        return delay


POLITE_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Cache-Control": "no-cache",
}
