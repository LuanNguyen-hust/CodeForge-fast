from __future__ import annotations

import asyncio
from typing import Awaitable, Callable, Dict, Generic, TypeVar

from src.metrics import MetricsCollector

T = TypeVar("T")


class SingleFlight(Generic[T]):
    """Coalesces concurrent async fetches for the same key into a single in-flight call."""

    def __init__(self, metrics: MetricsCollector) -> None:
        self._metrics = metrics
        self._inflight: Dict[str, asyncio.Task[T]] = {}

    async def do(self, key: str, fn: Callable[[], Awaitable[T]]) -> T:
        existing = self._inflight.get(key)
        if existing is not None:
            self._metrics.coalesced_reads += 1
            return await existing

        task = asyncio.create_task(fn())
        self._inflight[key] = task
        try:
            return await task
        finally:
            if self._inflight.get(key) is task:
                del self._inflight[key]

    def active_keys(self) -> int:
        return len(self._inflight)
