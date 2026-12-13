from __future__ import annotations

import hashlib
import json

from src.errors import PermanentDeclineError, TransientGatewayError
from src.gateway import PaymentGateway
from src.idempotency_store import IdempotencyStore
from src.ledger import AccountLedger
from src.models import DeliveryResult, IdempotencyStatus, WebhookEvent
from src.retry_policy import RetryPolicy
from src.signature import HmacSignatureVerifier


def compute_payload_fingerprint(event: WebhookEvent) -> str:
    canonical = json.dumps(
        {
            "account_id": event.account_id,
            "amount_cents": event.amount_cents,
            "currency": event.currency.upper(),
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class WebhookProcessor:
    def __init__(
        self,
        *,
        verifier: HmacSignatureVerifier,
        idempotency_store: IdempotencyStore,
        ledger: AccountLedger,
        gateway: PaymentGateway,
        retry_policy: RetryPolicy | None = None,
        idempotency_ttl_seconds: float = 86_400.0,
    ) -> None:
        self._verifier = verifier
        self._store = idempotency_store
        self._ledger = ledger
        self._gateway = gateway
        self._retry_policy = retry_policy or RetryPolicy()
        self._ttl_seconds = idempotency_ttl_seconds

    async def process(self, event: WebhookEvent) -> DeliveryResult:
        self._verifier.verify(event)
        fingerprint = compute_payload_fingerprint(event)

        claim = await self._store.begin(
            event.idempotency_key,
            fingerprint=fingerprint,
            ttl_seconds=self._ttl_seconds,
        )
        if not claim.acquired and claim.existing_record is not None:
            existing = claim.existing_record
            if existing.result is not None:
                return DeliveryResult(
                    idempotency_key=existing.result.idempotency_key,
                    status=existing.result.status,
                    charge_id=existing.result.charge_id,
                    error_reason=existing.result.error_reason,
                    replayed=True,
                )
            return DeliveryResult(
                idempotency_key=event.idempotency_key,
                status="DECLINED" if existing.status == IdempotencyStatus.FAILED else "CHARGED",
                error_reason=existing.error_reason,
                replayed=True,
            )

        self._ledger.record_debit(
            event.account_id,
            event.amount_cents,
            reference=event.idempotency_key,
        )

        try:
            charge_id = await self._gateway.charge(
                idempotency_key=event.idempotency_key,
                account_id=event.account_id,
                amount_cents=event.amount_cents,
                currency=event.currency,
            )
        except (TransientGatewayError, PermanentDeclineError) as exc:
            await self._store.mark_failed(event.idempotency_key, str(exc))
            if self._retry_policy.is_retryable(exc):
                raise
            return DeliveryResult(
                idempotency_key=event.idempotency_key,
                status="DECLINED",
                error_reason=str(exc),
                replayed=False,
            )

        result = DeliveryResult(
            idempotency_key=event.idempotency_key,
            status="CHARGED",
            charge_id=charge_id,
            replayed=False,
        )
        await self._store.mark_completed(event.idempotency_key, result)
        return result
