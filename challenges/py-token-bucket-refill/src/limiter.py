from dataclasses import dataclass

from src.clock import Clock
from src.models import RateLimitConfig, RateLimitDecision


@dataclass
class _Bucket:
    tokens: float
    last_refill: float


class TokenBucketLimiter:
    """Per-tenant token bucket rate limiter backed by an injectable clock."""

    def __init__(self, config: RateLimitConfig, clock: Clock) -> None:
        self.config = config
        self._clock = clock
        self._buckets: dict[str, _Bucket] = {}

    def _get_or_create_bucket(self, tenant_id: str, now: float) -> _Bucket:
        bucket = self._buckets.get(tenant_id)
        if bucket is None:
            bucket = _Bucket(tokens=float(self.config.capacity), last_refill=now)
            self._buckets[tenant_id] = bucket
        return bucket

    def _refill(self, bucket: _Bucket, now: float) -> None:
        elapsed = now - bucket.last_refill
        added = int(elapsed * self.config.refill_rate_per_sec)
        bucket.tokens += added
        bucket.last_refill = now

    def available_tokens(self, tenant_id: str) -> float:
        now = self._clock.now()
        bucket = self._get_or_create_bucket(tenant_id, now)
        self._refill(bucket, now)
        return bucket.tokens

    def allow(self, tenant_id: str, cost: int = 1) -> RateLimitDecision:
        if cost <= 0:
            raise ValueError("cost must be a positive integer")

        now = self._clock.now()
        bucket = self._get_or_create_bucket(tenant_id, now)
        self._refill(bucket, now)

        if bucket.tokens >= cost:
            bucket.tokens -= cost
            return RateLimitDecision(
                allowed=True,
                remaining=int(bucket.tokens),
                retry_after_seconds=0.0,
            )

        deficit = cost - bucket.tokens
        retry_after = deficit / self.config.refill_rate_per_sec
        return RateLimitDecision(
            allowed=False,
            remaining=int(bucket.tokens),
            retry_after_seconds=retry_after,
        )
