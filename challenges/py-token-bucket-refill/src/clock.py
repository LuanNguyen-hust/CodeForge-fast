from typing import Protocol


class Clock(Protocol):
    """Clock interface returning elapsed seconds."""

    def now(self) -> float:
        ...


class ManualClock:
    """Deterministic controllable clock for rate-limiter testing."""

    def __init__(self, initial: float = 0.0) -> None:
        self._now = float(initial)

    def now(self) -> float:
        return self._now

    def advance(self, seconds: float) -> float:
        self._now += float(seconds)
        return self._now
