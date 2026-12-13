class WebhookError(Exception):
    """Base error for webhook processing."""


class SignatureError(WebhookError):
    """Raised when HMAC signature or timestamp replay window validation fails."""


class PayloadConflictError(WebhookError):
    """Raised when an idempotency key is reused with different payment parameters."""


class InsufficientBalanceError(WebhookError):
    """Raised when an account lacks funds for a requested charge."""


class TransientGatewayError(WebhookError):
    """Temporary upstream payment gateway error (timeout, 503) safe to retry."""


class PermanentDeclineError(WebhookError):
    """Terminal payment decline (stolen card, closed account) that must not be retried."""
