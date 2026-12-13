from src.registry import TenantOverrideRegistry
from src.resolver import PolicyResolver


def test_default_policy_lookup():
    resolver = PolicyResolver()
    policy = resolver.resolve("tenant-free")

    assert policy["plan"] == "free"
    assert policy["limits"]["requests_per_minute"] == 60
    assert policy["limits"]["max_payload_kb"] == 128
    assert policy["limits"]["burst"] == {"enabled": False, "multiplier": 1}
    assert policy["security"]["allowed_origins"] == ["https://app.example.com"]
    assert policy["security"]["require_mfa"] is False
    assert policy["webhooks"]["enabled"] is False
    assert policy["webhooks"]["retry_count"] == 3
    assert policy["webhooks"]["events"] == ["billing.invoice_paid"]


def test_single_tenant_top_level_override():
    registry = TenantOverrideRegistry()
    registry.set_override("tenant-pro", {"plan": "pro"})

    resolver = PolicyResolver(registry=registry)
    policy = resolver.resolve("tenant-pro")

    assert policy["plan"] == "pro"
    assert policy["limits"]["requests_per_minute"] == 60
    assert registry.get_override("tenant-pro") == {"plan": "pro"}


def test_runtime_top_level_override_precedence():
    registry = TenantOverrideRegistry()
    registry.set_override("tenant-pro", {"plan": "pro"})

    resolver = PolicyResolver(registry=registry)
    policy = resolver.resolve("tenant-pro", runtime_overrides={"plan": "enterprise"})

    assert policy["plan"] == "enterprise"


def test_add_allowed_origin_for_single_tenant():
    local_base = {
        "plan": "free",
        "limits": {
            "requests_per_minute": 60,
            "max_payload_kb": 128,
            "burst": {"enabled": False, "multiplier": 1},
        },
        "security": {
            "allowed_origins": ["https://app.example.com"],
            "require_mfa": False,
        },
        "webhooks": {
            "enabled": False,
            "retry_count": 3,
            "events": ["billing.invoice_paid"],
        },
    }
    resolver = PolicyResolver(base_policy=local_base)
    updated = resolver.add_allowed_origin("tenant-single", "https://portal.tenant.example")

    assert updated["security"]["allowed_origins"] == [
        "https://app.example.com",
        "https://portal.tenant.example",
    ]
