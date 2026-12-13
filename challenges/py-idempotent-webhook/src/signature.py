from __future__ import annotations

import hashlib
import hmac

from src.clock import Clock
from src.errors import SignatureError
from src.models import WebhookEvent


def compute_webhook_signature(
    secret: str,
    event_id: str,
    idempotency_key: str,
    account_id: str,
    amount_cents: int,
    currency: str,
    timestamp: float,
) -> str:
    canonical = (
        f"{event_id}|{idempotency_key}|{account_id}|{amount_cents}|{currency.upper()}|{int(timestamp)}"
    )
    return hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()


class HmacSignatureVerifier:
    def __init__(self, secret: str, clock: Clock, max_skew_seconds: float = 300.0) -> None:
        if not secret:
            raise ValueError("Webhook signing secret must not be empty")
        self._secret = secret
        self._clock = clock
        self._max_skew_seconds = max_skew_seconds

    def verify(self, event: WebhookEvent) -> None:
        now = self._clock.now()
        if abs(now - event.timestamp) > self._max_skew_seconds:
            raise SignatureError("Webhook timestamp outside permitted replay window")

        expected = compute_webhook_signature(
            secret=self._secret,
            event_id=event.event_id,
            idempotency_key=event.idempotency_key,
            account_id=event.account_id,
            amount_cents=event.amount_cents,
            currency=event.currency,
            timestamp=event.timestamp,
        )
        if not hmac.compare_digest(expected, event.signature):
            raise SignatureError("Invalid webhook HMAC signature")
