from __future__ import annotations


class RpcClientError(Exception):
    """Base error for resilient RPC client failures."""


class ClientBadRequestError(RpcClientError):
    """Caller-side 4xx validation or malformed-request error (not an upstream outage)."""


class UpstreamServiceError(RpcClientError):
    """Upstream 5xx service fault."""


class UpstreamTimeoutError(RpcClientError):
    """Upstream RPC deadline or timeout fault."""


class CircuitOpenError(RpcClientError):
    """Fail-fast rejection raised when the circuit is OPEN or probe slots are full."""
