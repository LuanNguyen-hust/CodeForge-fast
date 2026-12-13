from __future__ import annotations

import asyncio
import pytest

from src.errors import SinkUnavailableError
from src.models import StreamEvent, WindowAggregate
from src.pipeline import StreamAggregatorPipeline
from src.sink import InMemorySink


@pytest.mark.asyncio
async def test_out_of_order_events_keep_watermark_monotonic_and_drop_too_late_without_reopening():
    """
    Event-time monotonicity & closed-window finality:
    1. Out-of-order events within allowed lateness must be included without regressing watermark.
    2. Once watermark reaches window_end_ms, any late event for that window (both before and after
       flush) must be dropped without regressing watermark or reopening/re-emitting the window.
    """
    sink = InMemorySink()
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    # First event lands in [1000, 2000), advancing watermark to 900.
    # Window [0, 1000) still has window_end_ms (1000) > watermark (900), so it stays open.
    await pipeline.ingest(StreamEvent("w2-e1", "payments", event_time_ms=1100, amount=10))
    assert pipeline.current_watermark_ms == 900

    # Out-of-order events within allowed lateness must be aggregated and NEVER regress watermark.
    await pipeline.ingest(StreamEvent("w1-e1", "payments", event_time_ms=700, amount=45))
    assert pipeline.current_watermark_ms == 900
    await pipeline.ingest(StreamEvent("w1-e2", "payments", event_time_ms=950, amount=55))
    assert pipeline.current_watermark_ms == 900

    # Exact close boundary: event at 1200 pushes watermark to 1000 == window_end_ms of [0, 1000).
    await pipeline.ingest(StreamEvent("w2-e2", "payments", event_time_ms=1200, amount=20))
    assert pipeline.current_watermark_ms == 1000

    # Late event arriving after [0, 1000) became eligible to close (before flush) must be dropped.
    await pipeline.ingest(StreamEvent("w1-late-1", "payments", event_time_ms=800, amount=999))
    assert pipeline.current_watermark_ms == 1000
    assert pipeline.metrics.dropped_late_events == 1

    emitted = await pipeline.flush_closed_windows()
    expected_w1 = WindowAggregate("payments", 0, 1000, total_amount=100, event_count=2)
    assert emitted == [expected_w1]

    # Very-late event arriving AFTER [0, 1000) was flushed must NOT regress watermark or reopen [0, 1000).
    await pipeline.ingest(StreamEvent("w1-late-2", "payments", event_time_ms=400, amount=500))
    assert pipeline.current_watermark_ms == 1000
    assert pipeline.metrics.dropped_late_events == 2
    assert pipeline.active_window_count() == 1

    # Advance watermark further and drain remaining windows: [0, 1000) must appear EXACTLY ONCE.
    await pipeline.ingest(StreamEvent("w3-e1", "payments", event_time_ms=2500, amount=7))
    await pipeline.flush_closed_windows()
    await pipeline.drain_all()

    w1_emissions = [
        agg for agg in sink.emitted if agg.partition_key == "payments" and agg.window_start_ms == 0
    ]
    assert w1_emissions == [expected_w1]
    assert pipeline.metrics.events_ingested == 5
    assert pipeline.metrics.dropped_late_events == 2
    assert pipeline.metrics.windows_emitted == 3


@pytest.mark.asyncio
async def test_concurrent_flushes_never_double_emit_same_window():
    """
    Concurrent flush coordination:
    While one flush_closed_windows() call is suspended awaiting a slow downstream sink,
    overlapping concurrent flush_closed_windows() calls must NEVER emit the same window twice.
    """
    first_emit_started = asyncio.Event()
    release_emit = asyncio.Event()

    async def slow_hook(_agg: WindowAggregate, attempt: int) -> None:
        if attempt == 1:
            first_emit_started.set()
            await release_emit.wait()

    sink = InMemorySink(emit_hook=slow_hook)
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    await pipeline.ingest(StreamEvent("o1", "orders", event_time_ms=100, amount=30))
    await pipeline.ingest(StreamEvent("o2", "orders", event_time_ms=400, amount=70))
    await pipeline.ingest(StreamEvent("r1", "refunds", event_time_ms=200, amount=15))
    # Advance watermark to 1000 to close both partitions' [0, 1000) windows.
    await pipeline.ingest(StreamEvent("o3", "orders", event_time_ms=1200, amount=50))

    flush_1 = asyncio.create_task(pipeline.flush_closed_windows())
    await first_emit_started.wait()

    flush_2 = asyncio.create_task(pipeline.flush_closed_windows())
    flush_3 = asyncio.create_task(pipeline.flush_closed_windows())
    await asyncio.sleep(0)
    await asyncio.sleep(0)

    release_emit.set()
    r1, r2, r3 = await asyncio.wait_for(asyncio.gather(flush_1, flush_2, flush_3), timeout=2.0)

    expected = {
        WindowAggregate("orders", 0, 1000, total_amount=100, event_count=2),
        WindowAggregate("refunds", 0, 1000, total_amount=15, event_count=1),
    }
    combined = r1 + r2 + r3
    assert len(combined) == 2
    assert set(combined) == expected
    assert sink.attempt_count == 2
    assert len(sink.emitted) == 2
    assert set(sink.emitted) == expected
    assert pipeline.metrics.windows_emitted == 2
    assert await pipeline.flush_closed_windows() == []


@pytest.mark.asyncio
async def test_transient_sink_failure_preserves_window_for_clean_retry():
    """
    Fault-tolerant sink retry & partial-commit isolation:
    1. If sink.emit() raises SinkUnavailableError mid-flush on partition 'beta',
       the error must propagate.
    2. Already-succeeded partition 'alpha' must remain committed (never re-emitted on retry).
    3. Failed partition 'beta' and unattempted partition 'gamma' must remain preserved and
       emit cleanly with exact totals on the next flush_closed_windows() call.
    4. Transient failure during drain_all() must similarly preserve the window for retry.
    """
    failed_once_keys: set[tuple[str, int]] = set()

    async def flaky_hook(agg: WindowAggregate, _attempt: int) -> None:
        key = (agg.partition_key, agg.window_start_ms)
        if key in {("beta", 0), ("alpha", 1000)} and key not in failed_once_keys:
            failed_once_keys.add(key)
            raise SinkUnavailableError(f"transient failure for {key}")

    sink = InMemorySink(emit_hook=flaky_hook)
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    await pipeline.ingest(StreamEvent("a1", "alpha", event_time_ms=100, amount=40))
    await pipeline.ingest(StreamEvent("a2", "alpha", event_time_ms=500, amount=60))
    await pipeline.ingest(StreamEvent("b1", "beta", event_time_ms=200, amount=120))
    await pipeline.ingest(StreamEvent("b2", "beta", event_time_ms=600, amount=130))
    await pipeline.ingest(StreamEvent("g1", "gamma", event_time_ms=300, amount=50))
    # Close all [0, 1000) windows while leaving alpha [1000, 2000) open.
    await pipeline.ingest(StreamEvent("a3", "alpha", event_time_ms=1200, amount=80))

    with pytest.raises(SinkUnavailableError):
        await pipeline.flush_closed_windows()

    # Alpha [0, 1000) succeeded before beta failed; beta [0, 1000), gamma [0, 1000), and open alpha [1000, 2000) remain.
    assert sink.emitted == [WindowAggregate("alpha", 0, 1000, total_amount=100, event_count=2)]
    assert pipeline.active_window_count() == 3

    # Retry flush must emit ONLY beta and gamma, never re-emitting alpha.
    retried = await pipeline.flush_closed_windows()
    assert set(retried) == {
        WindowAggregate("beta", 0, 1000, total_amount=250, event_count=2),
        WindowAggregate("gamma", 0, 1000, total_amount=50, event_count=1),
    }
    assert len(sink.emitted) == 3
    assert set(sink.emitted) == {
        WindowAggregate("alpha", 0, 1000, total_amount=100, event_count=2),
        WindowAggregate("beta", 0, 1000, total_amount=250, event_count=2),
        WindowAggregate("gamma", 0, 1000, total_amount=50, event_count=1),
    }
    assert pipeline.metrics.windows_emitted == 3
    assert await pipeline.flush_closed_windows() == []

    # Transient failure during drain_all() must preserve the final open window for clean retry.
    with pytest.raises(SinkUnavailableError):
        await pipeline.drain_all()
    assert pipeline.active_window_count() == 1

    drained = await pipeline.drain_all()
    assert drained == [WindowAggregate("alpha", 1000, 2000, total_amount=80, event_count=1)]
    assert pipeline.active_window_count() == 0
    assert pipeline.tracked_event_id_count() == 0
    assert pipeline.metrics.windows_emitted == 4


@pytest.mark.asyncio
async def test_closed_windows_evict_state_and_dedup_memory_stays_bounded():
    """
    Bounded memory & timely incremental eviction SLA:
    Streaming 50 consecutive tumbling windows (200 unique events + 50 in-window duplicates)
    with incremental flush_closed_windows() must:
    1. Emit and evict closed windows incrementally (never buffering all windows until drain_all()).
    2. Keep deduplication tracking memory strictly bounded to currently open windows.
    3. Drop active_window_count() and tracked_event_id_count() to 0 once all windows are drained.
    4. Still drop replayed late events from already-evicted windows via the monotonic watermark.
    """
    sink = InMemorySink()
    pipeline = StreamAggregatorPipeline(
        window_size_ms=1000,
        allowed_lateness_ms=200,
        sink=sink,
    )

    for w in range(50):
        base = w * 1000
        for idx, offset in enumerate((100, 300, 500, 700)):
            await pipeline.ingest(
                StreamEvent(
                    event_id=f"w{w}-e{idx}",
                    partition_key="metrics",
                    event_time_ms=base + offset,
                    amount=10,
                )
            )
        # In-window duplicate delivery must be ignored while window w is still open.
        await pipeline.ingest(
            StreamEvent(
                event_id=f"w{w}-e0",
                partition_key="metrics",
                event_time_ms=base + 100,
                amount=10,
            )
        )

        await pipeline.flush_closed_windows()

        # After flushing on window w, only window w itself remains open (window w-1 closed at base + 500 >= base).
        assert pipeline.active_window_count() <= 1
        assert pipeline.tracked_event_id_count() <= 4

    # 49 windows (0..48) must have been emitted incrementally BEFORE drain_all().
    assert len(sink.emitted) == 49

    drained = await pipeline.drain_all()
    assert len(drained) == 1
    assert len(sink.emitted) == 50
    assert all(agg.total_amount == 40 and agg.event_count == 4 for agg in sink.emitted)
    assert pipeline.metrics.events_ingested == 200
    assert pipeline.metrics.deduplicated_events == 50
    assert pipeline.metrics.windows_emitted == 50
    assert pipeline.active_window_count() == 0
    assert pipeline.tracked_event_id_count() == 0

    # Replaying an old event from evicted window 0 must be dropped as late, not accepted or reopened.
    await pipeline.ingest(StreamEvent("w0-e0", "metrics", event_time_ms=100, amount=10))
    assert pipeline.metrics.dropped_late_events == 1
    assert pipeline.active_window_count() == 0
    assert pipeline.tracked_event_id_count() == 0
