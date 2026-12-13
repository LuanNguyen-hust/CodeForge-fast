from __future__ import annotations

import asyncio
import pytest

from src.clock import ManualClock
from src.errors import InsufficientBalanceError, PayloadConflictError, TransientGatewayError
from src.gateway import FakePaymentGateway
from src.idempotency_store import IdempotencyStore
from src.ledger import AccountLedger
from src.models import WebhookEvent
from src.processor import WebhookProcessor
from src.signature import HmacSignatureVerifier, compute_webhook_signature

SECRET = "whsec_hidden_integrity_key"


def sign_event(
    *,
    clock: ManualClock,
    event_id: str,
    idempotency_key: str,
    account_id: str = "acct_primary",
    amount_cents: int = 2500,
    currency: str = "USD",
) -> WebhookEvent:
    ts = clock.now()
    return WebhookEvent(
        event_id=event_id,
        idempotency_key=idempotency_key,
        account_id=account_id,
        amount_cents=amount_cents,
        currency=currency,
        timestamp=ts,
        signature=compute_webhook_signature(
            secret=SECRET,
            event_id=event_id,
            idempotency_key=idempotency_key,
            account_id=account_id,
            amount_cents=amount_cents,
            currency=currency,
            timestamp=ts,
        ),
    )


@pytest.mark.asyncio
async def test_transient_gateway_failure_allows_retry_with_single_ledger_debit():
    clock = ManualClock()
    ledger = AccountLedger({"acct_primary": 10_000})
    gateway = FakePaymentGateway()
    gateway.enqueue_transient_error("503 upstream gateway timeout")
    gateway.enqueue_success("ch_recovered_01")

    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    ev1 = sign_event(clock=clock, event_id="evt_t1", idempotency_key="idem_transient", amount_cents=2500)
    with pytest.raises(TransientGatewayError):
        await processor.process(ev1)

    # Failed transient attempt must not leave any ledger debit or unreleased hold behind.
    assert ledger.balance_of("acct_primary") == 10_000
    assert ledger.available_balance_of("acct_primary") == 10_000

    # Automatic webhook retry with the same idempotency_key must succeed cleanly.
    clock.advance(5.0)
    ev2 = sign_event(clock=clock, event_id="evt_t2", idempotency_key="idem_transient", amount_cents=2500)
    result = await processor.process(ev2)

    assert result.status == "CHARGED"
    assert result.charge_id == "ch_recovered_01"
    assert result.replayed is False
    assert ledger.balance_of("acct_primary") == 7_500
    assert ledger.available_balance_of("acct_primary") == 7_500
    assert len(gateway.attempts) == 2


@pytest.mark.asyncio
async def test_permanent_decline_caches_terminal_failure_without_debit_or_recharging():
    clock = ManualClock()
    ledger = AccountLedger({"acct_primary": 10_000})
    gateway = FakePaymentGateway()
    gateway.enqueue_permanent_decline("stolen_card")

    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    ev1 = sign_event(clock=clock, event_id="evt_p1", idempotency_key="idem_perm", amount_cents=3000)
    first = await processor.process(ev1)

    assert first.status == "DECLINED"
    assert first.replayed is False
    assert ledger.balance_of("acct_primary") == 10_000
    assert ledger.available_balance_of("acct_primary") == 10_000

    # Retry of permanently declined idempotency key must return cached decline without hitting gateway again.
    clock.advance(10.0)
    ev2 = sign_event(clock=clock, event_id="evt_p2", idempotency_key="idem_perm", amount_cents=3000)
    second = await processor.process(ev2)

    assert second.status == "DECLINED"
    assert second.replayed is True
    assert len(gateway.attempts) == 1
    assert ledger.balance_of("acct_primary") == 10_000


@pytest.mark.asyncio
async def test_idempotency_key_reuse_with_conflicting_payload_raises_conflict():
    clock = ManualClock()
    ledger = AccountLedger({"acct_primary": 10_000})
    gateway = FakePaymentGateway()
    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    ev1 = sign_event(clock=clock, event_id="evt_c1", idempotency_key="idem_conflict", amount_cents=1500)
    first = await processor.process(ev1)
    assert first.status == "CHARGED"
    assert ledger.balance_of("acct_primary") == 8_500

    # Reusing the same idempotency_key with a different amount must raise PayloadConflictError.
    ev_conflict = sign_event(
        clock=clock,
        event_id="evt_c2",
        idempotency_key="idem_conflict",
        amount_cents=4900,
    )
    with pytest.raises(PayloadConflictError):
        await processor.process(ev_conflict)

    assert len(gateway.attempts) == 1
    assert ledger.balance_of("acct_primary") == 8_500


@pytest.mark.asyncio
async def test_concurrent_duplicate_webhooks_coalesce_without_double_charge_or_debit():
    clock = ManualClock()
    ledger = AccountLedger({"acct_primary": 20_000})
    gateway = FakePaymentGateway(latency_seconds=0.05)
    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    events = [
        sign_event(
            clock=clock,
            event_id=f"evt_race_{i}",
            idempotency_key="idem_concurrent_burst",
            amount_cents=4000,
        )
        for i in range(8)
    ]

    results = await asyncio.gather(*(processor.process(ev) for ev in events))

    assert len(gateway.attempts) == 1
    assert ledger.balance_of("acct_primary") == 16_000
    assert ledger.available_balance_of("acct_primary") == 16_000
    assert all(r.status == "CHARGED" for r in results)
    assert len({r.charge_id for r in results}) == 1
    assert sum(1 for r in results if r.replayed is False) == 1
    assert sum(1 for r in results if r.replayed is True) == 7


@pytest.mark.asyncio
async def test_insufficient_balance_does_not_wedge_idempotency_key():
    clock = ManualClock()
    ledger = AccountLedger({"acct_low": 1_000})
    gateway = FakePaymentGateway()
    processor = WebhookProcessor(
        verifier=HmacSignatureVerifier(SECRET, clock),
        idempotency_store=IdempotencyStore(clock),
        ledger=ledger,
        gateway=gateway,
    )

    ev1 = sign_event(
        clock=clock,
        event_id="evt_low_1",
        idempotency_key="idem_low_funds",
        account_id="acct_low",
        amount_cents=2_500,
    )
    with pytest.raises(InsufficientBalanceError):
        await processor.process(ev1)

    assert len(gateway.attempts) == 0
    assert ledger.balance_of("acct_low") == 1_000

    # After funding the account, retrying with the same idempotency key must succeed.
    ledger.credit("acct_low", 5_000, reference="topup_01")
    clock.advance(5.0)
    ev2 = sign_event(
        clock=clock,
        event_id="evt_low_2",
        idempotency_key="idem_low_funds",
        account_id="acct_low",
        amount_cents=2_500,
    )
    recovered = await processor.process(ev2)

    assert recovered.status == "CHARGED"
    assert recovered.replayed is False
    assert len(gateway.attempts) == 1
    assert ledger.balance_of("acct_low") == 3_500
