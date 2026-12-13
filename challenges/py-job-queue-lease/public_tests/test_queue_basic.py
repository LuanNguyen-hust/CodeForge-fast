from __future__ import annotations

import pytest

from src.clock import ManualClock
from src.errors import JobNotFoundError, StaleLeaseError
from src.models import JobStatus
from src.queue import JobQueue


def test_enqueue_lease_and_ack_completes_job() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock, visibility_timeout=30.0, max_attempts=3)

    job_id = queue.enqueue({"task": "send_email", "user_id": 42})
    queued = queue.get_job(job_id)
    assert queued.status == JobStatus.QUEUED
    assert queued.attempt == 0
    assert queued.max_attempts == 3

    lease = queue.lease("worker-1")
    assert lease is not None
    assert lease.job_id == job_id
    assert lease.payload == {"task": "send_email", "user_id": 42}
    assert lease.attempt == 1
    assert lease.lease_token
    assert lease.expires_at == 30.0

    in_flight = queue.get_job(job_id)
    assert in_flight.status == JobStatus.IN_FLIGHT
    assert in_flight.worker_id == "worker-1"

    queue.ack(job_id, lease.lease_token)
    completed = queue.get_job(job_id)
    assert completed.status == JobStatus.COMPLETED
    assert completed.attempt == 1
    assert queue.dead_letter_jobs() == []
    assert queue.lease("worker-1") is None


def test_empty_queue_returns_none_and_unknown_job_raises() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock)

    assert queue.lease("worker-1") is None

    with pytest.raises(JobNotFoundError):
        queue.get_job("job_does_not_exist")

    with pytest.raises(JobNotFoundError):
        queue.ack("job_does_not_exist", "lease_missing")


def test_nack_requeues_job_for_retry_and_completes_on_second_attempt() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock, visibility_timeout=20.0, max_attempts=3)

    job_id = queue.enqueue({"task": "sync_invoice", "invoice_id": "inv_7"})
    first_lease = queue.lease("worker-1")
    assert first_lease is not None
    assert first_lease.attempt == 1

    queue.nack(job_id, first_lease.lease_token, reason="transient connection reset")
    requeued = queue.get_job(job_id)
    assert requeued.status == JobStatus.QUEUED
    assert requeued.last_error == "transient connection reset"

    second_lease = queue.lease("worker-2")
    assert second_lease is not None
    assert second_lease.job_id == job_id
    assert second_lease.attempt == 2
    assert second_lease.lease_token != first_lease.lease_token

    queue.ack(job_id, second_lease.lease_token)
    completed = queue.get_job(job_id)
    assert completed.status == JobStatus.COMPLETED
    assert completed.attempt == 2


def test_ack_on_completed_job_raises_stale_lease() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock)

    job_id = queue.enqueue({"task": "resize_avatar"})
    lease = queue.lease("worker-1")
    assert lease is not None

    queue.ack(job_id, lease.lease_token)
    with pytest.raises(StaleLeaseError):
        queue.ack(job_id, lease.lease_token)
