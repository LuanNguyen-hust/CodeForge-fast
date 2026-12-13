from __future__ import annotations


class QueueError(Exception):
    """Base exception for background job queue operations."""


class JobNotFoundError(QueueError):
    """Raised when an operation references an unknown job_id."""


class StaleLeaseError(QueueError):
    """Raised when a lease operation uses an invalid, superseded, or expired lease."""


class InvalidLeaseExtensionError(QueueError):
    """Raised when extend_lease receives a non-positive extension duration."""
