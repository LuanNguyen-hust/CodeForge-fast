from __future__ import annotations

from src.models import AuditEvent


class EventStore:
    """In-memory audit event store ordered ascending by (created_at, event_id)."""

    def __init__(self, events: list[AuditEvent] | None = None) -> None:
        self._events: list[AuditEvent] = list(events) if events else []

    def append(self, event: AuditEvent) -> None:
        """Append an audit event to the store."""
        self._events.append(event)

    def sorted_events(self) -> list[AuditEvent]:
        """Return all stored events sorted ascending by (created_at, event_id)."""
        return sorted(self._events, key=lambda event: (event.created_at, event.event_id))

    def fetch_after(self, after_ts: int | None, limit: int) -> list[AuditEvent]:
        """Return up to `limit` events with `created_at` strictly after `after_ts`."""
        ordered = self.sorted_events()
        if after_ts is not None:
            ordered = [event for event in ordered if event.created_at > after_ts]
        return ordered[:limit]
