# **Product Requirements Document (PRD): CodeForge**

---

**Document Version:** 1.0
**Status:** Architecture Locked — Ready for MVP Implementation
**Target Market:** Dual-Engine — **B2C** (Engineering Skill & Debugging Training) & **B2B** (Enterprise Standardized Online Assessments)

## **1\. Executive Summary & Vision**

### ---

**1.1 Problem Statement**

> * **For Learners (B2C):** Traditional coding platforms (LeetCode, HackerRank) test isolated single-file algorithms (invertBinaryTree), which fail to prepare engineers for real-world software engineering: navigating unfamiliar multi-file codebases, reading stack traces, isolating root causes across module boundaries, and justifying architectural trade-offs.
> * **For Enterprises (B2B):** Single-file Online Assessments (OAs) are compromised by external LLMs. Furthermore, evaluating only the final code submission tells hiring managers nothing about *how* a candidate debugs, whether they pasted an AI-generated answer, or how they reason about system trade-offs.

### **1.2 Product Solution**

A browser-based, multi-file repository debugging and engineering platform powered by three core innovations:

> 1. **Stateless C++20 Sandbox & AST Worker:** Fast, isolated multi-file test execution with microsecond resource telemetry and native tree-sitter structural AST diffing.
> 2. **Dual-Mode Socratic AI Agent:** Simulates a guiding mentor (B2C) or an ambiguous stakeholder / Tech Lead (B2B) grounded in a problem-specific Root-Cause Graph, requiring users to defend architectural trade-offs without ever leaking code solutions.
> 3. **Deterministic Flight Recorder \+ LLM Post-Mortem Judge:** Captures an immutable timeline of semantic debugging events via a queue-buffered PostgreSQL pipeline, synthesizing both the **final git diff** and the **problem-solving journey**.

## **2\. User Personas & Serving Angles**

---

| Dimension | Angle 1: B2C Learner ("Training Mode") | Angle 2: B2B Enterprise ("Standardized OA Mode")   |
| :---- | :---- | :---- |
| **Target User** | CS students, junior-to-mid SWEs preparing for technical interviews or production readiness. | Engineering managers, technical recruiters, and OA candidates. |
| **Core Workflow** | Browse repository challenges (Concurrency, N+1 DB bottlenecks, Distributed State, Memory Leaks) → Debug with Socratic guidance → Receive a personalized **Debugging Post-Mortem**. | Company sends invite link → Candidate solves repo challenge under time limit → Hiring team receives **Candidate Scorecard \+ Timeline Scrub \+ Integrity Report**. |
| **Socratic Bot Role** | **Socratic Mentor:** Unlocks progressive conceptual hints and points out flawed debugging habits. | **Simulated Stakeholder / Tech Lead:** Reports realistic symptom-level bug descriptions (incomplete info) and probes the candidate on architectural trade-offs. |
| **Evaluation Depth** | Gates 1–3 (Deterministic Tests → AST Check → LLM Rubric & Post-Mortem). | Gates 1–4 (Adds optional **Adversarial Test Generation** to stress-test candidate patches). |

## **3\. System Architecture & Locked Tech Stack**

---

The system uses a **3-Language Systems Polyglot Architecture** designed to maximize shipping velocity on the web layer while placing **C++20** on the critical systems execution path and **Python** on the AI orchestration path.

### **3.1 Tech Stack Breakdown**

> * **Frontend (Web IDE & Dashboards):** Next.js (App Router, TypeScript), Tailwind CSS, Monaco Editor (multi-model file tree state), Zustand (editor state & client-side telemetry buffer).
> * **Control Plane API & Queue Worker:** Node.js (TypeScript with Fastify or NestJS), Prisma ORM, BullMQ / Redis Streams.
> * **AI Coach & Evaluation Service:** Python 3.11+, FastAPI, LangGraph (stateful agent flows), Pydantic / Instructor (structured rubric outputs).
> * **Sandbox Execution & AST Engine:** C++20 compiled binary running inside warm rootless Docker containers, utilizing Linux cgroups v2, wait4()/getrusage(), seccomp-bpf, and the native tree-sitter C API.
> * **Storage Infrastructure:** PostgreSQL 16 (row-oriented relational \+ JSONB telemetry events) and Redis 7 (ephemeral workspace diffs \+ write-behind telemetry stream buffer).

## **4\. Detailed Functional Specifications**

### ---

**4.1 Pillar 1: Multi-File Workspace & 1C Evolved Sandbox**

Instead of spinning up an expensive persistent VM for every idle browser tab, workspace state is decoupled from execution:

> 1. **Ephemeral Editing State:** When a user opens a challenge, the client fetches the repository file tree metadata and initial source files from a CDN/S3 cache. As the user edits across multiple files in Monaco, periodic delta patches (git diff format) are saved to Redis (session:{id}:patch).
> 2. **Pre-Warmed Container Pool:** The backend maintains a pool of warm, network-disabled (--network none), rootless Docker containers with pre-installed language toolchains and repository dependencies.
> 3. **C++20 Supervisor Lifecycle (Per "Run" or "Submit" Request):**
   * **Step 1 (Patch Injection):** The C++20 daemon receives a JSON/gRPC payload containing the repo\_id, git\_patch, and execution\_mode (PUBLIC\_RUN vs. HIDDEN\_SUBMIT).
   * **Step 2 (AST Structural Analysis):** Before running code, the C++ daemon invokes native tree-sitter parsers on the modified files to compute an **AST Diff Summary**:
     * List of modified functions/classes/methods.
     * Check against restricted files/signatures (preventing users from modifying test assertions or bypassing interfaces).
     * Cyclomatic complexity delta and lines-of-code delta.
   * **Step 3 (Isolated Process Execution & Profiling):** The daemon places the child test runner inside a dedicated cgroup v2 leaf node, applies a strict wall-clock timeout, and waits via wait4(pid, \&status, 0, \&rusage).
   * **Step 4 (Cleanup & Telemetry Return):** Captures stdout/stderr (truncating ring-buffer at 64KB to prevent memory bombs), reads memory.peak from cgroup v2 and CPU user/sys microseconds from rusage, executes git reset \--hard && git clean \-fd, and returns the structured result in under 2 seconds.

### **4.2 Pillar 2: Dual-Mode Socratic AI Coach (3A \+ 3B Hybrid)**

Every repository challenge includes an authored **Root-Cause & Architecture Rubric (JSON)** stored in the database, defining observable symptoms, the causal call-stack chain across files, the underlying root cause, and valid architectural fix paths with their respective trade-offs.

> * **Context Hydrator:** Pulls the user's latest git diff from Redis, the last TEST\_EXECUTION error log, and the current hint\_tier unlocked in the session.
> * **Mode A — B2C Socratic Mentor:** Diagnoses where the user is stuck relative to the Root-Cause Graph and moves progressively through 3 Hint Tiers:
  * *Tier 1 (Symptom & Hypothesis):* Asks guiding questions about the failing test output or stack trace.
  * *Tier 2 (Module Localization):* Points the user toward the specific module interaction or invariant being violated.
  * *Tier 3 (Conceptual Mechanism):* Explains the underlying CS/systems concept (e.g., connection pool starvation) without writing the patch.
> * **Mode B — B2B Simulated Stakeholder / Tech Lead:**
  * *Ambiguous Bug Reporter:* Initially presents symptom-level observations (e.g., "QA noticed duplicate orders only when flash sales start"). Candidates must ask targeted engineering questions or inspect logs to narrow it down.
  * *Architectural Trade-Off Probing:* Once the candidate identifies the bug or proposes a fix, the bot asks why they chose that layer/approach and how it behaves under load spikes.
> * **Deterministic Spoiler Guard (Post-Processor):** Regex and AST parser inspects outgoing LLM tokens; any code block exceeding 2 lines or matching tokens from the canonical solution patch is stripped and rewritten as a conceptual question.

### **4.3 Pillar 3: Multi-Gate Evaluation Pipeline (4A \+ 4B Core, 4C Enterprise)**

> * **Gate 1: Deterministic Test Suite (C++20 Sandbox):** Runs both Public and Hidden unit/integration/concurrency test suites. If hidden tests fail, the submission is marked PARTIAL / FAILED.
> * **Gate 2: Deterministic AST Structural Audit (tree-sitter in C++20):** Validates that banned files were not modified, function contracts remain intact, and no hardcoded test-case return values were introduced.
> * **Gate 3: Sanitized LLM-as-a-Judge (Python Orchestrator):**
  * **Prompt-Injection Sanitization:** The C++ tree-sitter parser strips all code comments and string-literal essays from the user's git diff before passing it to the LLM judge.
  * **Inputs:** Problem Specification \+ Canonical Reference Diff \+ Sanitized User Diff \+ AST Structural Summary \+ Socratic Chat Transcript \+ Condensed Flight Recorder Timeline.
  * **Structured Output (Pydantic Schema):** Scores (1–5) with evidence citations across four dimensions: Root-Cause Accuracy, Architectural Hygiene, Trade-Off Reasoning, and Debugging Methodology.
> * **Gate 4 (B2B Enterprise Premium Tier Only — 4C): Adversarial Regression Agent:** An isolated LLM pass inspects the candidate's passing diff, generates a targeted regression unit test, and executes it in the C++20 sandbox to verify resilience.

### **4.4 Pillar 4: Queue-Buffered Telemetry & Flight Recorder (5A Evolved)**

#### **1\. Semantic Event Schema (5 Core Event Types)**

> * FILE\_FOCUS: { file\_path, duration\_ms } (Logged when dwell time exceeds 5 seconds).
> * GIT\_CHECKPOINT: { diff\_hash, lines\_added, lines\_removed, max\_paste\_chunk\_chars, patch\_compressed } (Logged on test run or every 180s if modified; max\_paste\_chunk\_chars flags external copy-pasting in B2B OAs).
> * TEST\_EXECUTION: { run\_type, passed\_count, failed\_count, peak\_mem\_kb, cpu\_time\_us, primary\_error\_signature }.
> * CHAT\_INTERACTION: { actor\_mode, user\_query\_summary, hint\_tier\_unlocked, trade\_off\_question\_answered }.
> * SUBMISSION\_BARRIER: { final\_seq\_id, submission\_id }.

#### **2\. Write-Behind Queue & Sequence Barrier Consistency**

> 1. **Client Batching:** The browser accumulates events and sends a batch every 15 seconds (or immediately upon clicking "Run" or "Submit"), tagged with a monotonically increasing per-session seq\_id (1, 2, ... N).
> 2. **Fast Ingestion (POST /api/v1/telemetry):** Node.js validates the payload and appends it to a Redis Stream / BullMQ queue in under 1ms, returning 202 Accepted.
> 3. **Batch Consumer Worker:** A background Node.js worker pulls up to 500 events every 1 second and executes a single bulk row-oriented insert into PostgreSQL, updating sessions.last\_flushed\_seq\_id \= N.
> 4. **Read-Your-Own-Writes Barrier on Submit:** When the user clicks Submit with final\_seq\_id \= N, the Python Judge checks sessions.last\_flushed\_seq\_id \>= N before querying telemetry\_events.

## **5\. Core Database Schema (PostgreSQL Row-Oriented)**

---

\-- 1\. Multi-File Repository Challenges
CREATE TABLE challenges (
    id UUID PRIMARY KEY DEFAULT gen\_random\_uuid(),
    slug VARCHAR(120) UNIQUE NOT NULL,
    title VARCHAR(255) NOT NULL,
    difficulty VARCHAR(20) NOT NULL, \-- 'MEDIUM', 'HARD', 'STAFF'
    language VARCHAR(30) NOT NULL,   \-- 'cpp', 'python', 'typescript'
    base\_repo\_s3\_uri TEXT NOT NULL,
    canonical\_diff TEXT NOT NULL,
    root\_cause\_rubric JSONB NOT NULL,
    banned\_paths TEXT\[\] DEFAULT '{}',
    created\_at TIMESTAMPTZ DEFAULT NOW()
);

\-- 2\. User / Candidate Sessions
CREATE TABLE sessions (
    id UUID PRIMARY KEY DEFAULT gen\_random\_uuid(),
    user\_id UUID NOT NULL,
    challenge\_id UUID NOT NULL REFERENCES challenges(id),
    mode VARCHAR(20) NOT NULL,       \-- 'B2C\_TRAIN', 'B2B\_OA'
    oa\_assessment\_id UUID NULL,
    status VARCHAR(30) NOT NULL,     \-- 'ACTIVE', 'SUBMITTED', 'GRADED'
    last\_flushed\_seq\_id INT DEFAULT 0,
    started\_at TIMESTAMPTZ DEFAULT NOW(),
    submitted\_at TIMESTAMPTZ NULL
);

\-- 3\. Row-Oriented Flight Recorder Telemetry
CREATE TABLE telemetry\_events (
    id BIGSERIAL PRIMARY KEY,
    session\_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    seq\_id INT NOT NULL,
    event\_type VARCHAR(40) NOT NULL,
    client\_ts TIMESTAMPTZ NOT NULL,
    payload JSONB NOT NULL,
    UNIQUE (session\_id, seq\_id)
);

CREATE INDEX idx\_telemetry\_session\_seq ON telemetry\_events (session\_id, seq\_id ASC);

\-- 4\. Submissions & Evaluation Reports
CREATE TABLE submissions (
    id UUID PRIMARY KEY DEFAULT gen\_random\_uuid(),
    session\_id UUID NOT NULL REFERENCES sessions(id),
    final\_git\_diff TEXT NOT NULL,
    deterministic\_pass BOOLEAN NOT NULL,
    public\_tests\_passed INT NOT NULL,
    hidden\_tests\_passed INT NOT NULL,
    peak\_memory\_kb INT NOT NULL,
    cpu\_time\_us BIGINT NOT NULL,
    ast\_diff\_summary JSONB NOT NULL,
    llm\_scorecard JSONB NULL,
    created\_at TIMESTAMPTZ DEFAULT NOW()
);

## **6\. Phased Implementation Roadmap (MVP to Enterprise Scale)**

---

| Phase | Milestone Goal | Key Deliverables   |
| :---- | :---- | :---- |
| **Phase 1: Core Engine & Sandbox (Weeks 1–3)** | Prove multi-file editing and C++20 sandbox execution end-to-end. | • Next.js multi-file Monaco IDE with diff tracking. • C++20 Supervisor binary (cgroups v2, wait4/rusage, native tree-sitter AST diffing) inside Docker. • 2 seed challenges (1 Python backend repo, 1 C++ concurrency/memory repo). |
| **Phase 2: Socratic Agent & Flight Recorder (Weeks 4–6)** | Bring the AI Mentor and Telemetry Pipeline online. | • Redis Streams \+ BullMQ write-behind telemetry ingestion into PostgreSQL. • Python FastAPI \+ LangGraph Socratic Coach with Root-Cause Rubric & 2-line Spoiler Guard. • Sequence-barrier submission synchronization. |
| **Phase 3: Multi-Gate Judge & Post-Mortem UI (Weeks 7–8)** | Complete B2C Training Loop & Analytics Dashboard. | • Comment-stripping AST sanitizer \+ LLM Rubric Judge. • Visual Session Timeline Scrub UI (showing File Focus → Edits → Test Runs → Hints). • B2C Skill Radar across architectural dimensions. |
| **Phase 4: B2B OA Mode & Adversarial Judge (Weeks 9–10)** | Unlock Enterprise Assessment Features. | • Simulated Stakeholder / Tech Lead persona mode with trade-off defense. • Paste-anomaly & behavioral integrity flags in Candidate Scorecard. • Gate 4 (4C) Adversarial Test Generation for passing OA submissions. |

## **7\. Phase 1 Modular Engineering Task Breakdown**

### ---

**Module 1: Shared Contracts, Local Infra & Seed Repositories**

> * **M1.1: Monorepo & Docker Compose Bootstrap:** Initialize workspace (/apps/web, /apps/api, /services/cpp-worker, /packages/shared-types). Create docker-compose.yml running PostgreSQL 16 and Redis 7\.
> * **M1.2: Execution Payload & AST Contract Definition:** Define exact JSON/gRPC Request and Response schemas between Node.js Control Plane and C++20 Worker (ExecutionRequest & ExecutionResponse).
> * **M1.3: Prisma Schema v0.1 (Challenges & Sessions):** Implement Phase 1 database schema (challenges, sessions, submissions) using Prisma ORM.
> * **M1.4: Seed Challenge Repo \#1 (Python Multi-File Bug):** Create a 5-file Python repository (Order Service with connection pool leak / race condition), containing public\_tests/, hidden\_tests/, canonical.patch, and manifest.json.

### **Module 2: C++20 Supervisor & AST Daemon (services/cpp-worker)**

> * **M2.1: CMake Build System & CLI/Socket Skeleton:** Set up CMakeLists.txt with C++20 standard, linking nlohmann/json and tree-sitter grammars.
> * **M2.2: Git Patch Applier & Workspace Resetter:** Implement RAII workspace guard (WorkspaceTransaction class) that validates banned\_paths, applies patches, and guarantees git reset \--hard HEAD && git clean \-fd on scope exit.
> * **M2.3: Native tree-sitter AST Structural Differ:** Parse pre-patch and post-patch syntax trees to extract modified symbols, line/node deltas, and comment-stripped diffs.
> * **M2.4: cgroups v2 & wait4(rusage) Process Supervisor:** Enforce 256MB memory limit and 64 PID limit via cgroups v2, drop privileges, capture stdout/stderr ring buffers, and measure CPU/RAM peaks via wait4.
> * **M2.5: Rootless Worker Dockerfile:** Package the compiled binary, seed repositories, and test runners into a \--network none image.

### **Module 3: Node.js Control Plane & Warm Container Pool (apps/api)**

> * **M3.1: Challenge & Session Initialization API:** Build GET /api/challenges/:slug and POST /api/sessions to hydrate the file tree and initialize Redis patch state.
> * **M3.2: Redis Ephemeral Patch Sync Endpoint:** Build PUT /api/sessions/:id/patch for sub-5ms unified diff persistence.
> * **M3.3: Warm Container Pool Manager:** Implement WorkerPoolService with async semaphore acquisition (acquire() / release()) and automatic crashed-container replacement.
> * **M3.4: Execution & Submission Dispatch Endpoints:** Implement POST /api/sessions/:id/run and POST /api/sessions/:id/submit wired to the C++ worker binary.

### **Module 4: Next.js Multi-File Web IDE (apps/web)**

> * **M4.1: Multi-Model Monaco Editor & File Tree Store:** Create Zustand store (useWorkspaceStore) maintaining separate Monaco ITextModel instances per file.
> * **M4.2: Client-Side Unified Diff Generator & Auto-Sync:** Compute unified git diff across modified files, debounce auto-sync to Redis, and provide a side-by-side DiffEditor view.
> * **M4.3: Execution Console & Telemetry Drawer:** Render stdout/stderr logs, pass/fail badges, C++ cgroups resource metrics, and tree-sitter AST diff summaries.

## **8\. Non-Functional Requirements & Security Guardrails**

> 1. ---

>    **Sandbox Escape & DoS Prevention:** All worker containers run with \--network none, \--read-only root filesystem (except /tmp and workspace tmpfs), \--pids-limit 64, and cgroups v2 hard memory caps (256MB).
> 2. **Hidden Test Confidentiality:** Hidden test files are mounted inside a root-owned directory inaccessible to the unprivileged UID executing the user's test process, or injected only during HIDDEN\_SUBMIT runs where raw assertion values are masked on failure.
> 3. **LLM Cost & Latency Bounds:** Socratic chat responses stream via Server-Sent Events (SSE) with Time-To-First-Token under 800ms. Gate 3 LLM-as-a-Judge is rate-limited to Submit actions, keeping per-session LLM costs under \$0.03.