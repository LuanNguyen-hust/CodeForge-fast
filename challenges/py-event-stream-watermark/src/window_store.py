from __future__ import annotations

from dataclasses import dataclass

from src.models import StreamEvent, WindowAggregate, WindowKey


@dataclass
class _WindowAccumulator:
    total_amount: int = 0
    event_count: int = 0


class WindowStore:
    """Maintains active tumbling window accumulators and deduplication state."""

    def __init__(self, window_size_ms: int) -> None:
        if window_size_ms <= 0:
            raise ValueError("window_size_ms must be positive")
        self._window_size_ms = window_size_ms
        self._windows: dict[WindowKey, _WindowAccumulator] = {}
        self._seen_event_ids: set[str] = set()

    @property
    def window_size_ms(self) -> int:
        return self._window_size_ms

    def window_key_for(self, partition_key: str, event_time_ms: int) -> WindowKey:
        bucket_index = event_time_ms // self._window_size_ms
        window_start_ms = bucket_index * self._window_size_ms
        return WindowKey(
            partition_key=partition_key,
            window_start_ms=window_start_ms,
            window_end_ms=window_start_ms + self._window_size_ms,
        )

    def record_event(self, event: StreamEvent) -> bool:
        """Record an event into its tumbling window. Returns False if duplicate."""
        if event.event_id in self._seen_event_ids:
            return False

        key = self.window_key_for(event.partition_key, event.event_time_ms)
        acc = self._windows.get(key)
        if acc is None:
            acc = _WindowAccumulator()
            self._windows[key] = acc

        acc.total_amount += event.amount
        acc.event_count += 1
        self._seen_event_ids.add(event.event_id)
        return True

    def ready_windows(self, watermark_ms: int) -> list[tuple[WindowKey, WindowAggregate]]:
        """Snapshot all windows whose window_end_ms has been reached by watermark_ms."""
        ready: list[tuple[WindowKey, WindowAggregate]] = []
        for key in sorted(
            self._windows,
            key=lambda k: (k.window_start_ms, k.partition_key),
        ):
            if key.window_end_ms <= watermark_ms:
                acc = self._windows[key]
                ready.append(
                    (
                        key,
                        WindowAggregate(
                            partition_key=key.partition_key,
                            window_start_ms=key.window_start_ms,
                            window_end_ms=key.window_end_ms,
                            total_amount=acc.total_amount,
                            event_count=acc.event_count,
                        ),
                    )
                )
        return ready

    def all_windows(self) -> list[tuple[WindowKey, WindowAggregate]]:
        """Snapshot all currently active windows in deterministic order."""
        result: list[tuple[WindowKey, WindowAggregate]] = []
        for key in sorted(
            self._windows,
            key=lambda k: (k.window_start_ms, k.partition_key),
        ):
            acc = self._windows[key]
            result.append(
                (
                    key,
                    WindowAggregate(
                        partition_key=key.partition_key,
                        window_start_ms=key.window_start_ms,
                        window_end_ms=key.window_end_ms,
                        total_amount=acc.total_amount,
                        event_count=acc.event_count,
                    ),
                )
            )
        return result

    def remove_window(self, key: WindowKey) -> None:
        self._windows.pop(key, None)

    def active_window_count(self) -> int:
        return len(self._windows)

    def tracked_event_id_count(self) -> int:
        return len(self._seen_event_ids)
