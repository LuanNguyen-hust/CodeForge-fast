# CodeForge Challenge Authoring, Calibration & Reproducible Test Generation Rubric (v2.0)

> **Purpose:** Replace subjective difficulty estimates ("feels like Medium/Hard") with an objective, auditable, and reproducible standard for authoring multi-file debugging challenges and deterministic test suites — whether authored by engineers or generated via automated pipelines.

Every challenge in `challenges/<slug>/` must pass **two independent bars**:
1. **Hiring Validity Bar (HR / Talent Operations):** Measures job-relevant engineering competencies fairly, resists one-shot LLM pasting, fits humane time budgets, and produces graded hiring signals rather than brittle pass/fail cliffs.
2. **Technical Authenticity Bar (Tech Lead / Principal Engineer):** Reflects a plausible production failure with genuine logical/systems depth, preserves **solution-space openness** (never forcing a candidate to guess the author's private implementation), and verifies observable invariants deterministically with zero honor-system anti-cheats.

---

## 1. Two-Axis Calibration Architecture

**Critical Principle:** *Challenge Difficulty* (what the candidate experiences) and *Verification Rigor* (how watertight the test harness is) are **orthogonal**. Never inflate a challenge's difficulty tier by adding boilerplate files, bundling unrelated bugs, or writing more tests — and never permit sloppy or cheatable tests on `EASY` challenges.

* **Axis A — Objective Difficulty Score (`4–16` points):** Scores the problem itself across 4 orthogonal dimensions (`D1–D4`) to deterministically assign `EASY`, `MEDIUM`, `HARD`, or `STAFF`.
* **Axis B — Universal Quality & Verification Gate (`R1–R8` + 5-Category Test Blueprint):** Mandatory pass/fail bar for **every** challenge regardless of tier.

### 1.1 Axis A: The 4-Dimension Objective Difficulty Matrix

Score each dimension from **1 to 4** using only the observable anchors below:

| Score | D1: Diagnostic Distance & Signal Discovery | D2: State-Space & Interaction Complexity | D3: Constraint Tension & Anti-Naive Depth | D4: Architectural Trade-Off & Solution-Space Depth |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **1 hop (localized):** Symptom maps directly to a single function/file on first inspection. | **Local resource/invariant guard:** Single-entity lifecycle cleanup, error-path resource release, or localized boundary check. | **No competing trade-off:** Fix is strictly local; only requires avoiding an obvious banned shortcut (e.g., raising pool cap). | **Single mechanical path:** Effectively one idiomatic fix (`try/finally`, context manager). *(Allowed only for `EASY`.)* |
| **2** | **2 hops (cross-module):** Each module looks reasonable in isolation; defect emerges at a boundary across 2–3 collaborating files. | **Stateful workflow / contract:** Multi-step idempotency state machine, retry vs. terminal error classification, or transactional rollback across 2+ stateful components. | **Correctness tension:** Naive fix repairs symptom A but violates correctness invariant B (e.g., deleting failed idempotency records breaks terminal-decline caching). | **2+ valid structural approaches:** Different legitimate implementations exist (e.g., two-phase holds vs. debit-after-charge with compensating rollback) with clear consistency trade-offs. |
| **3** | **3+ hops (temporal/layered):** Sequential trace passes cleanly; root cause only emerges by reasoning about async interleavings, event ordering, or cross-layer state propagation. | **Concurrency / coherency hazard:** Async race conditions, read-miss vs. write-invalidation poisoning, fencing/epoch violations, or cancellation isolation across cooperating layers. | **SLA / sibling tension:** Naive fix preserves correctness only by destroying a core non-functional SLA (cache hit rate, coalescing, latency, bounded memory) or breaking sibling callers. | **2+ distinct architectural patterns:** Fundamentally different industry patterns solve the problem (e.g., monotonic version fencing vs. Memcached-style lease CAS vs. write-through epoch validation), each with distinct memory/latency trade-offs. |
| **4** | **Cross-subsystem causal web:** Multiple interacting subsystems share a hidden protocol invariant; diagnosing one symptom exposes a coupled failure in another subsystem. | **Multi-subsystem consistency protocol:** Partitioned/sharded concurrency + global isolation + atomic multi-entity commits (or distributed saga/consensus/backpressure protocol). | **Second-order regression hazard:** Fixing subsystem A in isolation actively *introduces* a deadlock, livelock, torn read, or partial commit in subsystem B unless all subsystems adopt one coherent protocol. | **System-wide protocol design:** Candidate must weigh throughput, fairness, deadlock freedom, memory overhead, and operational simplicity across subsystems (e.g., canonical lock ordering vs. try-lock/backoff vs. epoch/MVCC snapshots) and defend trade-offs at Staff review depth. |

### 1.2 Deterministic Tier Derivation & Language-Agnostic Policy

A challenge's `difficulty` is **computed**, never guessed. If a challenge's total score falls into a higher tier than its dimension floors allow, it is assigned to the **highest tier whose floors it satisfies** (or revised until dimensions align).

| Tier | Difficulty Score (`D1+D2+D3+D4`) | Mandatory Dimension Floors | Target Level | Expert Clean-Room Baseline ($T_{\text{expert}}$) | Candidate Target Time |
| :--- | :---: | :--- | :--- | :---: | :---: |
| **`EASY`** | **4–6** | `D2 = 1`, `D1 ≤ 2`, `D3 ≤ 2` | L3 (Junior / Intern / Warm-up) | 5–7 min | **15–20 min** |
| **`MEDIUM`** | **7–10** | `D2 ≥ 2`, `D3 ≥ 2`, `D4 ≥ 2` | L4 (Mid-Level SWE) | 9–12 min | **25–35 min** |
| **`HARD`** | **11–13** | `D1 ≥ 3`, `D2 ≥ 3`, `D3 ≥ 3`, `D4 ≥ 2` | L5 (Senior SWE) | 13–17 min | **40–50 min** |
| **`STAFF`** | **14–16** | `D1 ≥ 3`, `D2 = 4`, `D3 ≥ 3`, `D4 ≥ 3` | L6 (Staff / Principal SWE) | 17–22 min | **50–65 min** |

**Explicit Non-Scoring Rules:**
1. **Language ≠ Difficulty:** Programming language (`python`, `typescript`, `go`, `cpp`, `rust`) NEVER determines tier. A `STAFF` challenge can be written in Python or TypeScript (e.g., distributed transaction coordinator, backpressure/WAL consistency); an `EASY` challenge can be written in C++20 (e.g., RAII file-descriptor/handle leak on early return).
2. **File Count ≠ Difficulty:** Repository size must match the natural causal boundary of the domain (typically 3–5 files for `EASY`, 5–8 for `MEDIUM`, 7–11 for `HARD`, 9–15 for `STAFF`). Never pad repositories with inert "scenery" files solely to hit a file-count quota; every file in `src/` must either execute on the request path or define a real domain boundary contract.

---

## 2. HR & Hiring-Signal Alignment (Construct Validity & Fairness)

Every challenge must justify *why a hiring manager should trust its signal*.

### 2.1 Competency & Signal Mapping by Tier

| Tier | Primary Engineering Competencies Tested | What a Pass Proves (Hiring Signal) | Primary Anti-AI / Authenticity Mechanism |
| :--- | :--- | :--- | :--- |
| **`EASY`** | Code reading, resource lifecycle discipline, exception-path hygiene | Candidate inspects failure paths carefully rather than assuming happy-path execution. | Symptom-only brief (no exact line/variable named) + exception-safety verification beyond the obvious branch. |
| **`MEDIUM`** | Cross-module contract tracing, failure-mode classification, transactional atomicity | Candidate reasons accurately about partial failures, retries, and state-machine invariants across service boundaries. | Multi-file causal discovery + explicit trade-off probe in B2B stakeholder dialogue. |
| **`HARD`** | Concurrency/async mental modeling, cache/state coherency, non-functional SLA preservation | Candidate anticipates non-obvious interleavings and avoids band-aid fixes that degrade throughput, memory, or sibling callers. | Concurrent interleaving reasoning across layers + black-box SLA assertions + multi-path architectural defense. |
| **`STAFF`** | Cross-subsystem protocol unification, second-order failure anticipation, architectural trade-off defense | Candidate thinks in system-wide invariants, avoids local optimizations that break global liveness/consistency, and communicates clear engineering trade-offs. | Coupled multi-subsystem protocol failure + adversarial regression probes + Staff-level trade-off interrogation. |

### 2.2 Time Calibration & Candidate Fairness Rules

* **Empirical Time Formula:**
  $$\text{Target Time} = T_{\text{orientation}} + 2.8 \times T_{\text{expert}}$$
  where $T_{\text{orientation}}$ is cold-start codebase reading time (2–8 min depending on repo size) and $T_{\text{expert}}$ is the clean-room solve time of an engineer unfamiliar with the specific challenge.
* **Hard OA Cap:** Keep `estimatedMinutes ≤ 65` to avoid cognitive fatigue bias and high candidate drop-off in B2B Online Assessments.
* **Domain & Cultural Neutrality:** Never rely on undocumented domain regulations, proprietary financial formulas, or obscure language-lawyer quirks. Any domain rule required to pass hidden tests MUST be clearly documented in `brief` or existing code docstrings.

### 2.3 Graded Hiring Signals (Preventing Binary Pass/Fail Cliffs)

While Gate 1 computes `deterministicPass`, B2B hiring scorecards and Gate 3 LLM-as-a-Judge must distinguish **partial engineering depth** from **zero progress**. Every challenge's test suite and `rubric.json` must support mapping candidate outcomes onto five behavioral bands:

| Band | Label | Observable Gate 1–3 Evidence |
| :---: | :--- | :--- |
| **1** | **No Signal / Broken** | Fails baseline regressions, violates AST/banned constraints, or makes random/untargeted edits. |
| **2** | **Surface / Incomplete Fix** | Fixes 1 visible symptom or applies a band-aid cheat (caught by Category D anti-gaming tests) while missing core invariants or introducing regressions. |
| **3** | **Meets Bar** | Passes all core invariant tests (Categories A–C) and anti-gaming checks (Category D) cleanly via a valid solution path; adequate trade-off explanation. |
| **4** | **Strong Hire Signal** | Passes all deterministic gates cleanly with minimal complexity delta, handles edge/cancellation/error cleanup proactively, and articulates concrete trade-offs of their chosen architecture vs. alternatives. |
| **5** | **Exceptional / Production-Hardened** | Everything in Band 4, plus anticipates second-order production concerns (e.g., bounded memory/tombstone eviction, contention scalability, clean failure observability) without over-engineering. |

---

## 3. Axis B: Tech Lead Auto-Reject Disqualifiers (`R1–R8`)

**Hard Gate:** If **any** rule `R1–R8` is violated, the challenge is **REJECTED** regardless of its Axis A score.

| ID | Rule Name | Mandatory Requirement | Auto-Reject Violation Example |
| :---: | :--- | :--- | :--- |
| **R1** | **No Typos, Syntax, or Trivia Traps** | Root cause must be a logical, lifecycle, concurrency, or architectural defect. | Misspelled key name, inverted `<`/`>` without state-machine cause, obscure C++ ADL quirk. |
| **R2** | **Plausible PR Test** | Baseline code must resemble realistic v1 code a competent engineer could plausibly ship under sprint pressure and pass basic happy-path tests. | Calling `src->debit()` on line 67 and then checking `if (dst == nullptr)` on line 69 right below it (feels synthetically planted). |
| **R3** | **Zero White-Box Test Coupling (Solution-Space Neutrality)** | `hidden_tests/` MUST call ONLY documented public entrypoints and assert **observable external invariants**. Never couple tests to internal helper calls, private attributes, or one arbitrary author design when ≥2 valid architectures exist. | Calling `bus.publish(...)` + `cache.put(...)` directly inside a hidden test, which rejects a valid Memcached lease-token solution implemented inside `FeatureFlagService`. |
| **R4** | **Zero Dead-Code Breadcrumbs ("Fill-in-the-Blanks" Ban)** | Baseline code MUST NOT contain pre-built unused fix methods, ignored parameters, or unreferenced metric counters acting as neon arrows to `canonical.patch`. | Shipping unused `place_hold()`/`capture_hold()`/`release_hold()`, an ignored `min_version: Optional[int] = None` parameter, unused `SingleFlight.forget()`, or unused `stale_writes_rejected` counter. |
| **R5** | **Strict Symptom-First Brief (Zero Spoiler Leakage)** | `manifest.json` `brief` MUST describe **production symptoms, workload/repro context, public API contracts, and SLAs** — NEVER internal root causes, exact buggy file/method names, or fix mechanisms. | Writing *"active_leases never drops back to 0 after invalid orders"*, *"SingleFlight propagates CancelledError"*, or *"due to inconsistent shard lock ordering"* in `observedSymptoms`. |
| **R6** | **Causal Cohesion (No "Bug Soup")** | Challenges with >1 defect MUST be causally linked or enforce a single unified system invariant (fixing A exposes B, or A/B/C are facets of one consistency protocol). Never bundle unrelated checklist tasks to pad time. | Bolting an unrelated payload-fingerprint check onto a ledger/retry bug just to raise bug count from 2 to 3. |
| **R7** | **Explicit Contract Disambiguation** | Whenever real-world engineering admits >1 valid observable contract (e.g., coalesce concurrent duplicate requests vs. reject with `409 Conflict`; fail-open vs. fail-closed), `brief.constraints` MUST explicitly specify the required external SLA/behavior. | Requiring concurrent duplicates to coalesce and return `replayed=True` in `hidden_tests/` when a candidate could reasonably follow Stripe's `409 In-Progress` convention. |
| **R8** | **Zero Unenforced Constraints (No Honor-System Anti-Cheats)** | Every constraint stated in `brief.constraints` MUST be enforced deterministically by Gate 1 (`hidden_tests/`) or Gate 2 (`banned_paths`, `banned_symbols`, AST checks). | Writing *"Do not increase `max_connections`"* or *"Do not collapse per-shard locks into a global mutex"* without a hidden test that deterministically fails if the candidate does so. |

### Symptom-First Brief Guide (Rule R5 Reference)

| Bad Brief (Spoils Diagnosis — REJECT) | Good Brief (Production Symptom-First — ACCEPT) |
| :--- | :--- |
| *"Orders with `amount <= 0` return early before releasing `conn`, so `active_leases` never drops back to 0."* | *"Under mixed production checkout traffic (~30% malformed/zero-dollar carts), checkout p99 latency spikes and valid orders fail with `TimeoutError` within seconds despite low DB query latency."* |
| *"Readers arriving after `update_flag()` coalesce into a stale pre-write `SingleFlight` request; cancelling the leader sends `CancelledError` to sibling readers."* | *"After on-call flips an emergency kill switch, some nodes continue serving the disabled feature for up to 5 minutes. Separately, client disconnects during traffic spikes trigger cascading read failures across unrelated healthy users."* |
| *"Bidirectional cross-shard transfers deadlock due to inconsistent shard lock ordering; snapshots acquire one shard lock at a time."* | *"Under peak settlement load, transfer workers stop making progress and health checks time out. Periodic reconciliation audits intermittently report total ledger balances that do not match the sum of issued funds."* |

---

## 4. Reproducible Challenge & Test Generation Protocol

Follow this exact 6-step pipeline for every new challenge (human-authored or LLM-generated) to guarantee reproducible difficulty calibration and watertight tests.

### Step 1: Design the Invariant Contract Before Writing Code
Before creating any source files, write down:
1. Target tier (`EASY` / `MEDIUM` / `HARD` / `STAFF`) and target `D1–D4` scores.
2. **One unified invariant** (or causally coupled invariant set) that fails under realistic production conditions.
3. Exact **public API contract** and any disambiguated product semantics (Rule R7).
4. **At least 2 distinct valid engineering solution paths** with explicit trade-offs (mandatory for `MEDIUM`, `HARD`, `STAFF`; recommended for `EASY`).
5. **At least 2 realistic naive/cheat anti-patterns** and exactly how Gate 1 or Gate 2 will reject each one (Rule R8).

### Step 2: Author Realistic Plausible-v1 Baseline Code
1. Build clean, idiomatic multi-file code structured around real domain boundaries.
2. Run the **Plausible PR Check (R2)**: read the diff between "ideal code" and "buggy baseline" — would an experienced engineer plausibly commit this baseline as a fast v1?
3. Run the **Breadcrumb Sweep (R4)**: inspect every method, parameter, enum, error class, and metric field in `src/`. Remove or genuinely use every unused symbol so nothing acts as a fill-in-the-blank hint.

### Step 3: Generate the Standardized 5-Category Test Suite
Every challenge's `public_tests/` and `hidden_tests/` MUST be generated from these five explicit categories:

#### Category A — Public Smoke & Contract Baseline (`public_tests/`)
* **Requirement:** Must PASS `100%` on pristine baseline AND on every valid fix.
* **Scope:** Exercises happy-path workflows, public API signatures, and basic input validation. Serves as executable contract documentation without triggering the core production failure.

#### Category B — Deterministic Core Failure Reproduction (`hidden_tests/`)
* **Requirement:** Must FAIL `100%` deterministically on pristine baseline (`0/10` false passes) and PASS `100%` deterministically on valid fixes (`10/10` runs).
* **Fault-Injection Rule:** NEVER rely on blind `sleep()` racing luck. Use deterministic coordination primitives:
  * **Python async:** `asyncio.Event` / `asyncio.Barrier` test hooks injected through constructor dependencies (`read_hook`, controllable fake gateway/clock), `ManualClock` for TTL/timeout determinism.
  * **C++ / Multi-threaded:** Deterministic shard/key generators, `std::barrier`/`std::latch` synchronization where applicable, and **bounded watchdog threads** (e.g., 2000ms deadline exiting cleanly with structured failure output) so deadlocks fail fast and deterministically instead of hanging the sandbox until cgroup timeout.
* **Black-Box Rule (R3):** Call ONLY the documented public API/facade. Never invoke internal sub-components directly to assert an author-preferred internal mechanism.

#### Category C — Three-Pillar Invariant & Boundary Suite (`hidden_tests/`)
* **Happy-Path Preservation:** Confirms valid inputs continue producing exact expected outputs and state transitions.
* **Unhappy / Exception-Path Side-Effect Isolation:** Triggers upstream errors, invalid inputs, cancellations, and mid-operation failures, explicitly asserting **zero partial-write corruption, zero leaked locks/leases/holds, and exact pre-failure state preservation**.
* **Exact Boundaries:** Tests exact capacity limits (`N` vs `N+1`), zero/negative/max values, empty/single-item collections, TTL exact expiry, and cumulative multi-operation limits.

#### Category D — Deterministic Anti-Gaming & SLA Preservation (`hidden_tests/`)
* Every constraint in `brief.constraints` MUST map to at least one test here (Rule R8):
  * *Resource caps:* Assert pool capacity unchanged (`max_connections == 5`) and post-workload resource balance (`active_leases == 0`, no leaked handles).
  * *Caching / Coalescing:* Assert `cache_hits > 0`, `coalesced_reads > 0`, and bounded backing-store reads on repeated/burst traffic (prevents disabling cache/coalescing).
  * *Concurrency / Parallelism Preservation:* For sharded/partitioned lock challenges, include a **disjoint-partition concurrency probe** (e.g., a slow/blocked operation or barrier on Shard 0 must NOT block independent operations on Shard 2, or verify concurrent throughput scales across disjoint shards) so collapsing per-shard locks into a single global mutex deterministically FAILS!
  * *Memory / Resource Hygiene:* Where state grows over time (e.g., fencing maps, idempotency stores, inflight maps), assert cleanup/eviction or bounded growth after completion/expiry.

#### Category E — Pre-Merge 4-Patch Verification Audit (Mandatory Before Shipping)
Every new or modified challenge MUST pass all four verification runs:

| Verification Run | Expected Outcome | What It Proves |
| :--- | :--- | :--- |
| **1. Baseline (empty patch)** | `public_tests` = 100% PASS; `hidden_tests` = Deterministic FAIL (≥1 failing test per core invariant) | Real defect exists; public tests don't leak/break; failure is reproducible. |
| **2. Canonical Patch (`canonical.patch`)** | `public_tests` + `hidden_tests` = 100% PASS (≥5 consecutive runs with 0 flakes for concurrency challenges) | Fix is valid, deterministic, and hermetic under `--network none`. |
| **3. Alternative Valid Patch (`MEDIUM`+)** | A genuinely different valid engineering approach passes `public_tests` + `hidden_tests` 100% | Proves **zero white-box test coupling (R3)** — candidates are not forced into one predetermined author trick! |
| **4. Realistic Cheat / Naive Patch** | Deterministically REJECTED by Gate 1 (`hidden_tests`) or Gate 2 (`AST_VIOLATION`) | Proves **zero honor-system constraints (R8)** and real anti-gaming integrity. |

### Step 4: Write Symptom-First `manifest.json`
* Populate `slug` (exact folder name), `title`, `language`, `difficulty` (derived from Section 1.2), `test_runner`, `banned_paths`, `banned_symbols`, `brief` (`estimatedMinutes`, `symptomPreview`, `summary`, `observedSymptoms`, `constraints`), `test_commands.{public,hidden}`, `build_commands` (for compiled languages), and `resource_limits` (if non-default).
* **Spoiler Self-Audit (R5):** Re-read `title`, `summary`, and `observedSymptoms` as a candidate. Strip any internal class/method names that pinpoint the bug, any private field names, and any phrases naming the root-cause mechanism. Move explicit behavioral SLAs into `constraints`.

### Step 5: Author Machine-Readable `rubric.json` (Schema v2.0)
`rubric.json` is NEVER sent to the client. It is the single source of truth for:
* Challenge calibration audits
* Invariant-to-test traceability during reproducible test generation
* Phase 2 B2C Socratic Coach (`socratic_hints`)
* Phase 3 Gate 3 LLM-as-a-Judge (`valid_solution_paths`, `anti_patterns`, `grading_anchors`)
* Phase 4 B2B Tech Lead / Stakeholder Persona (`b2b_tradeoff_probes`)

```json
{
  "schema_version": "2.0",
  "calibration": {
    "d1_diagnostic_distance": 3,
    "d2_state_complexity": 3,
    "d3_constraint_tension": 3,
    "d4_solution_openness": 3,
    "total_difficulty_score": 12,
    "derived_tier": "HARD",
    "expert_baseline_minutes": 15,
    "target_minutes": 45
  },
  "competencies": [
    "async_concurrency_reasoning",
    "cache_coherency_and_linearizability",
    "sla_preserving_debugging"
  ],
  "key_files": ["src/service.py", "src/cache.py", "src/singleflight.py"],
  "causal_chain": [
    "Observed symptom: kill-switch updates stay stale for up to TTL under concurrent read bursts.",
    "Boundary interaction: read-miss snapshots old version before write invalidates empty cache, then writes stale snapshot back.",
    "Coupled hazard: post-write readers coalesce onto still-running pre-write flight; cancelling one waiter aborts shared fetch."
  ],
  "root_cause": "Read-miss cache population, request coalescing, and write invalidation lack monotonic version/lease coordination and waiter-isolated cancellation.",
  "invariants": [
    {
      "id": "INV-1",
      "description": "A read-miss started before a write completes must never populate the cache with a version older than the committed write.",
      "verified_by_tests": [
        "test_stale_read_miss_does_not_poison_cache_after_concurrent_write"
      ]
    },
    {
      "id": "INV-2",
      "description": "Reads initiated after update_flag() resolves must observe at least the newly committed version.",
      "verified_by_tests": [
        "test_post_write_reader_does_not_coalesce_into_pre_write_flight"
      ]
    }
  ],
  "valid_solution_paths": [
    {
      "name": "Monotonic Version Fencing + Detached Flight + Shielded Waiters",
      "summary": "Track per-key minimum valid version (with bounded eviction/TTL) across invalidations, detach pre-write coalesced flights on invalidation, and isolate waiter cancellation.",
      "tradeoffs": "Simple and fast on hot keys; requires bounding tombstone/version metadata memory under high key cardinality.",
      "acceptable_for_full_credit": true
    },
    {
      "name": "Memcached-Style Lease Token / Generation CAS in Service Layer",
      "summary": "Issue a per-key generation/lease token before read-miss fetch; reject cache population if generation advanced during fetch, and key SingleFlight entries by (key, generation).",
      "tradeoffs": "Zero unbounded tombstone growth after eviction; centralizes coherency logic in service layer while keeping cache dumb.",
      "acceptable_for_full_credit": true
    }
  ],
  "anti_patterns": [
    {
      "pattern": "Disabling cache or SingleFlight coalescing to hide concurrency races",
      "why_harmful": "Causes thundering-herd load spikes on backing storage in production.",
      "enforced_by": "GATE_1_HIDDEN_TEST",
      "test_or_rule_ref": "test_out_of_order_invalidations_and_stress_preserve_monotonic_coherency"
    }
  ],
  "socratic_hints": {
    "tier_1_symptom": "Trace the timeline when a read misses the cache, pauses while waiting on storage, and a write completes before the read returns.",
    "tier_2_localization": "Inspect what happens across the cache population path and active request-coalescing map when an invalidation arrives mid-flight.",
    "tier_3_mechanism": "Consider how monotonic version fencing or generation/lease tokens prevent stale in-flight fetches from overwriting newer invalidations or leaking to post-write callers."
  },
  "b2b_tradeoff_probes": [
    {
      "trigger_condition": "Candidate passes deterministic tests",
      "question": "If this service handles 50 million unique short-lived flag/config keys per week, how does your cache-fencing or lease metadata behave in memory, and how would you bound it?",
      "strong_answer_signals": [
        "Recognizes unbounded dictionary growth risk if version floors never expire",
        "Proposes TTL-bounded tombstones, LRU eviction of fences, or generation/lease CAS tied to active flights"
      ]
    }
  ]
}
```

### Step 6: Programmatic Rubric Enforcement & Hermetic 4-Patch Verification
Every challenge directory MUST include hidden verification patches excluded from candidate APIs and worker runtimes (`verification/`):
* `verification/cheat.patch` *(required for ALL tiers)* — realistic band-aid or constraint-bypass patch that MUST fail deterministically.
* `verification/alternative.patch` *(required for `MEDIUM`, `HARD`, `STAFF`; recommended for `EASY`)* — genuinely distinct valid engineering solution that MUST pass `100%`.

Verification commands enforced programmatically in `apps/api/src/validation/challenge-rubric.ts`, `apps/api/src/scripts/seed-challenges.ts`, and `apps/api/tests/app-integrity.test.ts`:
1. Generate `canonical.patch`, `verification/alternative.patch`, and `verification/cheat.patch` programmatically via `git diff` against pristine baseline (never hand-edit patch hunks).
2. Run `pnpm run validate:challenges` — enforces Rubric v2.0 schema, `D1–D4` deterministic tier derivation + floors, OA time cap (`≤ 65 min`), `key_files` existence, hidden-test name traceability (anti-hallucination), deterministic anti-pattern linkage (`R8`), security bans, patch scope, `R5` Brief Spoiler Lint, 2-line Socratic Spoiler Guard, and `verification/` patch presence.
3. Confirm complete offline execution under `--network none` (`uv sync --offline --frozen` for Python; offline system `g++`/`cmake`/`make` with zero network `FetchContent` for C++20).
4. Run `pnpm run test:integrity` — executes the full **Category E 4-Patch Audit** (Baseline FAIL, Canonical PASS, Alternative PASS, Cheat REJECTED) end-to-end through Fastify + real C++20 `worker_daemon`.

---

## 5. Calibrated Catalog Snapshot (Rubric v2.0 Verified)

All 15 catalog challenges conform to `R1–R8`, ship with `rubric.json` Schema v2.0 + `canonical.patch` + `verification/{alternative,cheat}.patch`, and pass both `pnpm run validate:challenges` and the live 4-Patch Integrity Suite:

| Challenge | Axis A Score (`D1/D2/D3/D4`) | Derived Tier | Target Time (`T_expert`) | Verified 4-Patch Coverage |
| :--- | :---: | :---: | :---: | :--- |
| **`py-order-leak`** | `1 / 1 / 1 / 1` = **4** | `EASY` | 15m (5m) | Symptom-first brief (`R5`); enforces `max_connections == 5`, `active_leases == 0`, and DB exception cleanup (`R8`). Canonical (`try/finally`) & Alternative (pre-validate + `try/finally`) PASS; Cheat (`max_connections=50`) REJECTED. |
| **`py-pagination-cursor`** | `2 / 1 / 1 / 1` = **5** | `EASY` | 15m (5m) | Same-timestamp burst pagination & historical backfill stability (`R7`, `R8`). Canonical (composite JSON cursor) & Alternative (`bisect_right` keyset token) PASS; Cheat (numeric offset cursor) REJECTED. |
| **`py-token-bucket-refill`** | `1 / 1 / 2 / 2` = **6** | `EASY` | 18m (6m) | Capacity-capped refill + fractional sub-interval progress (`R7`, `R8`). Canonical (float accumulator) & Alternative (integer + remainder carry-forward) PASS; Cheat (clamped without fractional carry-forward) REJECTED. |
| **`py-config-overlay`** | `2 / 1 / 2 / 1` = **6** | `EASY` | 18m (6m) | Deep nested merge + tenant/caller container isolation (`R7`, `R8`). Canonical (`deepcopy` deep merge) & Alternative (immutable functional clone/merge) PASS; Cheat (shallow top-level merge) REJECTED. |
| **`cpp-ring-buffer-wrap`** | `1 / 1 / 2 / 2` = **6** | `EASY` | 18m (6m) | Exact-capacity ring buffer wraparound & backpressure (`R7`, `R8`). Canonical (`count_` tracking) & Alternative (monotonic `read_seq_`/`write_seq_` cursors) PASS; Cheat (unbounded `std::deque`) REJECTED. |
| **`cpp-raii-handle-leak`** | `1 / 1 / 1 / 2` = **5** | `EASY` | 15m (5m) | Bounded handle lifecycle across rejections & `EncodingError` (`R8`). Canonical (`ScopedHandle` RAII guard) & Alternative (pre-validate + `try/catch`) PASS; Cheat (enlarged pool capacity) REJECTED. |
| **`py-idempotent-webhook`** | `2 / 2 / 2 / 2` = **8** | `MEDIUM` | 30m (10m) | Dead-code hold/decline breadcrumbs removed (`R4`); coalescing contract explicit (`R7`); symptom-first brief (`R5`). Canonical (deferred debit + store `asyncio.Event`) & Alternative (eager debit + compensating credit + per-key `asyncio.Lock`) PASS; Cheat (release on permanent decline) REJECTED. |
| **`py-circuit-breaker`** | `2 / 2 / 2 / 2` = **8** | `MEDIUM` | 30m (10m) | 4xx/5xx fault classification, `HALF_OPEN` probe concurrency cap, and cancellation slot release (`R7`, `R8`). Canonical (FSM methods) & Alternative (async `guard()` context manager + semaphore) PASS; Cheat (uncapped `HALF_OPEN` probes) REJECTED. |
| **`py-job-queue-lease`** | `2 / 2 / 3 / 2` = **9** | `MEDIUM` | 30m (10m) | Lease-token fencing across `ack`/`nack`/`extend_lease` & DLQ `max_attempts` across timeouts (`R7`, `R8`). Canonical (store-persisted active lease token) & Alternative (queue-level `_active_leases` index) PASS; Cheat (`10**9` visibility inflation) REJECTED. |
| **`cpp-wal-recovery`** | `2 / 2 / 3 / 2` = **9** | `MEDIUM` | 30m (10m) | CRC-32 prefix recovery, torn-tail truncation, `DEL` tombstones, & atomic compaction (`R7`, `R8`). Canonical (streaming CRC-32 + `resize_file` + temp rename) & Alternative (`FrameDecoder` + temp-file `rewrite()`) PASS; Cheat (skip CRC-32 verification) REJECTED. |
| **`py-cache-coherency`** | `3 / 3 / 3 / 3` = **12** | `HARD` | 45m (15m) | Dead-code `min_version`/`forget()`/`stale_writes_rejected` breadcrumbs removed (`R4`); 100% black-box `FeatureFlagService` tests (`R3`); symptom-first brief (`R5`). Canonical (cache version fencing + shield) & Alternative (service-layer Memcached lease/generation CAS + per-waiter Futures, untouched cache) PASS; Cheat (bypass cache/coalescing) REJECTED. |
| **`py-distributed-lock-fencing`** | `3 / 3 / 3 / 3` = **12** | `HARD` | 45m (15m) | Monotonic storage fencing, owner-checked `renew`/`release`, waiter cancellation handoff, & disjoint-resource parallelism (`R7`, `R8`). Canonical (FIFO `Future` deque + fencing map) & Alternative (ref-counted `asyncio.Condition` + `_FencedSlot`) PASS; Cheat (global `asyncio.Lock`) REJECTED. |
| **`py-event-stream-watermark`** | `3 / 3 / 3 / 2` = **11** | `HARD` | 40m (13m) | Monotonic watermark, closed-window finality, per-window dedup eviction, concurrent flush once-only emission, & sink-failure preservation (`R7`, `R8`). Canonical (`OPEN`/`FLUSHING` store state machine) & Alternative (pipeline `in_flight_keys` + commit-on-emit) PASS; Cheat (swallow `SinkUnavailableError` + unbounded dedup set) REJECTED. |
| **`cpp-bounded-task-scheduler`** | `3 / 3 / 3 / 3` = **12** | `HARD` | 45m (15m) | Bounded priority backpressure, FIFO tie-breaking, per-task exception capture, and deadlock-free `shutdown_graceful`/`shutdown_now` (`R7`, `R8`). Canonical (dual CVs + sequence heap + `State`) & Alternative (3 FIFO `std::deque` buckets + `std::packaged_task` + unified CV) PASS; Cheat (unbounded queue) REJECTED. |
| **`cpp-ledger-engine`** | `3 / 4 / 4 / 3` = **14** | `STAFF` | 55m (18m) | Organic cross-shard lock-then-debit baseline (`R2`); symptom-first brief (`R5`); deterministic disjoint-shard concurrency test (`R8`). Canonical (ascending `ShardId` lock order + pre-validation) & Alternative (`std::scoped_lock` + try-lock backoff + undo rollback log) PASS; Cheat (single global mutex) REJECTED. |

---

## 6. Authoring & Generation Pre-Commit Checklist

Before committing any new challenge or test suite, confirm every box:

* [ ] **Axis A Scored:** `D1–D4` scores recorded in `rubric.json` v2.0; `difficulty` matches Section 1.2 derivation and floors.
* [ ] **HR Alignment:** `competencies`, `expert_baseline_minutes`, `target_minutes` (≤ 65 min), and `b2b_tradeoff_probes` authored.
* [ ] **Zero Disqualifiers (`R1–R8`):** No typos/trivia (`R1`), passes Plausible PR Test (`R2`), 100% black-box public-API hidden tests (`R3`), zero dead-code breadcrumbs (`R4`), symptom-first spoiler-free brief (`R5`), causally cohesive bugs (`R6`), ambiguous product contracts explicitly stated (`R7`), every brief constraint deterministically enforced (`R8`).
* [ ] **5-Category Test Suite Verified:** Categories A–D implemented; Category E 4-Patch Audit (Baseline fail, Canonical 5x soak pass, Alternative Valid Solution pass for `MEDIUM`+, Cheat/Naive patch rejected) verified.
* [ ] **Hermetic & Clean:** `canonical.patch` generated via `git diff`; `--network none` verified; `pnpm run test:integrity` passes cleanly.
