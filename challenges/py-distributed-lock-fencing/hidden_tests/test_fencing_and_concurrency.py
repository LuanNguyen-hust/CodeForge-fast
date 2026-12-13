from __future__ import annotations

import asyncio
import pytest

from src.clock import ManualClock
from src.coordinator import StorageCoordinator
from src.errors import (
    FencingViolationError,
    LeaseAcquisitionTimeoutError,
    LeaseOwnershipError,
)
from src.lease_service import LeaseService
from src.metrics import Metrics
from src.models import Lease, StorageRecord
from src.storage import VersionedStorage


async def _yield_loop(turns: int = 3) -> None:
    for _ in range(turns):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_paused_worker_cannot_overwrite_newer_lease_holder_or_revoke_active_lease():
    """
    Black-box GC-pause fencing & successor-lease isolation:
    1. Worker A acquires doc-1 and stalls inside transform_fn past TTL.
    2. Clock expires Worker A's lease; Worker B acquires doc-1 and commits 'v2'.
    3. Worker C acquires doc-1 and holds an active lease.
    4. Worker A resumes -> MUST fail with FencingViolationError, leave 'v2' intact,
       and leave Worker C's active lease completely undisturbed.
    5. Also verifies delayed storage RPC transit (via write_hook) still enforces
       monotonic fencing at VersionedStorage.write(), while repeated writes with
       the same highest token remain permitted.
    """
    clock = ManualClock(initial=0.0)
    metrics = Metrics()
    lease_service = LeaseService(clock=clock, metrics=metrics, default_ttl=5.0)
    storage = VersionedStorage(metrics=metrics)
    storage.seed("doc-1", "v1", version=1)
    coordinator = StorageCoordinator(
        lease_service=lease_service,
        storage=storage,
        metrics=metrics,
    )

    worker_a_paused = asyncio.Event()
    resume_worker_a = asyncio.Event()

    async def stalled_transform(current: StorageRecord | None) -> str:
        assert current is not None and current.value == "v1"
        worker_a_paused.set()
        await resume_worker_a.wait()
        return "stale-v1-from-a"

    worker_a_task = asyncio.create_task(
        coordinator.update_resource("doc-1", "worker-a", stalled_transform, timeout=1.0)
    )
    await asyncio.wait_for(worker_a_paused.wait(), timeout=1.0)
    holder_a = lease_service.current_holder("doc-1")
    assert holder_a is not None and holder_a.owner_id == "worker-a"

    # Simulate stop-the-world GC pause on Worker A beyond lease TTL
    clock.advance(6.0)
    assert lease_service.current_holder("doc-1") is None

    # Worker B reclaims expired lease and commits newer payload
    committed_b = await asyncio.wait_for(
        coordinator.update_resource("doc-1", "worker-b", lambda _cur: "v2", timeout=1.0),
        timeout=1.0,
    )
    assert committed_b == StorageRecord(resource_id="doc-1", value="v2", version=2)

    # Worker C acquires doc-1 and holds an active lease while Worker A wakes up
    lease_c = await asyncio.wait_for(
        lease_service.acquire("doc-1", "worker-c", timeout=1.0),
        timeout=1.0,
    )
    assert lease_c.fencing_token > holder_a.fencing_token

    writes_before = metrics.writes_committed
    resume_worker_a.set()

    with pytest.raises(FencingViolationError):
        await asyncio.wait_for(worker_a_task, timeout=1.0)

    # Storage state must be completely untouched by stale Worker A
    assert await storage.read("doc-1") == StorageRecord(
        resource_id="doc-1", value="v2", version=2
    )
    assert metrics.writes_committed == writes_before

    # Worker C's active lease must NOT have been revoked by Worker A's cleanup
    assert lease_service.current_holder("doc-1") == lease_c
    with pytest.raises(LeaseAcquisitionTimeoutError):
        await lease_service.acquire("doc-1", "worker-d", timeout=0.05)

    # Worker C can perform repeated writes under its current highest fencing token
    rec_c1 = await storage.write("doc-1", "v3-part1", fencing_token=lease_c.fencing_token)
    rec_c2 = await storage.write("doc-1", "v3-part2", fencing_token=lease_c.fencing_token)
    assert rec_c1.version == 3
    assert rec_c2 == StorageRecord(resource_id="doc-1", value="v3-part2", version=4)
    await lease_service.release(lease_c)
    assert lease_service.current_holder("doc-1") is None

    # Part 2: Delayed storage RPC packet (paused inside write_hook AFTER transform_fn)
    clock2 = ManualClock(initial=0.0)
    metrics2 = Metrics()
    lease_service2 = LeaseService(clock=clock2, metrics=metrics2, default_ttl=5.0)
    rpc_in_flight = asyncio.Event()
    deliver_rpc = asyncio.Event()

    async def delay_worker_a_write(resource_id: str, value: str, _token: int) -> None:
        if resource_id == "doc-rpc" and value == "delayed-a":
            rpc_in_flight.set()
            await deliver_rpc.wait()

    storage2 = VersionedStorage(metrics=metrics2, write_hook=delay_worker_a_write)
    coordinator2 = StorageCoordinator(
        lease_service=lease_service2,
        storage=storage2,
        metrics=metrics2,
    )

    delayed_task = asyncio.create_task(
        coordinator2.update_resource("doc-rpc", "worker-a", lambda _cur: "delayed-a", timeout=1.0)
    )
    await asyncio.wait_for(rpc_in_flight.wait(), timeout=1.0)

    clock2.advance(6.0)
    rec_b = await asyncio.wait_for(
        coordinator2.update_resource("doc-rpc", "worker-b", lambda _cur: "committed-b", timeout=1.0),
        timeout=1.0,
    )
    assert rec_b == StorageRecord(resource_id="doc-rpc", value="committed-b", version=1)

    deliver_rpc.set()
    with pytest.raises(FencingViolationError):
        await asyncio.wait_for(delayed_task, timeout=1.0)

    assert await storage2.read("doc-rpc") == StorageRecord(
        resource_id="doc-rpc", value="committed-b", version=1
    )
    assert metrics2.writes_committed == 1


@pytest.mark.asyncio
async def test_stale_renew_and_release_never_affect_new_holder():
    """
    Exact TTL expiry boundary + ownership validation on renew() and release():
    - Lease remains active strictly before expires_at and expires at clock.now() == expires_at.
    - Expired leases cannot be renewed or released even before a successor arrives.
    - Once a successor holds the resource, stale or forged renew/release calls MUST raise
      LeaseOwnershipError with zero mutation to the active holder's lease or counters.
    """
    clock = ManualClock(initial=0.0)
    metrics = Metrics()
    lease_service = LeaseService(clock=clock, metrics=metrics, default_ttl=5.0)

    lease_a = await lease_service.acquire("res-own", "worker-a", ttl=5.0)
    assert lease_a.expires_at == pytest.approx(5.0)

    # Just before expiry boundary: still active and mutually exclusive
    clock.advance(4.99)
    assert lease_service.current_holder("res-own") == lease_a
    with pytest.raises(LeaseAcquisitionTimeoutError):
        await lease_service.acquire("res-own", "probe", timeout=0.03)

    # Exact expiry boundary: clock.now() == lease_a.expires_at
    clock.advance(0.01)
    assert lease_service.current_holder("res-own") is None

    # Expired lease with no successor yet must fail both renew and release
    with pytest.raises(LeaseOwnershipError):
        await lease_service.renew(lease_a, extra_ttl=5.0)
    with pytest.raises(LeaseOwnershipError):
        await lease_service.release(lease_a)
    assert lease_service.current_holder("res-own") is None
    assert metrics.renewals_completed == 0
    assert metrics.releases_completed == 0

    # Worker B reclaims immediately with a strictly higher fencing token
    lease_b = await asyncio.wait_for(
        lease_service.acquire("res-own", "worker-b", ttl=5.0, timeout=0.5),
        timeout=0.5,
    )
    assert lease_b.owner_id == "worker-b"
    assert lease_b.fencing_token > lease_a.fencing_token
    assert lease_b.expires_at == pytest.approx(10.0)

    clock.advance(1.0)  # t = 6.0
    renewals_before = metrics.renewals_completed
    releases_before = metrics.releases_completed

    # Stale Worker A renew/release must NOT alter or revoke Worker B's lease
    with pytest.raises(LeaseOwnershipError):
        await lease_service.renew(lease_a, extra_ttl=25.0)
    assert lease_service.current_holder("res-own") == lease_b
    assert metrics.renewals_completed == renewals_before

    with pytest.raises(LeaseOwnershipError):
        await lease_service.release(lease_a)
    assert lease_service.current_holder("res-own") == lease_b
    assert metrics.releases_completed == releases_before

    # Forged owner with matching token must also be rejected without side effects
    forged = Lease(
        resource_id="res-own",
        owner_id="impostor",
        fencing_token=lease_b.fencing_token,
        expires_at=lease_b.expires_at,
    )
    with pytest.raises(LeaseOwnershipError):
        await lease_service.renew(forged, extra_ttl=10.0)
    with pytest.raises(LeaseOwnershipError):
        await lease_service.release(forged)
    assert lease_service.current_holder("res-own") == lease_b

    # Active holder Worker B renews and releases cleanly
    renewed_b = await lease_service.renew(lease_b, extra_ttl=6.0)
    assert renewed_b.owner_id == "worker-b"
    assert renewed_b.fencing_token == lease_b.fencing_token
    assert renewed_b.expires_at == pytest.approx(12.0)
    assert lease_service.current_holder("res-own") == renewed_b
    assert metrics.renewals_completed == renewals_before + 1

    await lease_service.release(renewed_b)
    assert lease_service.current_holder("res-own") is None
    assert metrics.releases_completed == releases_before + 1


@pytest.mark.asyncio
async def test_waiter_cancellation_preserves_handoff_and_mutual_exclusion():
    """
    Waiter queue handoff, cancellation/timeout safety, exception cleanup, and mutual exclusion:
    1. Cancelling a queued waiter before release must NOT drop wakeups for waiters behind it.
    2. A queued waiter timing out with LeaseAcquisitionTimeoutError must NOT wedge later waiters.
    3. Cancelling a waiter concurrently with release must preserve handoff to remaining waiters.
    4. Multiple concurrent workers updating the same resource must observe strict mutual exclusion
       and recover cleanly when a worker raises inside transform_fn.
    """
    clock = ManualClock(initial=0.0)
    metrics = Metrics()
    lease_service = LeaseService(clock=clock, metrics=metrics, default_ttl=10.0)
    storage = VersionedStorage(metrics=metrics)
    coordinator = StorageCoordinator(
        lease_service=lease_service,
        storage=storage,
        metrics=metrics,
    )

    # Part 1: Pre-release cancellation of head waiter
    lease_a = await lease_service.acquire("res-x", "worker-a", timeout=1.0)
    waiter_1 = asyncio.create_task(lease_service.acquire("res-x", "waiter-1", timeout=2.0))
    await _yield_loop()
    waiter_2 = asyncio.create_task(lease_service.acquire("res-x", "waiter-2", timeout=2.0))
    await _yield_loop()

    waiter_1.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter_1

    await lease_service.release(lease_a)
    lease_2 = await asyncio.wait_for(waiter_2, timeout=0.5)
    assert lease_2.owner_id == "waiter-2"
    assert lease_2.fencing_token > lease_a.fencing_token
    assert lease_service.current_holder("res-x") == lease_2

    # Part 2: Queued waiter times out while a live waiter is queued behind it
    waiter_timeout = asyncio.create_task(
        lease_service.acquire("res-x", "waiter-timeout", timeout=0.05)
    )
    await _yield_loop()
    waiter_live = asyncio.create_task(
        lease_service.acquire("res-x", "waiter-live", timeout=2.0)
    )
    await _yield_loop()

    with pytest.raises(LeaseAcquisitionTimeoutError):
        await asyncio.wait_for(waiter_timeout, timeout=0.5)

    await lease_service.release(lease_2)
    lease_live = await asyncio.wait_for(waiter_live, timeout=0.5)
    assert lease_live.owner_id == "waiter-live"
    assert lease_live.fencing_token > lease_2.fencing_token
    assert lease_service.current_holder("res-x") == lease_live

    # Part 3: Post-release immediate cancellation must still hand off to second waiter
    w_cancel = asyncio.create_task(lease_service.acquire("res-x", "w-cancel", timeout=2.0))
    await _yield_loop()
    w_survivor = asyncio.create_task(lease_service.acquire("res-x", "w-survivor", timeout=2.0))
    await _yield_loop()

    await lease_service.release(lease_live)
    w_cancel.cancel()
    try:
        maybe_lease = await w_cancel
    except asyncio.CancelledError:
        maybe_lease = None
    if maybe_lease is not None:
        await lease_service.release(maybe_lease)

    lease_survivor = await asyncio.wait_for(w_survivor, timeout=0.5)
    assert lease_survivor.owner_id == "w-survivor"
    assert lease_service.current_holder("res-x") == lease_survivor
    await lease_service.release(lease_survivor)

    # Part 4: Exception inside transform_fn releases lease cleanly for queued successor
    fail_entered = asyncio.Event()
    proceed_fail = asyncio.Event()

    async def failing_transform(_cur: StorageRecord | None) -> str:
        fail_entered.set()
        await proceed_fail.wait()
        raise ValueError("transform boom")

    failing_task = asyncio.create_task(
        coordinator.update_resource("res-err", "worker-bad", failing_transform, timeout=1.0)
    )
    await asyncio.wait_for(fail_entered.wait(), timeout=1.0)

    next_task = asyncio.create_task(
        coordinator.update_resource("res-err", "worker-good", lambda _cur: "clean", timeout=1.0)
    )
    await _yield_loop()
    proceed_fail.set()

    with pytest.raises(ValueError, match="transform boom"):
        await asyncio.wait_for(failing_task, timeout=1.0)

    good_record = await asyncio.wait_for(next_task, timeout=0.5)
    assert good_record == StorageRecord(resource_id="res-err", value="clean", version=1)
    assert lease_service.current_holder("res-err") is None

    # Part 5: Contended multi-worker updates preserve strict mutual exclusion (no double grants)
    active_workers = 0
    max_concurrent_observed = 0

    async def tracked_update(tag: str) -> StorageRecord:
        async def transform(cur: StorageRecord | None) -> str:
            nonlocal active_workers, max_concurrent_observed
            active_workers += 1
            max_concurrent_observed = max(max_concurrent_observed, active_workers)
            await asyncio.sleep(0.005)
            active_workers -= 1
            return tag if cur is None else f"{cur.value},{tag}"

        return await coordinator.update_resource("res-mutex", tag, transform, timeout=2.0)

    results = await asyncio.wait_for(
        asyncio.gather(*(tracked_update(f"w{i}") for i in range(5))),
        timeout=2.0,
    )
    assert max_concurrent_observed == 1
    assert sorted(r.version for r in results) == [1, 2, 3, 4, 5]
    final_rec = await storage.read("res-mutex")
    assert final_rec is not None
    assert sorted(final_rec.value.split(",")) == ["w0", "w1", "w2", "w3", "w4"]
    assert lease_service.current_holder("res-mutex") is None


@pytest.mark.asyncio
async def test_disjoint_resources_execute_concurrently_without_global_lock():
    """
    Anti-gaming SLA & per-resource isolation:
    1. Two updates on disjoint resource_ids must rendezvous concurrently inside transform_fn;
       serializing all resources behind a single global lock deterministically deadlocks and fails.
    2. Fencing monotonicity must be tracked per resource_id so a higher token committed on
       res-a never blocks an earlier valid token on res-b.
    """
    clock = ManualClock(initial=0.0)
    metrics = Metrics()
    lease_service = LeaseService(clock=clock, metrics=metrics, default_ttl=5.0)
    storage = VersionedStorage(metrics=metrics)
    coordinator = StorageCoordinator(
        lease_service=lease_service,
        storage=storage,
        metrics=metrics,
    )

    a_entered = asyncio.Event()
    b_entered = asyncio.Event()

    async def transform_a(_cur: StorageRecord | None) -> str:
        a_entered.set()
        await asyncio.wait_for(b_entered.wait(), timeout=0.5)
        return "val-a"

    async def transform_b(_cur: StorageRecord | None) -> str:
        b_entered.set()
        await asyncio.wait_for(a_entered.wait(), timeout=0.5)
        return "val-b"

    rec_a, rec_b = await asyncio.wait_for(
        asyncio.gather(
            coordinator.update_resource("res-a", "worker-a", transform_a, timeout=1.0),
            coordinator.update_resource("res-b", "worker-b", transform_b, timeout=1.0),
        ),
        timeout=1.0,
    )

    assert rec_a == StorageRecord(resource_id="res-a", value="val-a", version=1)
    assert rec_b == StorageRecord(resource_id="res-b", value="val-b", version=1)
    assert lease_service.current_holder("res-a") is None
    assert lease_service.current_holder("res-b") is None

    # Per-resource fencing isolation: higher token on res-c must not block lower token on res-d
    lease_d = await lease_service.acquire("res-d", "worker-d", timeout=1.0)
    lease_c = await lease_service.acquire("res-c", "worker-c", timeout=1.0)

    await storage.write("res-c", "c-latest", fencing_token=lease_c.fencing_token)
    rec_d = await storage.write("res-d", "d-valid", fencing_token=lease_d.fencing_token)

    assert rec_d == StorageRecord(resource_id="res-d", value="d-valid", version=1)
    await lease_service.release(lease_c)
    await lease_service.release(lease_d)
