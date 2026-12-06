# CodeForge-fast — Living Progress Tracker

> **Single source of truth for shipping CodeForge-fast to deployment.**
> Check off tasks (`[ ]` → `[x]`) as they are verified and committed. Keep the top block updated so any new conversation can resume immediately.
> For bugs, root causes, and systems engineering pitfalls encountered along the way, see `docs/LESSONS_LEARNED.md`.

---

## Current Focus / Next Up

* **Active Task:** **Phase 2 (P2.1–P2.4)** — Client-side 15s semantic telemetry batching (`seq_id`), Fastify `POST /api/v1/telemetry` + `apps/api/src/services/telemetry_flusher.ts`, and Python FastAPI + LangGraph Socratic Coach (`services/ai-engine/src/socratic_graph.py`) with SSE streaming into the reserved right-edge Coach slot.
* **Up Next:** **Phase 3 (P3.1–P3.2)** — Sanitized LLM-as-a-Judge scorecard + Visual Flight Recorder Timeline Scrub & Skill Radar.
* **Verified Baseline:** `70/70` C++ GoogleTests (`ctest`); `25/25` `@codeforge/api` Vitest tests; `35/35` `@codeforge/web` Vitest tests across 7 files; `tsc --noEmit` and `pnpm run build` (`shared-types` + `api` + `web` `next build`) clean.
* **Environment Reminder:** Run `pnpm install` and `pnpm run infra:up` inside `/home/dave/CodeForge-fast` before working on `apps/api` or `apps/web`.

---

## Phase 1: Core Engine, Sandbox & Web IDE MVP

### Module 1: Shared Contracts, Local Infra & Seed Repositories
* [x] **M1.1** Monorepo workspace (`pnpm-workspace.yaml`) & Docker Compose (`PostgreSQL 16` + `Redis 7`)
* [x] **M1.2** Shared execution & AST contracts (`packages/shared-types/src/index.ts`)
* [x] **M1.3** Prisma Schema v0.1 (`challenges`, `sessions`, `telemetry_events`, `submissions`) & DB push
* [x] **M1.4** Seed Challenge #1 (`challenges/py-order-leak`: async connection pool starvation + public/hidden tests + `canonical.patch`)

### Module 2: C++20 Supervisor & AST Daemon (`services/cpp-worker`)
* [x] **M2.1** Modern CMake C++20 build system, `nlohmann/json`, GoogleTest v1.14.0 & worker skeleton
* [x] **M2.2** `WorkspaceTransaction` RAII guard (banned paths, `../` traversal & symlink `120000` blocking, POSIX pipe `git apply`, `noexcept` `git reset --hard && git clean -fd`)
* [x] **M2.4** `CgroupSupervisor` (cgroups v2 memory/CPU/PID caps, 64KB output cap, `poll()` timeout + `SIGKILL`, `wait4/rusage` + `memory.peak`)
* [x] **M2.3** Native `tree-sitter` AST Structural Differ (`ast_differ.cpp` + full `test_ast_differ.cpp` fixtures)
  * [x] CMake `FetchContent` (`tree-sitter` v0.22.6, `tree-sitter-python` v0.21.0, `tree-sitter-cpp` v0.22.0) + `ast_differ.hpp` contract + compilation stub
  * [x] Bind `tree_sitter_python()` / `tree_sitter_cpp()` and parse pre/post trees via `ts_parser_parse_string`
  * [x] Extract modified functions, methods, and classes
  * [x] Implement comment-stripping AST diffing (anti-spoofing & prompt-injection sanitization)
  * [x] Compute cyclomatic complexity delta & enforce `banned_symbols`
  * [x] Expand GoogleTest fixtures in `tests/test_ast_differ.cpp`
* [x] **M2.5** Wire daemon JSON request/response loop in `src/main.cpp` & package rootless `--network none` Worker Dockerfile

### Module 3: Node.js Control Plane & Warm Container Pool (`apps/api`)
* [x] **M3.1** Challenge seed script + `GET /api/challenges/:slug` and `POST /api/sessions`
* [x] **M3.2** Redis ephemeral patch sync endpoint (`PUT /api/sessions/:id/patch`, <5ms)
* [x] **M3.3** `WorkerPoolService` (warm container pool with async semaphore `acquire()`/`release()` & crashed-container replacement)
* [x] **M3.4** Execution & submission dispatch endpoints (`POST /api/sessions/:id/run` and `/submit`)

### Module 4: Next.js Multi-File Web IDE (`apps/web`)
* [x] **M4.1 (Core Logic)** Next.js App Router scaffold + Zod `loadWebConfig` + `FetchCodeForgeApiClient` + `buildFileTree` + `MonacoModelManager` + Zustand `createWorkspaceStore` & `useWorkspaceController`
* [x] **M4.2 (Core Logic)** Client-side unified git diff generator (`generateUnifiedDiff` / `applyUnifiedPatchToBuffers`) & race-safe debounced `PatchSyncScheduler`
* [x] **M4 Design & Prototype** Approved standalone UI/UX prototype (`prototype-ui/`) & extracted design system (`docs/DESIGN_SYSTEM.md`)
* [x] **M4.1–M4.3 (Visual UI)** Implement production Web IDE UI in `apps/web` matching `docs/DESIGN_SYSTEM.md` (File Explorer with depth guides, Monaco Editor/DiffEditor mounts with custom themes, Execution Console & Telemetry Drawer)

---

## Phase 2: Socratic AI Coach & Flight Recorder Telemetry
* [ ] **P2.1** Client-side 15s semantic telemetry batching (`FILE_FOCUS`, `GIT_CHECKPOINT`, `TEST_EXECUTION`, `CHAT_INTERACTION`, `SUBMISSION_BARRIER`) with monotonic `seq_id`
* [ ] **P2.2** Fastify `POST /api/v1/telemetry` (<1ms Redis Stream / BullMQ ingestion) + `apps/api/src/services/telemetry_flusher.ts` (500-event/1s bulk Postgres insert + `last_flushed_seq_id` sequence barrier)
* [ ] **P2.3** Python FastAPI + LangGraph Socratic Coach (`services/ai-engine/src/socratic_graph.py`) with 3 Hint Tiers & deterministic 2-line Spoiler Guard
* [ ] **P2.4** Socratic Chat SSE UI pane in `apps/web`

---

## Phase 3: Multi-Gate LLM Judge & Post-Mortem UI
* [ ] **P3.1** Gate 3 Sanitized LLM-as-a-Judge (Pydantic 1–5 rubric scorecard consuming comment-stripped diff + AST summary + chat + telemetry timeline)
* [ ] **P3.2** Visual Flight Recorder Timeline Scrub UI & B2C Skill Radar dashboard

---

## Phase 4: B2B OA Mode, Adversarial Judge & Production Deployment
* [ ] **P4.1** B2B Simulated Stakeholder / Tech Lead persona + trade-off defense probing
* [ ] **P4.2** Paste-anomaly (`max_paste_chunk_chars`) integrity flags & Candidate Scorecard
* [ ] **P4.3** Gate 4 Adversarial Regression Test Generator & sandbox verification
* [ ] **P4.4** Seed Challenge #2 (C++ concurrency/memory repository)
* [ ] **P4.5** Production Docker/Compose deployment config, env validation, auth, and CI test execution (`unit_tests`)

---

## Completed History (Flattened Session Log)

| Date | Milestone / Scope | Key Deliverables & Decisions | Verified Baseline |
| :--- | :--- | :--- | :--- |
| **2026-11-10** | **M1.1–M1.4, M2.1** Monorepo & Boilerplate | Bootstrapped `pnpm` v12 monorepo, Node/TS (`Fastify` + `Prisma`), Python `uv` (3.15), C++20 CMake + `nlohmann/json`, `docker-compose.yml` (Postgres 16 + Redis 7), `@codeforge/shared-types`, `challenges/py-order-leak` (public/hidden tests + `canonical.patch`), ADRs 0001–0002, and multi-job CI. | `pnpm run build`, `pnpm run build:cpp`, `worker_daemon` ready JSON, seed public/hidden/canonical patch tests all PASS. |
| **2026-11-11** | **Infra, GTest & M2.2 (Part 1)** | Provisioned Docker Engine / Compose v2 in WSL2; ran `prisma db push` (4 tables in Postgres 16) and Redis healthcheck; migrated CMake to target-scoped `target_include_directories`; integrated GoogleTest v1.14.0 & `.clang-format`; implemented `WorkspaceTransaction::validate_patch_headers` (banned paths, `../` traversal, symlink `120000`). | Postgres & Redis healthy; Prisma schema pushed; GTest & `workspace_transaction.cpp` compiled cleanly. |
| **2026-11-12** | **M2.2** `WorkspaceTransaction` Complete | Implemented POSIX pipe streaming (`pipe`/`fork`/`dup2`/`execvp`/`waitpid`) for `git -C <root> apply --whitespace=nowarn -`; implemented `noexcept` RAII rollback (`git reset --hard HEAD` + `git clean -fd`) via `execute_git`; documented `posix_spawn` migration thresholds in ADR 0003; expanded Git fixture tests. | `5/5` GoogleTests passing (229 ms) covering traversal, banned paths, symlinks, clean patch, and RAII rollback/untracked cleanup. |
| **2026-11-15** | **M2.4** `CgroupSupervisor` Complete | Implemented configurable-root cgroups v2 hierarchy (`memory.max`, `cpu.max`, `pids.max`, `cgroup.procs`, `cgroup.kill`, `remove_all`); decomposed `execute()` into `execute_child()`, `drain_output()` (64 KB cap + `poll()` deadline + `SIGKILL`), and `collect_telemetry()` (`wait4/rusage` + `memory.peak`/`memory.events`). | `15/15` GoogleTests passing (434 ms) including 64 KB output truncation, exit code propagation, peak memory, and timeout kill. |
| **2026-12-06** | **M2.3 & M2.5** C++20 Execution & AST Engine Complete | Implemented `LanguageRegistry` + native `tree-sitter` `AstDiffer` (comment/docstring stripping, cyclomatic complexity, canonical AST fingerprinting, Python alias-aware banned symbol checks); extracted `PatchParser`, `WorkerConfig`, `ChallengeManifest`, `TestOutputParserRegistry`, `ExecutionProtocol`, `ExecutionEngine`, and NDJSON `worker_daemon` loop; hardened `CgroupSupervisor` & `WorkspaceTransaction`; built rootless `--network none` `Dockerfile`. | `70/70` GoogleTests passing across 9 suites (`ctest`); `codeforge-worker:latest` verified E2E with `--network none --pids-limit 64` on `py-order-leak`. |
| **2026-12-06** | **M3.1–M3.4** Control Plane & Warm Worker Pool Complete | Implemented `@codeforge/api` (`Fastify` v5, Zod env config, HMAC Bearer + dev-header auth, IDOR guards, `FilesystemChallengeFileProvider`, dynamic `seed-challenges`, `RedisPatchStore`/`InMemoryPatchStore`, `NdjsonProcessWorker`, `DockerWorkerFactory`/`LocalBinaryWorkerFactory`, `WorkerPoolService` semaphore + crash replacement, atomic `$transaction` submit, rate limits, redacted `5xx` handler). | `25/25` Vitest tests across 5 files; `pnpm run build` clean; live Postgres 16 + Redis 7 + Docker `codeforge-worker:latest` E2E verified (`PASSED`, `2/2` tests, atomic `409` on double-submit). |
| **2026-12-06** | **M4 (Core Logic)** Headless Frontend Engine Complete | Scaffolded `@codeforge/web` (Next.js 15 App Router, React 19, Zustand 5); implemented `loadWebConfig`, `FetchCodeForgeApiClient` (timeout + AbortSignal + Retry-After), `generateUnifiedDiff`/`applyUnifiedPatchToBuffers` (`git apply` verified), `buildFileTree`, `MonacoModelManager`, race-safe debounced `PatchSyncScheduler`, `createWorkspaceStore`, selectors, and `useWorkspaceController` hook. | `21/21` Vitest tests across 4 files; `tsc --noEmit` & `pnpm run build` (`next build`) clean. |
| **2026-12-06** | **M4 (UI Prototype & Design System)** Standalone Prototype & Spec | Built isolated zero-build HTML/CSS/JS prototype (`prototype-ui/`), iterated on visual direction (achromatic black/gray palette, ≤3-shade unified semantic tokens, borderless tinted pills, directory depth break lines, live syntax highlighting, active gutter line highlight, custom scrollbars, flat terminal errors), and extracted canonical spec to `docs/DESIGN_SYSTEM.md`. | Visual review approved by user; ready for production `apps/web` UI integration. |
| **2026-12-06** | **M4.1–M4.3 (Production Web IDE UI)** Next.js 15 + Monaco Web IDE Complete | Implemented `globals.css` & `ThemeProvider` (`codeforge-dark` / `codeforge-light` tokens), Challenge Catalog (`/`) with B2C/B2B mode toggle + search/filters, Multi-File IDE Workspace (`/workspace/[slug]`) with directory depth-guide explorer, Brief panel, Monaco standalone & side-by-side DiffEditor (`@monaco-editor/loader` + vendored `/monaco/vs` assets + `setModel(null)` safe disposal), Execution Console (`Test Output`, `AST Audit`, `History`), `429`/`503`/sync error alerts, B2B OA timer, and Submit modal. | `35/35` `@codeforge/web` Vitest tests (7 files), `25/25` `@codeforge/api` tests, `tsc --noEmit`, and `pnpm run build` (`next build`) all clean. |
