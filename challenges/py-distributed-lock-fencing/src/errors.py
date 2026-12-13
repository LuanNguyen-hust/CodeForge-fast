from __future__ import annotations


class LeaseError(Exception):
    """Base exception for distributed lease coordination errors."""


class LeaseAcquisitionTimeoutError(LeaseError):
    """Raised when a caller cannot acquire a lease before its timeout expires."""


class LeaseOwnershipError(LeaseError):
    """Raised when renewing or releasing a lease the caller does not actively hold."""


class FencingViolationError(LeaseError):
    """Raised when a storage write presents an invalid or superseded fencing token."""
