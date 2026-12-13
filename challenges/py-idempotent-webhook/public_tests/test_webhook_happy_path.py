from __future__ import annotations

import pytest

from src.clock import ManualClock
from src.errors import SignatureError
from src.gateway import FakePaymentGateway
from src.idempotency_store import IdempotencyStore
from src.ledger import AccountLedger
from src.models import WebhookEvent
from src.processor import WebhookProcessor
from src.signature import HmacSignatureVerifier, compute_webhook_signature

SECRET = "whsec_test_signing_key"


def make_signed_event(
    *,
    clock: ManualClock,
    event_id: str,
    idempotency_key: str,
    account_id: str = "acct_1",
    amount_cents: int = 2500,
    currency: str = "USD",
    secret: str = SECRET,
) -> WebhookEvent:
    ts = clock.now()
    sig = compute_webhook_signature(
        secret=secret,
        event_id=event_id,
        idempotency_key=idempotency_key,
        account_id=account_id,
        amount_cents=amount_cents,
        currency=currency,
        timestamp=ts,
    )
    return WebhookEvent(
        event_id=event_id,
        idempotency_key=idempotency_key,
        account_id=account_id,
        amount_cents=amount_cents,
        currency=currency,
        timestamp=ts,
        signature=sig,
    )


@pytest.mark.asyncio
async def test_valid_webhook_charges_gateway_and_debits_ledger():
    clock = ManualClock()
    ledger = AccountLedger({"acct_1": 10_000})
    gateway = FakePaymentGateway()
    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    event = make_signed_event(clock=clock, event_id="evt_1", idempotency_key="idem_1", amount_cents=2500)
    result = await processor.process(event)

    assert result.status == "CHARGED"
    assert result.charge_id == "ch_000001"
    assert result.replayed is False
    assert ledger.balance_of("acct_1") == 7500
    assert len(gateway.attempts) == 1


@pytest.mark.asyncio
async def test_sequential_duplicate_replay_returns_cached_receipt():
    clock = ManualClock()
    ledger = AccountLedger({"acct_1": 10_000})
    gateway = FakePaymentGateway()
    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    ev1 = make_signed_event(clock=clock, event_id="evt_1", idempotency_key="idem_dup", amount_cents=1500)
    ev2 = make_signed_event(clock=clock, event_id="evt_2", idempotency_key="idem_dup", amount_cents=1500)

    first = await processor.process(ev1)
    second = await processor.process(ev2)

    assert first.charge_id == second.charge_id
    assert first.replayed is False
    assert second.replayed is True
    assert ledger.balance_of("acct_1") == 8500
    assert len(gateway.attempts) == 1


@pytest.mark.asyncio
async def test_invalid_signature_is_rejected_before_mutations():
    clock = ManualClock()
    ledger = AccountLedger({"acct_1": 10_000})
    gateway = FakePaymentGateway()
    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    bad_event = make_signed_event(
        clock=clock,
        event_id="evt_bad",
        idempotency_key="idem_bad",
        secret="wrong_secret",
    )

    with pytest.raises(SignatureError):
        await processor.process(bad_event)

    assert ledger.balance_of("acct_1") == 10_000
    assert len(gateway.attempts) == 0
