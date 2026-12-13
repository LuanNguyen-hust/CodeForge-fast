from __future__ import annotations

import logging
from dataclasses import replace
from typing import Any, List, Optional

from src.clock import Clock, SystemClock
from src.errors import StaleLeaseError
from src.models import JobLease, JobRecord, JobStatus
from src.store import InMemoryJobStore

logger = logging.getLogger(__name__)


class JobQueue:
    """Background job queue with visibility timeouts, retries, and dead-letter routing."""

    def __init__(
        self,
        store: Optional[InMemoryJobStore] = None,
        clock: Optional[Clock] = None,
        visibility_timeout: float = 30.0,
        max_attempts: int = 3,
    ) -> None:
        if visibility_timeout <= 0:
            raise ValueError("visibility_timeout must be positive")
        if max_attempts < 1:
            raise ValueError("max_attempts must be at least 1")

        self._store = store if store is not None else InMemoryJobStore()
        self._clock = clock if clock is not None else SystemClock()
        self._visibility_timeout = float(visibility_timeout)
        self._max_attempts = max_attempts
        self._job_seq = 0
        self._lease_seq = 0

    def _next_job_id(self) -> str:
        self._job_seq += 1
        return f"job_{self._job_seq:06d}"

    def _next_lease_token(self, job_id: str, attempt: int) -> str:
        self._lease_seq += 1
        return f"lease_{self._lease_seq:06d}_{job_id}_a{attempt}"

    def enqueue(
        self,
        payload: dict[str, Any],
        max_attempts: Optional[int] = None,
    ) -> str:
        effective_max_attempts = self._max_attempts if max_attempts is None else max_attempts
        if effective_max_attempts < 1:
            raise ValueError("max_attempts must be at least 1")

        now = self._clock.now()
        job_id = self._next_job_id()
        record = JobRecord(
            job_id=job_id,
            payload=dict(payload),
            status=JobStatus.QUEUED,
            attempt=0,
            max_attempts=effective_max_attempts,
            created_at=now,
            updated_at=now,
        )
        self._store.add(record)
        return job_id

    def lease(self, worker_id: str) -> Optional[JobLease]:
        if not worker_id:
            raise ValueError("worker_id must be non-empty")

        now = self._clock.now()
        job = self._store.next_claimable(now)
        if job is None:
            return None

        job.attempt += 1
        job.status = JobStatus.IN_FLIGHT
        job.worker_id = worker_id
        job.visible_at = now + self._visibility_timeout
        job.updated_at = now
        self._store.save(job)

        lease_token = self._next_lease_token(job.job_id, job.attempt)
        return JobLease(
            job_id=job.job_id,
            payload=dict(job.payload),
            attempt=job.attempt,
            lease_token=lease_token,
            expires_at=job.visible_at,
        )

    def ack(self, job_id: str, lease_token: str) -> None:
        job = self._store.get(job_id)
        if job.status != JobStatus.IN_FLIGHT:
            raise StaleLeaseError(f"Job '{job_id}' is not currently in flight")

        logger.debug("Acking job %s with lease token %s", job_id, lease_token)
        job.status = JobStatus.COMPLETED
        job.worker_id = None
        job.visible_at = None
        job.updated_at = self._clock.now()
        self._store.save(job)

    def nack(self, job_id: str, lease_token: str, reason: str = "") -> None:
        job = self._store.get(job_id)
        if job.status != JobStatus.IN_FLIGHT:
            raise StaleLeaseError(f"Job '{job_id}' is not currently in flight")

        logger.debug(
            "Nacking job %s with lease token %s (reason=%s)",
            job_id,
            lease_token,
            reason,
        )
        job.status = JobStatus.QUEUED
        job.worker_id = None
        job.visible_at = None
        job.last_error = reason or job.last_error
        job.updated_at = self._clock.now()
        self._store.save(job)

    def extend_lease(
        self,
        job_id: str,
        lease_token: str,
        extra_seconds: float,
    ) -> JobLease:
        job = self._store.get(job_id)
        now = self._clock.now()
        base = job.visible_at if job.visible_at is not None else now
        new_expires_at = base + float(extra_seconds)

        logger.debug(
            "Extending lease for job %s (token=%s) by %.2fs",
            job_id,
            lease_token,
            extra_seconds,
        )
        job.visible_at = new_expires_at
        job.updated_at = now
        self._store.save(job)

        return JobLease(
            job_id=job.job_id,
            payload=dict(job.payload),
            attempt=job.attempt,
            lease_token=lease_token,
            expires_at=new_expires_at,
        )

    def get_job(self, job_id: str) -> JobRecord:
        job = self._store.get(job_id)
        return replace(job, payload=dict(job.payload))

    def dead_letter_jobs(self) -> List[JobRecord]:
        return self._store.list_by_status(JobStatus.DEAD_LETTERED)
