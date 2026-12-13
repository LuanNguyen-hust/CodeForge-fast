from __future__ import annotations


class WatermarkTracker:
    """Computes the current event-time watermark from observed event timestamps."""

    def __init__(self, allowed_lateness_ms: int) -> None:
        if allowed_lateness_ms < 0:
            raise ValueError("allowed_lateness_ms must be non-negative")
        self._allowed_lateness_ms = allowed_lateness_ms
        self._current_watermark_ms = 0

    @property
    def allowed_lateness_ms(self) -> int:
        return self._allowed_lateness_ms

    @property
    def current_watermark_ms(self) -> int:
        return self._current_watermark_ms

    def observe(self, event_time_ms: int) -> int:
        """Update the event-time watermark based on an arriving event's timestamp."""
        self._current_watermark_ms = max(0, event_time_ms - self._allowed_lateness_ms)
        return self._current_watermark_ms
