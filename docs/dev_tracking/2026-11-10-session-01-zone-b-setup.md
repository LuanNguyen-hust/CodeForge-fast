# Session Log: Zone B Plumbing, Boilerplate Initialization & MCP Setup

---

## Metadata

* **Date:** 2026-11-10
* **Author / Contributor:** Luan Thanh (`LuanNguyen-hust`)
* **Session Type:** Boilerplate | Infrastructure | DevOps
* **Target Zone:** Zone B (Agent Plumbing & Boilerplate Scaffolding)
* **Target Milestone / Tasks:** Phase 1 Module 1 (M1.1 – M1.4), Module 2 (M2.1), Zone B Initial Setup
* **Session Status:** ✅ Completed

---

## 1. Problem Statement & Objectives

* **Context:** Initializing the foundational polyglot monorepo infrastructure ("Zone B: Plumbing & Glue") for **CodeForge** as specified in `docs/Prompt_init.md` and grounded by `docs/PRD.md`.
* **Problem Being Solved:**
  1. Bootstrapping a multi-language workspace (Node.js/TypeScript, C++20, Python 3.15, Docker).
  2. Setting up shared execution contracts and database schemas without polluting core execution logic (Zone A).
  3. Renaming the project from RepoForge to CodeForge across all documentation, codebases, and configurations.
  4. Establishing local developer tooling, automated CI/CD pipelines, and Model Context Protocol (MCP) integrations.
* **Success Criteria:** Zero compile or type errors across TypeScript packages, successful C++20 worker compilation, verified Python seed challenge with working regression tests and clean patch application, and a passing multi-job CI configuration.

---

## 2. Key Architectural Decisions & Framework Choices

* **Database ORM (Prisma ORM):** Retained Prisma ORM for declarative schema management, automated migration capabilities (`prisma db push`), and rapid prototyping for the MVP database layer.
* **API Engine (Fastify):** Selected Fastify for the `apps/api` control plane to guarantee sub-millisecond ingestion latencies for high-frequency candidate telemetry events (`POST /api/v1/telemetry`).
* **Python Toolchain (uv + Python 3.15):** Selected Astral `uv` for lightning-fast virtualenv creation, locking, and dependency management with CPython 3.15.2.
* **Package Management (pnpm v12):** Used standalone `pnpm` workspaces for hard-linked dependency deduplication across monorepo packages.
* **C++20 Worker JSON (nlohmann_json):** Pulled `nlohmann/json` v3.11.3 via CMake `FetchContent` for portable, reliable JSON serialization.

---

## 3. Implementation Details & Process Log

1. **Toolchain Verification & Installation:**
   * Installed standalone `pnpm` v12.18.0 via `https://get.pnpm.io/install.sh`.
   * Installed Node.js LTS v26.13.0 via `pnpm env use --global lts`.
   * Installed `uv` v0.13.7 via `https://astral.sh/uv/install.sh` and installed CPython 3.15.2.
   * Verified `g++` 15.2.0 (C++20 capable) and CMake 4.2.3.

2. **Monorepo Scaffolding (Task M1.1):**
   * Initialized Git repository and set up directory tree (`apps/web`, `apps/api`, `services/cpp-worker`, `services/ai-engine`, `packages/shared-types`, `challenges/py-order-leak`, `docs/adr`).
   * Created root `package.json`, `pnpm-workspace.yaml`, and `.gitignore`.

3. **Architecture Decision Records (ADRs):**
   * Committed `docs/adr/0001-stateless-container-pool.md` (1C Evolved stateless container pool model).
   * Committed `docs/adr/0002-telemetry-storage-and-composite-indexing.md` (Polymorphic JSONB telemetry & composite B-tree index).

4. **Docker Compose Infrastructure:**
   * Created `docker-compose.yml` with PostgreSQL 16 Alpine and Redis 7 Alpine with persistent volumes and healthchecks.

5. **Shared Contracts Package (Task M1.2):**
   * Created `packages/shared-types/src/index.ts` defining `ExecutionStatus`, `ExecutionRequest`, `ExecutionResponse`, `AstDiffSummary`, and `TelemetryEventType`.
   * Compiled TypeScript declarations to `dist/index.js` and `dist/index.d.ts`.

6. **Database Schema & API Boilerplate (Task M1.3):**
   * Created `apps/api/prisma/schema.prisma` mapping `challenges`, `sessions`, `telemetry_events`, and `submissions`.
   * Generated Prisma Client v5.22.0.
   * Created `apps/api/src/index.ts` connecting `@codeforge/shared-types` and PrismaClient.

7. **C++20 Worker Skeleton (Task M2.1):**
   * Configured `services/cpp-worker/CMakeLists.txt` targeting C++20 with `FetchContent` for `nlohmann_json`.
   * Authored `services/cpp-worker/include/workspace_transaction.hpp` defining RAII transaction guards.
   * Authored `services/cpp-worker/src/main.cpp` outputting `{"ready":true,"worker":"codeforge_cpp20"}`.

8. **Seed Challenge Fixture #1 (Task M1.4):**
   * Created `challenges/py-order-leak` (Async Connection Pool Starvation) with models, db pool, and order service.
   * Authored public tests (`test_order_flow.py`) and hidden concurrency tests (`test_pool_concurrency.py`).
   * Created and verified `canonical.patch`.

9. **Project Renaming:**
   * Renamed all occurrences of `RepoForge` / `repoforge` to `CodeForge` / `codeforge` across PRD, Prompt_init, ADRs, Docker configurations, packages, and C++ namespaces.

10. **CI/CD & Documentation:**
    * Created `docs/DEVELOPMENT_GUIDE.md` detailing daily workflows, commands, and deployment models.
    * Created `.github/workflows/ci.yml` running 4 parallel validation jobs (TypeScript, Python, C++, Database).

11. **Git Commits & Push:**
    * Structured working tree into 8 atomic commits authored by `Luan Thanh <Luan.NT2417161@sis.hust.edu.vn>`.
    * Linked remote `https://github.com/LuanNguyen-hust/CodeForge.git` and pushed `main` branch.

12. **MCP (Model Context Protocol) Setup:**
    * Configured `context7`, `postgres`, `redis`, and `github` in `.agents/mcp_config.json` and `~/.gemini/config/mcp_config.json`.
    * Added `.agents/` to `.gitignore` to prevent any local credentials/PATs from being tracked.

---

## 4. Verification, Health Checks & Testing Matrix

| Check / Test Target | Command Run | Result | Notes |
| :--- | :--- | :---: | :--- |
| **Shared Types Build** | `pnpm --filter @codeforge/shared-types run build` | **PASS** | Generated `dist/index.js` & `dist/index.d.ts`. |
| **API Typecheck** | `pnpm --filter @codeforge/api run build` | **PASS** | `tsc --noEmit` exited with code 0. |
| **Monorepo Build** | `pnpm run build` | **PASS** | Clean build across all workspace projects. |
| **Prisma Generation** | `pnpm --filter @codeforge/api run db:generate` | **PASS** | Prisma Client v5.22.0 generated. |
| **C++ Compilation** | `pnpm run build:cpp` | **PASS** | Compiled with GNU 15.2.0 and CMake 4.2.3. |
| **Worker Daemon Execution** | `./services/cpp-worker/build/worker_daemon` | **PASS** | Returned `{"ready":true,"worker":"codeforge_cpp20"}`. |
| **Seed Fixture Public Test** | `pnpm run test:seed` | **PASS** | 1 passed in 0.02s on Python 3.15.2. |
| **Seed Fixture Hidden Test** | `uv run pytest hidden_tests/` | **PASS (Efficacy verified)** | Failed with `TimeoutError: Connection pool exhausted` on baseline. |
| **Canonical Patch Check** | `git apply --check canonical.patch` | **PASS** | Applied cleanly without offset warnings. |
| **Patched Hidden Test** | `git apply ... && uv run pytest hidden_tests/` | **PASS** | 1 passed in 0.03s with connection leak resolved. |
| **CI Workflow Lint** | `.github/workflows/ci.yml` | **PASS** | Validated multi-job matrix syntax. |

---

## 5. Bugs, Roadblocks & Resolutions

* **Issue 1: TS18003 Compilation Error in `apps/api`**
  * *Symptom:* `pnpm run build` failed with `error TS18003: No inputs were found in config file 'apps/api/tsconfig.json'`.
  * *Root Cause:* The boilerplate instructions in `Prompt_init.md` defined `"build": "tsc --noEmit"` in `apps/api/package.json` but did not create any `.ts` source files in `apps/api/src/`.
  * *Resolution:* Created `apps/api/src/index.ts` exporting `PrismaClient` and `@codeforge/shared-types`, and configured `include: ["src/**/*"]` in `apps/api/tsconfig.json`.

* **Issue 2: pnpm v12 Ignored Postinstall Build Scripts**
  * *Symptom:* `pnpm install` threw `ERR_PNPM_IGNORED_BUILDS` for `@prisma/client` and `prisma`.
  * *Root Cause:* pnpm v12 enforces strict supply-chain security and blocks dependency lifecycle scripts by default.
  * *Resolution:* Executed `pnpm approve-builds --all` to permanently approve Prisma engine binaries.

* **Issue 3: Canonical Patch Header Mismatch**
  * *Symptom:* `git apply --check canonical.patch` threw `error: corrupt patch at line 19`.
  * *Root Cause:* The hunk header in the prompt specification had an offset line count (`@@ -8,8 +8,10 @@` vs actual `@@ -7,9 +7,10 @@`).
  * *Resolution:* Re-computed the diff against pristine baseline files using `git diff --no-index` and wrote the clean unified diff to `challenges/py-order-leak/canonical.patch`.

* **Issue 4: Pytest-Asyncio Loop Scope Deprecation Warning**
  * *Symptom:* `PytestDeprecationWarning: The configuration option 'asyncio_default_fixture_loop_scope' is unset`.
  * *Root Cause:* `pytest-asyncio` v1.4+ requires explicit loop scope declaration.
  * *Resolution:* Added `asyncio_default_fixture_loop_scope = "function"` to `challenges/py-order-leak/pyproject.toml`.

---

## 6. Experience Gained & Lessons Learned

* **pnpm v12 Security Guardrails:** pnpm v12 deprecates `pnpm.onlyBuiltDependencies` in `package.json` in favor of workspace-level settings or interactive `pnpm approve-builds`. Always use `pnpm approve-builds --all` in CI/script environments.
* **Strict Typechecking in Monorepos:** Any package defining a `tsc --noEmit` build step in a pnpm workspace must contain at least one `.ts` file matched by `tsconfig.json`, or root recursive builds (`pnpm -r run build`) will fail.
* **Separation of Secrets in MCP:** Keeping MCP servers in `~/.gemini/config/mcp_config.json` avoids committing API tokens, while adding `.agents/` to `.gitignore` ensures project-local overrides remain private.

---

## 7. Immediate Next Steps for Next Development Session

* [x] **[Zone B: Agent Plumbing / DevOps] Docker Engine Setup:** Start local Docker engine on WSL host (`sudo systemctl start docker` or launch Docker Desktop) and verify with `docker compose version`.
* [x] **[Zone B: Agent Plumbing / DB] Local Database Migration:** Spin up Postgres & Redis (`pnpm run infra:up`) and execute `pnpm --filter @codeforge/api run db:push` to migrate the Prisma schema into PostgreSQL 16. (See `docs/dev_tracking/2026-11-11-session-02-docker-engine-setup.md`)
* [ ] **[Zone A: Human Core Logic] Phase 1 Module 2 (Task M2.2 & M2.3):**
  * Implement `WorkspaceTransaction` in `services/cpp-worker/src/workspace_transaction.cpp` (banned paths validation, git patch application, and RAII workspace reset).
  * Integrate native `tree-sitter` C parser in `services/cpp-worker` for AST structural diffing and comment stripping.
* [ ] **[Zone A: Human Core Logic] Phase 1 Module 3 (Task M3.1 & M3.2):**
  * Implement Fastify Control Plane API endpoints (`GET /api/challenges/:slug`, `POST /api/sessions`, and `PUT /api/sessions/:id/patch`).
