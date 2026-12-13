from __future__ import annotations

import pytest

from src.clock import ManualClock
from src.errors import InvalidLeaseExtensionError, StaleLeaseError
from src.models import JobStatus
from src.queue import JobQueue


def test_stale_worker_ack_nack_and_extend_cannot_corrupt_reclaimed_lease() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock, visibility_timeout=10.0, max_attempts=3)

    job_id = queue.enqueue({"order_id": "ord-101"})
    lease_a = queue.lease("worker-a")
    assert lease_a is not None
    assert lease_a.attempt == 1
    assert lease_a.expires_at == 10.0

    # Active lease must not be reclaimed before visibility_timeout elapses.
    clock.advance(5.0)
    assert queue.lease("worker-b") is None

    # Advance past Worker A's visibility timeout; Worker B reclaims the job.
    clock.advance(6.0)  # t = 11.0
    lease_b = queue.lease("worker-b")
    assert lease_b is not None
    assert lease_b.job_id == job_id
    assert lease_b.attempt == 2
    assert lease_b.lease_token != lease_a.lease_token
    assert lease_b.expires_at == 21.0

    # Delayed Worker A attempts ack, nack, and extend_lease with its superseded token.
    with pytest.raises(StaleLeaseError):
        queue.ack(job_id, lease_a.lease_token)

    with pytest.raises(StaleLeaseError):
        queue.nack(job_id, lease_a.lease_token, reason="late timeout failure")

    with pytest.raises(StaleLeaseError):
        queue.extend_lease(job_id, lease_a.lease_token, 20.0)

    # Forged tokens are also rejected with zero mutation.
    with pytest.raises(StaleLeaseError):
        queue.ack(job_id, "forged-token")

    # Worker B's active lease remains completely intact and unmodified.
    in_flight = queue.get_job(job_id)
    assert in_flight.status == JobStatus.IN_FLIGHT
    assert in_flight.attempt == 2
    assert in_flight.worker_id == "worker-b"
    assert queue.dead_letter_jobs() == []

    # Worker A's rejected extend_lease must not have shifted Worker B's deadline,
    # and Worker B can still complete the job before t = 21.0.
    clock.advance(4.0)  # t = 15.0
    queue.ack(job_id, lease_b.lease_token)
    completed = queue.get_job(job_id)
    assert completed.status == JobStatus.COMPLETED
    assert completed.attempt == 2

    # Post-completion nack and extend_lease must fail without mutating COMPLETED status.
    with pytest.raises(StaleLeaseError):
        queue.extend_lease(job_id, lease_b.lease_token, 10.0)
    with pytest.raises(StaleLeaseError):
        queue.nack(job_id, lease_b.lease_token, reason="post-completion nack")
    assert queue.get_job(job_id).status == JobStatus.COMPLETED


def test_expired_own_lease_rejected_even_before_reclaim() -> None:
    clock = ManualClock(100.0)
    queue = JobQueue(clock=clock, visibility_timeout=15.0, max_attempts=3)

    job_id = queue.enqueue({"report": "daily-summary"})
    lease_a = queue.lease("worker-a")
    assert lease_a is not None
    assert lease_a.attempt == 1
    assert lease_a.expires_at == 115.0

    # Exact expiry boundary: clock.now() == expires_at is expired.
    clock.advance(15.0)  # t = 115.0

    with pytest.raises(StaleLeaseError):
        queue.ack(job_id, lease_a.lease_token)

    with pytest.raises(StaleLeaseError):
        queue.nack(job_id, lease_a.lease_token, reason="too late")

    with pytest.raises(StaleLeaseError):
        queue.extend_lease(job_id, lease_a.lease_token, 10.0)

    # Rejected calls must never mark the job COMPLETED or advance attempts.
    record = queue.get_job(job_id)
    assert record.status != JobStatus.COMPLETED
    assert record.attempt == 1

    # Another worker can reclaim the expired job as attempt 2 and complete it.
    lease_b = queue.lease("worker-b")
    assert lease_b is not None
    assert lease_b.job_id == job_id
    assert lease_b.attempt == 2
    assert lease_b.lease_token != lease_a.lease_token
    assert lease_b.expires_at == 130.0

    queue.ack(job_id, lease_b.lease_token)
    assert queue.get_job(job_id).status == JobStatus.COMPLETED


def test_max_attempts_enforced_across_nacks_and_timeout_expirations() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock, visibility_timeout=10.0, max_attempts=3)

    # Poison job fails via timeout (attempt 1), nack (attempt 2), and timeout (attempt 3).
    poison_id = queue.enqueue({"kind": "poison"})

    lease_1 = queue.lease("worker-1")
    assert lease_1 is not None
    assert lease_1.attempt == 1
    clock.advance(11.0)  # Attempt 1 expires via visibility timeout.

    lease_2 = queue.lease("worker-2")
    assert lease_2 is not None
    assert lease_2.attempt == 2
    assert lease_2.lease_token != lease_1.lease_token
    queue.nack(poison_id, lease_2.lease_token, reason="deserialization error")

    lease_3 = queue.lease("worker-3")
    assert lease_3 is not None
    assert lease_3.attempt == 3
    assert len({lease_1.lease_token, lease_2.lease_token, lease_3.lease_token}) == 3
    clock.advance(10.0)  # Attempt 3 expires at exact boundary.

    # Enqueue a healthy sibling job to confirm exhausted poison job never blocks or re-leases.
    healthy_id = queue.enqueue({"kind": "healthy"})
    healthy_lease = queue.lease("worker-4")
    assert healthy_lease is not None
    assert healthy_lease.job_id == healthy_id
    assert healthy_lease.attempt == 1
    queue.ack(healthy_id, healthy_lease.lease_token)

    # No 4th delivery attempt for the poison job; it must reside in dead_letter_jobs().
    assert queue.lease("worker-5") is None
    poison_record = queue.get_job(poison_id)
    assert poison_record.status == JobStatus.DEAD_LETTERED
    assert poison_record.attempt == 3
    assert [job.job_id for job in queue.dead_letter_jobs()] == [poison_id]

    with pytest.raises(StaleLeaseError):
        queue.ack(poison_id, lease_3.lease_token)
    assert queue.get_job(poison_id).status == JobStatus.DEAD_LETTERED

    # Boundary: max_attempts=1 fails via nack -> immediate DEAD_LETTERED.
    one_shot_nack = queue.enqueue({"kind": "one_shot_nack"}, max_attempts=1)
    nack_lease = queue.lease("worker-6")
    assert nack_lease is not None
    assert nack_lease.attempt == 1
    queue.nack(one_shot_nack, nack_lease.lease_token, reason="non-retryable")

    assert queue.get_job(one_shot_nack).status == JobStatus.DEAD_LETTERED
    assert queue.get_job(one_shot_nack).attempt == 1
    assert one_shot_nack in {job.job_id for job in queue.dead_letter_jobs()}
    assert queue.lease("worker-7") is None

    # Boundary: max_attempts=1 expires via timeout -> DEAD_LETTERED, never leased twice.
    one_shot_timeout = queue.enqueue({"kind": "one_shot_timeout"}, max_attempts=1)
    timeout_lease = queue.lease("worker-8")
    assert timeout_lease is not None
    assert timeout_lease.attempt == 1
    clock.advance(10.0)

    assert queue.lease("worker-9") is None
    assert queue.get_job(one_shot_timeout).status == JobStatus.DEAD_LETTERED
    assert queue.get_job(one_shot_timeout).attempt == 1
    assert one_shot_timeout in {job.job_id for job in queue.dead_letter_jobs()}

    # Explicit nack on final attempt N (N=2) -> immediate DEAD_LETTERED.
    two_attempt_id = queue.enqueue({"kind": "two_attempts"}, max_attempts=2)
    a1 = queue.lease("worker-10")
    assert a1 is not None and a1.attempt == 1
    queue.nack(two_attempt_id, a1.lease_token, reason="attempt 1 failed")

    a2 = queue.lease("worker-11")
    assert a2 is not None and a2.attempt == 2
    queue.nack(two_attempt_id, a2.lease_token, reason="attempt 2 failed")

    assert queue.get_job(two_attempt_id).status == JobStatus.DEAD_LETTERED
    assert queue.get_job(two_attempt_id).attempt == 2
    assert two_attempt_id in {job.job_id for job in queue.dead_letter_jobs()}
    assert queue.lease("worker-12") is None


def test_valid_lease_extension_prevents_reclaim_and_invalid_extension_rejected() -> None:
    clock = ManualClock(0.0)
    queue = JobQueue(clock=clock, visibility_timeout=10.0, max_attempts=3)

    job_id = queue.enqueue({"video": "transcode-4k"})
    lease_a = queue.lease("worker-a")
    assert lease_a is not None
    assert lease_a.expires_at == 10.0

    clock.advance(6.0)  # t = 6.0

    # Zero and negative extensions must raise InvalidLeaseExtensionError without mutating state.
    with pytest.raises(InvalidLeaseExtensionError):
        queue.extend_lease(job_id, lease_a.lease_token, 0.0)
    with pytest.raises(InvalidLeaseExtensionError):
        queue.extend_lease(job_id, lease_a.lease_token, -5.0)

    # Valid extension advances expires_at by extra_seconds (10.0 + 15.0 = 25.0).
    extended = queue.extend_lease(job_id, lease_a.lease_token, 15.0)
    assert extended.job_id == job_id
    assert extended.attempt == 1
    assert extended.lease_token == lease_a.lease_token
    assert extended.expires_at == 25.0

    # Advancing past original deadline (10.0) must NOT allow Worker B to reclaim.
    clock.advance(6.0)  # t = 12.0
    assert queue.lease("worker-b") is None

    # Still active just before the extended deadline.
    clock.advance(12.5)  # t = 24.5
    assert queue.lease("worker-b") is None

    # Rejected negative extension near deadline must not shrink or alter expires_at.
    with pytest.raises(InvalidLeaseExtensionError):
        queue.extend_lease(job_id, lease_a.lease_token, -1.0)
    assert queue.lease("worker-b") is None

    # Advancing to the extended deadline (25.0) expires Worker A's lease and permits reclaim.
    clock.advance(0.5)  # t = 25.0
    with pytest.raises(StaleLeaseError):
        queue.ack(job_id, lease_a.lease_token)

    lease_b = queue.lease("worker-b")
    assert lease_b is not None
    assert lease_b.job_id == job_id
    assert lease_b.attempt == 2
    assert lease_b.lease_token != lease_a.lease_token
    assert lease_b.expires_at == 35.0

    # Worker B extends by +5.0 -> 40.0 and acks cleanly past its original 35.0 deadline.
    ext_b = queue.extend_lease(job_id, lease_b.lease_token, 5.0)
    assert ext_b.expires_at == 40.0
    assert ext_b.lease_token == lease_b.lease_token

    clock.advance(11.0)  # t = 36.0
    queue.ack(job_id, lease_b.lease_token)
    assert queue.get_job(job_id).status == JobStatus.COMPLETED
