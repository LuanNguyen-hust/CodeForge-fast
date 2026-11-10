# CodeForge: Autonomous Agent Instruction for Zone B Setup (Verified v1.2)

> **Agent Guardrails & Operating Mode:**
> You are an automated implementation agent executing the foundational infrastructure, boilerplate configurations, and seed fixtures ("Zone B: Plumbing & Glue") for **CodeForge**.
> Execute the steps strictly in the chronological order listed below. Do NOT simplify schemas, alter architectural boundaries, or create/modify Zone A core implementation files (`services/cpp-worker/src/workspace_transaction.cpp` or kernel supervisor logic).

---

## Chronological Execution Sequence

Follow these 8 steps in exact sequence:

```
Step 0: System Pre-Flight & Toolchain Verification (including uv)
  │
Step 1: Monorepo Scaffolding & Directory Tree Creation (Task M1.1)
  │
Step 2: Commit Architecture Decision Records (ADRs) to docs/adr/
  │
Step 3: Docker Compose Infrastructure (PostgreSQL 16 + Redis 7)
  │
Step 4: Shared Types Package (@codeforge/shared-types — Task M1.2)
  │
Step 5: Prisma Schema & Database Configuration (apps/api — Task M1.3)
  │
Step 6: C++20 Worker CMake Boilerplate (services/cpp-worker — Task M2.1)
  │
Step 7: Seed Challenge Repository Fixture & uv Virtualenv (challenges/py-order-leak — Task M1.4)
  │
Step 8: Automated Verification & Health Checks
```

---

### Step 0: System Pre-Flight & Toolchain Verification

Before executing any project setup scripts, inspect the host environment and verify that all necessary toolchains are available.

1. **Check Core CLI Binaries:**
   Run checks for each required binary:
   ```bash
   git --version
   node --version        # Target: v20.0.0 or higher
   pnpm --version        # Target: v8.0.0 or higher
   uv --version          # Python package and venv manager
   python3 --version     # Target: 3.10+
   docker --version      # Docker engine running
   docker compose version
   cmake --version       # Target: 3.24+ (for C++ worker)
   g++ --version || clang++ --version  # C++20 compatible compiler
   ```

2. **Automated Remediations:**
   * **If `pnpm` is missing but `node` is present:**
     Enable it using Corepack or install via npm:
     ```bash
     corepack enable && corepack prepare pnpm@latest --activate || npm install -g pnpm
     ```
   * **If `uv` is missing:**
     Install via the official standalone installer:
     ```bash
     curl -LsSf https://astral.sh/uv/install.sh | sh
     ```
   * **If Docker daemon is not active:**
     Stop and inform the user to start the Docker daemon (`sudo systemctl start docker` or Docker Desktop) before proceeding.
   * **If `node` (<20), `cmake`, or C++ compilers are missing:**
     Stop and report the exact missing packages so the user can install them (`sudo apt update && sudo apt install -y build-essential cmake`).

---

### Step 1: Directory Tree & Workspace Scaffolding (Task M1.1)

1. Initialize Git (if not already initialized) and create the monorepo directory tree:
   ```bash
   git init
   mkdir -p apps/web \
            apps/api/prisma \
            services/cpp-worker/src \
            services/cpp-worker/include \
            services/cpp-worker/tests \
            services/ai-engine/src \
            packages/shared-types/src \
            challenges/py-order-leak/src \
            challenges/py-order-leak/public_tests \
            challenges/py-order-leak/hidden_tests \
            docs/adr
   ```

2. Create root `pnpm-workspace.yaml`:
   ```yaml
   packages:
     - 'apps/*'
     - 'packages/*'
   ```

3. Create root `package.json`:
   ```json
   {
     "name": "codeforge",
     "version": "0.1.0",
     "private": true,
     "scripts": {
       "infra:up": "docker compose up -d",
       "infra:down": "docker compose down",
       "build": "pnpm -r run build",
       "build:cpp": "cmake -S services/cpp-worker -B services/cpp-worker/build && cmake --build services/cpp-worker/build",
       "test:seed": "cd challenges/py-order-leak && uv run pytest public_tests/"
     },
     "devDependencies": {
       "typescript": "^5.4.0"
     }
   }
   ```

4. Create root `.gitignore`:
   ```gitignore
   node_modules/
   dist/
   build/
   .next/
   *.o
   *.a
   *.so
   .env
   pgdata/
   redisdata/
   __pycache__/
   *.pyc
   .pytest_cache/
   .venv/
   compile_commands.json
   ```

---

### Step 2: Architecture Decision Records (ADRs)

Commit the two locked architectural decisions directly into `docs/adr/`.

#### File: `docs/adr/0001-stateless-container-pool.md`
```markdown
# ADR 0001: Stateless Container Runner with C++ Supervisor (1C Evolved)

* **Status:** Accepted
* **Date:** 2026-11-04
* **Deciders:** Dave (Nguyen Thanh Luan), Tech Lead

## Context & Problem
We need isolated, safe, low-latency execution for multi-file repository debugging challenges. We evaluated running persistent per-user microVMs (Firecracker), stateful C++ sandboxes, and stateless container runners.

## Decision
Adopt the **1C Evolved** model:
1. Workspace editing state is decoupled from execution and buffered in Redis as unified `git diff` patches.
2. A warm pool of stateless, network-disabled (`--network none`), rootless Docker containers runs a lightweight C++20 supervisor daemon.
3. The supervisor handles patch injection, `tree-sitter` AST checks, process execution inside `cgroups v2`, and immediate RAII workspace reset (`git reset --hard HEAD && git clean -fdx`).

## Consequences & Trade-offs
* **Latency:** Eliminates the 800ms–2500ms container boot penalty per run, achieving <200ms turnaround on warm containers.
* **Cost:** Eliminates idle RAM consumption from keeping persistent VMs alive while candidates think.
* **Invariants Required:** Workspace reset logic must handle untracked files and build artifacts (`-fdx`), and patch paths must be sanitized against directory traversal prior to `git apply`.
```

#### File: `docs/adr/0002-telemetry-storage-and-composite-indexing.md`
```markdown
# ADR 0002: Polymorphic Telemetry Storage and Composite B-Tree Indexing

* **Status:** Accepted
* **Date:** 2026-11-04
* **Deciders:** Dave (Nguyen Thanh Luan), Tech Lead

## Context & Problem
CodeForge captures 5 distinct high-frequency telemetry event types during candidate sessions. We need to store these divergent schemas without table bloat, support sub-millisecond timeline reconstruction for the LLM Judge, and prevent connection pool exhaustion during concurrent assessments.

## Decision
1. **Polymorphic Storage:** Use an `event_type VARCHAR(40)` discriminator column paired with a binary `payload JSONB` column in `telemetry_events`.
2. **Composite B-Tree Index:** Create a B-Tree index on `(session_id, seq_id ASC)`.
3. **Write-Behind Ingestion:** Ingest telemetry via Redis Streams / BullMQ; a worker flushes batches into PostgreSQL and updates `sessions.last_flushed_seq_id = N` once per batch.
4. **Consistency Barrier:** Submissions enforce `last_flushed_seq_id >= final_seq_id` before invoking evaluation.

## Consequences & Trade-offs
* **Zero-Sort Reads:** Reconstruction queries (`WHERE session_id = ? ORDER BY seq_id ASC`) traverse the B-Tree in $O(\log N)$ and read leaf nodes sequentially with no in-memory sorting.
* **No Lock Contention:** Eliminates frequent per-event row-level locks on `sessions`, preserving database connection slots under high load.
```

---

### Step 3: Docker Compose Infrastructure

Create root `docker-compose.yml` (omitting obsolete `version` key to prevent Docker Compose v2 warnings):
```yaml
services:
  postgres:
    image: postgres:16-alpine
    container_name: codeforge-postgres
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: password123
      POSTGRES_DB: codeforge
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d codeforge"]
      interval: 2s
      timeout: 5s
      retries: 10

  redis:
    image: redis:7-alpine
    container_name: codeforge-redis
    ports:
      - "6379:6379"
    volumes:
      - redisdata:/data
    command: redis-server --appendonly yes
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 2s
      timeout: 5s
      retries: 10

volumes:
  pgdata:
  redisdata:
```

---

### Step 4: Shared Contracts (`packages/shared-types` — Task M1.2)

1. Create `packages/shared-types/package.json`:
   ```json
   {
     "name": "@codeforge/shared-types",
     "version": "0.1.0",
     "private": true,
     "main": "./dist/index.js",
     "types": "./dist/index.d.ts",
     "scripts": {
       "build": "tsc"
     },
     "devDependencies": {
       "typescript": "^5.4.0",
       "zod": "^3.23.0"
     }
   }
   ```

2. Create `packages/shared-types/tsconfig.json`:
   ```json
   {
     "compilerOptions": {
       "target": "ES2022",
       "module": "CommonJS",
       "rootDir": "./src",
       "outDir": "./dist",
       "declaration": true,
       "strict": true,
       "esModuleInterop": true,
       "skipLibCheck": true,
       "forceConsistentCasingInFileNames": true
     },
     "include": ["src/**/*"]
   }
   ```

3. Create `packages/shared-types/src/index.ts`:
   ```typescript
   export enum ExecutionStatus {
     PASSED = 'PASSED',
     FAILED = 'FAILED',
     COMPILE_ERROR = 'COMPILE_ERROR',
     AST_VIOLATION = 'AST_VIOLATION',
     RUNTIME_ERROR = 'RUNTIME_ERROR',
     TIME_LIMIT_EXCEEDED = 'TIME_LIMIT_EXCEEDED',
     MEMORY_LIMIT_EXCEEDED = 'MEMORY_LIMIT_EXCEEDED',
     SERVER_FAILURE = 'SERVER_FAILURE',
   }

   export type ExecutionMode = 'PUBLIC_RUN' | 'HIDDEN_SUBMIT';

   export interface AstDiffSummary {
     modifiedFunctions: string[];
     modifiedClasses: string[];
     complexityDelta: number;
     bannedViolations: string[];
     sanitizedDiff: string;
   }

   export interface ExecutionRequest {
     challengeId: string;
     sessionId: string;
     gitPatch: string;
     executionMode: ExecutionMode;
     bannedPaths?: string[];
   }

   export interface ExecutionResponse {
     status: ExecutionStatus;
     exitCode: number;
     stdout: string;
     stderr: string;
     outputTruncated: boolean;
     peakMemoryKb: number;
     cpuTimeUs: number;
     passedCount: number;
     failedCount: number;
     astSummary?: AstDiffSummary;
   }

   export type TelemetryEventType =
     | 'FILE_FOCUS'
     | 'GIT_CHECKPOINT'
     | 'TEST_EXECUTION'
     | 'CHAT_INTERACTION'
     | 'SUBMISSION_BARRIER';
   ```

---

### Step 5: Database Schema & Migration (`apps/api` — Task M1.3)

1. Create `apps/api/package.json`:
   ```json
   {
     "name": "@codeforge/api",
     "version": "0.1.0",
     "private": true,
     "scripts": {
       "build": "tsc --noEmit",
       "db:generate": "prisma generate",
       "db:push": "prisma db push"
     },
     "dependencies": {
       "@prisma/client": "^5.14.0",
       "@codeforge/shared-types": "workspace:*"
     },
     "devDependencies": {
       "prisma": "^5.14.0",
       "typescript": "^5.4.0"
     }
   }
   ```

2. Create `apps/api/tsconfig.json`:
   ```json
   {
     "compilerOptions": {
       "target": "ES2022",
       "module": "CommonJS",
       "strict": true,
       "esModuleInterop": true,
       "skipLibCheck": true
     }
   }
   ```

3. Create `apps/api/prisma/schema.prisma`:
   ```prisma
   datasource db {
     provider = "postgresql"
     url      = env("DATABASE_URL")
   }

   generator client {
     provider = "prisma-client-js"
   }

   enum ChallengeDifficulty {
     MEDIUM
     HARD
     STAFF
   }

   enum SessionMode {
     B2C_TRAIN
     B2B_OA
   }

   enum SessionStatus {
     ACTIVE
     SUBMITTED
     GRADED
   }

   model Challenge {
     id              String              @id @default(uuid()) @db.Uuid
     slug            String              @unique @db.VarChar(120)
     title           String              @db.VarChar(255)
     difficulty      ChallengeDifficulty
     language        String              @db.VarChar(30)
     baseRepoS3Uri   String              @map("base_repo_s3_uri")
     canonicalDiff   String              @map("canonical_diff") @db.Text
     rootCauseRubric Json                @map("root_cause_rubric")
     bannedPaths     String[]            @default([]) @map("banned_paths")
     createdAt       DateTime            @default(now()) @map("created_at") @db.Timestamptz
     sessions        Session[]

     @@map("challenges")
   }

   model Session {
     id                String           @id @default(uuid()) @db.Uuid
     userId            String           @map("user_id") @db.Uuid
     challengeId       String           @map("challenge_id") @db.Uuid
     mode              SessionMode
     oaAssessmentId    String?          @map("oa_assessment_id") @db.Uuid
     status            SessionStatus    @default(ACTIVE)
     lastFlushedSeqId  Int              @default(0) @map("last_flushed_seq_id")
     startedAt         DateTime         @default(now()) @map("started_at") @db.Timestamptz
     submittedAt       DateTime?        @map("submitted_at") @db.Timestamptz
     challenge         Challenge        @relation(fields: [challengeId], references: [id])
     telemetryEvents   TelemetryEvent[]
     submissions       Submission[]

     @@map("sessions")
   }

   model TelemetryEvent {
     id        BigInt   @id @default(autoincrement())
     sessionId String   @map("session_id") @db.Uuid
     seqId     Int      @map("seq_id")
     eventType String   @map("event_type") @db.VarChar(40)
     clientTs  DateTime @map("client_ts") @db.Timestamptz
     payload   Json
     session   Session  @relation(fields: [sessionId], references: [id], onDelete: Cascade)

     @@unique([sessionId, seqId])
     @@index([sessionId, seqId(sort: Asc)], map: "idx_telemetry_session_seq")
     @@map("telemetry_events")
   }

   model Submission {
     id                  String   @id @default(uuid()) @db.Uuid
     sessionId           String   @map("session_id") @db.Uuid
     finalGitDiff        String   @map("final_git_diff") @db.Text
     executionStatus     String   @map("execution_status") @db.VarChar(30)
     deterministicPass   Boolean  @map("deterministic_pass")
     publicTestsPassed   Int      @map("public_tests_passed")
     hiddenTestsPassed   Int      @map("hidden_tests_passed")
     peakMemoryKb        Int      @map("peak_memory_kb")
     cpuTimeUs           BigInt   @map("cpu_time_us")
     astDiffSummary      Json     @map("ast_diff_summary")
     llmScorecard        Json?    @map("llm_scorecard")
     createdAt           DateTime @default(now()) @map("created_at") @db.Timestamptz
     session             Session  @relation(fields: [sessionId], references: [id])

     @@map("submissions")
   }
   ```

4. Create `apps/api/.env`:
   ```env
   DATABASE_URL="postgresql://postgres:password123@localhost:5432/codeforge?schema=public"
   REDIS_URL="redis://localhost:6379"
   ```

---

### Step 6: C++20 Worker CMake Boilerplate (`services/cpp-worker` — Task M2.1)

Set up the CMake configuration and placeholder header so Zone A implementation can begin cleanly. Do NOT implement `workspace_transaction.cpp`.

1. Create `services/cpp-worker/CMakeLists.txt`:
   ```cmake
   cmake_minimum_required(VERSION 3.24)
   project(codeforge_worker CXX C)

   set(CMAKE_CXX_STANDARD 20)
   set(CMAKE_CXX_STANDARD_REQUIRED ON)
   set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

   include(FetchContent)

   FetchContent_Declare(
       json
       URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
   )
   FetchContent_MakeAvailable(json)

   include_directories(include)

   add_executable(worker_daemon
       src/main.cpp
   )

   target_link_libraries(worker_daemon PRIVATE nlohmann_json::nlohmann_json)
   ```

2. Create `services/cpp-worker/include/workspace_transaction.hpp`:
   ```cpp
   #pragma once

   #include <string>
   #include <vector>
   #include <filesystem>

   namespace codeforge {

   enum class PatchSecurityStatus {
       SAFE,
       PATH_TRAVERSAL_DETECTED,
       BANNED_PATH_MODIFIED,
       SYMLINK_CREATION_BLOCKED,
       MALFORMED_DIFF_HEADER
   };

   class WorkspaceTransaction {
   public:
       WorkspaceTransaction(
           const std::filesystem::path& repo_root,
           const std::string& git_patch,
           const std::vector<std::string>& banned_paths
       );
       ~WorkspaceTransaction();

       WorkspaceTransaction(const WorkspaceTransaction&) = delete;
       WorkspaceTransaction& operator=(const WorkspaceTransaction&) = delete;

       PatchSecurityStatus get_security_status() const { return security_status_; }
       bool is_applied() const { return patch_applied_; }

   private:
       std::filesystem::path repo_root_;
       PatchSecurityStatus security_status_{PatchSecurityStatus::SAFE};
       bool patch_applied_{false};

       PatchSecurityStatus validate_patch_headers(
           const std::string& patch,
           const std::vector<std::string>& banned_paths
       );
       bool apply_patch(const std::string& patch);
       void reset_workspace();
   };

   } // namespace codeforge
   ```

3. Create `services/cpp-worker/src/main.cpp`:
   ```cpp
   #include <iostream>
   #include <nlohmann/json.hpp>
   #include "workspace_transaction.hpp"

   int main() {
       nlohmann::json status = {{"worker", "codeforge_cpp20"}, {"ready", true}};
       std::cout << status.dump() << std::endl;
       return 0;
   }
   ```

---

### Step 7: Seed Challenge Fixture #1 & Python Virtualenv (`challenges/py-order-leak` — Task M1.4)

Populate the 5-file Python challenge repository with `uv` dependency management and an isolated `.venv`.

#### File: `challenges/py-order-leak/pyproject.toml`
```toml
[project]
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
```

#### File: `challenges/py-order-leak/manifest.json`
```json
{
  "slug": "py-order-leak",
  "title": "Fix Connection Pool Starvation in Order Service",
  "language": "python",
  "difficulty": "HARD",
  "banned_paths": ["hidden_tests/", ".git/", "pyproject.toml"],
  "test_commands": {
    "public": "uv run pytest public_tests/",
    "hidden": "uv run pytest hidden_tests/"
  }
}
```

#### File: `challenges/py-order-leak/src/__init__.py`
```python
# Package marker for src
```

#### File: `challenges/py-order-leak/src/models.py`
```python
from dataclasses import dataclass

@dataclass
class Order:
    order_id: str
    user_id: str
    amount: float
    status: str = "PENDING"
```

#### File: `challenges/py-order-leak/src/db.py`
```python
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
```

#### File: `challenges/py-order-leak/src/order_service.py`
```python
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
```

#### File: `challenges/py-order-leak/public_tests/test_order_flow.py`
```python
import pytest
from src.order_service import OrderService
from src.models import Order

@pytest.mark.asyncio
async def test_single_order_success():
    service = OrderService()
    order = Order(order_id="ord_1", user_id="usr_1", amount=99.9)
    result = await service.process_order(order)
    assert result is True
```

#### File: `challenges/py-order-leak/hidden_tests/test_pool_concurrency.py`
```python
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
```

#### File: `challenges/py-order-leak/canonical.patch`
```diff
--- a/src/order_service.py
+++ b/src/order_service.py
@@ -8,8 +8,10 @@ class OrderService:
     async def process_order(self, order: Order) -> bool:
         conn = await self.pool.acquire(timeout=0.2)
-        if order.amount <= 0:
-            return False
-
-        await conn.execute("INSERT INTO orders VALUES ($1, $2, $3)", order.order_id, order.user_id, order.amount)
-        conn.close()
-        return True
+        try:
+            if order.amount <= 0:
+                return False
+            await conn.execute("INSERT INTO orders VALUES ($1, $2, $3)", order.order_id, order.user_id, order.amount)
+            return True
+        finally:
+            conn.close()
```

---

### Step 8: Automated Verification & Health Checks

Run these commands sequentially and verify zero errors:

1. **Install & Build TypeScript Packages:**
   ```bash
   pnpm install
   pnpm --filter @codeforge/shared-types run build
   ```

2. **Initialize Python `.venv` via `uv` and Verify Seed Tests:**
   ```bash
   cd challenges/py-order-leak
   uv venv
   uv sync
   # Public test should PASS on unpatched code:
   uv run pytest public_tests/
   cd ../..
   ```

3. **Start Docker Infrastructure & Wait for Readiness:**
   ```bash
   docker compose up -d
   until docker exec codeforge-postgres pg_isready -U postgres -d codeforge; do
     echo "Waiting for PostgreSQL..."
     sleep 1
   done
   ```

4. **Push Prisma Schema & Generate Client:**
   ```bash
   pnpm --filter @codeforge/api run db:push
   pnpm --filter @codeforge/api run db:generate
   ```

5. **Verify C++20 CMake Target Compiles:**
   ```bash
   cmake -S services/cpp-worker -B services/cpp-worker/build
   cmake --build services/cpp-worker/build
   ./services/cpp-worker/build/worker_daemon
   ```

6. **Verify `canonical.patch` Applies Cleanly in Challenge Repo:**
   ```bash
   git apply --check --directory=challenges/py-order-leak challenges/py-order-leak/canonical.patch
   ```