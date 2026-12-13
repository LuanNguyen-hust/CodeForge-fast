from __future__ import annotations

import inspect
from collections.abc import Awaitable, Callable

from src.errors import FencingViolationError
from src.metrics import Metrics
from src.models import StorageRecord

WriteHook = Callable[[str, str, int], Awaitable[None] | None]


class VersionedStorage:
    """In-memory versioned key-value store accepting lease-scoped writes."""

    def __init__(
        self,
        metrics: Metrics,
        write_hook: WriteHook | None = None,
    ) -> None:
        self._metrics = metrics
        self._write_hook = write_hook
        self._records: dict[str, StorageRecord] = {}

    def seed(self, resource_id: str, value: str, version: int = 1) -> StorageRecord:
        if version < 1:
            raise ValueError("version must be >= 1")
        record = StorageRecord(resource_id=resource_id, value=value, version=version)
        self._records[resource_id] = record
        return record

    async def read(self, resource_id: str) -> StorageRecord | None:
        return self._records.get(resource_id)

    async def write(
        self,
        resource_id: str,
        value: str,
        fencing_token: int,
    ) -> StorageRecord:
        """Persist a new value for resource_id using the caller's fencing token.

        If configured, write_hook is invoked before applying the write to simulate
        storage RPC transit latency.
        """
        if self._write_hook is not None:
            hook_result = self._write_hook(resource_id, value, fencing_token)
            if inspect.isawaitable(hook_result):
                await hook_result

        if fencing_token <= 0:
            raise FencingViolationError(
                f"Invalid fencing token {fencing_token} for resource {resource_id!r}"
            )

        existing = self._records.get(resource_id)
        next_version = 1 if existing is None else existing.version + 1
        record = StorageRecord(
            resource_id=resource_id,
            value=value,
            version=next_version,
        )
        self._records[resource_id] = record
        self._metrics.writes_committed += 1
        return record
