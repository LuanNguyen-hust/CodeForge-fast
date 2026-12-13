from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass
from typing import Deque, List, Optional, Protocol

from src.errors import PermanentDeclineError, TransientGatewayError


@dataclass(frozen=True)
class ChargeAttempt:
    idempotency_key: str
    account_id: str
    amount_cents: int
    currency: str


class PaymentGateway(Protocol):
    async def charge(
        self,
        *,
        idempotency_key: str,
        account_id: str,
        amount_cents: int,
        currency: str,
    ) -> str: ...


class FakePaymentGateway:
    """Deterministic async gateway supporting queued fault injection and simulated latency."""

    def __init__(
        self,
        *,
        latency_seconds: float = 0.0,
        outcomes: Optional[List[str | BaseException]] = None,
    ) -> None:
        self._latency_seconds = latency_seconds
        self._outcomes: Deque[str | BaseException] = deque(outcomes or [])
        self.attempts: List[ChargeAttempt] = []
        self._seq = 0

    def enqueue_transient_error(self, message: str = "Upstream 503 timeout") -> None:
        self._outcomes.append(TransientGatewayError(message))

    def enqueue_permanent_decline(self, message: str = "Card declined permanently") -> None:
        self._outcomes.append(PermanentDeclineError(message))

    def enqueue_success(self, charge_id: str) -> None:
        self._outcomes.append(charge_id)

    async def charge(
        self,
        *,
        idempotency_key: str,
        account_id: str,
        amount_cents: int,
        currency: str,
    ) -> str:
        self.attempts.append(
            ChargeAttempt(
                idempotency_key=idempotency_key,
                account_id=account_id,
                amount_cents=amount_cents,
                currency=currency,
            )
        )
        if self._latency_seconds > 0:
            await asyncio.sleep(self._latency_seconds)

        if self._outcomes:
            nxt = self._outcomes.popleft()
            if isinstance(nxt, BaseException):
                raise nxt
            return nxt

        self._seq += 1
        return f"ch_{self._seq:06d}"
