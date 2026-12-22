# CodeForge

**A production-hardened, sandboxed multi-file coding assessment & execution platform.**

CodeForge evaluates engineers on real multi-file **Python** and **C++20** repositories (debugging, concurrency, memory safety, distributed systems) inside rootless `--network none` sandboxes, paired with native `tree-sitter` AST auditing, tamper-proof session checkpoints, and a Redis Streams behavioral telemetry pipeline.

---

## Architecture

```mermaid
flowchart LR
    IDE["Next.js 15 + Monaco Web IDE\n(Unified Diff, Checkpoints, Telemetry Batcher)"]
    API["Fastify v5 Control Plane\n(Auth, IDOR Guards, Rate Limits)"]
    REDIS_PATCH[("Redis 7\nEphemeral Patch Store")]
    REDIS_STREAM[("Redis 7 Streams\nTelemetry Queue + DLQ")]
    FLUSHER["TelemetryFlusher\n(Consumer Groups + XAUTOCLAIM)"]
    PG[("PostgreSQL 16\nSessions, Checkpoints, Submissions, Telemetry")]
    POOL["Pre-Warmed Single-Use Docker Pool\n(Semaphore + Bounded Queue + Async Recycle)"]
    WORKER["C++20 worker_daemon\n(RAII git apply/rollback, cgroups v2, tree-sitter AST)"]

    IDE -- "PUT /patch\nPOST /run & /submit" --> API
    IDE -- "POST /api/v1/telemetry (202)" --> API
    API --> REDIS_PATCH
    API --> REDIS_STREAM --> FLUSHER --> PG
    API --> PG
    API -- "NDJSON stdin/stdout" --> POOL --> WORKER
```

---

## Core Engineering Highlights

* **C++20 Sandboxed Execution Daemon (`services/cpp-worker`):**
  * **RAII `WorkspaceTransaction`:** Validates unified diffs against path traversal (`../`), banned paths, and symlink (`120000`) escapes; applies patches via POSIX pipes (`git apply`) and guarantees `noexcept` rollback (`git reset --hard && git clean -ffdx`).
  * **Resource & Process Isolation (`CgroupSupervisor`):** Enforces Linux cgroups v2 memory/CPU/PID caps, 64 KB output truncation, `poll()`/`waitid` timeout `SIGKILL`, and collects exact `rusage` / `memory.peak` telemetry.
  * **Native `tree-sitter` AST Differ:** Parses pre/post Python & C++20 trees, strips comments/docstrings (preventing prompt-injection and comment spoofing), computes cyclomatic complexity & LOC deltas, and enforces alias-aware banned-symbol rules.
  * **Rootless Hardened Container (`codeforge-worker:latest`):** Runs with `--network none`, `--ipc none`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 96`, `--memory 512m`, `--cpus 1`, and read-only/tmpfs isolation.
* **Control Plane & Pre-Warmed Single-Use Docker Pool (`apps/api`):**
  * Maintains pre-warmed idle containers for zero-wait execution on the hot path, then recycles each container asynchronously in the background after 1 execution to guarantee **zero cross-candidate contamination**.
  * Enforces bounded queueing, per-session concurrency locks, atomic PostgreSQL `$transaction` submissions, and graceful `503` backpressure under burst saturation.
* **Policy-Driven Telemetry Pipeline (`apps/api` + `apps/web`):**
  * Decouples high-frequency client IDE events (`FILE_FOCUS`, `EDIT_BURST`, paste-spike detection) via Redis Streams (`202 Accepted`) and a micro-batched `TelemetryFlusher` (`500 events / 1s`, `XAUTOCLAIM` recovery, DLQ poison-pill isolation, idempotent `(session_id, source, seq_id)` PostgreSQL sink).
* **Multi-File Web IDE & Session Checkpoints (`apps/web`):**
  * Next.js 15 + Monaco Editor/DiffEditor workspace with client-side unified git diff generation, debounced Redis patch sync, and up to 10 labeled `SHA-256` `diffHash`-verified candidate checkpoints.
* **15 Calibrated Multi-File Challenges (`challenges/`):**
  * 6 `EASY`, 4 `MEDIUM`, 4 `HARD`, and 1 `STAFF` Python & C++20 repositories, each backed by Schema v2.0 `rubric.json`, black-box hidden tests, `canonical.patch`, `verification/alternative.patch`, and `verification/cheat.patch`.

---

## Benchmarks

### Test Environment
* **Host:** WSL2 Linux (`6.18.40`, `x86_64`), **8 vCPUs**, **3.7 GiB RAM**, Docker Engine `29.1.3`
* **Stack:** Compiled Fastify v5 API (`apps/api/dist/server.js`), PostgreSQL 16, Redis 7, `codeforge-worker:latest` (`--network none`, `--cap-drop ALL`, `512 MB` RAM cap, `1.0` CPU cap, single-use container recycle enabled)
* **Note:** Load generator, API, PostgreSQL, Redis, and all Docker sandboxes ran simultaneously on the same host.

### 1. C++20 `worker_daemon` Micro-Benchmark (Warm Hardened Container)

| Workload | Runs (`n`) | p50 | p95 | p99 | Peak RSS (p50) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Path-traversal rejection** (`WorkspaceTransaction`) | 50 | **0.52 ms** | **0.77 ms** | **1.07 ms** | — |
| **Python `PUBLIC_RUN`** (`py-order-leak`: git apply + `pytest` + AST diff + rollback) | 20 | **464.1 ms** | **584.4 ms** | 809.2 ms | **42.1 MB** |
| **Python `HIDDEN_SUBMIT`** (public + hidden tests + AST diff) | 10 | **932.8 ms** | **1,061.4 ms** | 1,061.4 ms | **42.3 MB** |
| **C++20 `PUBLIC_RUN`** (`cpp-ring-buffer-wrap`: CMake + `g++20` + GTest + AST diff) | 5 | **3.44 s** | **3.87 s** | 3.87 s | **147.4 MB** |

> On Python `PUBLIC_RUN`, `rusage` CPU time p50 was **446.5 ms** out of **464.1 ms** wall time — meaning the C++20 engine overhead (`git apply` + `tree-sitter` AST diff + RAII rollback + NDJSON IPC) is **~18 ms**.

### 2. Cold Docker Spawn vs. Warm Container (`py-order-leak` `PUBLIC_RUN`)

| Mode | Runs (`n`) | p50 | p95 | Improvement |
| :--- | :---: | :---: | :---: | :--- |
| **Cold `docker run`** (spawn + boot + exec) | 10 | 884.6 ms | 1,016.3 ms | Baseline (221.8 ms p50 boot + 597.9 ms exec) |
| **Warm `worker_daemon`** (pre-warmed container) | 20 | **464.1 ms** | **584.4 ms** | **47.5% lower p50 / 42.5% lower p95** |

### 3. End-to-End API Control Plane & Saturation Stress Tests (`WORKER_POOL_SIZE=8`)

| Benchmark | Load / Concurrency | Throughput | p50 | p95 | Reliability / Integrity |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **100 Active IDE Users (35s mixed)** — `PUT /patch` | 100 concurrent users | 25 req/s (879 reqs) | **13.7 ms** | **49.7 ms** | **100% (0 errors)** under full CPU load |
| **100 Active IDE Users (35s mixed)** — `POST /telemetry` | 100 concurrent users | 199 events/s (7,005 events) | **14.3 ms** | **46.5 ms** | **100% (0 errors)** |
| **100 Active IDE Users (35s mixed)** — `POST /run` | 100 concurrent users | **144.9 execs/min** | 6.05 s *(queued)* | 7.60 s | **85 PASSED**, **127 clean `503`**, **0 `500`s** |
| **Peak Patch Sync** (`PUT /patch`, 1,000 reqs) | **100 simultaneous** | **1,854.5 req/s** | **50.0 ms** | **77.9 ms** | **1,000/1,000 (0 errors)** |
| **Peak Telemetry Ingestion** (`POST /telemetry`, 20,000 events) | **100 simultaneous** | **22,582 events/s** | 219.4 ms | 333.8 ms | **20,000/20,000 (0 errors)** |
| **64-User Thundering Herd Burst** (8× pool overload) | **64 simultaneous** | 16 passed in 6.56 s | 3.08 s | 6.56 s | **16 PASSED**, **48 clean `503`**, **0 `500`s**, **0 leaked containers** |

**Post-Stress Durability Verification:**
* Worker pool recovered cleanly to `idleCount: 8, busyCount: 0, queuedCount: 0, totalReplacements: 0`.
* PostgreSQL persisted **37,005 / 37,005** `CLIENT` events + **151 / 151** `SERVER` (`TEST_EXECUTION`) events across all runs (**100.00% durability**, **`0` DLQ entries**).

---

## Repository Layout

```text
.
├── apps/
│   ├── api/                 # Fastify v5 Control Plane, Prisma, WorkerPoolService, TelemetryFlusher
│   └── web/                 # Next.js 15 + Monaco Multi-File Web IDE, Checkpoints, TelemetryBatcher
├── services/
│   └── cpp-worker/          # C++20 worker_daemon, WorkspaceTransaction, CgroupSupervisor, tree-sitter AstDiffer
├── packages/
│   └── shared-types/        # Shared TypeScript contracts (Execution, AST, Telemetry, Checkpoints)
├── challenges/              # 15 calibrated Python & C++20 multi-file challenge repositories
└── docs/                    # ADRs, Challenge Authoring Rubric v2.0, Design System, Progress Tracker
```

---

## Quick Start & Verification

### Prerequisites
* Node.js 20+, `pnpm` 9+, Docker Engine + Docker Compose v2, CMake 3.20+ & C++20 compiler (`g++` / `clang++`)

### 1. Start Infrastructure & Install Dependencies
```bash
pnpm install
pnpm run infra:up
```

### 2. Build Everything
```bash
# Build shared-types, Fastify API, and Next.js Web IDE
pnpm run build

# Build C++20 worker_daemon and GoogleTest suite
pnpm run build:cpp

# Build rootless sandbox worker image
docker build -f services/cpp-worker/Dockerfile -t codeforge-worker:latest .
```

### 3. Push Schema & Seed Challenges
```bash
pnpm --filter @codeforge/api run db:push
pnpm --filter @codeforge/api run db:seed
```

### 4. Run Automated Verification Suites (216 Tests)
```bash
pnpm run test:cpp             # 81 C++20 GoogleTests (WorkspaceTransaction, CgroupSupervisor, AstDiffer, etc.)
pnpm run test:api             # 67 API Vitest tests (WorkerPool, Checkpoints, Telemetry, 15-Challenge Integrity)
pnpm run test:web             # 68 Web Vitest tests (Diff Engine, Store, TelemetryBatcher, Checkpoint UI)
pnpm run validate:challenges  # Programmatic Rubric v2.0 validation across all 15 challenges
```

---

## Production Scaling Roadmap

While a single node already sustains >1,800 patch req/s and >22k telemetry events/sec, scaling to multi-thousand concurrent enterprise assessments cleanly extends this architecture via:
1. **Async Execution Queue (`202 Accepted` + `jobId`):** Decouple `ExecutionService` from `WorkerPoolService` over Redis Streams / Kafka so last-minute submission spikes drain cleanly across an auto-scaling worker fleet.
2. **Firecracker microVMs on Bare-Metal Linux:** Replace single-use Docker container recycling with KVM microVM memory-snapshot restores (~5–20 ms) and CPU core pinning for hardware-level isolation and deterministic timing.
3. **Distributed Multi-Node API Guards:** Move the in-memory per-session concurrency lock and rate-limit store to Redis, with optional short-TTL Redis caching of session ownership metadata (invalidated on `/submit`).
