from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class StreamEvent:
    event_id: str
    partition_key: str
    event_time_ms: int
    amount: int


@dataclass(frozen=True)
class WindowKey:
    partition_key: str
    window_start_ms: int
    window_end_ms: int


@dataclass(frozen=True)
class WindowAggregate:
    partition_key: str
    window_start_ms: int
    window_end_ms: int
    total_amount: int
    event_count: int
