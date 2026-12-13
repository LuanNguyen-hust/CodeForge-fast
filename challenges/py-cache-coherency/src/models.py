from __future__ import annotations

from dataclasses import dataclass, field
from typing import FrozenSet


@dataclass(frozen=True)
class FlagRule:
    enabled: bool
    rollout_percent: int = 100
    allowlist_users: FrozenSet[str] = field(default_factory=frozenset)
    kill_switch: bool = False


@dataclass(frozen=True)
class FlagRecord:
    key: str
    version: int
    rule: FlagRule


@dataclass(frozen=True)
class EvaluationContext:
    user_id: str
    tenant_id: str = "default"


@dataclass
class CacheEntry:
    record: FlagRecord
    expires_at: float
