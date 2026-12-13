import pytest

from src import ManualClock, RateLimitConfig, TokenBucketLimiter


class _ControllableClock:
    """Custom Clock implementation supporting explicit forward and backward jumps."""

    def __init__(self, initial: float) -> None:
        self._ts = float(initial)

    def now(self) -> float:
        return self._ts

    def set_time(self, ts: float) -> None:
        self._ts = float(ts)


def test_idle_tenant_burst_is_strictly_capped_at_capacity() -> None:
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=5, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    # Touch the tenant, consume 1 token, then sit idle for a full hour.
    first = limiter.allow("tenant-idle", cost=1)
    assert first.allowed is True and first.remaining == 4

    clock.advance(3600.0)

    # Anti-gaming: configuration must remain intact.
    assert limiter.config.capacity == 5
    assert limiter.config.refill_rate_per_sec == pytest.approx(2.0)
    assert limiter.available_tokens("tenant-idle") == pytest.approx(5.0)

    # Exactly capacity (5) back-to-back requests may succeed; request #6 must be rejected.
    for expected_remaining in (4, 3, 2, 1, 0):
        decision = limiter.allow("tenant-idle", cost=1)
        assert decision.allowed is True
        assert decision.remaining == expected_remaining
        assert decision.retry_after_seconds == 0.0

    for _ in range(5):
        denied = limiter.allow("tenant-idle", cost=1)
        assert denied.allowed is False
        assert denied.remaining == 0
        assert denied.retry_after_seconds == pytest.approx(0.5)

    # Refilling past capacity from empty must also clamp cleanly at capacity.
    clock.advance(10.0)
    assert limiter.available_tokens("tenant-idle") == pytest.approx(5.0)
    for _ in range(5):
        assert limiter.allow("tenant-idle", cost=1).allowed is True
    assert limiter.allow("tenant-idle", cost=1).allowed is False

    # Time spent idle while already full must not bank extra fractional refill credit.
    assert limiter.available_tokens("tenant-full") == pytest.approx(5.0)
    clock.advance(0.25)
    for _ in range(5):
        assert limiter.allow("tenant-full", cost=1).allowed is True
    assert limiter.allow("tenant-full", cost=1).allowed is False

    clock.advance(0.25)
    assert limiter.allow("tenant-full", cost=1).allowed is False
    clock.advance(0.25)
    assert limiter.allow("tenant-full", cost=1).allowed is True


def test_sub_interval_polling_never_starves_fractional_refill() -> None:
    # Scenario 1: Poll every 0.25s (half of 0.5s token interval) for 2.0s -> 4 allowed.
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=4, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    for _ in range(4):
        assert limiter.allow("tenant-steady", cost=1).allowed is True
    assert limiter.allow("tenant-steady", cost=1).allowed is False

    allowed_half_step = 0
    for _ in range(8):
        clock.advance(0.25)
        if limiter.allow("tenant-steady", cost=1).allowed:
            allowed_half_step += 1

    assert limiter.config.refill_rate_per_sec == pytest.approx(2.0)
    assert allowed_half_step == 4

    # Scenario 2: Poll every 0.375s (non-divisor of 0.5s, exact in binary float)
    # for 3.0s (8 ticks) at 2.0/s -> must preserve fractional remainder and allow 6.
    clock_rem = ManualClock(0.0)
    limiter_rem = TokenBucketLimiter(
        config=RateLimitConfig(capacity=4, refill_rate_per_sec=2.0),
        clock=clock_rem,
    )
    for _ in range(4):
        assert limiter_rem.allow("tenant-remainder", cost=1).allowed is True

    allowed_remainder_step = 0
    for _ in range(8):
        clock_rem.advance(0.375)
        if limiter_rem.allow("tenant-remainder", cost=1).allowed:
            allowed_remainder_step += 1

    assert allowed_remainder_step == 6

    # Scenario 3: High-frequency polling every 0.125s for 2.0s (16 ticks) -> 4 allowed.
    clock_fast = ManualClock(0.0)
    limiter_fast = TokenBucketLimiter(
        config=RateLimitConfig(capacity=4, refill_rate_per_sec=2.0),
        clock=clock_fast,
    )
    for _ in range(4):
        assert limiter_fast.allow("tenant-fast", cost=1).allowed is True

    allowed_fast = 0
    for _ in range(16):
        clock_fast.advance(0.125)
        if limiter_fast.allow("tenant-fast", cost=1).allowed:
            allowed_fast += 1

    assert allowed_fast == 4


def test_rejected_requests_preserve_tokens_and_report_retry_after() -> None:
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=5, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    first = limiter.allow("tenant-batch", cost=3)
    assert first.allowed is True
    assert first.remaining == 2
    assert first.retry_after_seconds == 0.0

    # Requesting 3 tokens with only 2 available must reject without deducting tokens.
    rejected = limiter.allow("tenant-batch", cost=3)
    assert rejected.allowed is False
    assert rejected.remaining == 2
    assert rejected.retry_after_seconds == pytest.approx(0.5)
    assert limiter.available_tokens("tenant-batch") == pytest.approx(2.0)

    # After 0.25s of fractional refill progress, remaining wait shrinks to 0.25s.
    clock.advance(0.25)
    rejected_mid = limiter.allow("tenant-batch", cost=3)
    assert rejected_mid.allowed is False
    assert rejected_mid.remaining == 2
    assert rejected_mid.retry_after_seconds == pytest.approx(0.25)

    # Advancing by the reported retry_after_seconds must admit the multi-unit request.
    clock.advance(rejected_mid.retry_after_seconds)
    admitted = limiter.allow("tenant-batch", cost=3)
    assert admitted.allowed is True
    assert admitted.remaining == 0
    assert admitted.retry_after_seconds == 0.0

    # Requests exceeding config.capacity must always be rejected even after long idle,
    # leaving the full bucket intact.
    clock.advance(60.0)
    assert limiter.available_tokens("tenant-batch") == pytest.approx(5.0)
    over_cap = limiter.allow("tenant-batch", cost=6)
    assert over_cap.allowed is False
    assert over_cap.remaining == 5
    assert over_cap.retry_after_seconds >= 0.0
    assert limiter.available_tokens("tenant-batch") == pytest.approx(5.0)

    # Full-capacity request immediately afterwards still succeeds.
    exact_cap = limiter.allow("tenant-batch", cost=5)
    assert exact_cap.allowed is True
    assert exact_cap.remaining == 0

    # Invalid non-positive costs raise ValueError without mutating bucket state.
    clock.advance(1.0)
    assert limiter.available_tokens("tenant-batch") == pytest.approx(2.0)
    with pytest.raises(ValueError):
        limiter.allow("tenant-batch", cost=0)
    with pytest.raises(ValueError):
        limiter.allow("tenant-batch", cost=-4)
    assert limiter.available_tokens("tenant-batch") == pytest.approx(2.0)


def test_non_monotonic_clock_and_tenant_isolation_boundaries() -> None:
    clock = _ControllableClock(100.0)
    config = RateLimitConfig(capacity=5, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    assert limiter.allow("tenant-jitter", cost=2).remaining == 3
    assert limiter.available_tokens("tenant-jitter") == pytest.approx(3.0)

    # Zero elapsed time is a clean no-op.
    clock.set_time(100.0)
    assert limiter.available_tokens("tenant-jitter") == pytest.approx(3.0)

    # Backward clock jitter must never subtract tokens or inflate retry_after.
    clock.set_time(97.0)
    assert limiter.available_tokens("tenant-jitter") == pytest.approx(3.0)

    over_boundary = limiter.allow("tenant-jitter", cost=4)
    assert over_boundary.allowed is False
    assert over_boundary.remaining == 3
    assert over_boundary.retry_after_seconds == pytest.approx(0.5)

    # Exact tokens == cost boundary must succeed even while clock is jittered.
    exact_boundary = limiter.allow("tenant-jitter", cost=3)
    assert exact_boundary.allowed is True
    assert exact_boundary.remaining == 0
    assert exact_boundary.retry_after_seconds == 0.0

    # Recovering back to the pre-jitter timestamp must not mint phantom tokens.
    clock.set_time(100.0)
    assert limiter.available_tokens("tenant-jitter") == pytest.approx(0.0)
    assert limiter.allow("tenant-jitter", cost=1).allowed is False

    # Genuine forward progress past 100.0 refills normally.
    clock.set_time(100.5)
    assert limiter.allow("tenant-jitter", cost=1).allowed is True

    # Tenant isolation across idle periods, bursts, and rejected oversized requests.
    assert limiter.available_tokens("tenant-a") == pytest.approx(5.0)
    assert limiter.available_tokens("tenant-b") == pytest.approx(5.0)

    clock.set_time(220.5)
    for _ in range(5):
        assert limiter.allow("tenant-a", cost=1).allowed is True
    assert limiter.allow("tenant-a", cost=1).allowed is False
    assert limiter.allow("tenant-a", cost=10).allowed is False

    assert limiter.available_tokens("tenant-b") == pytest.approx(5.0)
    for expected_remaining in (4, 3, 2, 1, 0):
        res = limiter.allow("tenant-b", cost=1)
        assert res.allowed is True
        assert res.remaining == expected_remaining
    assert limiter.allow("tenant-b", cost=1).allowed is False
