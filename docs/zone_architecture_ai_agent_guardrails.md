# CodeForge Development Guardrails: Zone A (Human Core) vs. Zone B (Agent Plumbing)

This document establishes the collaboration contract and engineering guardrails between the **Human Engineer (Luan / Dave)** and the **AI Assistant (Antigravity)**.

The goal is to eliminate the *"human-as-a-clipboard-proxy"* failure mode. In complex systems engineering (C++20 sandboxes, Linux cgroups v2, tree-sitter AST diffing, LangGraph Socratic orchestration), delegating core architectural and algorithmic logic to an AI erodes the engineer's deep mastery of the codebase. Therefore, all engineering work in CodeForge is strictly partitioned into **Zone A** and **Zone B**.

---

## 1. Zone Definitions

```
┌────────────────────────────────────────────────────────────────────────┐
│                   ZONE A: HUMAN OWNERSHIP & CORE LOGIC                 │
│                 (Engineered by Human, Advised by Agent)                │
│                                                                        │
│  • Core algorithms, execution invariants, and security logic           │
│  • C++20 Sandbox Supervisor (cgroups v2, wait4/rusage profiling)       │
│  • RAII WorkspaceTransaction implementation (patch validation & reset) │
│  • Native tree-sitter AST structural differ & comment stripper         │
│  • LangGraph Socratic coach graph & spoiler-guard post-processor       │
│  • High-throughput telemetry write-behind & sequence barrier logic     │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │ Boundaries & Contracts
                                    │ (shared types, headers, schemas)
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│                  ZONE B: AGENT AUTOMATION & PLUMBING                   │
│                (Fully Delegated to AI Implementation)                  │
│                                                                        │
│  • Monorepo boilerplate (package.json, pnpm-workspace, tsconfig)       │
│  • CMakeLists.txt setup, FetchContent dependency declarations          │
│  • Header skeletons & interface definitions (*.hpp, shared-types)      │
│  • Docker Compose, Dockerfiles, and local container infra              │
│  • Database schemas & Prisma migration scaffolding                    │
│  • Seed challenge fixtures, test harnesses, and mock data              │
│  • CI/CD workflows (.github/workflows/ci.yml) and tracking docs        │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Zone Comparison Matrix

| Dimension | Zone A (Human Core Logic) | Zone B (Agent Plumbing & Glue) |
| :--- | :--- | :--- |
| **Primary Author** | **Human Engineer (Dave / Luan)** | **AI Assistant (Antigravity)** |
| **Objective** | Deep learning, systems mastery, architectural intent, security. | Elimination of mechanical boilerplate, high-velocity scaffolding. |
| **Agent Role** | **Socratic Advisor / Reviewer**. Never autonomous author. | **Autonomous Implementer**. Executes end-to-end boilerplate work. |
| **Typical Files** | `services/cpp-worker/src/workspace_transaction.cpp`<br>`services/cpp-worker/src/cgroup_supervisor.cpp`<br>`services/cpp-worker/src/ast_differ.cpp`<br>`services/ai-engine/src/socratic_graph.py`<br>`apps/api/src/services/telemetry_flusher.ts` | `packages/shared-types/src/*`<br>`apps/api/prisma/schema.prisma`<br>`services/cpp-worker/CMakeLists.txt`<br>`services/cpp-worker/include/*.hpp`<br>`docker-compose.yml`<br>`challenges/*`<br>`.github/workflows/*` |
| **Agent Action on Delegation** | **FLAG & CONFIRM**. Warn user that task is Zone A. Minimal recommendations. | **EXECUTE**. Generate, test, verify, and commit directly. |

---

## 3. Zone A Guardrails & Operating Protocols

### Scope
1. **Critical Systems Logic:** Kernel sandboxing, cgroups v2 resource capping, `wait4` process profiling, seccomp filters.
2. **Security & Invariants:** Patch path traversal validation, banned path modification checks, atomic RAII workspace resets.
3. **AST Diffing & Sanitization:** Tree-sitter C API integration, AST node comparison, comment and string literal stripping.
4. **AI Coach Logic:** Root-Cause Graph traversal, progressive hint unlocking, 2-line spoiler guard regex/AST interceptor.
5. **Core State Ingestion:** Sequence barrier consistency, batch flushing logic from Redis Streams to PostgreSQL.

### Mandatory Agent Rules for Zone A
* **Rule A1 (Flag Delegation):** If the user asks the agent to implement, code, or solve a Zone A problem, the agent **MUST explicitly notify the user**:
  > *"Notice: This task touches Zone A (Human Core Logic). Per your guardrails, this is reserved for self-implementation to build your systems engineering skills and ensure total codebase mastery. Would you like conceptual guidance, API references, or edge-case reviews instead of full code generation?"*
* **Rule A2 (Minimal Guidance):** When assisting in Zone A, provide high-level design trade-offs, standard library references, architectural gotchas, or Socratic questions. Do not generate large drop-in code blocks.
* **Rule A3 (Preserve Human Code):** Never rewrite, refactor, or delete Zone A implementation code unless specifically instructed with explicit confirmation.

---

## 4. Zone B Guardrails & Operating Protocols

### Scope
1. **Monorepo & Package Plumbing:** Scaffolding directories, `package.json`, pnpm workspaces, `tsconfig.json`, `.gitignore`.
2. **Build Configurations:** CMakeLists files, FetchContent targets, Ninja build setups.
3. **Data Contracts & Interfaces:** Shared TypeScript interfaces (`@codeforge/shared-types`), C++ header declarations (`.hpp`), Prisma schemas.
4. **Infrastructure & Environment:** Docker Compose files, Dockerfiles, toolchain installation scripts (`pnpm`, `uv`, `node`, `cmake`).
5. **Fixtures & Test Suites:** Authoring seed challenge repositories, synthetic tests, manifests, and canonical patch diffs.
6. **DevOps & Tracking:** CI/CD YAML configurations, development logs, template updates.

### Mandatory Agent Rules for Zone B
* **Rule B1 (Autonomous Execution):** The agent should execute Zone B tasks independently, thoroughly, and with zero bugs.
* **Rule B2 (End-to-End Verification):** Always verify builds, types, and test suites after scaffolding Zone B items.
* **Rule B3 (Never Cross Boundaries):** Zone B setup must never mock, stub out, or casually implement Zone A logic under the guise of "boilerplate." Place declarations in headers/schemas, but leave implementation files for Zone A.

---

## 5. Development Tracking & Documentation Protocol

For every entry in `docs/dev_tracking/`:
1. The **Metadata** section must explicitly designate the session target zone:
   * `[Zone A: Human Core]`
   * `[Zone B: Agent Plumbing]`
   * `[Cross-Zone Contract]`
2. Every task in **Process Logs** and **Immediate Next Steps** checklists must be prefixed with its zone tag:
   * `[Zone A]` for core algorithmic/systems logic implemented by the user.
   * `[Zone B]` for boilerplate, configs, schemas, fixtures, and CI handled by the agent.
