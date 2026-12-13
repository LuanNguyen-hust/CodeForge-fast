from __future__ import annotations

from typing import Callable, List

from src.metrics import MetricsCollector

InvalidationListener = Callable[[str, int], None]


class InvalidationBus:
    """Publishes flag write invalidation events (key, new_version) to subscribed cache layers."""

    def __init__(self, metrics: MetricsCollector) -> None:
        self._metrics = metrics
        self._listeners: List[InvalidationListener] = []

    def subscribe(self, listener: InvalidationListener) -> None:
        self._listeners.append(listener)

    def publish(self, key: str, new_version: int) -> None:
        self._metrics.invalidations_received += 1
        for listener in self._listeners:
            listener(key, new_version)
