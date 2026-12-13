from __future__ import annotations

from dataclasses import dataclass


@dataclass
class PipelineMetrics:
    events_ingested: int = 0
    windows_emitted: int = 0
    dropped_late_events: int = 0
    deduplicated_events: int = 0
