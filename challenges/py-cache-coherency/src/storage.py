from __future__ import annotations

import asyncio
from typing import Awaitable, Callable, Dict, Optional

from src.metrics import MetricsCollector
from src.models import FlagRecord, FlagRule
from src.serializer import clone_flag_record

ReadHook = Callable[[str, int, Optional[FlagRecord]], Awaitable[None]]


class VersionedBackingStore:
    """Authoritative versioned storage backend with deterministic async hooks for testing."""

    def __init__(
        self,
        *,
        metrics: MetricsCollector,
        read_latency_seconds: float = 0.0,
        read_hook: Optional[ReadHook] = None,
    ) -> None:
        self._metrics = metrics
        self._read_latency_seconds = read_latency_seconds
        self._read_hook = read_hook
        self._records: Dict[str, FlagRecord] = {}
        self._read_seq: int = 0

    def seed(self, key: str, rule: FlagRule, version: int = 1) -> FlagRecord:
        rec = FlagRecord(key=key, version=version, rule=rule)
        self._records[key] = clone_flag_record(rec)
        return clone_flag_record(rec)

    def current_version(self, key: str) -> int:
        rec = self._records.get(key)
        return rec.version if rec is not None else 0

    async def get(self, key: str) -> Optional[FlagRecord]:
        self._metrics.storage_reads += 1
        self._read_seq += 1
        call_seq = self._read_seq
        # Snapshot at read-start (simulates MVCC snapshot read before network return latency)
        snap = self._records.get(key)
        result = clone_flag_record(snap) if snap is not None else None

        if self._read_hook is not None:
            await self._read_hook(key, call_seq, result)
        elif self._read_latency_seconds > 0:
            await asyncio.sleep(self._read_latency_seconds)

        return result

    async def put(self, key: str, rule: FlagRule) -> FlagRecord:
        self._metrics.storage_writes += 1
        prev = self._records.get(key)
        next_version = (prev.version + 1) if prev is not None else 1
        rec = FlagRecord(key=key, version=next_version, rule=rule)
        self._records[key] = clone_flag_record(rec)
        return clone_flag_record(rec)
