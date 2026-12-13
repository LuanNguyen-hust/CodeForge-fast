from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Lease:
    """Time-bounded exclusive lease over a single resource."""

    resource_id: str
    owner_id: str
    fencing_token: int
    expires_at: float


@dataclass(frozen=True)
class StorageRecord:
    """Versioned payload stored for a resource."""

    resource_id: str
    value: str
    version: int
