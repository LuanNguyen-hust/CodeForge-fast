"""Default SaaS tenant policy and feature configuration."""

from typing import Any

DEFAULT_POLICY: dict[str, Any] = {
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
