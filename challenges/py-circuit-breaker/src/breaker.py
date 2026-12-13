from __future__ import annotations

from src.clock import Clock
from src.errors import CircuitOpenError
from src.metrics import Metrics
from src.models import BreakerConfig, BreakerState


class CircuitBreaker:
    """Tracks upstream health and gates RPC traffic across CLOSED, OPEN, and HALF_OPEN states."""

    def __init__(
        self,
        config: BreakerConfig,
        clock: Clock,
        metrics: Metrics | None = None,
    ) -> None:
        self._config = config
        self._clock = clock
        self._metrics = metrics if metrics is not None else Metrics()
        self._state = BreakerState.CLOSED
        self._consecutive_failures = 0
        self._half_open_successes = 0
        self._half_open_failures = 0
        self._opened_at: float | None = None

    @property
    def state(self) -> BreakerState:
        return self._state

    @property
    def config(self) -> BreakerConfig:
        return self._config

    @property
    def metrics(self) -> Metrics:
        return self._metrics

    @property
    def consecutive_failures(self) -> int:
        return self._consecutive_failures

    def _transition_to(self, new_state: BreakerState) -> None:
        if self._state != new_state:
            self._state = new_state
            self._metrics.state_transitions += 1

    def before_request(self) -> None:
        """Check whether a request is permitted to hit upstream."""
        if self._state == BreakerState.OPEN:
            if (
                self._opened_at is not None
                and self._clock.now() - self._opened_at >= self._config.cooldown_seconds
            ):
                self._transition_to(BreakerState.HALF_OPEN)
                self._half_open_successes = 0
                self._half_open_failures = 0
                return
            raise CircuitOpenError("Circuit breaker is OPEN")

    def record_success(self) -> None:
        """Record a successful upstream RPC call."""
        if self._state == BreakerState.HALF_OPEN:
            self._half_open_successes += 1
            if self._half_open_successes >= self._config.half_open_success_threshold:
                self._transition_to(BreakerState.CLOSED)
        elif self._state == BreakerState.CLOSED:
            self._consecutive_failures = 0

    def record_failure(self) -> None:
        """Record a failed RPC call."""
        if self._state == BreakerState.HALF_OPEN:
            self._half_open_failures += 1
            if self._half_open_failures >= self._config.half_open_max_probes:
                self._transition_to(BreakerState.OPEN)
            return

        self._consecutive_failures += 1
        if (
            self._state == BreakerState.CLOSED
            and self._consecutive_failures >= self._config.failure_threshold
        ):
            self._opened_at = self._clock.now()
            self._transition_to(BreakerState.OPEN)
