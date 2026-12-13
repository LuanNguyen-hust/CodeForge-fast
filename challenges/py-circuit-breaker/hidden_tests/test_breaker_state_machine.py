from __future__ import annotations

import asyncio
from collections import deque
from typing import Any

import pytest

from src.breaker import CircuitBreaker
from src.client import ResilientRpcClient
from src.clock import ManualClock
from src.errors import (
    CircuitOpenError,
    ClientBadRequestError,
    UpstreamServiceError,
    UpstreamTimeoutError,
)
from src.metrics import Metrics
from src.models import BreakerConfig, BreakerState


class ControllableTransport:
    """Black-box async RPC transport supporting scripted outcomes and deterministic event gates."""

    def __init__(self, outcomes: list[dict[str, Any] | Exception] | None = None) -> None:
        self._outcomes: deque[dict[str, Any] | Exception] = deque(outcomes or [])
        self.total_calls: int = 0
        self.active_calls: int = 0
        self.max_concurrent_calls: int = 0
        self._gate_release: asyncio.Event | None = None
        self._notify_at_active: int | None = None
        self._active_reached: asyncio.Event | None = None
        self._barrier_target: int | None = None
        self._barrier_event: asyncio.Event | None = None

    def enqueue(self, *outcomes: dict[str, Any] | Exception) -> None:
        self._outcomes.extend(outcomes)

    def reset_concurrency_watermark(self) -> None:
        self.max_concurrent_calls = 0

    def enable_gate(
        self,
        *,
        release_event: asyncio.Event,
        notify_at_active: int = 1,
    ) -> asyncio.Event:
        self._gate_release = release_event
        self._notify_at_active = notify_at_active
        self._active_reached = asyncio.Event()
        self._barrier_target = None
        self._barrier_event = None
        return self._active_reached

    def enable_barrier(self, target_concurrency: int) -> None:
        self._gate_release = None
        self._notify_at_active = None
        self._active_reached = None
        self._barrier_target = target_concurrency
        self._barrier_event = asyncio.Event()

    def disable_gates(self) -> None:
        self._gate_release = None
        self._notify_at_active = None
        self._active_reached = None
        self._barrier_target = None
        self._barrier_event = None

    async def send(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]:
        self.total_calls += 1
        self.active_calls += 1
        if self.active_calls > self.max_concurrent_calls:
            self.max_concurrent_calls = self.active_calls
        try:
            if (
                self._active_reached is not None
                and self._notify_at_active is not None
                and self.active_calls >= self._notify_at_active
            ):
                self._active_reached.set()

            if self._gate_release is not None:
                await asyncio.wait_for(self._gate_release.wait(), timeout=2.0)

            if self._barrier_target is not None and self._barrier_event is not None:
                if self.active_calls >= self._barrier_target:
                    self._barrier_event.set()
                await asyncio.wait_for(self._barrier_event.wait(), timeout=2.0)

            if not self._outcomes:
                return {"status": "ok", "endpoint": endpoint, "payload": payload}
            nxt = self._outcomes.popleft()
            if isinstance(nxt, Exception):
                raise nxt
            return nxt
        finally:
            self.active_calls -= 1


async def _yield_loop(ticks: int = 10) -> None:
    for _ in range(ticks):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_client_4xx_errors_never_trip_circuit_or_count_as_upstream_faults():
    clock = ManualClock()
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ControllableTransport()
    for idx in range(config.failure_threshold + 5):
        transport.enqueue(ClientBadRequestError(f"400 malformed payload #{idx}"))
    transport.enqueue({"status": "ok", "order": "ord_valid"})

    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    for idx in range(config.failure_threshold + 5):
        with pytest.raises(ClientBadRequestError, match=f"400 malformed payload #{idx}"):
            await client.call("/rpc/orders", {"bad": idx})

    assert breaker.state == BreakerState.CLOSED
    assert metrics.client_errors == config.failure_threshold + 5
    assert metrics.upstream_failures == 0
    assert metrics.rejected_open == 0
    assert metrics.upstream_calls == config.failure_threshold + 5
    assert metrics.state_transitions == 0

    result = await client.call("/rpc/orders", {"good": True})
    assert result == {"status": "ok", "order": "ord_valid"}
    assert breaker.state == BreakerState.CLOSED

    # UpstreamTimeoutError must count toward failure_threshold and open the circuit.
    transport.enqueue(
        UpstreamTimeoutError("rpc deadline exceeded #1"),
        UpstreamTimeoutError("rpc deadline exceeded #2"),
        UpstreamTimeoutError("rpc deadline exceeded #3"),
    )
    for idx in range(3):
        with pytest.raises(UpstreamTimeoutError):
            await client.call("/rpc/orders", {"timeout": idx})

    assert breaker.state == BreakerState.OPEN
    assert metrics.upstream_failures == 3

    calls_at_open = transport.total_calls
    with pytest.raises(CircuitOpenError):
        await client.call("/rpc/orders", {"after_open": True})
    assert transport.total_calls == calls_at_open
    assert metrics.rejected_open == 1


@pytest.mark.asyncio
async def test_half_open_bounds_concurrent_probes_and_prevents_thundering_herd():
    clock = ManualClock()
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ControllableTransport(
        [
            UpstreamServiceError("503 #1"),
            UpstreamServiceError("503 #2"),
            UpstreamServiceError("503 #3"),
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    for idx in range(3):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/payments", {"attempt": idx})
    assert breaker.state == BreakerState.OPEN

    clock.advance(10.0)
    transport.reset_concurrency_watermark()
    release_probe = asyncio.Event()
    probe_entered = transport.enable_gate(release_event=release_probe, notify_at_active=1)

    tasks = [
        asyncio.create_task(client.call("/rpc/payments", {"burst_id": i}))
        for i in range(6)
    ]
    try:
        await asyncio.wait_for(probe_entered.wait(), timeout=2.0)
        await _yield_loop()

        assert breaker.state == BreakerState.HALF_OPEN
        assert transport.active_calls == 1
        assert transport.max_concurrent_calls == 1
        assert transport.total_calls == 4

        done_tasks = [t for t in tasks if t.done()]
        pending_tasks = [t for t in tasks if not t.done()]
        assert len(done_tasks) == 5
        assert len(pending_tasks) == 1

        for rejected in done_tasks:
            with pytest.raises(CircuitOpenError):
                rejected.result()
        assert metrics.rejected_open == 5

        # Complete first probe: still HALF_OPEN because threshold is 2.
        release_probe.set()
        probe1_result = await asyncio.wait_for(pending_tasks[0], timeout=2.0)
        assert probe1_result["status"] == "ok"
        assert breaker.state == BreakerState.HALF_OPEN
    finally:
        release_probe.set()
        for t in tasks:
            if not t.done():
                t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    # Complete second probe: transitions back to CLOSED.
    transport.disable_gates()
    probe2_result = await client.call("/rpc/payments", {"probe": 2})
    assert probe2_result["status"] == "ok"
    assert breaker.state == BreakerState.CLOSED

    # Returning to CLOSED must restore full concurrency (defeats global single-concurrency lock).
    transport.reset_concurrency_watermark()
    transport.enable_barrier(target_concurrency=4)
    closed_results = await asyncio.gather(
        *(client.call("/rpc/payments", {"closed_id": i}) for i in range(4))
    )
    assert len(closed_results) == 4
    assert transport.max_concurrent_calls == 4

    # Verify exact N vs N+1 admission boundary for half_open_max_probes = 2.
    clock2 = ManualClock()
    metrics2 = Metrics()
    config2 = BreakerConfig(
        failure_threshold=2,
        cooldown_seconds=5.0,
        half_open_max_probes=2,
        half_open_success_threshold=2,
    )
    transport2 = ControllableTransport(
        [
            UpstreamServiceError("503 #1"),
            UpstreamServiceError("503 #2"),
        ]
    )
    breaker2 = CircuitBreaker(config=config2, clock=clock2, metrics=metrics2)
    client2 = ResilientRpcClient(transport=transport2, breaker=breaker2, metrics=metrics2)

    for idx in range(2):
        with pytest.raises(UpstreamServiceError):
            await client2.call("/rpc/inventory", {"attempt": idx})
    assert breaker2.state == BreakerState.OPEN

    clock2.advance(5.0)
    transport2.reset_concurrency_watermark()
    release_pair = asyncio.Event()
    pair_entered = transport2.enable_gate(release_event=release_pair, notify_at_active=2)

    burst2 = [
        asyncio.create_task(client2.call("/rpc/inventory", {"id": i}))
        for i in range(5)
    ]
    try:
        await asyncio.wait_for(pair_entered.wait(), timeout=2.0)
        await _yield_loop()

        assert transport2.active_calls == 2
        assert transport2.max_concurrent_calls == 2
        done2 = [t for t in burst2 if t.done()]
        pending2 = [t for t in burst2 if not t.done()]
        assert len(done2) == 3
        assert len(pending2) == 2
        for rejected in done2:
            with pytest.raises(CircuitOpenError):
                rejected.result()
        assert metrics2.rejected_open == 3

        release_pair.set()
        completed2 = await asyncio.gather(*pending2)
        assert len(completed2) == 2
        assert breaker2.state == BreakerState.CLOSED
    finally:
        release_pair.set()
        for t in burst2:
            if not t.done():
                t.cancel()
        await asyncio.gather(*burst2, return_exceptions=True)


@pytest.mark.asyncio
async def test_half_open_failure_reopens_with_fresh_cooldown_and_resets_progress():
    clock = ManualClock(initial=1_000.0)
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ControllableTransport(
        [
            UpstreamServiceError("503 #1"),
            UpstreamServiceError("503 #2"),
            UpstreamServiceError("503 #3"),
            {"status": "ok", "probe": 1},
            UpstreamServiceError("503 probe #2 failed"),
            {"status": "ok", "recovery": 1},
            {"status": "ok", "recovery": 2},
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    for idx in range(3):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/checkout", {"attempt": idx})
    assert breaker.state == BreakerState.OPEN

    # Cooldown elapses; first probe succeeds (1 of 2 needed).
    clock.advance(10.0)
    first_probe = await client.call("/rpc/checkout", {"probe": 1})
    assert first_probe == {"status": "ok", "probe": 1}
    assert breaker.state == BreakerState.HALF_OPEN

    # Second probe fails at t = 1012.0 -> must immediately re-open for a FULL fresh 10.0s cooldown.
    clock.advance(2.0)
    with pytest.raises(UpstreamServiceError, match="503 probe #2 failed"):
        await client.call("/rpc/checkout", {"probe": 2})
    assert breaker.state == BreakerState.OPEN

    calls_after_reopen = transport.total_calls

    # Advance to cooldown - 0.1 (9.9s after re-open; 21.9s after original open) -> MUST fail fast!
    clock.advance(9.9)
    with pytest.raises(CircuitOpenError):
        await client.call("/rpc/checkout", {"too_early": True})
    assert transport.total_calls == calls_after_reopen
    assert breaker.state == BreakerState.OPEN

    # Advance final 0.1s to reach exact fresh cooldown -> probe 1 succeeds, MUST still be HALF_OPEN!
    clock.advance(0.1)
    rec1 = await client.call("/rpc/checkout", {"recovery": 1})
    assert rec1 == {"status": "ok", "recovery": 1}
    assert breaker.state == BreakerState.HALF_OPEN

    # Probe 2 completes full half_open_success_threshold=2 -> transitions to CLOSED.
    rec2 = await client.call("/rpc/checkout", {"recovery": 2})
    assert rec2 == {"status": "ok", "recovery": 2}
    assert breaker.state == BreakerState.CLOSED


@pytest.mark.asyncio
async def test_half_open_probe_cancellation_and_4xx_release_probe_slot_cleanly():
    clock = ManualClock()
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ControllableTransport(
        [
            UpstreamServiceError("503 #1"),
            UpstreamServiceError("503 #2"),
            UpstreamServiceError("503 #3"),
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    for idx in range(3):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/billing", {"attempt": idx})
    assert breaker.state == BreakerState.OPEN

    # Enter HALF_OPEN and block the single probe slot in flight.
    clock.advance(10.0)
    release_probe = asyncio.Event()
    probe_entered = transport.enable_gate(release_event=release_probe, notify_at_active=1)

    cancelled_probe = asyncio.create_task(client.call("/rpc/billing", {"probe": "cancelled"}))
    concurrent_probe: asyncio.Task[dict[str, Any]] | None = None
    try:
        await asyncio.wait_for(probe_entered.wait(), timeout=2.0)

        # Confirm the single probe slot is actively occupied while in flight (non-blocking check).
        concurrent_probe = asyncio.create_task(client.call("/rpc/billing", {"concurrent": True}))
        await _yield_loop()
        assert concurrent_probe.done(), (
            "Expected concurrent call during active HALF_OPEN probe to fail fast with CircuitOpenError"
        )
        with pytest.raises(CircuitOpenError):
            concurrent_probe.result()

        # Cancel the in-flight probe -> must release slot cleanly without tripping or wedging HALF_OPEN.
        cancelled_probe.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cancelled_probe
    finally:
        release_probe.set()
        for task in (cancelled_probe, concurrent_probe):
            if task is not None and not task.done():
                task.cancel()
        await asyncio.gather(
            *(t for t in (cancelled_probe, concurrent_probe) if t is not None),
            return_exceptions=True,
        )

    assert breaker.state == BreakerState.HALF_OPEN

    # Subsequent probe must acquire the freed slot and succeed (1 of 2 successes).
    transport.disable_gates()
    transport.enqueue(
        {"status": "ok", "step": 1},
        ClientBadRequestError("400 invalid coupon"),
        {"status": "ok", "step": 2},
    )
    step1 = await client.call("/rpc/billing", {"step": 1})
    assert step1 == {"status": "ok", "step": 1}
    assert breaker.state == BreakerState.HALF_OPEN

    # A 4xx ClientBadRequestError during HALF_OPEN must propagate, release the slot,
    # NOT trip OPEN, and NOT count as the 2nd recovery success.
    with pytest.raises(ClientBadRequestError, match="400 invalid coupon"):
        await client.call("/rpc/billing", {"step": "bad_4xx"})
    assert breaker.state == BreakerState.HALF_OPEN
    assert metrics.client_errors == 1

    # Final healthy probe acquires the freed slot and closes the circuit cleanly.
    step2 = await client.call("/rpc/billing", {"step": 2})
    assert step2 == {"status": "ok", "step": 2}
    assert breaker.state == BreakerState.CLOSED


@pytest.mark.asyncio
async def test_closed_success_resets_failure_streak_and_open_blocks_upstream():
    clock = ManualClock(initial=1_000.0)
    metrics = Metrics()
    config = BreakerConfig(
        failure_threshold=3,
        cooldown_seconds=10.0,
        half_open_max_probes=1,
        half_open_success_threshold=2,
    )
    transport = ControllableTransport(
        [
            UpstreamServiceError("503 #1"),
            UpstreamServiceError("503 #2"),
            {"status": "ok", "reset": True},
            UpstreamTimeoutError("timeout #1"),
            UpstreamTimeoutError("timeout #2"),
            UpstreamServiceError("503 #3"),
        ]
    )
    breaker = CircuitBreaker(config=config, clock=clock, metrics=metrics)
    client = ResilientRpcClient(transport=transport, breaker=breaker, metrics=metrics)

    # 2 failures + 1 success + 2 failures must NOT trip threshold=3.
    for _ in range(2):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/ledger", {"phase": "first_pair"})
    assert breaker.state == BreakerState.CLOSED

    ok_res = await client.call("/rpc/ledger", {"phase": "reset"})
    assert ok_res == {"status": "ok", "reset": True}
    assert breaker.state == BreakerState.CLOSED

    for _ in range(2):
        with pytest.raises(UpstreamTimeoutError):
            await client.call("/rpc/ledger", {"phase": "second_pair"})
    assert breaker.state == BreakerState.CLOSED

    # 3rd consecutive upstream failure trips OPEN.
    with pytest.raises(UpstreamServiceError):
        await client.call("/rpc/ledger", {"phase": "trip"})
    assert breaker.state == BreakerState.OPEN
    assert metrics.upstream_calls == 6
    assert transport.total_calls == 6

    # Reject all calls while OPEN up to just before cooldown expiry with zero upstream calls.
    clock.advance(9.75)
    for idx in range(5):
        with pytest.raises(CircuitOpenError):
            await client.call("/rpc/ledger", {"blocked": idx})

    assert metrics.upstream_calls == 6
    assert transport.total_calls == 6
    assert metrics.rejected_open == 5

    # Recover through HALF_OPEN to CLOSED.
    clock.advance(0.25)
    assert (await client.call("/rpc/ledger", {"rec": 1}))["status"] == "ok"
    assert breaker.state == BreakerState.HALF_OPEN
    assert (await client.call("/rpc/ledger", {"rec": 2}))["status"] == "ok"
    assert breaker.state == BreakerState.CLOSED

    # Post-recovery failure streak must be reset to 0: 2 failures stay CLOSED, 3rd trips OPEN.
    transport.enqueue(
        UpstreamServiceError("post-rec #1"),
        UpstreamServiceError("post-rec #2"),
        UpstreamServiceError("post-rec #3"),
    )
    for _ in range(2):
        with pytest.raises(UpstreamServiceError):
            await client.call("/rpc/ledger", {"post_rec": "below_threshold"})
    assert breaker.state == BreakerState.CLOSED

    with pytest.raises(UpstreamServiceError):
        await client.call("/rpc/ledger", {"post_rec": "trips_open"})
    assert breaker.state == BreakerState.OPEN
