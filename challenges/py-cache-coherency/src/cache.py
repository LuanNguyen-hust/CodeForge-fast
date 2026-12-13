from __future__ import annotations

import time
from collections import OrderedDict
from typing import Callable, Optional

from src.config import CacheConfig
from src.metrics import MetricsCollector
from src.models import CacheEntry, FlagRecord
from src.serializer import clone_flag_record


class AsyncLRUCache:
    """In-memory TTL LRU cache for versioned feature flag records."""

    def __init__(
        self,
        config: CacheConfig,
        metrics: MetricsCollector,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self._config = config
        self._metrics = metrics
        self._clock_fn = clock_fn
        self._entries: OrderedDict[str, CacheEntry] = OrderedDict()

    def get(self, key: str) -> Optional[FlagRecord]:
        entry = self._entries.get(key)
        if entry is None:
            return None
        if entry.expires_at <= self._clock_fn():
            del self._entries[key]
            return None
        self._entries.move_to_end(key)
        return clone_flag_record(entry.record)

    def put(self, key: str, record: FlagRecord) -> bool:
        now = self._clock_fn()
        self._entries[key] = CacheEntry(
            record=clone_flag_record(record),
            expires_at=now + self._config.ttl_seconds,
        )
        self._entries.move_to_end(key)
        while len(self._entries) > self._config.max_entries:
            self._entries.popitem(last=False)
        return True

    def invalidate(self, key: str) -> None:
        self._entries.pop(key, None)

    def size(self) -> int:
        return len(self._entries)
