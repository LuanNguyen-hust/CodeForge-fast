from __future__ import annotations

import pytest

from src.models import StreamEvent, WindowAggregate
from src.pipeline import StreamAggregatorPipeline
from src.sink import InMemorySink


@pytest.mark.asyncio
async def test_in_order_events_aggregate_and_flush_closed_window():
    sink = InMemorySink()
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    await pipeline.ingest(StreamEvent("e1", "checkout", event_time_ms=100, amount=40))
    await pipeline.ingest(StreamEvent("e2", "checkout", event_time_ms=600, amount=60))

    assert pipeline.current_watermark_ms == 400
    assert await pipeline.flush_closed_windows() == []

    await pipeline.ingest(StreamEvent("e3", "checkout", event_time_ms=1200, amount=25))
    assert pipeline.current_watermark_ms == 1000

    emitted = await pipeline.flush_closed_windows()
    expected = WindowAggregate(
        partition_key="checkout",
        window_start_ms=0,
        window_end_ms=1000,
        total_amount=100,
        event_count=2,
    )
    assert emitted == [expected]
    assert sink.emitted == [expected]
    assert pipeline.metrics.events_ingested == 3
    assert pipeline.metrics.windows_emitted == 1


@pytest.mark.asyncio
async def test_duplicate_event_id_within_open_window_is_deduplicated():
    sink = InMemorySink()
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    await pipeline.ingest(StreamEvent("dup-1", "billing", event_time_ms=250, amount=50))
    await pipeline.ingest(StreamEvent("dup-1", "billing", event_time_ms=250, amount=50))
    await pipeline.ingest(StreamEvent("evt-2", "billing", event_time_ms=500, amount=30))
    await pipeline.ingest(StreamEvent("evt-3", "billing", event_time_ms=1300, amount=10))

    emitted = await pipeline.flush_closed_windows()
    assert emitted == [
        WindowAggregate(
            partition_key="billing",
            window_start_ms=0,
            window_end_ms=1000,
            total_amount=80,
            event_count=2,
        )
    ]
    assert pipeline.metrics.deduplicated_events == 1
    assert pipeline.metrics.events_ingested == 3


@pytest.mark.asyncio
async def test_drain_all_flushes_remaining_open_windows_across_partitions():
    sink = InMemorySink()
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    await pipeline.ingest(StreamEvent("o1", "orders", event_time_ms=100, amount=15))
    await pipeline.ingest(StreamEvent("r1", "refunds", event_time_ms=200, amount=5))

    assert await pipeline.flush_closed_windows() == []

    drained = await pipeline.drain_all()
    assert set(drained) == {
        WindowAggregate("orders", 0, 1000, 15, 1),
        WindowAggregate("refunds", 0, 1000, 5, 1),
    }
    assert pipeline.active_window_count() == 0
    assert pipeline.metrics.windows_emitted == 2
