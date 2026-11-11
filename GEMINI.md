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
* **Resumption Protocol:** When instructed to start or resume from a specific dev-tracking document, always inspect the checklist to find the **first incomplete task (`[ ]`)** and resume execution directly from that task.
