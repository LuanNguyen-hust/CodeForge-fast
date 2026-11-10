import pytest
import asyncio
from src.order_service import OrderService
from src.models import Order

@pytest.mark.asyncio
async def test_concurrent_orders_with_validation_failures():
    service = OrderService()
    tasks = []
    for i in range(20):
        amount = -10.0 if i % 2 == 0 else 50.0
        order = Order(order_id=f"ord_{i}", user_id=f"usr_{i}", amount=amount)
        tasks.append(service.process_order(order))

    results = await asyncio.gather(*tasks, return_exceptions=True)
    for r in results:
        assert not isinstance(r, TimeoutError), f"Connection leak detected: {r}"
