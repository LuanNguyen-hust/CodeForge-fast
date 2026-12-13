from __future__ import annotations

from src.metrics import PipelineMetrics
from src.models import StreamEvent, WindowAggregate
from src.sink import AsyncSink
from src.watermark import WatermarkTracker
from src.window_store import WindowStore


class StreamAggregatorPipeline:
    """Async event-time tumbling window aggregator with watermark-driven flushing."""

    def __init__(
        self,
        window_size_ms: int,
        allowed_lateness_ms: int,
        sink: AsyncSink,
    ) -> None:
        self._store = WindowStore(window_size_ms=window_size_ms)
        self._watermark = WatermarkTracker(allowed_lateness_ms=allowed_lateness_ms)
        self._sink = sink
        self._metrics = PipelineMetrics()

    @property
    def current_watermark_ms(self) -> int:
        return self._watermark.current_watermark_ms

    @property
    def metrics(self) -> PipelineMetrics:
        return self._metrics

    def active_window_count(self) -> int:
        return self._store.active_window_count()

    def tracked_event_id_count(self) -> int:
        return self._store.tracked_event_id_count()

    async def ingest(self, event: StreamEvent) -> None:
        if event.event_time_ms < 0:
            raise ValueError("event_time_ms must be non-negative")

        window_key = self._store.window_key_for(event.partition_key, event.event_time_ms)
        watermark = self._watermark.observe(event.event_time_ms)

        if window_key.window_end_ms <= watermark:
            self._metrics.dropped_late_events += 1
            return

        if not self._store.record_event(event):
            self._metrics.deduplicated_events += 1
            return

        self._metrics.events_ingested += 1

    async def flush_closed_windows(self) -> list[WindowAggregate]:
        watermark = self._watermark.current_watermark_ms
        ready = self._store.ready_windows(watermark)
        emitted: list[WindowAggregate] = []

        for key, aggregate in ready:
            try:
                await self._sink.emit(aggregate)
                self._metrics.windows_emitted += 1
                emitted.append(aggregate)
            finally:
                self._store.remove_window(key)

        return emitted

    async def drain_all(self) -> list[WindowAggregate]:
        remaining = self._store.all_windows()
        emitted: list[WindowAggregate] = []

        for key, aggregate in remaining:
            try:
                await self._sink.emit(aggregate)
                self._metrics.windows_emitted += 1
                emitted.append(aggregate)
            finally:
                self._store.remove_window(key)

        return emitted
