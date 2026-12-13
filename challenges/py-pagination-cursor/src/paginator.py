from __future__ import annotations

from src.cursor import decode_cursor, encode_cursor
from src.models import PageResult
from src.store import EventStore


class AuditFeedService:
    """Cursor-paginated audit feed backed by an EventStore."""

    def __init__(self, store: EventStore) -> None:
        self._store = store

    def list_events(self, limit: int = 10, cursor: str | None = None) -> PageResult:
        """Return a deterministic ascending page of audit events."""
        if isinstance(limit, bool) or not isinstance(limit, int) or limit <= 0:
            raise ValueError("limit must be a positive integer")

        after_ts = decode_cursor(cursor) if cursor is not None else None
        fetched = self._store.fetch_after(after_ts=after_ts, limit=limit + 1)

        has_more = len(fetched) > limit
        items = fetched[:limit]
        next_cursor = encode_cursor(items[-1].created_at) if has_more else None

        return PageResult(items=items, next_cursor=next_cursor, has_more=has_more)
