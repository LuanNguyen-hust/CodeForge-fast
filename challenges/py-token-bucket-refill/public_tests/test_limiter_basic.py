import pytest

from src import ManualClock, RateLimitConfig, TokenBucketLimiter


def test_initial_burst_up_to_capacity_then_rejects() -> None:
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=3, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    d1 = limiter.allow("tenant-alpha")
    d2 = limiter.allow("tenant-alpha")
    d3 = limiter.allow("tenant-alpha")
    d4 = limiter.allow("tenant-alpha")

    assert d1.allowed is True and d1.remaining == 2 and d1.retry_after_seconds == 0.0
    assert d2.allowed is True and d2.remaining == 1 and d2.retry_after_seconds == 0.0
    assert d3.allowed is True and d3.remaining == 0 and d3.retry_after_seconds == 0.0
    assert d4.allowed is False and d4.remaining == 0
    assert d4.retry_after_seconds == pytest.approx(0.5)


def test_whole_second_refill_restores_tokens() -> None:
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=4, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    for _ in range(4):
        assert limiter.allow("tenant-beta").allowed is True
    assert limiter.allow("tenant-beta").allowed is False

    clock.advance(1.0)
    assert limiter.available_tokens("tenant-beta") == pytest.approx(2.0)

    r1 = limiter.allow("tenant-beta")
    r2 = limiter.allow("tenant-beta")
    r3 = limiter.allow("tenant-beta")
    assert r1.allowed is True and r1.remaining == 1
    assert r2.allowed is True and r2.remaining == 0
    assert r3.allowed is False


def test_tenants_have_isolated_buckets() -> None:
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=2, refill_rate_per_sec=1.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    assert limiter.allow("tenant-a").allowed is True
    assert limiter.allow("tenant-a").allowed is True
    assert limiter.allow("tenant-a").allowed is False

    b1 = limiter.allow("tenant-b")
    b2 = limiter.allow("tenant-b")
    assert b1.allowed is True and b1.remaining == 1
    assert b2.allowed is True and b2.remaining == 0


def test_non_positive_cost_raises_value_error() -> None:
    clock = ManualClock(0.0)
    config = RateLimitConfig(capacity=3, refill_rate_per_sec=2.0)
    limiter = TokenBucketLimiter(config=config, clock=clock)

    with pytest.raises(ValueError):
        limiter.allow("tenant-invalid", cost=0)

    with pytest.raises(ValueError):
        limiter.allow("tenant-invalid", cost=-3)

    assert limiter.available_tokens("tenant-invalid") == pytest.approx(3.0)


def test_invalid_config_raises_value_error() -> None:
    with pytest.raises(ValueError):
        RateLimitConfig(capacity=0, refill_rate_per_sec=1.0)

    with pytest.raises(ValueError):
        RateLimitConfig(capacity=5, refill_rate_per_sec=0.0)

    with pytest.raises(ValueError):
        RateLimitConfig(capacity=5, refill_rate_per_sec=-2.0)
