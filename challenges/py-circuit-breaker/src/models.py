from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any, Protocol


class BreakerState(str, Enum):
    CLOSED = "CLOSED"
    OPEN = "OPEN"
    HALF_OPEN = "HALF_OPEN"


@dataclass(frozen=True)
class BreakerConfig:
    """Configuration for circuit breaker thresholds and half-open recovery."""

    failure_threshold: int = 3
    cooldown_seconds: float = 10.0
    half_open_max_probes: int = 1
    half_open_success_threshold: int = 2

    def __post_init__(self) -> None:
        if self.failure_threshold < 1:
            raise ValueError("failure_threshold must be >= 1")
        if self.cooldown_seconds <= 0:
            raise ValueError("cooldown_seconds must be > 0")
        if self.half_open_max_probes < 1:
            raise ValueError("half_open_max_probes must be >= 1")
        if self.half_open_success_threshold < 1:
            raise ValueError("half_open_success_threshold must be >= 1")


class RpcTransport(Protocol):
    """Async RPC transport interface invoked by ResilientRpcClient."""

    async def send(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]: ...
