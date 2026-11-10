import pytest
from src.order_service import OrderService
from src.models import Order

@pytest.mark.asyncio
async def test_single_order_success():
    service = OrderService()
    order = Order(order_id="ord_1", user_id="usr_1", amount=99.9)
    result = await service.process_order(order)
    assert result is True
