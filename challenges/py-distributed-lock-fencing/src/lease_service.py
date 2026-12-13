from __future__ import annotations

import asyncio
from collections import deque

from src.clock import ManualClock
from src.errors import LeaseAcquisitionTimeoutError, LeaseOwnershipError
from src.metrics import Metrics
from src.models import Lease


class LeaseService:
    """In-memory per-resource exclusive lease coordinator with virtual clock TTLs."""

    def __init__(
        self,
        clock: ManualClock,
        metrics: Metrics,
        default_ttl: float = 5.0,
    ) -> None:
        if default_ttl <= 0:
            raise ValueError("default_ttl must be positive")
        self._clock = clock
        self._metrics = metrics
        self._default_ttl = float(default_ttl)
        self._leases: dict[str, Lease] = {}
        self._waiters: dict[str, deque[asyncio.Future[None]]] = {}
        self._next_token: int = 0

    def _is_expired(self, lease: Lease) -> bool:
        return self._clock.now() >= lease.expires_at

    def _grant_lease(self, resource_id: str, owner_id: str, ttl: float) -> Lease:
        self._next_token += 1
        lease = Lease(
            resource_id=resource_id,
            owner_id=owner_id,
            fencing_token=self._next_token,
            expires_at=self._clock.now() + ttl,
        )
        self._leases[resource_id] = lease
        self._metrics.leases_granted += 1
        return lease

    def current_holder(self, resource_id: str) -> Lease | None:
        """Return the active, non-expired lease for resource_id, or None."""
        lease = self._leases.get(resource_id)
        if lease is None or self._is_expired(lease):
            return None
        return lease

    async def acquire(
        self,
        resource_id: str,
        owner_id: str,
        ttl: float | None = None,
        timeout: float | None = None,
    ) -> Lease:
        """Acquire an exclusive lease for resource_id, waiting up to timeout seconds."""
        effective_ttl = self._default_ttl if ttl is None else float(ttl)
        if effective_ttl <= 0:
            raise ValueError("ttl must be positive")
        if timeout is not None and timeout < 0:
            raise ValueError("timeout must be non-negative")

        loop = asyncio.get_running_loop()
        deadline = None if timeout is None else loop.time() + timeout

        while True:
            existing = self._leases.get(resource_id)
            if existing is None or self._is_expired(existing):
                return self._grant_lease(resource_id, owner_id, effective_ttl)

            if deadline is not None:
                remaining = deadline - loop.time()
                if remaining <= 0:
                    raise LeaseAcquisitionTimeoutError(
                        f"Timed out waiting for lease on resource {resource_id!r}"
                    )
            else:
                remaining = None

            waiter: asyncio.Future[None] = loop.create_future()
            self._waiters.setdefault(resource_id, deque()).append(waiter)
            try:
                await asyncio.wait_for(waiter, timeout=remaining)
            except asyncio.TimeoutError as exc:
                raise LeaseAcquisitionTimeoutError(
                    f"Timed out waiting for lease on resource {resource_id!r}"
                ) from exc

    async def renew(
        self,
        lease: Lease,
        extra_ttl: float | None = None,
    ) -> Lease:
        """Extend an active lease's TTL relative to the current clock time."""
        extension = self._default_ttl if extra_ttl is None else float(extra_ttl)
        if extension <= 0:
            raise ValueError("extra_ttl must be positive")

        if lease.resource_id not in self._leases:
            raise LeaseOwnershipError(
                f"No active lease for resource {lease.resource_id!r}"
            )

        renewed = Lease(
            resource_id=lease.resource_id,
            owner_id=lease.owner_id,
            fencing_token=lease.fencing_token,
            expires_at=self._clock.now() + extension,
        )
        self._leases[lease.resource_id] = renewed
        self._metrics.renewals_completed += 1
        return renewed

    async def release(self, lease: Lease) -> None:
        """Release an active lease and wake the next waiting caller, if any."""
        if lease.resource_id not in self._leases:
            raise LeaseOwnershipError(
                f"No active lease for resource {lease.resource_id!r}"
            )

        self._leases.pop(lease.resource_id, None)
        self._metrics.releases_completed += 1

        queue = self._waiters.get(lease.resource_id)
        if queue:
            next_waiter = queue.popleft()
            if not next_waiter.done():
                next_waiter.set_result(None)
