from __future__ import annotations

from src.models import FlagRecord, FlagRule


def clone_flag_record(record: FlagRecord) -> FlagRecord:
    """Produces an isolated immutable snapshot so callers cannot alias cache state."""
    return FlagRecord(
        key=record.key,
        version=record.version,
        rule=FlagRule(
            enabled=record.rule.enabled,
            rollout_percent=record.rule.rollout_percent,
            allowlist_users=frozenset(record.rule.allowlist_users),
            kill_switch=record.rule.kill_switch,
        ),
    )
