from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable

from src.lease_service import LeaseService
from src.metrics import Metrics
from src.models import StorageRecord
from src.storage import VersionedStorage

TransformFn = Callable[[StorageRecord | None], Awaitable[str] | str]


class StorageCoordinator:
    """Coordinates leased read-modify-write updates against versioned storage."""

    def __init__(
        self,
        lease_service: LeaseService,
        storage: VersionedStorage,
        metrics: Metrics,
    ) -> None:
        self._lease_service = lease_service
        self._storage = storage
        self._metrics = metrics

    async def update_resource(
        self,
        resource_id: str,
        owner_id: str,
        transform_fn: TransformFn,
        timeout: float = 5.0,
    ) -> StorageRecord:
        """Acquire a lease, compute the next payload via transform_fn, commit, and release."""
        lease = await self._lease_service.acquire(
            resource_id=resource_id,
            owner_id=owner_id,
            timeout=timeout,
        )
        try:
            current = await self._storage.read(resource_id)
            transformed = transform_fn(current)
            new_value = (
                await transformed if inspect.isawaitable(transformed) else transformed
            )
            return await self._storage.write(
                resource_id=resource_id,
                value=new_value,
                fencing_token=lease.fencing_token,
            )
        finally:
            await self._lease_service.release(lease)
