import asyncio
import pytest

from src.db import Connection, ConnectionPool
from src.models import Order
from src.order_service import OrderService


@pytest.mark.asyncio
async def test_concurrent_orders_with_validation_failures():
    service = OrderService()
    assert service.pool.max_connections == 5, (
        "ConnectionPool.max_connections must remain fixed at 5"
    )

    tasks = []
    for i in range(20):
        amount = -10.0 if i % 2 == 0 else 50.0
        order = Order(order_id=f"ord_{i}", user_id=f"usr_{i}", amount=amount)
        tasks.append(service.process_order(order))

    results = await asyncio.gather(*tasks, return_exceptions=True)
    for r in results:
        assert not isinstance(r, BaseException), f"Unexpected error during concurrent checkout: {r}"

    assert results.count(True) == 10
    assert results.count(False) == 10
    assert service.pool.max_connections == 5
    assert service.pool.active_leases == 0


@pytest.mark.asyncio
async def test_db_execution_error_releases_connection_lease():
    class FlakyConnection(Connection):
        def __init__(self, pool: ConnectionPool, should_fail: bool):
            super().__init__(pool)
            self._should_fail = should_fail

        async def execute(self, query: str, *args):
            if self._should_fail:
                raise RuntimeError("transient database write error")
            return await super().execute(query, *args)

    class FlakyPool(ConnectionPool):
        def __init__(self, max_connections: int = 5, fail_first: int = 6):
            super().__init__(max_connections=max_connections)
            self._remaining_failures = fail_first

        async def acquire(self, timeout: float = 0.5):
            conn = await super().acquire(timeout=timeout)
            should_fail = self._remaining_failures > 0
            if should_fail:
                self._remaining_failures -= 1
            flaky = FlakyConnection(self, should_fail=should_fail)
            flaky.released = conn.released
            return flaky

    pool = FlakyPool(max_connections=5, fail_first=6)
    service = OrderService(pool=pool)

    for i in range(6):
        with pytest.raises(RuntimeError, match="transient database write error"):
            await service.process_order(
                Order(order_id=f"err_{i}", user_id="usr_err", amount=25.0)
            )

    assert pool.active_leases == 0

    recovered = await service.process_order(
        Order(order_id="ok_after_err", user_id="usr_ok", amount=42.0)
    )
    assert recovered is True
    assert pool.active_leases == 0
