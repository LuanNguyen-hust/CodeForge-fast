from __future__ import annotations

import asyncio
import pytest

from src.cache import AsyncLRUCache
from src.config import CacheConfig
from src.invalidator import InvalidationBus
from src.metrics import MetricsCollector
from src.models import EvaluationContext, FlagRecord, FlagRule
from src.service import FeatureFlagService
from src.storage import VersionedBackingStore


@pytest.mark.asyncio
async def test_stale_read_miss_does_not_poison_cache_after_concurrent_write():
    """
    Black-box read-through cache poisoning race:
    1. Reader A misses cache and snapshots v1 from storage, then stalls mid-flight.
    2. Writer B commits v2 (kill_switch=True) via update_flag().
    3. Reader A resumes and completes.
    Subsequent reads through FeatureFlagService MUST observe v2, never stale v1.
    """
    metrics = MetricsCollector()
    config = CacheConfig(ttl_seconds=300.0, max_entries=64, enable_singleflight=True)

    read_started = asyncio.Event()
    release_first_read = asyncio.Event()

    async def hook(key: str, call_seq: int, _snap: FlagRecord | None) -> None:
        if key == "payments_kill_switch" and call_seq == 1:
            read_started.set()
            await release_first_read.wait()

    storage = VersionedBackingStore(metrics=metrics, read_hook=hook)
    storage.seed("payments_kill_switch", FlagRule(enabled=True, kill_switch=False), version=1)

    cache = AsyncLRUCache(config=config, metrics=metrics)
    bus = InvalidationBus(metrics=metrics)
    svc = FeatureFlagService(storage=storage, cache=cache, invalidator=bus, metrics=metrics, config=config)

    reader_a = asyncio.create_task(svc.get_flag("payments_kill_switch"))
    await read_started.wait()

    # Writer B commits v2 while Reader A is stalled with v1 in flight
    updated = await svc.update_flag(
        "payments_kill_switch",
        FlagRule(enabled=True, kill_switch=True),
    )
    assert updated.version == 2

    # Release Reader A so its stale v1 finishes
    release_first_read.set()
    await reader_a

    # Subsequent reads MUST observe v2 (kill_switch=True), never stale v1
    fresh = await svc.get_flag("payments_kill_switch")
    assert fresh is not None
    assert fresh.version == 2
    assert fresh.rule.kill_switch is True
    assert await svc.is_enabled("payments_kill_switch", EvaluationContext(user_id="u1")) is False


@pytest.mark.asyncio
async def test_post_write_reader_does_not_coalesce_into_pre_write_flight():
    """
    Linearizability / read-your-own-writes invariant:
    1. Reader A starts a slow read-miss (v1) BEFORE Writer B updates the flag.
    2. Writer B commits v2 and returns.
    3. Reader C calls get_flag() AFTER update_flag() completed while Reader A is STILL in flight.
    Reader C MUST observe v2 without blocking on or joining Reader A's pre-write fetch.
    """
    metrics = MetricsCollector()
    config = CacheConfig(ttl_seconds=300.0, max_entries=64, enable_singleflight=True)

    first_read_entered = asyncio.Event()
    release_first_read = asyncio.Event()

    async def hook(key: str, call_seq: int, _snap: FlagRecord | None) -> None:
        if key == "pricing_tier" and call_seq == 1:
            first_read_entered.set()
            await release_first_read.wait()

    storage = VersionedBackingStore(metrics=metrics, read_hook=hook)
    storage.seed("pricing_tier", FlagRule(enabled=False), version=1)

    cache = AsyncLRUCache(config=config, metrics=metrics)
    bus = InvalidationBus(metrics=metrics)
    svc = FeatureFlagService(storage=storage, cache=cache, invalidator=bus, metrics=metrics, config=config)

    reader_a = asyncio.create_task(svc.get_flag("pricing_tier"))
    await first_read_entered.wait()

    # Writer B commits v2 while Reader A is still in flight
    updated = await svc.update_flag("pricing_tier", FlagRule(enabled=True, rollout_percent=100))
    assert updated.version == 2

    # Reader C arrives AFTER update_flag() returned while Reader A is STILL running
    reader_c = await asyncio.wait_for(svc.get_flag("pricing_tier"), timeout=1.0)
    assert reader_c is not None
    assert reader_c.version == 2
    assert reader_c.rule.enabled is True

    # Clean up stalled Reader A and verify cache still serves v2
    release_first_read.set()
    await reader_a
    final_rec = await svc.get_flag("pricing_tier")
    assert final_rec is not None and final_rec.version == 2


@pytest.mark.asyncio
async def test_cancelling_one_coalesced_waiter_does_not_abort_sibling_readers():
    """
    Waiter cancellation safety:
    If the leading caller waiting on a coalesced fetch is cancelled mid-flight,
    sibling callers waiting on the same key must still receive the fetched record
    without receiving CancelledError.
    """
    metrics = MetricsCollector()
    config = CacheConfig(ttl_seconds=300.0, max_entries=64, enable_singleflight=True)

    fetch_started = asyncio.Event()
    release_fetch = asyncio.Event()

    async def hook(key: str, call_seq: int, _snap: FlagRecord | None) -> None:
        if key == "reco_model" and call_seq == 1:
            fetch_started.set()
            await release_fetch.wait()

    storage = VersionedBackingStore(metrics=metrics, read_hook=hook)
    storage.seed("reco_model", FlagRule(enabled=True, rollout_percent=100), version=1)

    cache = AsyncLRUCache(config=config, metrics=metrics)
    bus = InvalidationBus(metrics=metrics)
    svc = FeatureFlagService(storage=storage, cache=cache, invalidator=bus, metrics=metrics, config=config)

    leader = asyncio.create_task(svc.get_flag("reco_model"))
    await fetch_started.wait()

    followers = [asyncio.create_task(svc.get_flag("reco_model")) for _ in range(4)]
    await asyncio.sleep(0)  # Let followers attach to the active flight

    leader.cancel()
    with pytest.raises(asyncio.CancelledError):
        await leader

    release_fetch.set()
    results = await asyncio.gather(*followers)

    assert all(r is not None and r.version == 1 and r.rule.enabled is True for r in results)
    assert metrics.storage_reads == 1
    assert metrics.coalesced_reads == 4


@pytest.mark.asyncio
async def test_out_of_order_invalidations_and_stress_preserve_monotonic_coherency():
    """
    Black-box monotonic coherency under out-of-order peer invalidations and concurrent load:
    1. A read-miss snapshots v3 and stalls in flight.
    2. A peer replica advances storage to v5 and publishes invalidations out of order (v5, then delayed v3).
    3. The stalled v3 read completes; subsequent reads through FeatureFlagService MUST observe v5.
    4. Concurrent mixed reader/writer stress settles on the latest version while keeping caching
       and request coalescing genuinely active.
    """
    metrics = MetricsCollector()
    config = CacheConfig(ttl_seconds=300.0, max_entries=64, enable_singleflight=True)

    stale_v3_started = asyncio.Event()
    release_stale_v3 = asyncio.Event()

    async def hook(key: str, call_seq: int, _snap: FlagRecord | None) -> None:
        if key == "peer_flag" and call_seq == 1:
            stale_v3_started.set()
            await release_stale_v3.wait()

    storage = VersionedBackingStore(metrics=metrics, read_latency_seconds=0.005, read_hook=hook)
    storage.seed("peer_flag", FlagRule(enabled=False), version=3)

    cache = AsyncLRUCache(config=config, metrics=metrics)
    bus = InvalidationBus(metrics=metrics)
    svc = FeatureFlagService(storage=storage, cache=cache, invalidator=bus, metrics=metrics, config=config)

    stalled_reader = asyncio.create_task(svc.get_flag("peer_flag"))
    await stale_v3_started.wait()

    # Peer replica writes v5 directly to authoritative store and broadcasts out-of-order invalidations
    storage.seed("peer_flag", FlagRule(enabled=True, rollout_percent=100), version=5)
    bus.publish("peer_flag", 5)
    bus.publish("peer_flag", 3)

    release_stale_v3.set()
    await stalled_reader

    settled_peer = await svc.get_flag("peer_flag")
    assert settled_peer is not None
    assert settled_peer.version == 5
    assert settled_peer.rule.enabled is True

    # Concurrent mixed readers and writers on a second key with real latency
    storage.seed("global_flag", FlagRule(enabled=False), version=1)

    async def writer_loop() -> None:
        for i in range(10):
            await asyncio.sleep(0.002)
            await svc.update_flag("global_flag", FlagRule(enabled=(i % 2 == 0), rollout_percent=100))

    async def reader_burst() -> None:
        for _ in range(15):
            await svc.get_flag("global_flag")
            await asyncio.sleep(0.001)

    await asyncio.gather(
        writer_loop(),
        *(reader_burst() for _ in range(6)),
    )

    latest_ver = storage.current_version("global_flag")
    assert latest_ver == 11

    settled = await svc.get_flag("global_flag")
    assert settled is not None
    assert settled.version == latest_ver
    assert settled.rule.enabled is False  # last i=9 -> 9 % 2 == 0 is False

    # Warm follow-up read must hit cache and coalescing must remain active
    warm = await svc.get_flag("global_flag")
    assert warm is not None and warm.version == latest_ver
    assert metrics.cache_hits > 0
    assert metrics.coalesced_reads > 0
