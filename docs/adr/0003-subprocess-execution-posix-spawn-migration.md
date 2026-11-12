# ADR 0003: Subprocess Execution Strategy and `posix_spawn` Migration Path

* **Status:** Proposed (Open Architecture Choice)
* **Date:** 2026-11-12
* **Deciders:** Dave (Nguyen Thanh Luan), Tech Lead

## Context & Problem
The C++ supervisor daemon executes high-frequency Git commands inside `WorkspaceTransaction` (`git apply -`, `git reset --hard HEAD`, `git clean -fd`) to inject candidate patches and restore pristine repository state. 

Currently, `WorkspaceTransaction` uses standard POSIX `pipe()` + `fork()` + `execvp()` + `waitpid()`. While simple and effective for small process memory footprints, `fork()` exhibits known scaling and architectural bottlenecks in production daemons:
1. **Page Table Entry (PTE) Duplication:** Even with Copy-on-Write (COW), Linux must clone the parent process's page table entries during `fork()`. As daemon heap memory scales (holding Tree-sitter AST caches, symbol tables, or submission payloads), fork latency grows linearly from $\approx 80\ \mu\text{s}$ at 10 MB to $15\ \text{ms} - 50\ \text{ms}$ at 2 GB+.
2. **Virtual Memory Overcommit Penalties:** Under strict Linux memory overcommit configurations (`vm.overcommit_memory = 2`), `fork()` can fail with `ENOMEM` if available virtual memory cannot accommodate cloning the parent process, even though the spawned Git process requires negligible RAM.
3. **Multi-Threading Hazards:** In multi-threaded architectures, `fork()` clones only the calling thread; any mutex held by another thread at the fork instant remains permanently locked in the child address space.

## Decision
1. **Initial Baseline (M1 / Current):** Retain `fork()` + `execvp()` for the initial single-threaded worker daemon while memory footprint remains minimal (< 20 MB) and test execution turnaround is well within target (< 200 ms).
2. **Migration Triggers (When to Switch):**
   * Daemon heap memory exceeds **100 MB**.
   * Process spawn latency exceeds **2 ms** under telemetry profiling.
   * Worker daemon transitions from single-process event loop to multi-threaded request handling.
3. **Target Alternative (`posix_spawn`):**
   * Migrate subprocess invocation to `posix_spawn()` / `posix_spawnp()` with file actions (`posix_spawn_file_actions_t`) for pipe descriptor redirection (`posix_spawn_file_actions_adddup2`).
   * Leverages Linux `clone(CLONE_VM | CLONE_VFORK)` to eliminate page table cloning, ensuring constant $O(1)$ spawn latency ($\approx 40\ \mu\text{s} - 60\ \mu\text{s}$) regardless of parent heap size.

## Consequences & Trade-offs
* **Current State:** Zero added abstraction complexity; easier debugging and educational clarity during core systems engineering development.
* **Future Upgrade Path:** Documented invariants ensure that transitioning to `posix_spawn()` will only affect subprocess helper methods without modifying public `WorkspaceTransaction` contracts or RAII guarantees.
