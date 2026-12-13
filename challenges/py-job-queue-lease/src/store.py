from __future__ import annotations

from dataclasses import replace
from typing import Dict, List, Optional

from src.errors import JobNotFoundError
from src.models import JobRecord, JobStatus


class InMemoryJobStore:
    """In-memory persistence store for background job records."""

    def __init__(self) -> None:
        self._jobs: Dict[str, JobRecord] = {}

    def add(self, job: JobRecord) -> None:
        self._jobs[job.job_id] = job

    def get(self, job_id: str) -> JobRecord:
        job = self._jobs.get(job_id)
        if job is None:
            raise JobNotFoundError(f"Job '{job_id}' does not exist")
        return job

    def save(self, job: JobRecord) -> None:
        if job.job_id not in self._jobs:
            raise JobNotFoundError(f"Job '{job.job_id}' does not exist")
        self._jobs[job.job_id] = job

    def next_claimable(self, now: float) -> Optional[JobRecord]:
        for job in self._jobs.values():
            if job.status == JobStatus.QUEUED:
                return job
            if (
                job.status == JobStatus.IN_FLIGHT
                and job.visible_at is not None
                and job.visible_at <= now
            ):
                return job
        return None

    def list_by_status(self, status: JobStatus) -> List[JobRecord]:
        return [
            replace(job, payload=dict(job.payload))
            for job in self._jobs.values()
            if job.status == status
        ]
