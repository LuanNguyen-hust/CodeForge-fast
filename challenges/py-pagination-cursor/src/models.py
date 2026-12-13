from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class AuditEvent:
    """Immutable audit log record."""

    event_id: str
    created_at: int
    actor: str
    action: str


@dataclass(frozen=True)
class PageResult:
    """One page of paginated audit events."""

    items: list[AuditEvent]
    next_cursor: str | None
    has_more: bool
