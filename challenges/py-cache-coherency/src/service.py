from __future__ import annotations

from typing import Optional

from src.cache import AsyncLRUCache
from src.config import CacheConfig
from src.evaluator import FlagEvaluator
from src.invalidator import InvalidationBus
from src.metrics import MetricsCollector
from src.models import EvaluationContext, FlagRecord, FlagRule
from src.singleflight import SingleFlight
from src.storage import VersionedBackingStore


class FeatureFlagService:
    """Layered read-through feature flag service with LRU caching and SingleFlight coalescing."""

    def __init__(
        self,
        *,
        storage: VersionedBackingStore,
        cache: AsyncLRUCache,
        invalidator: InvalidationBus,
        metrics: MetricsCollector,
        config: CacheConfig | None = None,
        evaluator: FlagEvaluator | None = None,
    ) -> None:
        self._storage = storage
        self._cache = cache
        self._invalidator = invalidator
        self._metrics = metrics
        self._config = config or CacheConfig()
        self._evaluator = evaluator or FlagEvaluator()
        self._singleflight: SingleFlight[Optional[FlagRecord]] = SingleFlight(metrics)

        self._invalidator.subscribe(self._on_invalidation)

    def _on_invalidation(self, key: str, new_version: int) -> None:
        self._cache.invalidate(key)

    async def get_flag(self, key: str) -> Optional[FlagRecord]:
        cached = self._cache.get(key)
        if cached is not None:
            self._metrics.cache_hits += 1
            return cached

        self._metrics.cache_misses += 1

        async def load_and_populate() -> Optional[FlagRecord]:
            record = await self._storage.get(key)
            if record is not None:
                self._cache.put(key, record)
            return record

        if self._config.enable_singleflight:
            return await self._singleflight.do(key, load_and_populate)
        return await load_and_populate()

    async def update_flag(self, key: str, rule: FlagRule) -> FlagRecord:
        updated = await self._storage.put(key, rule)
        self._invalidator.publish(key, updated.version)
        return updated

    async def is_enabled(self, key: str, ctx: EvaluationContext) -> bool:
        record = await self.get_flag(key)
        if record is None:
            return False
        return self._evaluator.evaluate(key, record.rule, ctx)
