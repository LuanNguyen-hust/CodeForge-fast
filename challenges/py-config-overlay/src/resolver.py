"""Multi-tenant policy resolver applying base defaults, tenant overrides, and runtime overrides."""

from typing import Any

from src.defaults import DEFAULT_POLICY
from src.registry import TenantOverrideRegistry


def _apply_overrides(target: dict[str, Any], overrides: dict[str, Any]) -> dict[str, Any]:
    """Merge sparse override keys into target policy dictionary."""
    for key, value in overrides.items():
        if key in target and isinstance(target[key], dict) and isinstance(value, dict):
            target[key].update(value)
        else:
            target[key] = value
    return target


class PolicyResolver:
    """Resolves effective SaaS configuration policies per tenant."""

    def __init__(
        self,
        base_policy: dict[str, Any] | None = None,
        registry: TenantOverrideRegistry | None = None,
    ) -> None:
        self.base_policy = base_policy if base_policy is not None else DEFAULT_POLICY
        self.registry = registry if registry is not None else TenantOverrideRegistry()

    def resolve(
        self,
        tenant_id: str,
        runtime_overrides: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Resolve effective policy using precedence: base < tenant override < runtime override."""
        merged = self.base_policy.copy()

        tenant_override = self.registry.get_override(tenant_id)
        if tenant_override:
            _apply_overrides(merged, tenant_override)

        if runtime_overrides:
            _apply_overrides(merged, runtime_overrides)

        return merged

    def add_allowed_origin(self, tenant_id: str, origin: str) -> dict[str, Any]:
        """Append an allowed origin for a single tenant (deduplicated) and return its effective policy."""
        policy = self.resolve(tenant_id)
        origins = policy["security"]["allowed_origins"]
        if origin not in origins:
            origins.append(origin)

        override = self.registry.get_override(tenant_id) or {}
        security_override = override.setdefault("security", {})
        security_override["allowed_origins"] = origins
        self.registry.set_override(tenant_id, override)
        return policy
