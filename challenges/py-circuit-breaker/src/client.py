from __future__ import annotations

from typing import Any

from src.breaker import CircuitBreaker
from src.errors import CircuitOpenError, ClientBadRequestError
from src.metrics import Metrics
from src.models import RpcTransport


class ResilientRpcClient:
    """Async RPC client protected by a circuit breaker and telemetry metrics."""

    def __init__(
        self,
        transport: RpcTransport,
        breaker: CircuitBreaker,
        metrics: Metrics | None = None,
    ) -> None:
        self._transport = transport
        self._breaker = breaker
        self._metrics = metrics if metrics is not None else breaker.metrics

    @property
    def breaker(self) -> CircuitBreaker:
        return self._breaker

    @property
    def metrics(self) -> Metrics:
        return self._metrics

    async def call(self, endpoint: str, payload: dict[str, Any]) -> dict[str, Any]:
        """Execute an RPC call guarded by the circuit breaker."""
        self._metrics.total_requests += 1
        try:
            self._breaker.before_request()
        except CircuitOpenError:
            self._metrics.rejected_open += 1
            raise

        self._metrics.upstream_calls += 1
        try:
            response = await self._transport.send(endpoint, payload)
        except Exception as exc:
            if isinstance(exc, ClientBadRequestError):
                self._metrics.client_errors += 1
            else:
                self._metrics.upstream_failures += 1
            self._breaker.record_failure()
            raise

        self._breaker.record_success()
        return response
