from __future__ import annotations

from collections import deque
from typing import Any

import pytest

from src.breaker import CircuitBreaker
from src.client import ResilientRpcClient
from src.clock import ManualClock
from src.errors import CircuitOpenError, UpstreamServiceError
from src.metrics import Metrics
from src.models import BreakerConfig, BreakerState


class ScriptedTransport:
    """Deterministic async transport replaying scripted responses or exceptions."""

    def __init__(self, outcomes: list[dict[str, Any] | Exception] | None = None) -> None:
        self._outcomes: deque[dict[str, Any] | Exception] = deque(outcomes or [])
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def enqueue(self, outcome: dict[str, Any] | Exception) -> None:
        self._outcomes.append(outcome)

    async def send(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((endpoint, dict(payload)))
        if not self._outcomes:
            return {"status": "ok", "endpoint": endpoint}
        nxt = self._outcomes.popleft()
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


@pytest.mark.asyncio
async def test_healthy_calls_succeed_and_increment_metrics():
    clock = ManualClock()
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ScriptedTransport(
        [
            {"order_id": "ord_1", "status": "confirmed"},
            {"order_id": "ord_2", "status": "confirmed"},
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    res1 = await client.call("/rpc/orders", {"id": 1})
    res2 = await client.call("/rpc/orders", {"id": 2})

    assert res1 == {"order_id": "ord_1", "status": "confirmed"}
    assert res2 == {"order_id": "ord_2", "status": "confirmed"}
    assert breaker.state == BreakerState.CLOSED
    assert metrics.total_requests == 2
    assert metrics.upstream_calls == 2
    assert metrics.rejected_open == 0
    assert metrics.upstream_failures == 0
    assert metrics.client_errors == 0
    assert metrics.state_transitions == 0


@pytest.mark.asyncio
async def test_sequential_upstream_failures_open_circuit_and_fail_fast():
    clock = ManualClock()
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ScriptedTransport(
        [
            UpstreamServiceError("503 unavailable"),
            UpstreamServiceError("503 unavailable"),
            UpstreamServiceError("503 unavailable"),
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    for idx in range(3):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/orders", {"attempt": idx})

    assert breaker.state == BreakerState.OPEN
    assert metrics.upstream_calls == 3
    assert metrics.upstream_failures == 3
    assert metrics.state_transitions == 1

    # While OPEN before cooldown expires, calls must fail fast without hitting upstream.
    with pytest.raises(CircuitOpenError):
        await client.call("/rpc/orders", {"attempt": 4})

    assert len(transport.calls) == 3
    assert metrics.upstream_calls == 3
    assert metrics.rejected_open == 1


@pytest.mark.asyncio
async def test_cooldown_expiry_allows_sequential_recovery_probe():
    clock = ManualClock()
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=2,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=1,
    )
    transport = ScriptedTransport(
        [
            UpstreamServiceError("502 bad gateway"),
            UpstreamServiceError("502 bad gateway"),
            {"status": "recovered"},
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    for idx in range(2):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/health", {"attempt": idx})

    assert breaker.state == BreakerState.OPEN

    clock.advance(10.0)
    recovered = await client.call("/rpc/health", {"attempt": 3})

    assert recovered == {"status": "recovered"}
    assert breaker.state == BreakerState.CLOSED
    assert len(transport.calls) == 3
    assert metrics.upstream_calls == 3
