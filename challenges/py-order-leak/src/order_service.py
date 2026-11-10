from src.db import db_pool
from src.models import Order

class OrderService:
    def __init__(self, pool=db_pool):
        self.pool = pool

    async def process_order(self, order: Order) -> bool:
        conn = await self.pool.acquire(timeout=0.2)
        if order.amount <= 0:
            return False

        await conn.execute("INSERT INTO orders VALUES ($1, $2, $3)", order.order_id, order.user_id, order.amount)
        conn.close()
        return True
