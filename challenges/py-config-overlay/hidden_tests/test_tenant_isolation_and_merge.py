import copy

import pytest

from src.defaults import DEFAULT_POLICY
from src.registry import TenantOverrideRegistry
from src.resolver import PolicyResolver

EXPECTED_DEFAULT_POLICY = {
    "plan": "free",
    "limits": {
        "requests_per_minute": 60,
        "max_payload_kb": 128,
        "burst": {
            "enabled": False,
            "multiplier": 1,
        },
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


@pytest.fixture(autouse=True)
def _restore_default_policy():
    DEFAULT_POLICY.clear()
    DEFAULT_POLICY.update(copy.deepcopy(EXPECTED_DEFAULT_POLICY))
    yield
    DEFAULT_POLICY.clear()
    DEFAULT_POLICY.update(copy.deepcopy(EXPECTED_DEFAULT_POLICY))


def test_nested_tenant_overrides_do_not_bleed_into_other_tenants_or_defaults():
    registry = TenantOverrideRegistry()
    registry.set_override(
        "tenant-enterprise",
        {
            "plan": "enterprise",
            "limits": {
                "requests_per_minute": 5000,
                "burst": {"enabled": True, "multiplier": 4},
            },
            "security": {"require_mfa": True},
            "webhooks": {
                "enabled": True,
                "events": ["billing.invoice_paid", "audit.policy_changed"],
            },
        },
    )
    registry.set_override(
        "tenant-starter",
        {
            "limits": {"max_payload_kb": 256},
        },
    )

    resolver = PolicyResolver(registry=registry)

    enterprise = resolver.resolve("tenant-enterprise")
    assert enterprise["plan"] == "enterprise"
    assert enterprise["limits"] == {
        "requests_per_minute": 5000,
        "max_payload_kb": 128,
        "burst": {"enabled": True, "multiplier": 4},
    }
    assert enterprise["security"]["require_mfa"] is True
    assert enterprise["security"]["allowed_origins"] == ["https://app.example.com"]
    assert enterprise["webhooks"] == {
        "enabled": True,
        "retry_count": 3,
        "events": ["billing.invoice_paid", "audit.policy_changed"],
    }

    enterprise_updated = resolver.add_allowed_origin(
        "tenant-enterprise", "https://admin.enterprise.example"
    )
    assert enterprise_updated["security"]["allowed_origins"] == [
        "https://app.example.com",
        "https://admin.enterprise.example",
    ]
    assert enterprise_updated["security"]["require_mfa"] is True
    assert enterprise_updated["limits"]["requests_per_minute"] == 5000

    free_tenant = resolver.resolve("tenant-free")
    assert free_tenant == EXPECTED_DEFAULT_POLICY

    starter = resolver.resolve("tenant-starter")
    assert starter["plan"] == "free"
    assert starter["limits"] == {
        "requests_per_minute": 60,
        "max_payload_kb": 256,
        "burst": {"enabled": False, "multiplier": 1},
    }
    assert starter["security"] == EXPECTED_DEFAULT_POLICY["security"]
    assert starter["webhooks"] == EXPECTED_DEFAULT_POLICY["webhooks"]

    enterprise_again = resolver.resolve("tenant-enterprise")
    assert enterprise_again["security"]["allowed_origins"] == [
        "https://app.example.com",
        "https://admin.enterprise.example",
    ]
    assert DEFAULT_POLICY == EXPECTED_DEFAULT_POLICY


def test_partial_nested_override_preserves_sibling_defaults():
    registry = TenantOverrideRegistry()
    registry.set_override(
        "tenant-growth",
        {
            "plan": "growth",
            "limits": {
                "requests_per_minute": 600,
                "burst": {"enabled": True},
            },
            "webhooks": {
                "events": ["billing.invoice_paid", "user.invited"],
            },
        },
    )

    resolver = PolicyResolver(registry=registry)
    resolved = resolver.resolve("tenant-growth")

    assert resolved["plan"] == "growth"
    assert resolved["limits"]["requests_per_minute"] == 600
    assert resolved["limits"]["max_payload_kb"] == 128
    assert resolved["limits"]["burst"] == {"enabled": True, "multiplier": 1}
    assert resolved["security"] == EXPECTED_DEFAULT_POLICY["security"]
    assert resolved["webhooks"] == {
        "enabled": False,
        "retry_count": 3,
        "events": ["billing.invoice_paid", "user.invited"],
    }

    with_runtime = resolver.resolve(
        "tenant-growth",
        runtime_overrides={
            "limits": {
                "requests_per_minute": 1200,
                "burst": {"multiplier": 3},
            },
            "webhooks": {
                "events": ["incident.triggered"],
            },
        },
    )

    assert with_runtime["plan"] == "growth"
    assert with_runtime["limits"] == {
        "requests_per_minute": 1200,
        "max_payload_kb": 128,
        "burst": {"enabled": True, "multiplier": 3},
    }
    assert with_runtime["webhooks"] == {
        "enabled": False,
        "retry_count": 3,
        "events": ["incident.triggered"],
    }

    # Runtime overrides must not persist into tenant overrides or defaults
    resolved_after_runtime = resolver.resolve("tenant-growth")
    assert resolved_after_runtime == resolved
    assert DEFAULT_POLICY == EXPECTED_DEFAULT_POLICY


def test_caller_mutation_of_returned_or_input_policy_is_isolated():
    registry = TenantOverrideRegistry()
    input_override = {
        "limits": {
            "requests_per_minute": 1500,
            "burst": {"multiplier": 2},
        },
        "security": {
            "allowed_origins": ["https://tenant-a.example"],
        },
        "webhooks": {
            "events": ["order.created"],
        },
    }
    registry.set_override("tenant-a", input_override)

    # Mutating caller's input dictionary/lists after registration must not corrupt registry state
    input_override["limits"]["requests_per_minute"] = 99999
    input_override["limits"]["burst"]["multiplier"] = 99
    input_override["security"]["allowed_origins"].append("https://evil-input.example")
    input_override["webhooks"]["events"].append("evil.input")

    resolver = PolicyResolver(registry=registry)
    resolved_a = resolver.resolve("tenant-a")
    assert resolved_a["limits"]["requests_per_minute"] == 1500
    assert resolved_a["limits"]["burst"] == {"enabled": False, "multiplier": 2}
    assert resolved_a["security"]["allowed_origins"] == ["https://tenant-a.example"]
    assert resolved_a["webhooks"]["events"] == ["order.created"]

    # Mutating returned nested dicts/lists must not affect subsequent resolves for the same tenant
    resolved_a["limits"]["requests_per_minute"] = 1
    resolved_a["limits"]["burst"]["enabled"] = True
    resolved_a["security"]["allowed_origins"].append("https://mutated-return.example")
    resolved_a["webhooks"]["events"].append("mutated.return")

    resolved_a_again = resolver.resolve("tenant-a")
    assert resolved_a_again["limits"]["requests_per_minute"] == 1500
    assert resolved_a_again["limits"]["burst"] == {"enabled": False, "multiplier": 2}
    assert resolved_a_again["security"]["allowed_origins"] == ["https://tenant-a.example"]
    assert resolved_a_again["webhooks"]["events"] == ["order.created"]

    # Mutating returned policy for a default tenant must not pollute defaults or other tenants
    default_a = resolver.resolve("tenant-default-a")
    default_a["limits"]["max_payload_kb"] = 1
    default_a["limits"]["burst"]["multiplier"] = 42
    default_a["security"]["allowed_origins"].append("https://poisoned-default.example")
    default_a["webhooks"]["events"].clear()

    default_b = resolver.resolve("tenant-default-b")
    assert default_b == EXPECTED_DEFAULT_POLICY
    assert DEFAULT_POLICY == EXPECTED_DEFAULT_POLICY

    # Mutating runtime_overrides input or returned list must remain isolated in both directions
    runtime_events = ["deploy.started"]
    runtime_override = {
        "limits": {"burst": {"multiplier": 5}},
        "webhooks": {"events": runtime_events},
    }
    resolved_rt = resolver.resolve("tenant-default-b", runtime_overrides=runtime_override)
    runtime_events.append("deploy.tampered")
    runtime_override["limits"]["burst"]["multiplier"] = 777
    assert resolved_rt["webhooks"]["events"] == ["deploy.started"]
    assert resolved_rt["limits"]["burst"]["multiplier"] == 5

    resolved_rt["webhooks"]["events"].append("caller.mutated")
    assert runtime_events == ["deploy.started", "deploy.tampered"]

    # Mutating policy returned by add_allowed_origin must not affect stored tenant state
    added = resolver.add_allowed_origin("tenant-a", "https://second.tenant-a.example")
    added["security"]["allowed_origins"].append("https://return-poison.example")
    assert resolver.resolve("tenant-a")["security"]["allowed_origins"] == [
        "https://tenant-a.example",
        "https://second.tenant-a.example",
    ]


def test_empty_overrides_and_duplicate_origins_boundaries():
    registry = TenantOverrideRegistry()
    with pytest.raises(ValueError):
        registry.set_override("   ", {"plan": "pro"})

    registry.set_override("tenant-empty", {})
    resolver = PolicyResolver(registry=registry)

    empty_resolved = resolver.resolve("tenant-empty", runtime_overrides={})
    assert empty_resolved == EXPECTED_DEFAULT_POLICY

    empty_resolved["limits"]["requests_per_minute"] = 9999
    empty_resolved["security"]["allowed_origins"].append("https://leak.example")
    assert resolver.resolve("tenant-other") == EXPECTED_DEFAULT_POLICY
    assert DEFAULT_POLICY == EXPECTED_DEFAULT_POLICY

    # Repeated add_allowed_origin calls must deduplicate without leaking across tenants
    first = resolver.add_allowed_origin("tenant-dup", "https://app.example.com")
    assert first["security"]["allowed_origins"] == ["https://app.example.com"]

    second = resolver.add_allowed_origin("tenant-dup", "https://custom.dup.example")
    third = resolver.add_allowed_origin("tenant-dup", "https://custom.dup.example")
    assert second["security"]["allowed_origins"] == [
        "https://app.example.com",
        "https://custom.dup.example",
    ]
    assert third["security"]["allowed_origins"] == [
        "https://app.example.com",
        "https://custom.dup.example",
    ]
    assert resolver.resolve("tenant-clean")["security"]["allowed_origins"] == [
        "https://app.example.com"
    ]

    # Independent resolvers must not share mutable state via defaults or custom base dicts
    resolver_one = PolicyResolver()
    resolver_two = PolicyResolver()
    resolver_one.registry.set_override("tenant-shared-id", {"limits": {"requests_per_minute": 9000}})
    resolver_one.add_allowed_origin("tenant-shared-id", "https://r1.example")

    assert resolver_one.resolve("tenant-shared-id")["limits"]["requests_per_minute"] == 9000
    assert resolver_two.resolve("tenant-shared-id") == EXPECTED_DEFAULT_POLICY

    custom_base = copy.deepcopy(EXPECTED_DEFAULT_POLICY)
    custom_base_snapshot = copy.deepcopy(custom_base)
    custom_r1 = PolicyResolver(base_policy=custom_base)
    custom_r2 = PolicyResolver(base_policy=custom_base)
    custom_r1.registry.set_override("tenant-x", {"limits": {"requests_per_minute": 300}})
    custom_r1.add_allowed_origin("tenant-x", "https://custom-r1.example")

    assert custom_r1.resolve("tenant-x")["limits"]["requests_per_minute"] == 300
    assert custom_r2.resolve("tenant-x") == custom_base_snapshot
    assert custom_base == custom_base_snapshot
