# CodeForge Developer & Operations Guide

This guide details the complete environment setup scripts, monorepo architecture, development workflows, testing procedures, and CI/CD pipelines for **CodeForge**.

---

## 1. Environment Toolchain & Setup Scripts

CodeForge is a polyglot monorepo leveraging **TypeScript (Node.js)** for the web and control plane, **C++20** for the sandbox worker, **Python (uv)** for the AI orchestrator and challenge execution, and **PostgreSQL / Redis** for persistence.

### Automated Setup Script (Ubuntu / WSL2)

Save or run these commands to set up the host machine from scratch:

```bash
#!/usr/bin/env bash
set -euo pipefail

echo "==> 1. Installing C++20 Compilers and CMake..."
sudo apt update
sudo apt install -y build-essential cmake curl git

echo "==> 2. Installing Standalone pnpm and Node.js LTS..."
# Install standalone pnpm
curl -fsSL https://get.pnpm.io/install.sh | sh -

# Export pnpm path for current session
export PNPM_HOME="$HOME/.local/share/pnpm"
export PATH="$PNPM_HOME/bin:$PNPM_HOME:$PATH"

# Install and activate Node.js LTS via pnpm
pnpm env use --global lts

echo "==> 3. Installing uv and Managed Python 3.15..."
# Install uv standalone binary
curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"

# Install Python 3.15 via uv
uv python install 3.15

echo "==> 4. Installing Docker Engine (WSL Native)..."
sudo apt install -y docker.io docker-compose-v2
sudo usermod -aG docker "$USER"
sudo systemctl enable --now docker || true

echo "==> Setup complete! Please run 'newgrp docker' or open a new terminal session."
```

### Monorepo Dependency Bootstrapping

Once the toolchains are installed, bootstrap the monorepo:

```bash
# 1. Install all monorepo dependencies & approve Prisma postinstall scripts
pnpm install
pnpm approve-builds --all

# 2. Build shared TypeScript contracts
pnpm --filter @codeforge/shared-types run build

# 3. Generate Prisma ORM client
pnpm --filter @codeforge/api run db:generate

# 4. Initialize seed challenge virtualenv with Python 3.15
cd challenges/py-order-leak
uv venv --python 3.15
uv sync
cd ../..

# 5. Build C++20 worker daemon
cmake -S services/cpp-worker -B services/cpp-worker/build
cmake --build services/cpp-worker/build
```

---

## 2. Monorepo Architecture & Directory Structure

```
CodeForge/
├── .github/
│   └── workflows/
│       └── ci.yml                     # Multi-job GitHub Actions CI pipeline
├── apps/
│   ├── api/                           # Node.js Control Plane (Fastify + Prisma)
│   │   ├── prisma/schema.prisma       # Database schema (Challenges, Sessions, Telemetry)
│   │   ├── src/index.ts               # API entry point & Prisma export
│   │   └── package.json
│   └── web/                           # Next.js 14+ Monaco IDE web app
├── challenges/                        # Seed repository challenges
│   └── py-order-leak/                 # Challenge #1: Async Connection Pool Starvation
│       ├── src/                       # Candidate source files (OrderService, DB pool)
│       ├── public_tests/              # Public test suites (run on "Run Code")
│       ├── hidden_tests/              # Hidden regression tests (run on "Submit")
│       ├── canonical.patch            # Verified gold-standard solution patch
│       ├── manifest.json              # Challenge metadata and test commands
│       └── pyproject.toml             # Python uv project configuration
├── docs/
│   ├── adr/                           # Architecture Decision Records
│   │   ├── 0001-stateless-container-pool.md
│   │   ├── 0002-telemetry-storage-and-composite-indexing.md
│   │   └── 0003-subprocess-execution-posix-spawn-migration.md
│   ├── PRD.md                         # Product Requirements Document
│   ├── PROGRESS.md                    # Living progress tracker & completed history
│   ├── LESSONS_LEARNED.md             # Troubleshooting & engineering lessons log
│   └── DEVELOPMENT_GUIDE.md           # This document
├── packages/
│   └── shared-types/                  # Shared TypeScript interfaces & enums
│       ├── src/index.ts               # ExecutionStatus, ExecutionRequest/Response, Telemetry
│       └── package.json
├── services/
│   ├── ai-engine/                     # Python Socratic Coach (FastAPI + LangGraph)
│   └── cpp-worker/                    # C++20 Sandboxed Supervisor & AST Differ
│       ├── include/
│       │   └── workspace_transaction.hpp # RAII git patch applier & security guard
│       ├── src/main.cpp               # Worker daemon CLI
│       └── CMakeLists.txt             # Target C++20, FetchContent nlohmann_json
├── docker-compose.yml                 # Local PostgreSQL 16 + Redis 7 infrastructure
├── package.json                       # Monorepo root scripts & devDependencies
└── pnpm-workspace.yaml                # pnpm workspace package definitions
```

---

## 3. Recommended Development Workflow

### A. Daily Local Workflow

1. **Start Infrastructure Services:**
   ```bash
   pnpm run infra:up
   ```
   This launches PostgreSQL 16 on port `5432` and Redis 7 on port `6379` in the background with healthchecks.

2. **Database Management & Schema Iteration:**
   * Modify schema in [`apps/api/prisma/schema.prisma`](file:///home/dave/CodeForge/apps/api/prisma/schema.prisma).
   * Push changes to local PostgreSQL:
     ```bash
     pnpm --filter @codeforge/api run db:push
     ```
   * Regenerate the typed Prisma client:
     ```bash
     pnpm --filter @codeforge/api run db:generate
     ```

3. **Developing Shared Contracts (`packages/shared-types`):**
   * Edit [`packages/shared-types/src/index.ts`](file:///home/dave/CodeForge/packages/shared-types/src/index.ts).
   * Recompile with TypeScript:
     ```bash
     pnpm --filter @codeforge/shared-types run build
     ```
   * Other packages in the workspace resolve this automatically via `workspace:*`.

4. **Iterating on the C++20 Supervisor (`services/cpp-worker`):**
   * Rebuild the worker binary:
     ```bash
     pnpm run build:cpp
     ```
   * Run the worker daemon directly:
     ```bash
     ./services/cpp-worker/build/worker_daemon
     ```
   * Inspect output (expected: `{"ready":true,"worker":"codeforge_cpp20"}`).

5. **Authoring & Testing Repository Challenges (`challenges/*`):**
   * Change into the challenge directory:
     ```bash
     cd challenges/py-order-leak
     ```
   * Run public baseline tests:
     ```bash
     uv run pytest public_tests/
     ```
   * Verify the bug is active (hidden test must fail on unpatched code):
     ```bash
     uv run pytest hidden_tests/   # Expected: FAIL (Connection pool timeout)
     ```
   * Test the canonical solution patch:
     ```bash
     git apply canonical.patch
     uv run pytest hidden_tests/   # Expected: PASS
     git apply -R canonical.patch  # Revert back to unpatched state
     ```

---

## 4. Verification & Testing Matrix

Run these commands to verify all modules across the monorepo:

| Check | Command | Expected Result |
| :--- | :--- | :--- |
| **Monorepo Build** | `pnpm run build` | Compiles `@codeforge/shared-types` and typechecks `@codeforge/api` with 0 errors. |
| **C++ Worker Build** | `pnpm run build:cpp` | Compiles `worker_daemon` executable with C++20. |
| **Worker Daemon Check** | `./services/cpp-worker/build/worker_daemon` | Returns `{"ready":true,"worker":"codeforge_cpp20"}`. |
| **Python Seed Public** | `pnpm run test:seed` | `public_tests/test_order_flow.py` passes 100%. |
| **Python Seed Hidden** | `cd challenges/py-order-leak && uv run pytest hidden_tests/` | Baseline fails with connection starvation timeout. |
| **Canonical Patch** | `git apply --check --directory=challenges/py-order-leak challenges/py-order-leak/canonical.patch` | Clean exit code `0`. |
| **Patched Tests** | `git apply ... && uv run pytest hidden_tests/` | Both public and hidden tests pass 100%. |

---

## 5. Deployment & Container Execution Architecture

### 1C Evolved Worker Pool Model

Per [ADR 0001](file:///home/dave/CodeForge/docs/adr/0001-stateless-container-pool.md):
1. **Network Isolation:** All candidate test runners execute inside Docker containers launched with `--network none` and `--pids-limit 64`.
2. **Ephemeral Git Patches:** User edits in the Monaco Web IDE are stored in Redis as unified `git diff` chunks (`session:{id}:patch`).
3. **RAII Transaction Execution:**
   * The C++ supervisor validates patch headers against `banned_paths` (`hidden_tests/`, `.git/`, `pyproject.toml`).
   * Applies the patch to the workspace.
   * Runs the test command under Linux `cgroups v2` and `wait4()` resource profiling.
   * On transaction scope exit, executes `git reset --hard HEAD && git clean -fdx` to guarantee zero state contamination between runs.
4. **Sub-200ms Turnaround:** Avoids cold container boot penalties by keeping a pre-warmed pool of rootless execution containers.

---

## 6. Continuous Integration & Delivery (CI/CD)

The GitHub Actions workflow is committed to [`.github/workflows/ci.yml`](file:///home/dave/CodeForge/.github/workflows/ci.yml).

### CI Matrix Overview

1. **Job 1: `typescript-and-api`**
   * Uses Node.js 22 + pnpm v10.
   * Validates monorepo dependency lockfile.
   * Compiles `@codeforge/shared-types` (`dist/index.js` & `dist/index.d.ts`).
   * Runs `prisma generate` to ensure Prisma client matches the schema.
   * Executes `pnpm -r run build` to typecheck all apps.

2. **Job 2: `challenge-fixtures`**
   * Uses Astral `uv` on Python 3.15.
   * Validates that the unpatched seed repository passes `public_tests/`.
   * Asserts that unpatched code **fails** `hidden_tests/` (verifying test efficacy).
   * Verifies `git apply --check canonical.patch`.
   * Applies the patch and asserts that all tests pass.

3. **Job 3: `cpp-worker`**
   * Compiles the C++20 worker daemon using `cmake` and `ninja`.
   * Downloads and links `nlohmann_json` via CMake FetchContent.
   * Runs the compiled `worker_daemon` and verifies JSON output integrity.

4. **Job 4: `database-schema-validation`**
   * Spins up live PostgreSQL 16 and Redis 7 service containers.
   * Tests `prisma db push` against the live database to guarantee schema validity.
