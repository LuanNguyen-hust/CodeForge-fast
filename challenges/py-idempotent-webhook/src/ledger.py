from __future__ import annotations

import uuid
from typing import Dict, List

from src.errors import InsufficientBalanceError
from src.models import LedgerEntry


class AccountLedger:
    """Append-only account ledger tracking customer balances and transaction entries."""

    def __init__(self, initial_balances: Dict[str, int] | None = None) -> None:
        self._balances: Dict[str, int] = dict(initial_balances or {})
        self._entries: List[LedgerEntry] = []

    def balance_of(self, account_id: str) -> int:
        return self._balances.get(account_id, 0)

    def available_balance_of(self, account_id: str) -> int:
        return self.balance_of(account_id)

    def entries_for(self, account_id: str) -> List[LedgerEntry]:
        return [e for e in self._entries if e.account_id == account_id]

    def all_entries(self) -> List[LedgerEntry]:
        return list(self._entries)

    def credit(self, account_id: str, amount_cents: int, reference: str) -> LedgerEntry:
        if amount_cents <= 0:
            raise ValueError("Credit amount must be positive")
        self._balances[account_id] = self.balance_of(account_id) + amount_cents
        entry = LedgerEntry(
            entry_id=f"led_{uuid.uuid4().hex[:10]}",
            account_id=account_id,
            amount_cents=amount_cents,
            reference=reference,
            kind="CREDIT",
        )
        self._entries.append(entry)
        return entry

    def record_debit(self, account_id: str, amount_cents: int, reference: str) -> LedgerEntry:
        if amount_cents <= 0:
            raise ValueError("Debit amount must be positive")
        if self.available_balance_of(account_id) < amount_cents:
            raise InsufficientBalanceError(f"Insufficient funds for account {account_id}")
        self._balances[account_id] = self.balance_of(account_id) - amount_cents
        entry = LedgerEntry(
            entry_id=f"led_{uuid.uuid4().hex[:10]}",
            account_id=account_id,
            amount_cents=-amount_cents,
            reference=reference,
            kind="DEBIT",
        )
        self._entries.append(entry)
        return entry
