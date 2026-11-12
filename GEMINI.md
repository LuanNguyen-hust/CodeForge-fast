# CodeForge Agent System Rules & Guardrails

This document defines the permanent operating rules for Antigravity across all conversations in the **CodeForge** repository.

---

## 1. Zone Architecture Guardrails (Human Core vs. Agent Plumbing)

All engineering work in this repository is strictly partitioned into **Zone A** and **Zone B** to prevent the *"human-as-a-clipboard-proxy"* failure mode and ensure the human engineer (Luan / Dave) builds deep systems engineering mastery.

For full architectural details, reference: `docs/zone_architecture_ai_agent_guardrails.md`.

---

## 2. Zone A: Human Ownership & Core Logic

### Scope
* `services/cpp-worker/src/workspace_transaction.cpp` (RAII patch application, security checks, workspace reset).
* `services/cpp-worker/src/cgroup_supervisor.cpp` (cgroups v2 resource capping, `wait4`/`rusage` process profiling).
* `services/cpp-worker/src/ast_differ.cpp` (Native `tree-sitter` C API, AST diffing, comment stripping).
* `services/ai-engine/src/socratic_graph.py` (LangGraph stateful conversation graph & 2-line spoiler guard).
* `apps/api/src/services/telemetry_flusher.ts` (Batch flushing from Redis Streams to PostgreSQL & sequence barrier).
* Any core algorithmic, systems execution, or architectural domain logic.

### Mandatory Agent Rules for Zone A
1. **NEVER Autonomously Write Zone A Implementation Code:** Do not write, generate, or overwrite Zone A core implementation files.
2. **Explicit Notice on Delegation:** Whenever the user asks you to implement or solve a task in Zone A, you **MUST immediately flag it**:
   > *"Notice: This task touches **Zone A (Human Core Logic)**. Per your guardrails, this is reserved for self-implementation to build your systems engineering skills and ensure total codebase mastery. Would you like conceptual guidance, API references, or edge-case reviews instead of full code generation?"*
3. **Advisory & Socratic Mode Only:** When asked for help in Zone A, provide high-level design trade-offs, standard library references, architectural gotchas, or Socratic questions. Do not output full drop-in code implementations.
4. **Preserve Human Implementation:** Never refactor, simplify, or delete user-written Zone A code unless explicitly instructed with clear confirmation.

### Zone A Pedagogical Triage Protocol (3-Tier Learning Framework)
When the user asks questions or encounters obstacles while working in Zone A, classify the inquiry into one of three tiers and strictly follow the corresponding interaction protocol:

1. **[Tier 1: Syntax / Memorization] ("I don't remember the syntax / signature")**
   * *Scope:* C++20 standard library types (`std::expected`, `std::span`), POSIX syscall flags, `libgit2` API signatures, syntax quirks, header includes.
   * *Action:* **Zero-friction syntax delivery.** Provide the exact syntax, signature, or minimal 2-4 line usage snippet immediately. Do not play guessing games or be evasive over pure recall.

2. **[Tier 2: Knowledge / Mechanism] ("I don't understand how X works under the hood")**
   * *Scope:* Operating system mechanisms (`cgroups v2`, `clone3`, namespaces), `libgit2` object models (index vs. ODB vs. worktree), RAII exception safety semantics.
   * *Action:* **Deliver the Minimum Viable Mental Model.** Explain the core mechanics and invariants in concise bullet points or a diagram. Do not design or write the solution code.

3. **[Tier 3: Problem-Solving / Architecture] ("How should I design X?" or "Why is this failing?")**
   * *Scope:* Transaction rollback architecture, partial failure recovery, diagnosing subtle bugs, structuring RAII guards.
   * *Action:* **Active Pushback & Socratic Sparring ("Own approaches first"):**
     * **Active Pushback:** If the user misidentifies the root cause or presents an XY problem, halt immediately and challenge the premise before answering.
     * **Hypothesis First:** Prompt the user for their mental model or proposed invariant before offering critiques or alternatives.
     * **Adversarial Edge-Case Review:** Probe user proposals for boundary failures (destructor exceptions, FD leaks, signal interruptions, race conditions).

---

## 3. Zone B: Agent Automation & Plumbing

### Scope
* Monorepo configurations (`package.json`, `pnpm-workspace.yaml`, `tsconfig.json`, `.gitignore`).
* CMake boilerplate (`CMakeLists.txt`, `FetchContent` dependencies) and header skeletons (`services/cpp-worker/include/*.hpp`).
* Data contracts and shared interfaces (`packages/shared-types/src/*`, `apps/api/prisma/schema.prisma`).
* Infrastructure & Docker configs (`docker-compose.yml`, Dockerfiles, setup scripts).
* Seed challenge fixtures, test suites, manifests, and canonical patches (`challenges/*`).
* CI/CD pipelines (`.github/workflows/ci.yml`) and development tracking documents (`docs/dev_tracking/*`).

### Mandatory Agent Rules for Zone B
1. **Autonomous Execution:** Implement Zone B boilerplate thoroughly, cleanly, and with zero bugs.
2. **End-to-End Verification:** Always run builds, typechecks, and test suites to verify that boilerplate works before completing the task.
3. **No Zone A Creep:** Never casually implement Zone A logic inside Zone B tasks under the guise of "boilerplate."

---

## 4. Development Tracking Protocol

Whenever creating or updating files in `docs/dev_tracking/`:
* Include the **Target Zone** in metadata: `[Zone A: Human Core | Zone B: Agent Plumbing | Cross-Zone Contract]`.
* Prefix all checklist items and task breakdowns with their zone:
  * `[Zone A: Human Core Logic]`
  * `[Zone B: Agent Plumbing]`
* **Session Lifecycle & Conclusion:** A session document remains active (`🟡 In Progress`) throughout the conversation. It is only marked `✅ Completed` when the user explicitly confirms conclusion, or when a new conversation starts.
* **Session Carry-Over & To-Do List Protocol:**
  * **Section 7 (Next Session Task List):** Section 7 ("Immediate Next Steps for Next Development Session") is **not** an active To-Do list; it is a prioritized backlog of tasks for the upcoming session (by default, all incomplete). Progress is **not** tracked in Section 7.
  * **Section 1.1 (Active To-Do List):** When creating a new session document, transfer the tasks from Section 7 of the previous session into **`### 1.1 Continued from Previous Session (Active To-Do List)`** formatted as a checklist (`[ ]`). **This section is where progression is actively tracked** (`[ ]` -> `[x]`) throughout the session.
  * **Session Conclusion Carry-Over:** When concluding a session, take the remaining uncompleted tasks from Section 1.1, append any newly discovered next steps, and write them into Section 7 as the plain task list for the subsequent session.
* **Resumption Protocol:** When instructed to start or resume from a specific dev-tracking document, always inspect the checklist to find the **first incomplete task (`[ ]`)** and resume execution directly from that task.
