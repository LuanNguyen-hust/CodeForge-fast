import asyncio

class ConnectionPool:
    """Fixed-capacity async connection pool."""
    def __init__(self, max_connections: int = 5):
        self.max_connections = max_connections
        self._semaphore = asyncio.Semaphore(max_connections)
        self.active_leases = 0

    async def acquire(self, timeout: float = 0.5):
        try:
            await asyncio.wait_for(self._semaphore.acquire(), timeout=timeout)
            self.active_leases += 1
            return Connection(self)
        except asyncio.TimeoutError:
            raise TimeoutError("Connection pool exhausted: acquire timed out.")

    def _release(self):
        self.active_leases = max(0, self.active_leases - 1)
        self._semaphore.release()

class Connection:
    def __init__(self, pool: ConnectionPool):
        self.pool = pool
        self.released = False

    async def execute(self, query: str, *args):
        await asyncio.sleep(0.01)
        return {"status": "ok", "query": query}

    def close(self):
        if not self.released:
            self.released = True
            self.pool._release()

db_pool = ConnectionPool(max_connections=5)
