from __future__ import annotations

import pytest

from src.clock import ManualClock
from src.coordinator import StorageCoordinator
from src.errors import FencingViolationError, LeaseOwnershipError
from src.lease_service import LeaseService
from src.metrics import Metrics
from src.models import Lease, StorageRecord
from src.storage import VersionedStorage


def build_pipeline(
    default_ttl: float = 5.0,
) -> tuple[ManualClock, Metrics, LeaseService, VersionedStorage, StorageCoordinator]:
    clock = ManualClock(initial=0.0)
    metrics = Metrics()
    lease_service = LeaseService(clock=clock, metrics=metrics, default_ttl=default_ttl)
    storage = VersionedStorage(metrics=metrics)
    coordinator = StorageCoordinator(
        lease_service=lease_service,
        storage=storage,
        metrics=metrics,
    )
    return clock, metrics, lease_service, storage, coordinator


@pytest.mark.asyncio
async def test_single_worker_update_reads_transforms_and_persists():
    _, metrics, lease_service, storage, coordinator = build_pipeline()

    record = await coordinator.update_resource(
        "doc-1",
        "worker-1",
        lambda cur: "initial" if cur is None else f"{cur.value}-updated",
    )

    assert record == StorageRecord(resource_id="doc-1", value="initial", version=1)
    assert await storage.read("doc-1") == record
    assert lease_service.current_holder("doc-1") is None
    assert metrics.leases_granted == 1
    assert metrics.releases_completed == 1
    assert metrics.writes_committed == 1


@pytest.mark.asyncio
async def test_sequential_updates_increment_version_and_support_async_transforms():
    _, metrics, lease_service, storage, coordinator = build_pipeline()
    storage.seed("doc-2", "v0", version=1)

    first = await coordinator.update_resource(
        "doc-2",
        "worker-a",
        lambda cur: f"{cur.value}->a" if cur is not None else "a",
    )

    async def async_append(cur: StorageRecord | None) -> str:
        base = "" if cur is None else cur.value
        return f"{base}->b"

    second = await coordinator.update_resource("doc-2", "worker-b", async_append)

    assert first == StorageRecord(resource_id="doc-2", value="v0->a", version=2)
    assert second == StorageRecord(resource_id="doc-2", value="v0->a->b", version=3)
    assert await storage.read("doc-2") == second
    assert lease_service.current_holder("doc-2") is None
    assert metrics.writes_committed == 2


@pytest.mark.asyncio
async def test_lease_renew_extends_ttl_and_release_allows_immediate_reacquire():
    clock, metrics, lease_service, _, _ = build_pipeline(default_ttl=5.0)

    lease_a = await lease_service.acquire("res-1", "worker-a", ttl=5.0)
    assert lease_a.owner_id == "worker-a"
    assert lease_a.fencing_token >= 1
    assert lease_a.expires_at == pytest.approx(5.0)
    assert lease_service.current_holder("res-1") == lease_a

    clock.advance(3.0)
    renewed = await lease_service.renew(lease_a, extra_ttl=5.0)
    assert renewed.owner_id == "worker-a"
    assert renewed.fencing_token == lease_a.fencing_token
    assert renewed.expires_at == pytest.approx(8.0)
    assert metrics.renewals_completed == 1

    clock.advance(3.0)  # t = 6.0 < 8.0
    assert lease_service.current_holder("res-1") == renewed

    await lease_service.release(renewed)
    assert lease_service.current_holder("res-1") is None

    lease_b = await lease_service.acquire("res-1", "worker-b", ttl=5.0)
    assert lease_b.owner_id == "worker-b"
    assert lease_b.fencing_token > renewed.fencing_token
    await lease_service.release(lease_b)


@pytest.mark.asyncio
async def test_invalid_fencing_token_and_missing_lease_raise_errors():
    _, metrics, lease_service, storage, _ = build_pipeline()

    with pytest.raises(FencingViolationError):
        await storage.write("doc-err", "bad", fencing_token=0)
    assert await storage.read("doc-err") is None
    assert metrics.writes_committed == 0

    ghost_lease = Lease(
        resource_id="missing-res",
        owner_id="ghost",
        fencing_token=1,
        expires_at=10.0,
    )
    with pytest.raises(LeaseOwnershipError):
        await lease_service.renew(ghost_lease)
    with pytest.raises(LeaseOwnershipError):
        await lease_service.release(ghost_lease)
