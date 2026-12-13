from __future__ import annotations

from src.errors import PermanentDeclineError, TransientGatewayError


class RetryPolicy:
    """Classifies upstream gateway exceptions for idempotency state transitions."""

    def is_retryable(self, exc: BaseException) -> bool:
        if isinstance(exc, TransientGatewayError):
            return True
        if isinstance(exc, PermanentDeclineError):
            return False
        return False
