# Session Log: CgroupSupervisor Implementation & Process Profiling

---

## Metadata

* **Date:** 2026-11-15
* **Author / Contributor:** Luan Thanh (`LuanNguyen-hust`) & Antigravity
* **Session Type:** C++ Systems Engineering | Linux cgroups v2 | Resource Supervision
* **Target Zone:** Cross-Zone Contract
* **Target Milestone / Tasks:**
  * [Zone B: Agent Plumbing] Header skeleton & CMake configuration for `CgroupSupervisor`
  * [Zone A: Human Core Logic] Implement cgroups v2 hierarchy management and process monitoring (`cgroup_supervisor.cpp`)
  * [Zone B: Agent Plumbing] Author GoogleTest harness for `CgroupSupervisor`
* **Session Status:** ✅ Completed

---

## 1. Problem Statement & Objectives

* **Context:** Resuming from Session 03 (`2026-11-12-session-03-workspace-transaction.md`) where `WorkspaceTransaction` was verified and tested. We now build the process supervision and resource isolation engine (`CgroupSupervisor`) for Milestone M2.4.
* **Problem Being Solved:**
  1. Defining resource constraint specifications (memory limit, CPU quota/period, wall-clock timeout) and execution result contracts in `services/cpp-worker/include/cgroup_supervisor.hpp`.
  2. Integrating `cgroup_supervisor` into `CMakeLists.txt` for both daemon and unit test binaries.
  3. Implementing cgroup v2 subtree setup, process attachment (`cgroup.procs`), and process metrics profiling (`wait4()`, `getrusage()`, `memory.peak`).
  4. Building unit and integration tests to verify CPU timeout termination and memory limit enforcement (OOM handling).
* **Success Criteria:** `CgroupSupervisor` compiles cleanly, enforces CPU/memory boundaries, captures telemetry (`user_cpu_us`, `sys_cpu_us`, `peak_memory_bytes`), and passes GoogleTest harness.

### 1.1 Continued from Previous Session (Active To-Do List)

* [x] **[Zone B: Agent Plumbing] Header Skeleton & CMake Configuration for `CgroupSupervisor`:**
  * [x] Define header `services/cpp-worker/include/cgroup_supervisor.hpp` with resource limits struct (`max_memory_bytes`, `cpu_max_quota_us`, `cpu_period_us`, `timeout_ms`), execution result struct, and class declaration.
  * [x] Add `cgroup_supervisor.cpp` to `worker_daemon` and `unit_tests` CMake targets.
* [x] **[Zone A: Human Core Logic] Implement Cgroups v2 Supervisor (`cgroup_supervisor.cpp`):**
  * [x] Implement cgroup hierarchy creation and teardown (`<cgroup_root>/<session_id>`).
  * [x] Write resource limits into `memory.max` and `cpu.max`.
  * [x] Implement child process attachment via `cgroup.procs` and process execution monitoring using `wait4()` and `getrusage()` to profile CPU time and peak RSS memory.
  * [x] Capture stdout/stderr ring buffers (capped at 64KB).
  * [x] Implement wall-clock timeout monitoring via POSIX `poll()` and process termination (`SIGKILL`).
* [x] **[Zone B: Agent Plumbing] `CgroupSupervisor` GoogleTest Harness:**
  * [x] Author test cases in `services/cpp-worker/tests/test_cgroup_supervisor.cpp` testing normal execution, cgroup hierarchy creation/teardown, output capture, 64KB truncation cap, exit code propagation, peak memory telemetry, and timeout enforcement.

---

## 2. Key Architectural Decisions & Framework Choices

* **cgroups v2 Interface:** Linux cgroups v2 unified hierarchy using sysfs paths (`memory.max`, `memory.peak`, `cpu.max`, `cgroup.procs`, `cgroup.kill`).
* **Configurable Cgroup Root for Testability:** Allow `cgroup_root` to be injected into `CgroupSupervisor` constructor (defaulting to `/sys/fs/cgroup/codeforge`). This allows integration testing in local environments or mocking filesystem operations without requiring root host access.
* **Telemetry Profiling:** Combine kernel cgroup metrics (`memory.peak`) with POSIX `wait4(pid, &status, 0, &rusage)` for microsecond-precision user and system CPU times (`ru_utime`, `ru_stime`).
* **Output Streaming Before `wait4`:** Draining the pipe before calling `wait4` prevents pipe buffer exhaustion deadlocks when candidate processes write > 64 KB of logs.

---

## 3. Implementation Details & Process Log

1. **[Zone B: Agent Plumbing] Session 04 Initialization:**
   * Carried forward backlog tasks from Session 03.
   * Created Session 04 tracking log (`docs/dev_tracking/2026-11-15-session-04-cgroup-supervisor.md`).
2. **[Zone B: Agent Plumbing] Header & CMake Setup for `CgroupSupervisor`:**
   * Authored `services/cpp-worker/include/cgroup_supervisor.hpp` with `ResourceLimits` (256MB memory cap, 64 PIDs, 100ms quota/period, 5000ms wall-clock timeout), `ExecutionResult` struct (exit code, timeout/OOM flags, peak memory, CPU microseconds, stdout/stderr), and `MAX_OUTPUT_CAPTURE_BYTES = 64KB`.
   * Created minimal compilation stub `services/cpp-worker/src/cgroup_supervisor.cpp` to preserve Zone A implementation boundaries.
   * Updated `services/cpp-worker/CMakeLists.txt` to link `src/cgroup_supervisor.cpp` into `worker_daemon` and `unit_tests`.
   * Created initial GoogleTest fixture in `services/cpp-worker/tests/test_cgroup_supervisor.cpp`.
3. **[Zone A: Human Core Logic] Cgroup Management & Execution Pipeline:**
   * Implemented `setup_cgroup()` writing limits to `memory.max`, `cpu.max`, and `pids.max`.
   * Implemented `teardown_cgroup()` sending atomic `cgroup.kill` and purging directory via `std::filesystem::remove_all`.
   * Implemented `execute()` child attachment (`cgroup.procs`), directory switching (`chdir`), output redirection (`dup2`), and `execvp`.
   * Implemented `execute()` parent pipe draining with 64KB cap, `wait4` status and `rusage` extraction, and cgroup `memory.peak` / `memory.events` inspection.
4. **[Cross-Zone Refactoring] Single Responsibility Decomposition:**
   * Decomposed monolithic `execute()` into 3 focused private helpers: `execute_child()`, `drain_output()`, and `collect_telemetry()`.
5. **[Zone A: Human Core Logic] Wall-Clock Timeout Enforcement via `poll()`:**
   * Integrated non-blocking polling on `read_fd` inside `drain_output()` with remaining millisecond deadline calculation.
   * Handled `EINTR` signal recovery, clean EOF termination, and `SIGKILL` delivery when deadline expires.
6. **[Zone B: Agent Plumbing] GoogleTest Suite Expansion & Verification:**
   * Authored 8 comprehensive integration tests in `test_cgroup_supervisor.cpp` validating limits, hierarchy teardown, stdout/stderr capture, truncation, exit codes, peak memory metrics, and hanging process timeout termination (`EnforcesTimeoutAndKillsHangingProcess`).

---

## 4. Verification, Health Checks & Testing Matrix

| Check / Test Target | Command Run | Result | Notes |
| :--- | :--- | :---: | :--- |
| **Worker Daemon Build** | `cmake --build services/cpp-worker/build --target worker_daemon` | **PASS** | `worker_daemon` compiled & linked |
| **Unit Test Build** | `cmake --build services/cpp-worker/build --target unit_tests` | **PASS** | 100% compiled & linked |
| **Full Security & Execution Suite** | `./services/cpp-worker/build/unit_tests` | **PASS** | All 15 test cases passed (434 ms total) |

---

## 5. Bugs, Roadblocks & Resolutions

* **Issue 1: Variable Shadowing in Constructor:**
  * *Symptom:* `cgroup_created_` remained `false` on member instance despite `setup_cgroup()` succeeding.
  * *Root Cause:* `bool cgroup_created_ = setup_cgroup();` declared a local variable inside the constructor body, shadowing the class member.
  * *Resolution:* Removed `bool` prefix to assign directly to `cgroup_created_`.

* **Issue 2: C++ Operator Precedence on Pipe Read:**
  * *Symptom:* Output was read byte-by-byte instead of chunked blocks.
  * *Root Cause:* In `while (bytes_read = read(...) > 0)`, `>` bound tighter than `=`, causing `bytes_read` to receive boolean `1`.
  * *Resolution:* Added explicit parentheses: `while ((bytes_read = read(...)) > 0)`.

* **Issue 3: Directory Teardown Failure with Non-Empty Directory:**
  * *Symptom:* `std::filesystem::exists(cgroup_path)` was `true` during teardown assertion.
  * *Root Cause:* `std::filesystem::remove()` only deletes empty directories and fails with `ENOTEMPTY` when mock files exist.
  * *Resolution:* Changed `std::filesystem::remove()` to `std::filesystem::remove_all()`.

* **Issue 4: Unit Mismatch in Timeout Calculation:**
  * *Symptom:* Commands running longer than 5 ms were killed prematurely with `SIGKILL` (status 137).
  * *Root Cause:* `elapsed` was computed in `microseconds` while subtracting from `timeout_ms` in `milliseconds`, causing `5000 - 5000 = 0` at 5 ms.
  * *Resolution:* Converted `duration_cast` to `std::chrono::milliseconds`.

* **Issue 5: Missing Loop Break on EOF:**
  * *Symptom:* Normal processes that finished quickly spun in `drain_output` until timeout killed them.
  * *Root Cause:* When `read()` returned 0 (EOF), the loop had no `else break;` branch, continuing to poll closed descriptor.
  * *Resolution:* Added `else { break; }` when `bytes_read <= 0`.

---

## 6. Experience Gained & Lessons Learned

* **Draining Before Waiting:** Pipe buffers have a fixed kernel capacity (64 KB). Draining the pipe before calling `wait4` prevents child process write-block deadlocks.
* **Kernel Bitfield Packing in `status`:** The `status` integer from `wait4` packs exit codes, termination signals, and core dump flags into specific bit ranges. Using POSIX macros (`WIFEXITED`, `WEXITSTATUS`, `WIFSIGNALED`, `WTERMSIG`) is mandatory for correct status decoding.
* **cgroups v2 Kernel Accounting vs Userspace Polling:** CPU microseconds are automatically accumulated by the kernel scheduler tick into `struct rusage`, and memory high-water marks are preserved in `memory.peak` without requiring active background polling threads.
* **POSIX `poll()` Timeout Semantics:** `poll()` provides non-blocking, zero-CPU waiting on file descriptors with millisecond deadlines. Handing `EINTR` via `continue` prevents premature aborts from asynchronous OS signals, while distinguishing `bytes_read == 0` (clean EOF) from `ret == 0` (deadline timeout).

---

## 7. Immediate Next Steps for Next Development Session

Prioritized task list for the upcoming session (with Zone classification). Note: This section is a backlog of upcoming tasks (not an active checklist; do not track progress here). At session conclusion, carry forward uncompleted tasks from Section 1.1 and add any newly discovered next steps:

* **[Zone B: Agent Plumbing] Tree-sitter Grammar Integration & CMake Configuration:**
  * Add `FetchContent` or submodules for `tree-sitter` core C library and target grammars (`tree-sitter-python`, `tree-sitter-cpp`) to `services/cpp-worker/CMakeLists.txt`.
  * Define header skeleton `services/cpp-worker/include/ast_differ.hpp` with AST diff summary structures (modified symbols, cyclomatic complexity delta, lines-of-code delta, comment-stripped AST comparison).
* **[Zone A: Human Core Logic] Implement Native Tree-sitter AST Differ (`ast_differ.cpp`):**
  * Initialize tree-sitter parsers and parse pre-patch vs. post-patch file trees.
  * Extract modified function, class, and method symbols.
  * Implement comment-stripping AST comparison to prevent superficial edit spoofing.
  * Validate against restricted files/test assertions (bypassing interface modifications).
* **[Zone B: Agent Plumbing] AST Differ GoogleTest Harness:**
  * Author test fixtures in `services/cpp-worker/tests/test_ast_differ.cpp` testing AST diff extraction, comment changes ignoring, and restricted signature modification detection.
