from __future__ import annotations

from dataclasses import dataclass


@dataclass
class Metrics:
    """Counters emitted by ResilientRpcClient and CircuitBreaker."""

    total_requests: int = 0
    upstream_calls: int = 0
    rejected_open: int = 0
    upstream_failures: int = 0
    client_errors: int = 0
    state_transitions: int = 0
