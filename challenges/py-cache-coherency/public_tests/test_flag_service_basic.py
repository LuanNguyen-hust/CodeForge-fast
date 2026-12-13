from __future__ import annotations

import asyncio
import pytest

from src.cache import AsyncLRUCache
from src.config import CacheConfig
from src.invalidator import InvalidationBus
from src.metrics import MetricsCollector
from src.models import EvaluationContext, FlagRule
from src.service import FeatureFlagService
from src.storage import VersionedBackingStore


def build_service(*, read_latency_seconds: float = 0.0) -> tuple[FeatureFlagService, VersionedBackingStore, MetricsCollector]:
    metrics = MetricsCollector()
    config = CacheConfig(ttl_seconds=300.0, max_entries=64, enable_singleflight=True)
    storage = VersionedBackingStore(metrics=metrics, read_latency_seconds=read_latency_seconds)
    cache = AsyncLRUCache(config=config, metrics=metrics)
    bus = InvalidationBus(metrics=metrics)
    svc = FeatureFlagService(
        storage=storage,
        cache=cache,
        invalidator=bus,
        metrics=metrics,
        config=config,
    )
    return svc, storage, metrics


@pytest.mark.asyncio
async def test_read_through_cache_populates_and_evaluates_rules():
    svc, storage, metrics = build_service()
    storage.seed("checkout_v2", FlagRule(enabled=True, rollout_percent=0, allowlist_users=frozenset({"vip_1"})))

    first = await svc.get_flag("checkout_v2")
    second = await svc.get_flag("checkout_v2")

    assert first is not None and second is not None
    assert first.version == 1
    assert metrics.cache_misses == 1
    assert metrics.cache_hits == 1
    assert metrics.storage_reads == 1

    assert await svc.is_enabled("checkout_v2", EvaluationContext(user_id="vip_1")) is True
    assert await svc.is_enabled("checkout_v2", EvaluationContext(user_id="regular_user")) is False


@pytest.mark.asyncio
async def test_sequential_update_invalidates_warm_cache():
    svc, storage, metrics = build_service()
    storage.seed("dark_mode", FlagRule(enabled=False))

    assert await svc.is_enabled("dark_mode", EvaluationContext(user_id="u1")) is False
    updated = await svc.update_flag("dark_mode", FlagRule(enabled=True, rollout_percent=100))
    assert updated.version == 2

    assert await svc.is_enabled("dark_mode", EvaluationContext(user_id="u1")) is True
    assert metrics.invalidations_received == 1


@pytest.mark.asyncio
async def test_concurrent_cold_reads_coalesce_via_singleflight():
    svc, storage, metrics = build_service(read_latency_seconds=0.04)
    storage.seed("search_ranker", FlagRule(enabled=True, rollout_percent=100))

    results = await asyncio.gather(*(svc.get_flag("search_ranker") for _ in range(6)))

    assert all(r is not None and r.version == 1 for r in results)
    assert metrics.storage_reads == 1
    assert metrics.coalesced_reads == 5
