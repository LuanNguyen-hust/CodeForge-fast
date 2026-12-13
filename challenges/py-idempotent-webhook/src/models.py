from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


class IdempotencyStatus(str, Enum):
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


@dataclass(frozen=True)
class WebhookEvent:
    event_id: str
    idempotency_key: str
    account_id: str
    amount_cents: int
    currency: str
    timestamp: float
    signature: str


@dataclass(frozen=True)
class LedgerEntry:
    entry_id: str
    account_id: str
    amount_cents: int
    reference: str
    kind: str  # "DEBIT" | "CREDIT"


@dataclass(frozen=True)
class DeliveryResult:
    idempotency_key: str
    status: str  # "CHARGED" | "DECLINED"
    charge_id: Optional[str] = None
    error_reason: Optional[str] = None
    replayed: bool = False


@dataclass
class IdempotencyRecord:
    key: str
    fingerprint: str
    status: IdempotencyStatus
    expires_at: float
    result: Optional[DeliveryResult] = None
    error_reason: Optional[str] = None
    created_at: float = field(default=0.0)
