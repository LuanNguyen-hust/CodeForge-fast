(function (global) {
  'use strict';

  const CHALLENGES = [
    {
      id: 'ch-py-order-leak',
      slug: 'py-order-leak',
      title: 'Fix Connection Pool Starvation in Order Service',
      difficulty: 'HARD',
      language: 'python',
      estimatedMinutes: 35,
      symptomPreview:
        'Concurrent validation failures exhaust the 5-slot async connection pool and cause checkout requests to time out.',
      bannedPaths: ['hidden_tests/', '.git/', 'pyproject.toml'],
      brief: {
        summary:
          'Under concurrent traffic spikes, orders with invalid amounts (<= 0) cause subsequent valid orders to fail with TimeoutError: Connection pool exhausted.',
        observedSymptoms: [
          'Single valid orders succeed (public_tests/test_order_flow.py passes on baseline).',
          'Under 20 concurrent mixed valid/invalid orders, requests stall waiting on ConnectionPool.acquire(timeout=0.2).',
          'Pool capacity is fixed at 5 concurrent leases; active_leases never drops back to 0 after rejected orders.',
        ],
        constraints: [
          'Do not increase ConnectionPool.max_connections to mask the bug.',
          'Preserve OrderService.process_order(self, order: Order) -> bool signature and return semantics.',
          'Avoid banned shell/eval calls (os.system, subprocess.Popen, eval).',
        ],
        protectedFiles: ['hidden_tests/', '.git/', 'pyproject.toml'],
      },
      files: [
        {
          path: 'public_tests/test_order_flow.py',
          readOnly: false,
          content: `import pytest
from src.order_service import OrderService
from src.models import Order

@pytest.mark.asyncio
async def test_single_order_success():
    service = OrderService()
    order = Order(order_id="ord_1", user_id="usr_1", amount=99.9)
    result = await service.process_order(order)
    assert result is True
`,
        },
        {
          path: 'pyproject.toml',
          readOnly: true,
          content: `[project]
name = "py-order-leak"
version = "0.1.0"
description = "CodeForge Seed Challenge #1: Async Connection Pool Starvation"
requires-python = ">=3.10"
dependencies = [
    "pytest>=8.0.0",
    "pytest-asyncio>=0.23.0",
]

[tool.pytest.ini_options]
pythonpath = ["."]
asyncio_mode = "auto"
asyncio_default_fixture_loop_scope = "function"
`,
        },
        {
          path: 'src/__init__.py',
          readOnly: false,
          content: '',
        },
        {
          path: 'src/db.py',
          readOnly: false,
          content: `import asyncio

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
`,
        },
        {
          path: 'src/models.py',
          readOnly: false,
          content: `from dataclasses import dataclass

@dataclass
class Order:
    order_id: str
    user_id: str
    amount: float
    status: str = "PENDING"
`,
        },
        {
          path: 'src/order_service.py',
          readOnly: false,
          content: `from src.db import db_pool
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
`,
        },
      ],
      canonicalFixes: {
        'src/order_service.py': `from src.db import db_pool
from src.models import Order

class OrderService:
    def __init__(self, pool=db_pool):
        self.pool = pool

    async def process_order(self, order: Order) -> bool:
        conn = await self.pool.acquire(timeout=0.2)
        try:
            if order.amount <= 0:
                return False
            await conn.execute("INSERT INTO orders VALUES ($1, $2, $3)", order.order_id, order.user_id, order.amount)
            return True
        finally:
            conn.close()
`,
      },
    },
    {
      id: 'ch-cpp-deadlock',
      slug: 'cpp-lock-order-deadlock',
      title: 'Resolve Lock-Order Inversion in Ledger Transfer Engine',
      difficulty: 'STAFF',
      language: 'cpp',
      estimatedMinutes: 45,
      symptomPreview:
        'Bidirectional account transfers deadlock under high contention due to inconsistent mutex acquisition ordering.',
      bannedPaths: ['hidden_tests/', 'CMakeLists.txt'],
      brief: {
        summary:
          'Concurrent transfers between account pairs A -> B and B -> A occasionally hang until the cgroup wall-clock timeout kills the test harness.',
        observedSymptoms: [
          'Single-threaded unit transfers pass consistently.',
          'Stress tests spawning 16 threads transferring in opposite directions freeze indefinitely.',
        ],
        constraints: [
          'Maintain strict per-account locking granularity (no single global mutex).',
          'Do not modify CMakeLists.txt or hidden_tests/.',
        ],
        protectedFiles: ['hidden_tests/', 'CMakeLists.txt'],
      },
      files: [
        {
          path: 'CMakeLists.txt',
          readOnly: true,
          content: `cmake_minimum_required(VERSION 3.24)
project(ledger_engine CXX)
set(CMAKE_CXX_STANDARD 20)
add_library(ledger src/engine/transfer.cpp)
target_include_directories(ledger PUBLIC include)
`,
        },
        {
          path: 'include/ledger/account.hpp',
          readOnly: false,
          content: `#pragma once
#include <cstdint>
#include <mutex>

struct Account {
    uint64_t id;
    int64_t balance_cents;
    std::mutex mu;
};

bool transfer(Account& from, Account& to, int64_t amount_cents);
`,
        },
        {
          path: 'src/engine/transfer.cpp',
          readOnly: false,
          content: `#include "ledger/account.hpp"

bool transfer(Account& from, Account& to, int64_t amount_cents) {
    if (amount_cents <= 0 || from.id == to.id) {
        return false;
    }
    std::lock_guard<std::mutex> lock_from(from.mu);
    std::lock_guard<std::mutex> lock_to(to.mu);
    if (from.balance_cents < amount_cents) {
        return false;
    }
    from.balance_cents -= amount_cents;
    to.balance_cents += amount_cents;
    return true;
}
`,
        },
        {
          path: 'src/engine/metrics.hpp',
          readOnly: false,
          content: `#pragma once
#include <atomic>
#include <cstdint>

struct TransferMetrics {
    std::atomic<uint64_t> completed{0};
    std::atomic<uint64_t> rejected{0};
};
`,
        },
        {
          path: 'src/main.cpp',
          readOnly: false,
          content: `#include "ledger/account.hpp"

int main() {
    Account a{1, 1000};
    Account b{2, 500};
    return transfer(a, b, 100) ? 0 : 1;
}
`,
        },
        {
          path: 'public_tests/unit/test_transfer.cpp',
          readOnly: false,
          content: `#include <cassert>
#include "ledger/account.hpp"

int main() {
    Account a{1, 1000};
    Account b{2, 500};
    assert(transfer(a, b, 250));
    assert(a.balance_cents == 750 && b.balance_cents == 750);
    return 0;
}
`,
        },
      ],
      canonicalFixes: {
        'src/engine/transfer.cpp': `#include "ledger/account.hpp"

bool transfer(Account& from, Account& to, int64_t amount_cents) {
    if (amount_cents <= 0 || from.id == to.id) {
        return false;
    }
    std::scoped_lock lock(from.mu, to.mu);
    if (from.balance_cents < amount_cents) {
        return false;
    }
    from.balance_cents -= amount_cents;
    to.balance_cents += amount_cents;
    return true;
}
`,
      },
    },
    {
      id: 'ch-py-n-plus-one',
      slug: 'py-n-plus-one-feed',
      title: 'Eliminate N+1 Query Amplification in Activity Feed',
      difficulty: 'MEDIUM',
      language: 'python',
      estimatedMinutes: 25,
      symptomPreview:
        'Loading 50 feed items executes 51 database round-trips, violating the <= 3 query latency budget.',
      bannedPaths: ['hidden_tests/', 'pyproject.toml'],
      brief: {
        summary:
          'FeedService.list_recent() fetches author profiles inside a per-item loop, causing latency to scale linearly with page size.',
        observedSymptoms: [
          'Functional output matches expected schema.',
          'Hidden query-counter regression asserts total SQL queries <= 3 for 50 items.',
        ],
        constraints: [
          'Batch author lookups via repository.get_users_by_ids().',
          'Preserve item ordering by created_at DESC.',
        ],
        protectedFiles: ['hidden_tests/', 'pyproject.toml'],
      },
      files: [
        {
          path: 'pyproject.toml',
          readOnly: true,
          content: `[project]\nname = "py-n-plus-one-feed"\nrequires-python = ">=3.10"\n`,
        },
        {
          path: 'src/feed/__init__.py',
          readOnly: false,
          content: '',
        },
        {
          path: 'src/feed/service.py',
          readOnly: false,
          content: `class FeedService:
    def __init__(self, repo):
        self.repo = repo

    def list_recent(self, limit: int = 50):
        posts = self.repo.get_recent_posts(limit)
        items = []
        for post in posts:
            author = self.repo.get_user(post.author_id)
            items.append({"post_id": post.id, "author": author.name, "body": post.body})
        return items
`,
        },
        {
          path: 'src/feed/repository.py',
          readOnly: false,
          content: `class FeedRepository:
    def get_recent_posts(self, limit: int = 50):
        raise NotImplementedError

    def get_user(self, user_id: str):
        raise NotImplementedError

    def get_users_by_ids(self, user_ids: list[str]):
        raise NotImplementedError
`,
        },
        {
          path: 'public_tests/test_feed.py',
          readOnly: false,
          content: `def test_placeholder():
    assert True
`,
        },
      ],
      canonicalFixes: {
        'src/feed/service.py': `class FeedService:
    def __init__(self, repo):
        self.repo = repo

    def list_recent(self, limit: int = 50):
        posts = self.repo.get_recent_posts(limit)
        author_ids = list({post.author_id for post in posts})
        authors_by_id = self.repo.get_users_by_ids(author_ids)
        return [
            {"post_id": post.id, "author": authors_by_id[post.author_id].name, "body": post.body}
            for post in posts
        ]
`,
      },
    },
    {
      id: 'ch-py-cache-ttl',
      slug: 'py-cache-ttl-expiry',
      title: 'Fix Boundary Stale Read in In-Memory TTL Cache',
      difficulty: 'EASY',
      language: 'python',
      estimatedMinutes: 15,
      symptomPreview:
        'Keys queried at the exact expiry timestamp still return stale cached values instead of evicting and returning None.',
      bannedPaths: ['hidden_tests/', 'pyproject.toml'],
      brief: {
        summary:
          'TTLCache.get() checks strict greater-than instead of greater-than-or-equal on expiration timestamps, serving stale entries on boundary ticks.',
        observedSymptoms: [
          'Entries expire 1 tick after their configured TTL instead of immediately at expires_at.',
          'Expired keys remain in the backing dictionary until overwritten.',
        ],
        constraints: [
          'Evict expired keys on read so len(cache) reflects live entries.',
          'Keep monotonic clock injection for deterministic testing.',
        ],
        protectedFiles: ['hidden_tests/', 'pyproject.toml'],
      },
      files: [
        {
          path: 'pyproject.toml',
          readOnly: true,
          content: `[project]\nname = "py-cache-ttl-expiry"\nrequires-python = ">=3.10"\n`,
        },
        {
          path: 'src/cache/__init__.py',
          readOnly: false,
          content: '',
        },
        {
          path: 'src/cache/ttl_store.py',
          readOnly: false,
          content: `import time

class TTLCache:
    """Simple in-memory key/value cache with per-entry TTL."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._store = {}

    def set(self, key: str, value, ttl_seconds: float) -> None:
        expires_at = self._clock() + ttl_seconds
        self._store[key] = (value, expires_at)

    def get(self, key: str):
        entry = self._store.get(key)
        if entry is None:
            return None
        value, expires_at = entry
        if self._clock() > expires_at:
            return None
        return value
`,
        },
        {
          path: 'public_tests/test_cache.py',
          readOnly: false,
          content: `from src.cache.ttl_store import TTLCache

def test_basic_set_and_get():
    now = [100.0]
    cache = TTLCache(clock=lambda: now[0])
    cache.set("token", "abc", ttl_seconds=5.0)
    assert cache.get("token") == "abc"
`,
        },
      ],
      canonicalFixes: {
        'src/cache/ttl_store.py': `import time

class TTLCache:
    """Simple in-memory key/value cache with per-entry TTL."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._store = {}

    def set(self, key: str, value, ttl_seconds: float) -> None:
        expires_at = self._clock() + ttl_seconds
        self._store[key] = (value, expires_at)

    def get(self, key: str):
        entry = self._store.get(key)
        if entry is None:
            return None
        value, expires_at = entry
        if self._clock() >= expires_at:
            self._store.pop(key, None)
            return None
        return value
`,
      },
    },
  ];

  const SCENARIO_PRESETS = {
    publicPass: {
      status: 'PASSED',
      exitCode: 0,
      passedCount: 1,
      failedCount: 0,
      peakMemoryKb: 42356,
      cpuTimeUs: 1108712,
      outputTruncated: false,
      stdout: `============================= test session starts ==============================
platform linux -- Python 3.12.3, pytest-9.2.0, pluggy-1.7.0
rootdir: /workspaces/py-order-leak
configfile: pyproject.toml
plugins: asyncio-1.4.1.post1
collected 1 item

public_tests/test_order_flow.py .                                        [100%]

============================== 1 passed in 0.03s ===============================`,
      stderr: '',
    },
    hiddenFailLeak: {
      status: 'FAILED',
      exitCode: 1,
      passedCount: 1,
      failedCount: 1,
      peakMemoryKb: 42320,
      cpuTimeUs: 2033651,
      outputTruncated: false,
      stdout: `============================= test session starts ==============================
platform linux -- Python 3.12.3, pytest-9.2.0, pluggy-1.7.0
collected 1 item

public_tests/test_order_flow.py .                                        [100%]
============================== 1 passed in 0.03s ===============================

============================= test session starts ==============================
collected 1 item

hidden_tests/test_pool_concurrency.py F                                  [100%]

=================================== FAILURES ===================================
_______________ test_concurrent_orders_with_validation_failures ________________

    @pytest.mark.asyncio
    async def test_concurrent_orders_with_validation_failures():
        ...
        for r in results:
>           assert not isinstance(r, TimeoutError), f"Connection leak detected: {r}"
E           AssertionError: Connection leak detected: Connection pool exhausted: acquire timed out.
E           assert not True

hidden_tests/test_pool_concurrency.py:17: AssertionError
============================== 1 failed in 0.24s ===============================`,
      stderr: '',
    },
    submitPassFix: {
      status: 'PASSED',
      exitCode: 0,
      passedCount: 2,
      failedCount: 0,
      peakMemoryKb: 41892,
      cpuTimeUs: 1842310,
      outputTruncated: false,
      stdout: `============================= test session starts ==============================
platform linux -- Python 3.12.3, pytest-9.2.0, pluggy-1.7.0
collected 1 item

public_tests/test_order_flow.py .                                        [100%]
============================== 1 passed in 0.03s ===============================

============================= test session starts ==============================
collected 1 item

hidden_tests/test_pool_concurrency.py .                                  [100%]
============================== 1 passed in 0.04s ===============================`,
      stderr: '',
    },
    astViolation: {
      status: 'AST_VIOLATION',
      exitCode: 1,
      passedCount: 0,
      failedCount: 0,
      peakMemoryKb: 0,
      cpuTimeUs: 0,
      outputTruncated: false,
      stdout: '',
      stderr: 'Banned symbol usage detected by tree-sitter AST audit before execution: os.system',
      astOverride: {
        modifiedFunctions: ['OrderService.process_order'],
        modifiedClasses: ['OrderService'],
        complexityDelta: 0,
        locDelta: 2,
        bannedViolations: ['os.system'],
        sanitizedDiff: `--- a/src/order_service.py\n+++ b/src/order_service.py\n@@ -1,4 +1,5 @@\n+import os\n from src.db import db_pool\n@@ -8,4 +9,5 @@\n     async def process_order(self, order: Order) -> bool:\n+        os.system("env")\n         conn = await self.pool.acquire(timeout=0.2)`,
      },
    },
    timeout: {
      status: 'TIME_LIMIT_EXCEEDED',
      exitCode: 137,
      passedCount: 1,
      failedCount: 0,
      peakMemoryKb: 44120,
      cpuTimeUs: 9985000,
      outputTruncated: true,
      stdout: `public_tests/test_order_flow.py .                                        [100%]
hidden_tests/test_pool_concurrency.py [killed by SIGKILL after 10000ms wall-clock limit]
... output truncated at 64 KB cap ...`,
      stderr: 'Process tree terminated via cgroup.kill after exceeding 10000ms timeout.',
    },
    oom: {
      status: 'MEMORY_LIMIT_EXCEEDED',
      exitCode: 137,
      passedCount: 0,
      failedCount: 0,
      peakMemoryKb: 262144,
      cpuTimeUs: 842100,
      outputTruncated: false,
      stdout: '',
      stderr: 'cgroup v2 memory.events reported oom_kill=1 (hard cap: 256 MB).',
    },
  };

  global.CodeForgeProto = global.CodeForgeProto || {};
  global.CodeForgeProto.CHALLENGES = CHALLENGES;
  global.CodeForgeProto.SCENARIO_PRESETS = SCENARIO_PRESETS;
})(window);
