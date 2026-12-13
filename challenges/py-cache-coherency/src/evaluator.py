from __future__ import annotations

import hashlib

from src.models import EvaluationContext, FlagRule


def _stable_bucket(key: str, user_id: str) -> int:
    digest = hashlib.sha256(f"{key}:{user_id}".encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") % 100


class FlagEvaluator:
    """Deterministic feature flag evaluation engine."""

    def evaluate(self, key: str, rule: FlagRule, ctx: EvaluationContext) -> bool:
        if rule.kill_switch:
            return False
        if not rule.enabled:
            return False
        if ctx.user_id in rule.allowlist_users:
            return True
        if rule.rollout_percent <= 0:
            return False
        if rule.rollout_percent >= 100:
            return True
        return _stable_bucket(key, ctx.user_id) < rule.rollout_percent
