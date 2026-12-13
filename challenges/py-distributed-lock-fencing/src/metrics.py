from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Metrics:
    """Operational counters for the lease coordinator and versioned storage pipeline."""

    leases_granted: int = 0
    renewals_completed: int = 0
    releases_completed: int = 0
    writes_committed: int = 0
