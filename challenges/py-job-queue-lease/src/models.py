from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any, Optional


class JobStatus(str, Enum):
    QUEUED = "QUEUED"
    IN_FLIGHT = "IN_FLIGHT"
    COMPLETED = "COMPLETED"
    DEAD_LETTERED = "DEAD_LETTERED"


@dataclass
class JobRecord:
    job_id: str
    payload: dict[str, Any]
    status: JobStatus
    attempt: int
    max_attempts: int
    created_at: float
    updated_at: float
    worker_id: Optional[str] = None
    visible_at: Optional[float] = None
    last_error: Optional[str] = None


@dataclass(frozen=True)
class JobLease:
    job_id: str
    payload: dict[str, Any]
    attempt: int
    lease_token: str
    expires_at: float
