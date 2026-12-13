from __future__ import annotations


class ManualClock:
    """Deterministic virtual clock for lease expiration control."""

    def __init__(self, initial: float = 0.0) -> None:
        self._now = float(initial)

    def now(self) -> float:
        return self._now

    def advance(self, seconds: float) -> float:
        if seconds < 0:
            raise ValueError("seconds must be non-negative")
        self._now += float(seconds)
        return self._now
