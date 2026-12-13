"""In-memory registry for per-tenant policy overrides."""

from typing import Any


class TenantOverrideRegistry:
    """Stores sparse policy override dictionaries keyed by tenant_id."""

    def __init__(self) -> None:
        self._overrides: dict[str, dict[str, Any]] = {}

    def set_override(self, tenant_id: str, override: dict[str, Any]) -> None:
        """Register or replace the sparse override dictionary for a tenant."""
        if not tenant_id or not tenant_id.strip():
            raise ValueError("tenant_id must be a non-empty string")
        self._overrides[tenant_id] = override

    def get_override(self, tenant_id: str) -> dict[str, Any] | None:
        """Return the registered override dictionary for a tenant, if present."""
        return self._overrides.get(tenant_id)
