from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Awaitable, Callable, Optional

from src.models import WindowAggregate

EmitHook = Callable[[WindowAggregate, int], Awaitable[None]]


class AsyncSink(ABC):
    """Abstract asynchronous downstream sink for closed tumbling window aggregates."""

    @abstractmethod
    async def emit(self, aggregate: WindowAggregate) -> None:
        """Deliver a closed window aggregate downstream."""


class InMemorySink(AsyncSink):
    """In-memory sink capturing emitted aggregates with optional async hook for testing."""

    def __init__(self, emit_hook: Optional[EmitHook] = None) -> None:
        self._emit_hook = emit_hook
        self._emitted: list[WindowAggregate] = []
        self._attempt_count: int = 0

    @property
    def emitted(self) -> list[WindowAggregate]:
        return list(self._emitted)

    @property
    def attempt_count(self) -> int:
        return self._attempt_count

    async def emit(self, aggregate: WindowAggregate) -> None:
        self._attempt_count += 1
        attempt = self._attempt_count
        if self._emit_hook is not None:
            await self._emit_hook(aggregate, attempt)
        self._emitted.append(aggregate)
