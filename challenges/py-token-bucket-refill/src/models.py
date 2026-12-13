from dataclasses import dataclass


@dataclass(frozen=True)
class RateLimitConfig:
    """Configuration for a per-tenant token bucket policy."""

    capacity: int
    refill_rate_per_sec: float

    def __post_init__(self) -> None:
        if self.capacity <= 0:
            raise ValueError("capacity must be positive")
        if self.refill_rate_per_sec <= 0:
            raise ValueError("refill_rate_per_sec must be positive")


@dataclass(frozen=True)
class RateLimitDecision:
    """Outcome returned by TokenBucketLimiter.allow()."""

    allowed: bool
    remaining: int
    retry_after_seconds: float
