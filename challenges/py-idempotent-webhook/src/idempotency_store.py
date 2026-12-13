from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Optional

from src.clock import Clock
from src.models import DeliveryResult, IdempotencyRecord, IdempotencyStatus


@dataclass(frozen=True)
class ClaimOutcome:
    acquired: bool
    existing_record: Optional[IdempotencyRecord] = None


class IdempotencyStore:
    """In-memory TTL store tracking webhook delivery idempotency records."""

    def __init__(self, clock: Clock, default_ttl_seconds: float = 86_400.0) -> None:
        self._clock = clock
        self._default_ttl_seconds = default_ttl_seconds
        self._records: Dict[str, IdempotencyRecord] = {}

    def _evict_if_expired(self, key: str) -> Optional[IdempotencyRecord]:
        rec = self._records.get(key)
        if rec is None:
            return None
        if rec.expires_at <= self._clock.now():
            del self._records[key]
            return None
        return rec

    def get(self, key: str) -> Optional[IdempotencyRecord]:
        return self._evict_if_expired(key)

    async def begin(
        self,
        key: str,
        fingerprint: str,
        ttl_seconds: Optional[float] = None,
    ) -> ClaimOutcome:
        existing = self._evict_if_expired(key)
        if existing is not None:
            if existing.status in (IdempotencyStatus.COMPLETED, IdempotencyStatus.FAILED):
                return ClaimOutcome(acquired=False, existing_record=existing)

        now = self._clock.now()
        ttl = ttl_seconds if ttl_seconds is not None else self._default_ttl_seconds
        self._records[key] = IdempotencyRecord(
            key=key,
            fingerprint=fingerprint,
            status=IdempotencyStatus.IN_PROGRESS,
            expires_at=now + ttl,
            created_at=now,
        )
        return ClaimOutcome(acquired=True)

    async def mark_completed(self, key: str, result: DeliveryResult) -> None:
        rec = self._records.get(key)
        if rec is None:
            return
        rec.status = IdempotencyStatus.COMPLETED
        rec.result = result

    async def mark_failed(self, key: str, reason: str) -> None:
        rec = self._records.get(key)
        if rec is None:
            return
        rec.status = IdempotencyStatus.FAILED
        rec.error_reason = reason
        rec.result = DeliveryResult(
            idempotency_key=key,
            status="DECLINED",
            error_reason=reason,
            replayed=False,
        )

    async def release(self, key: str) -> None:
        self._records.pop(key, None)
