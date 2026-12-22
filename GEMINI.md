# CodeForge — AI Collaboration & Engineering Rules

This document defines the engineering standards, repository boundaries, and documentation workflow for AI-assisted development in **CodeForge**.

---

## 1. Repository Scope & Guardrails

* **Full-Stack Scope:** All modules in this repository are open for AI-assisted implementation, refactoring, and testing under user direction—including core systems and backend modules (`services/cpp-worker/src/*`, `apps/api/src/*`, `apps/web/src/*`, and `services/ai-engine/src/*`).
* **Strict Workspace Isolation:** Only modify, commit to, or push to this repository; never touch sibling repositories outside this workspace.

---

## 2. Engineering & Verification Standards

1. **Idiomatic Implementation:** Keep changes scoped, modular, and aligned with existing architecture and security invariants.
2. **End-to-End Verification:** Run builds, typechecks, and test suites (covering happy, unhappy, and boundary cases) before marking any task complete.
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
