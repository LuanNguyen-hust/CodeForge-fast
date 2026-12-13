# ADR 0004: Candidate Session Checkpoints and Per-Invariant Deterministic Grading

* **Status:** Accepted (Scheduled for Phase 2–3 Implementation)
* **Date:** 2026-12-08
* **Deciders:** Dave (Nguyen Thanh Luan), Tech Lead

## Context & Problem
Under Phase 1, Gate 1 evaluation returns a single binary `deterministicPass` flag and aggregate test counts (`publicTestsPassed`, `hiddenTestsPassed`), while the Web IDE only holds one mutable working-tree diff in Redis (`session:{id}:patch`). As CodeForge scales to calibrated multi-invariant challenges (`MEDIUM`–`STAFF`) and B2B Online Assessments, two structural gaps emerge:

1. **Binary Pass/Fail Cliffs:** On a multi-invariant challenge (e.g., `cpp-ledger-engine` covering transfer atomicity, batch rollback, snapshot conservation, and deadlock freedom), an engineer who cleanly solves 3 of 4 invariants looks identical in Gate 1 to someone who made no progress—discarding valuable leveling signal for hiring managers.
2. **Working-Tree Risk & Missing Iterative Signal:** Without lightweight version control inside the Web IDE, candidates avoid attempting harder refactors late in an assessment for fear of breaking already-working fixes. Furthermore, a single final diff hides *how* a candidate decomposed and sequenced their debugging strategy.

## Decision

### 1. Candidate-Controlled Session Checkpoints (Lightweight Version Control)
Introduce bounded, user-initiated patch checkpoints backed by our existing stateless unified-diff architecture:
* **Quota & UX:** Candidates may save up to **10 checkpoints** per active session (`Save Checkpoint (n/10)` with optional short commit-style label, plus `Diff vs Current`, `Restore` via client-side `applyUnifiedPatchToBuffers()`, and `Select for Submit`).
* **Storage & Telemetry Integration:** Persist lightweight rows (`session_id`, `checkpoint_index`, `label`, `git_patch`, `diff_hash`, `public_tests_passed`, `public_tests_failed`, `created_at`) and emit a corresponding `GIT_CHECKPOINT` Flight Recorder event (`is_user_saved: true`). Zero persistent container or disk snapshot state is required.
* **Non-Negotiable Scoring & Security Guardrails:**
  1. **Single Integrated Final Submission:** All hidden invariants MUST be evaluated against **one** unified final patch (default: current workspace, or an explicitly promoted saved checkpoint). Never take the union/max of passing tests across separate checkpoints, as doing so breaks coupled constraint tension (`D3`) where all invariants must hold simultaneously in one deployable codebase.
  2. **No Hidden-Test Oracle:** Saving a checkpoint records `public_tests` status only. `hidden_tests` are never executed on checkpoint save, preventing candidates from using checkpoints to brute-force hidden assertions.
  3. **B2B OA Timeout Safety Net:** If a timed OA session auto-submits while the candidate's active workspace fails to compile (`COMPILE_ERROR`), the control plane automatically falls back to grade the **latest public-passing saved checkpoint** and flags the fallback transparently on the Candidate Scorecard.

### 2. Per-Invariant Grading + Anti-Gaming Integrity Veto
Replace opaque pass/fail grading with structured per-invariant evaluation anchored directly to `rubric.json` Schema v2.0:
* **Per-Test Parser Output (`services/cpp-worker`):** Extend `TestOutputParserRegistry` (`pytest` and `gtest` parsers) to emit per-test pass/fail status maps (`hiddenTestResults: Record<string, "PASS" | "FAIL">`) alongside existing aggregate counts, while continuing to mask raw hidden test source code and assertion details from candidates.
* **Two-Bucket Deterministic Scoring (`apps/api`):**
  1. **Functional Invariant Credit (`rubric.invariants[]`):** Map `verified_by_tests[]` against `hiddenTestResults` to compute per-invariant `PASSED` / `FAILED` status and a partial deterministic score—awarded only when `public_tests` pass with zero regressions.
  2. **Hard Integrity / SLA Veto Gate (`rubric.anti_patterns[]`):** Any hidden test referenced by an anti-pattern with `enforced_by: "GATE_1_HIDDEN_TEST"` (or any `GATE_2_AST` violation) acts as a **veto/cap**, never an equal-weight score item. If an anti-gaming invariant fails (e.g., global mutex collapsing per-shard concurrency, enlarging `max_connections`, disabling caching/coalescing), mark `integrityVeto: true` and cap the deterministic band (e.g., Band 2 "Surface / Band-Aid Fix") so cheats cannot harvest high partial scores.
* **Gate 3 LLM Judge & Scorecard Input (`services/ai-engine`):** Pass the per-invariant breakdown, `integrityVeto` status, sanitized final diff, and **checkpoint progression history** (labels + incremental diffs) into Gate 3 so nuanced grading evaluates both final technical correctness and debugging methodology.

## Planned Touchpoints
* **Phase 2 (Telemetry & IDE Checkpoints):** Add `session_checkpoints` persistence + `POST/GET /api/sessions/:id/checkpoints` endpoints (capped at 10, `409` after submit), emit user-saved `GIT_CHECKPOINT` events, and add checkpoint toolbar/popover controls in `apps/web`.
* **Phase 3 (Per-Invariant Evaluation & Scorecard):** Extend C++ `TestOutputParserRegistry` + `ExecutionResponse` (`hiddenTestResults`), add Rubric v2.0 invariant/veto aggregation on `/submit` (including OA timeout fallback to last green checkpoint), and render per-invariant results + checkpoint timeline in the Post-Mortem & B2B Scorecard UI.

## Consequences & Trade-offs
* **Pros:** Eliminates unfair binary pass/fail cliffs and timeout-typo zeros; preserves strict anti-gaming integrity and simultaneous-invariant rigor; mirrors authentic Git commit/revert workflows; enriches Flight Recorder & Gate 3 methodology signal with negligible storage cost (`< 640 KB` worst-case per session).
* **Trade-offs / Risks:** Requires deterministic per-test name parsing across all supported test runners (`pytest -v` / GTest output); adding a new test runner must populate `hiddenTestResults` consistently to preserve invariant mapping.
