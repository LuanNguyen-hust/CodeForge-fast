import pytest

from src.cursor import InvalidCursorError
from src.models import AuditEvent
from src.paginator import AuditFeedService
from src.store import EventStore


def _make_event(event_id: str, created_at: int) -> AuditEvent:
    return AuditEvent(
        event_id=event_id,
        created_at=created_at,
        actor="svc-billing",
        action="invoice.created",
    )


def test_paginates_distinct_timestamps_across_multiple_pages():
    store = EventStore(
        [
            _make_event("evt-4", 4000),
            _make_event("evt-1", 1000),
            _make_event("evt-7", 7000),
            _make_event("evt-2", 2000),
            _make_event("evt-6", 6000),
            _make_event("evt-3", 3000),
            _make_event("evt-5", 5000),
        ]
    )
    service = AuditFeedService(store)

    page1 = service.list_events(limit=3)
    assert [e.event_id for e in page1.items] == ["evt-1", "evt-2", "evt-3"]
    assert page1.has_more is True
    assert page1.next_cursor is not None

    page2 = service.list_events(limit=3, cursor=page1.next_cursor)
    assert [e.event_id for e in page2.items] == ["evt-4", "evt-5", "evt-6"]
    assert page2.has_more is True
    assert page2.next_cursor is not None

    page3 = service.list_events(limit=3, cursor=page2.next_cursor)
    assert [e.event_id for e in page3.items] == ["evt-7"]
    assert page3.has_more is False
    assert page3.next_cursor is None


def test_empty_store_returns_empty_final_page():
    service = AuditFeedService(EventStore())

    page = service.list_events(limit=5)
    assert page.items == []
    assert page.has_more is False
    assert page.next_cursor is None


def test_single_event_exact_fit_page():
    store = EventStore()
    store.append(_make_event("evt-only", 1234))
    service = AuditFeedService(store)

    page = service.list_events(limit=1)
    assert [e.event_id for e in page.items] == ["evt-only"]
    assert page.has_more is False
    assert page.next_cursor is None


def test_invalid_limit_raises_value_error():
    service = AuditFeedService(EventStore([_make_event("evt-1", 1000)]))

    with pytest.raises(ValueError):
        service.list_events(limit=0)

    with pytest.raises(ValueError):
        service.list_events(limit=-5)


def test_malformed_cursor_raises_invalid_cursor_error():
    service = AuditFeedService(EventStore([_make_event("evt-1", 1000)]))

    with pytest.raises(InvalidCursorError):
        service.list_events(limit=5, cursor="")

    with pytest.raises(InvalidCursorError):
        service.list_events(limit=5, cursor="not-a-valid-cursor!!!")
