import pytest

from src.cursor import InvalidCursorError
from src.models import AuditEvent, PageResult
from src.paginator import AuditFeedService
from src.store import EventStore


def _make_event(
    event_id: str,
    created_at: int,
    actor: str = "svc-audit",
    action: str = "record.written",
) -> AuditEvent:
    return AuditEvent(
        event_id=event_id,
        created_at=created_at,
        actor=actor,
        action=action,
    )


def _walk_all_pages(
    service: AuditFeedService,
    limit: int,
    start_cursor: str | None = None,
    max_pages: int = 30,
) -> list[PageResult]:
    pages: list[PageResult] = []
    cursor = start_cursor

    for _ in range(max_pages):
        page = service.list_events(limit=limit, cursor=cursor)
        assert len(page.items) <= limit, f"Page exceeded limit {limit}: got {len(page.items)}"
        pages.append(page)
        if not page.has_more:
            assert page.next_cursor is None, "Final page with has_more=False must have next_cursor=None"
            return pages
        assert page.next_cursor is not None, "Non-final page with has_more=True must provide next_cursor"
        cursor = page.next_cursor

    pytest.fail(f"Pagination did not terminate within {max_pages} pages (possible cursor loop)")


def test_same_timestamp_burst_across_page_boundary_never_drops_or_duplicates():
    events = [
        _make_event("evt-08", 2000),
        _make_event("evt-01", 1000),
        _make_event("evt-05", 2000),
        _make_event("evt-12", 3500),
        _make_event("evt-03", 2000),
        _make_event("evt-09", 2000),
        _make_event("evt-02", 1500),
        _make_event("evt-07", 2000),
        _make_event("evt-10", 2500),
        _make_event("evt-04", 2000),
        _make_event("evt-11", 3000),
        _make_event("evt-06", 2000),
    ]
    store = EventStore(events)
    service = AuditFeedService(store)

    pages = _walk_all_pages(service, limit=3, max_pages=20)
    assert len(pages) == 4, f"Expected 4 full pages for 12 events with limit=3, got {len(pages)}"
    assert [len(p.items) for p in pages] == [3, 3, 3, 3]
    assert pages[-1].has_more is False
    assert pages[-1].next_cursor is None

    collected = [item for page in pages for item in page.items]
    collected_ids = [item.event_id for item in collected]
    expected_ids = [f"evt-{i:02d}" for i in range(1, 13)]

    assert len(collected_ids) == 12
    assert len(set(collected_ids)) == 12, f"Duplicate events returned: {collected_ids}"
    assert collected_ids == expected_ids


def test_all_identical_timestamps_and_exact_multiple_page_boundaries():
    events = [_make_event(f"burst-{i:02d}", 5000) for i in reversed(range(10))]
    store = EventStore(events)
    service = AuditFeedService(store)

    # Exact multiple (10 events / limit=5 -> exactly 2 pages, no phantom 3rd page)
    pages_5 = _walk_all_pages(service, limit=5, max_pages=10)
    assert len(pages_5) == 2, f"Expected exactly 2 pages for 10 events with limit=5, got {len(pages_5)}"
    assert [len(p.items) for p in pages_5] == [5, 5]
    assert pages_5[0].has_more is True
    assert pages_5[0].next_cursor is not None
    assert pages_5[1].has_more is False
    assert pages_5[1].next_cursor is None
    assert [e.event_id for p in pages_5 for e in p.items] == [f"burst-{i:02d}" for i in range(10)]

    # Single exact-fit page (10 events / limit=10 -> 1 page, has_more=False)
    pages_10 = _walk_all_pages(service, limit=10, max_pages=5)
    assert len(pages_10) == 1
    assert pages_10[0].has_more is False
    assert pages_10[0].next_cursor is None
    assert [e.event_id for e in pages_10[0].items] == [f"burst-{i:02d}" for i in range(10)]

    # Non-multiple page size across all-identical timestamps
    pages_4 = _walk_all_pages(service, limit=4, max_pages=10)
    assert [len(p.items) for p in pages_4] == [4, 4, 2]
    assert [e.event_id for p in pages_4 for e in p.items] == [f"burst-{i:02d}" for i in range(10)]


def test_backfill_insert_before_cursor_does_not_shift_or_duplicate_pages():
    store = EventStore(
        [
            _make_event("evt-01", 1000),
            _make_event("evt-02", 2000),
            _make_event("evt-03", 2000),
            _make_event("evt-04", 3000),
            _make_event("evt-05", 4000),
            _make_event("evt-06", 5000),
        ]
    )
    service = AuditFeedService(store)

    page1 = service.list_events(limit=2)
    page1_ids = [e.event_id for e in page1.items]
    assert page1_ids == ["evt-01", "evt-02"]
    assert page1.has_more is True
    assert page1.next_cursor is not None

    # Insert 3 earlier-timestamp historical events and 1 same-timestamp event with smaller event_id
    backfill = [
        _make_event("bf-01", 500),
        _make_event("bf-02", 800),
        _make_event("bf-03", 1500),
        _make_event("bf-00", 2000),  # "bf-00" < "evt-02" lexicographically
    ]
    for event in backfill:
        store.append(event)

    remaining_pages = _walk_all_pages(
        service,
        limit=2,
        start_cursor=page1.next_cursor,
        max_pages=10,
    )
    remaining_ids = [e.event_id for p in remaining_pages for e in p.items]

    assert set(remaining_ids).isdisjoint(page1_ids), (
        f"Subsequent pages repeated page 1 items after backfill: {remaining_ids}"
    )
    assert set(remaining_ids).isdisjoint({e.event_id for e in backfill}), (
        f"Earlier backfilled items leaked past cursor boundary: {remaining_ids}"
    )
    assert remaining_ids == ["evt-03", "evt-04", "evt-05", "evt-06"]
    assert remaining_pages[-1].has_more is False
    assert remaining_pages[-1].next_cursor is None


def test_limit_enforced_and_invalid_inputs_rejected():
    events = [
        _make_event("a", 1000),
        _make_event("b", 1000),
        _make_event("c", 1000),
        _make_event("d", 2000),
        _make_event("e", 2000),
    ]
    store = EventStore(events)
    service = AuditFeedService(store)

    pages = _walk_all_pages(service, limit=1, max_pages=10)
    assert len(pages) == 5
    assert all(len(p.items) == 1 for p in pages)
    assert [p.items[0].event_id for p in pages] == ["a", "b", "c", "d", "e"]

    for bad_limit in (0, -1, -100):
        with pytest.raises(ValueError):
            service.list_events(limit=bad_limit)

    for bad_cursor in ("", "!!!not-valid-base64!!!", "bm90LWpzb24=", "e30=", "corrupted"):
        with pytest.raises(InvalidCursorError):
            service.list_events(limit=2, cursor=bad_cursor)

    # Verify failed calls caused zero mutation of store state
    full_after = _walk_all_pages(service, limit=10, max_pages=5)
    assert [e.event_id for p in full_after for e in p.items] == ["a", "b", "c", "d", "e"]
