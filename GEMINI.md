# CodeForge-fast Agent Operating Rules

This document defines the operating rules for Antigravity across all conversations in the **CodeForge-fast** repository.

---

## 1. Fast-Track Autonomous Engineering Mode

This repository (`CodeForge-fast`) is a dedicated fast-track duplicate of **CodeForge** focused on shipping a complete, deployable end-to-end product quickly.

* The agent is authorized to **autonomously design, implement, refactor, and test all files** across the entire codebase, including core modules:
  * `services/cpp-worker/src/workspace_transaction.cpp`
  * `services/cpp-worker/src/cgroup_supervisor.cpp`
  * `services/cpp-worker/src/ast_differ.cpp`
  * `services/ai-engine/src/socratic_graph.py`
  * `apps/api/src/services/telemetry_flusher.ts`
  * Any other algorithmic, systems execution, or architectural domain logic.
* **Keep `CodeForge` isolated:** Never modify or push to the separate hand-coded learning repository (`/home/dave/CodeForge` / `LuanNguyen-hust/CodeForge`).

---

## 2. Engineering & Verification Standards

1. **Autonomous Execution:** Implement features, core systems logic, and plumbing thoroughly, cleanly, and idiomatically.
2. **End-to-End Verification:** Always run builds, typechecks, and test suites (covering happy paths, unhappy paths, and boundary cases) to verify changes before claiming completion.
3. **Atomic Git Commits:** Use Conventional Commits (`<type>(<scope>): <description>`) as the primary chronological changelog.

---

## 3. Lightweight Documentation & Tracking Protocol

Maintain concise, living documentation without per-session log files:

* **Progress Tracker (`docs/PROGRESS.md`):**
  * **Resume immediately:** When starting a new conversation, read `docs/PROGRESS.md` and pick up at the first unchecked `[ ]` item under **Current Focus / Next Up**.
  * **Update on completion:** When finishing a milestone or task, flip `[ ]` → `[x]`, append a brief row to **Completed History** if a milestone closed, and update **Current Focus / Next Up** (3–5 lines max).
* **Lessons Learned (`docs/LESSONS_LEARNED.md`):**
  * **Single destination for issue takeaways:** Whenever you resolve a non-obvious bug, build/runtime failure, platform quirk, or systems engineering gotcha, append it to `docs/LESSONS_LEARNED.md` (never in `docs/PROGRESS.md` or separate session/note files).
  * **Format & organization:** Group entries under the matching domain heading (or create a new domain heading if needed) using concise **Symptom**, **Root Cause**, and **Resolution / Lesson** bullets.
  * **Consult before debugging:** Check `docs/LESSONS_LEARNED.md` when diagnosing recurring toolchain, C++, POSIX, or Docker/DB issues.
* **ADRs (`docs/adr/`):**
  * Only add a new ADR when making a significant architectural or deployment trade-off (e.g., hosting topology, auth, sandbox runtime).
