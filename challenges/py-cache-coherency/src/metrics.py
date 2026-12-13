from __future__ import annotations

from dataclasses import dataclass


@dataclass
class MetricsCollector:
    cache_hits: int = 0
    cache_misses: int = 0
    coalesced_reads: int = 0
    storage_reads: int = 0
    storage_writes: int = 0
    invalidations_received: int = 0
