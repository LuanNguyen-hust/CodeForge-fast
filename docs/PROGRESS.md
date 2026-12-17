# CodeForge-fast — Living Progress Tracker

> **Single source of truth for shipping CodeForge-fast to deployment.**
> Check off tasks (`[ ]` → `[x]`) as they are verified and committed. Keep the top block updated so any new conversation can resume immediately.
> For bugs, root causes, and systems engineering pitfalls encountered along the way, see `docs/LESSONS_LEARNED.md`.

---

## Current Focus / Next Up

* **Active Task:** **Phase 2 — Slice 2 (ADR 0004 Session Checkpoints)** — Persist up to 10 user-initiated patch checkpoints (`session_checkpoints` + `POST/GET /api/sessions/:id/checkpoints` + server-emitted `GIT_CHECKPOINT` events) and build Save/Diff/Restore UX in `apps/web`. *(Socratic AI Coach P2.3–P2.4 deferred per user focus on B2C telemetry & checkpoints first.)*
* **Up Next:** **Phase 3 (P3.1–P3.2)** — Per-invariant Gate 1 grading + Visual Flight Recorder Timeline Scrub & Skill Radar (followed by deferred Socratic Coach P2.3–P2.4 when ready).
* **Verified Baseline:** `81/81` C++ GoogleTests (`ctest`); `51/51` `@codeforge/api` Vitest tests across 8 files (including 15 telemetry flusher/route tests, 8 Rubric v2.0 tests, and 4/4 App Integrity Suite auditing all 15 challenges against live `worker_daemon` + Web client); `64/64` `@codeforge/web` Vitest tests across 8 files (including 18 `TelemetryBatcher` tests); `tsc --noEmit` and `pnpm run build` (`shared-types` + `api` + `web` `next build`) clean.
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

## Phase 2: Flight Recorder Telemetry, Checkpoints & Socratic AI Coach
* [x] **P2.1a (Telemetry Batcher)** Policy-driven client semantic telemetry batching (`FILE_FOCUS`, `EDIT_BURST`, `SESSION_LIFECYCLE`, `maxPasteChunkChars`, monotonic `seq_id`, `localStorage` WAL recovery, zero-polling milestone policy in `B2C_TRAIN` vs. 30s lazy dirty flush + 120-char paste spike flush in `B2B_OA`, `keepalive` exit flush)
* [ ] **P2.1b (Session Checkpoints)** Candidate-controlled Session Checkpoints (up to 10 labeled unified-diff snapshots with diff/restore UX & server-emitted `GIT_CHECKPOINT` events per `docs/adr/0004-session-checkpoints-and-per-invariant-grading.md`)
* [x] **P2.2** Fastify `POST /api/v1/telemetry` (`202` Redis Streams ingestion) + `GET /api/sessions/:id/telemetry` + `apps/api/src/services/telemetry_flusher.ts` (500-event/1s micro-batched idempotent Postgres sink with `(session_id, source, seq_id)` partitioning, `XAUTOCLAIM` recovery, DLQ poison-pill isolation, server-authoritative `TEST_EXECUTION` & `SUBMISSION_BARRIER` sequence barrier)
* [ ] **P2.3** *(Deferred)* Python FastAPI + LangGraph Socratic Coach (`services/ai-engine/src/socratic_graph.py`) with 3 Hint Tiers & deterministic 2-line Spoiler Guard
* [ ] **P2.4** *(Deferred)* Socratic Chat SSE UI pane in `apps/web`

---

## Phase 3: Multi-Gate LLM Judge & Post-Mortem UI
* [ ] **P3.1** Per-invariant Gate 1 grading (`TestOutputParserRegistry` per-test names -> `rubric.json` v2.0 `invariants[]` partial credit + `anti_patterns[]` `integrityVeto` cap + OA timeout fallback to last green checkpoint per `ADR 0004`) + Gate 3 Sanitized LLM-as-a-Judge (Pydantic 1–5 rubric scorecard consuming comment-stripped diff + invariant breakdown + checkpoint progression + AST summary + chat + telemetry timeline)
* [ ] **P3.2** Visual Flight Recorder Timeline Scrub UI & B2C Skill Radar dashboard

---

## Phase 4: B2B OA Mode, Adversarial Judge & Production Deployment
* [ ] **P4.1** B2B Simulated Stakeholder / Tech Lead persona + trade-off defense probing
* [ ] **P4.2** Paste-anomaly (`max_paste_chunk_chars`) integrity flags & Candidate Scorecard
* [ ] **P4.3** Gate 4 Adversarial Regression Test Generator & sandbox verification
* [x] **P4.4** Seed Challenge #2 (C++ concurrency/memory repository) — shipped full 4-tier calibrated catalog (`py-order-leak` `EASY`, `py-idempotent-webhook` `MEDIUM`, `py-cache-coherency` `HARD`, `cpp-ledger-engine` `STAFF`) + `docs/CHALLENGE_AUTHORING.md`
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
| **2026-12-08** | **Framework Hardening & App Integrity Suite** Data-Driven Challenges & C++20 Build Stage | Eliminated hardcoded frontend briefs (`manifest.json` -> Prisma `Challenge.brief` -> API -> Web); added `EASY` difficulty across Prisma/shared-types/seeder/Web client; added safe shell-free `build_commands`/`build_command` stage with `COMPILE_ERROR` short-circuit and hermetic `build/` cleanup in C++ worker + offline GTest/C++20 toolchain in worker `Dockerfile`; fixed hidden `stderr` masking leak and accurate `publicTestsPassed`/`hiddenTestsPassed` split counts; enforced `py-order-leak` `banned_symbols` & added `rubric.json`; built strict full-stack `pnpm run test:integrity` suite. | `73/73` C++ GTests, `29/29` `@codeforge/api` tests (incl. 4/4 App Integrity Suite), `36/36` `@codeforge/web` tests, `tsc --noEmit`, and `pnpm run build` all PASS. |
| **2026-12-08** | **P4.4 & Calibrated 4-Tier Challenge Catalog** Real Python & C++20 Multi-File Challenges | Authored Rubric v2.0 (`docs/CHALLENGE_AUTHORING.md`) with 4-dimension deterministic tier scoring, HR competency alignment, 8 auto-reject rules (`R1–R8`), and 5-category test blueprint; built programmatic enforcer (`apps/api/src/validation/challenge-rubric.ts`, `pnpm run validate:challenges`, wired into `discoverChallengesFromDisk`); remediated all 4 seed challenges (`py-order-leak` `EASY`, `py-idempotent-webhook` `MEDIUM`, `py-cache-coherency` `HARD`, `cpp-ledger-engine` `STAFF`) with Schema v2.0 `rubric.json`, symptom-first briefs, zero dead-code breadcrumbs, 100% black-box hidden tests, and `verification/{alternative,cheat}.patch`; upgraded `app-integrity.test.ts` to run the live 4-Patch Audit and hardened `Dockerfile` / `FilesystemChallengeFileProvider` against metadata leakage. | `pnpm run validate:challenges` (4/4), `73/73` C++ GTests, `37/37` `@codeforge/api` tests (incl. 4-Patch Integrity Suite), `36/36` `@codeforge/web` tests, 5x concurrency soak (`20/20`), `tsc --noEmit`, and `pnpm run build` all PASS. |
| **2026-12-09** | **15-Challenge Rubric v2.0 Catalog Expansion** +5 `EASY`, +3 `MEDIUM`, +3 `HARD` (Python & C++20) | Generated and verified 11 new Rubric v2.0 challenges (`py-pagination-cursor`, `py-token-bucket-refill`, `py-config-overlay`, `cpp-ring-buffer-wrap`, `cpp-raii-handle-leak` `EASY`; `py-circuit-breaker`, `py-job-queue-lease`, `cpp-wal-recovery` `MEDIUM`; `py-distributed-lock-fencing`, `py-event-stream-watermark`, `cpp-bounded-task-scheduler` `HARD`), bringing catalog to 15 calibrated challenges (6 `EASY`, 4 `MEDIUM`, 4 `HARD`, 1 `STAFF`), each with Schema v2.0 `rubric.json`, `canonical.patch`, `verification/alternative.patch`, and `verification/cheat.patch`; updated `app-integrity.test.ts` to bounded `poolSize=2` concurrency across disjoint challenges. | `pnpm run validate:challenges` (15/15), `pnpm run test:integrity` (4/4 across all 15 challenges), `@codeforge/api` & `@codeforge/web` suites, and `pnpm run build` all PASS. |
| **2026-12-14** | **Pre-Phase-2 Tier 1 Security & Reliability Hardening** C++ Worker, API/Prisma & Web IDE | Audited entire stack and fixed Tier 1 critical/high issues: C++ deadline `waitid` across pipe EOF, `STDIN_FILENO` `/dev/null` isolation, `PatchParser` quoted/prefix/octal/binary hardening, `baseline_head_` + `git clean -ffdx -e .venv/`, `nlohmann::json` `replace` UTF-8 safety, iterative AST + bounded diff, `sys.exit(0)` zero-test guard, scoped `PUBLIC_RUN` C++ builds; API fail-closed hidden masking, `--name`/`docker rm -f` + single-use Docker recycle, backoff pool recovery + `maxQueueSize`, aligned C++20 limits + NDJSON grace buffer, `LocalBinaryWorkerFactory` env allowlist, server-side B2B OA `expiresAt`, `SERVER_FAILURE` submit protection, `trustProxy` + `Retry-After` CORS + Prisma indexes; Web `pnpm` Monaco copy script, empty-file hunk off-by-one + single-pass cached diff, `PatchSyncScheduler.flushNow()` loop + `seedPending`, cross-challenge abort guards, neutral submitted-refresh verdict, OA timer wall-clock enforcement & security headers. | `81/81` C++ GoogleTests, `40/40` `@codeforge/api` tests (incl. 15-challenge App Integrity Suite), `41/41` `@codeforge/web` tests, `15/15` `validate:challenges`, `tsc --noEmit`, and `pnpm run build` all PASS. |
| **2026-12-17** | **P2.1a & P2.2 Policy-Driven Telemetry Pipeline** Unified Pipeline with `B2C_TRAIN` / `B2B_OA` Policies | Defined shared `TELEMETRY_POLICIES` & event contracts (`@codeforge/shared-types`), partitioned Prisma `TelemetryEvent` by `(sessionId, source, seqId)` + `receivedAt`; implemented `RedisStreamTelemetryQueue` (separate blocking read connection, `XAUTOCLAIM` + Redis 7 null-PEL ack, DLQ) + `PrismaTelemetryRepository` (`createMany skipDuplicates` + monotonic `GREATEST` watermark) + `TelemetryFlusher` (`P2003` per-message poison-pill isolation, `SUBMISSION_BARRIER` wait) + `POST /api/v1/telemetry` & `GET /api/sessions/:id/telemetry` + server-authoritative `TEST_EXECUTION`/`SUBMISSION_BARRIER` hooks; built Web `TelemetryBatcher` (zero-polling `B2C_TRAIN`, 30s lazy dirty + 120-char paste flush `B2B_OA`, `localStorage` WAL recovery, byte-safe chunking, `keepalive` exit flush) + Monaco paste & IDE lifecycle hooks. | `51/51` `@codeforge/api` tests (incl. 15 new telemetry tests + 4/4 App Integrity Suite), `64/64` `@codeforge/web` tests (incl. 18 `TelemetryBatcher` tests), `tsc --noEmit`, and `pnpm run build` all PASS. |
