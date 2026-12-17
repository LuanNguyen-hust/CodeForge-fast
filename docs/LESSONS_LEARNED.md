# CodeForge-fast — Lessons Learned & Troubleshooting Log

> Living record of real bugs, root causes, fixes, and systems engineering lessons encountered while building CodeForge.
> Append new entries whenever a non-obvious bug, platform quirk, or architectural gotcha is resolved.

---

## 1. Monorepo, Package Management & Tooling

### pnpm v12 Blocks Postinstall Build Scripts (`ERR_PNPM_IGNORED_BUILDS`)
* **Symptom:** `pnpm install` failed with `ERR_PNPM_IGNORED_BUILDS` for `@prisma/client`, `prisma`, and `esbuild`.
* **Root Cause:** pnpm v12 enforces stricter supply-chain security and blocks dependency lifecycle scripts by default (deprecating `pnpm.onlyBuiltDependencies` in `package.json`).
* **Resolution:** Allow required build scripts in `pnpm-workspace.yaml` under `allowBuilds` (`@prisma/client`, `@prisma/engines`, `prisma`, `esbuild`) or run `pnpm approve-builds --all`.

### TS18003 Empty Input Error in Recursive Monorepo Builds
* **Symptom:** `pnpm run build` failed with `error TS18003: No inputs were found in config file 'apps/api/tsconfig.json'`.
* **Root Cause:** `apps/api/package.json` defined `"build": "tsc --noEmit"`, but `apps/api/src/` had no `.ts` files yet.
* **Resolution:** Ensure every workspace package with a `tsc --noEmit` build script contains at least one `.ts` entry file matched by its `tsconfig.json` `include` glob.

### `pytest-asyncio` Loop Scope Deprecation Warning
* **Symptom:** `PytestDeprecationWarning: The configuration option 'asyncio_default_fixture_loop_scope' is unset`.
* **Root Cause:** `pytest-asyncio` v1.4+ requires an explicit loop scope declaration.
* **Resolution:** Set `asyncio_default_fixture_loop_scope = "function"` in `pyproject.toml`.

### Unified Diff Hunk Header Offset Mismatches
* **Symptom:** `git apply --check canonical.patch` failed with `error: corrupt patch at line 19`.
* **Root Cause:** Hand-edited hunk headers (`@@ -8,8 +8,10 @@` vs actual `@@ -7,9 +7,10 @@`) had mismatched line counts.
* **Resolution:** Always generate canonical patches programmatically with `git diff --no-index` against pristine baseline files and verify with `git apply --check`.

### MCP Secret Hygiene
* **Lesson:** Keep MCP credentials/tokens in user-level `~/.gemini/config/mcp_config.json` and ignore `.agents/` in `.gitignore` so local tokens or PATs are never tracked in Git.

### `monaco-editor@0.58.0` Package Exports & Next.js Asset Copying (`pnpm` Lifecycle Scripts)
* **Symptom:** `require.resolve('monaco-editor/package.json')` threw `MODULE_NOT_FOUND` in `copy-monaco-assets.mjs`, and `pnpm` skipped `predev`/`prebuild` scripts on fresh checkouts leaving `/monaco/vs/loader.js` returning `404`.
* **Root Cause:** `monaco-editor@0.58.0` defines a strict `exports` map that omits `./package.json` while exporting `.` (`"require": "./min/vs/index.js"`), and `pnpm` v8+ disables `pre*`/`post*` lifecycle hooks by default (`enable-pre-post-scripts=false`).
* **Resolution:** Resolve `path.dirname(require.resolve('monaco-editor'))` directly to locate `min/vs` and chain `node scripts/copy-monaco-assets.mjs && next dev/build` explicitly inside `apps/web/package.json` instead of relying on `predev`/`prebuild`.

### `diff@7.0.0` `structuredPatch` Off-by-One on Empty Files (`oldLines === 0`)
* **Symptom:** Diffing an empty file (`""`, such as `src/__init__.py`) to `"x = 1\n"` produced `@@ -1,0 +1,1 @@`, which `applyPatch` hydrated back as `"\nx = 1"`.
* **Root Cause:** `structuredPatch` stores 1-based `oldStart: 1, oldLines: 0` internally (which `formatPatch` decrements to `0` on serialization and `parsePatch` increments back to `1`). Hand-formatting hunk headers without decrementing `oldStart` when `oldLines === 0` (or `newStart` when `newLines === 0`) shifts the insertion index by +1 line.
* **Resolution:** Decrement `oldStart` / `newStart` by 1 whenever `oldLines === 0` / `newLines === 0` when formatting unified diff hunk headers.

### Vitest + `@vitejs/plugin-react` with Next.js `"jsx": "preserve"`
* **Symptom:** Vitest failed loading `vitest.config.ts` (`@vitejs/plugin-react` ESM-only error), and React JSX tests threw `ReferenceError: React is not defined`.
* **Root Cause:** `apps/web/package.json` uses CommonJS by default while `@vitejs/plugin-react` is ESM-only, and Next.js `tsconfig.json` sets `"jsx": "preserve"`, causing Vite/esbuild to emit classic `React.createElement` calls in Vitest.
* **Resolution:** Use `vitest.config.mts` with `esbuild: { jsx: 'automatic' }` and `environmentOptions: { jsdom: { url: 'http://localhost:3000' } }`, and guard `window.localStorage?.clear` checks in jsdom tests.

### Browser `Illegal invocation` When Storing `fetch` as a Class Property
* **Symptom:** Browser threw `TypeError: Failed to execute 'fetch' on 'Window': Illegal invocation` on every client-side API call even though Node Vitest tests passed.
* **Root Cause:** Assigning `this.fetchFn = options.fetchFn ?? fetch` and invoking `this.fetchFn(...)` binds `this` to the client instance instead of `window`. Browser WebIDL enforces `this === window` on `fetch`, whereas Node's `undici` `fetch` does not.
* **Resolution:** Wrap default `fetch` as `(input, init) => globalThis.fetch(input, init)` (and wrap when `options.fetchFn === globalThis.fetch`) so `globalThis` is always the receiver, and assert the receiver invariant in unit tests.

---

## 2. C++20, Modern CMake & Tree-sitter

### Modern CMake Target-Scoped Includes
* **Lesson:** Prefer `target_include_directories(<target> PRIVATE include)` over global `include_directories()` so header search paths stay encapsulated per executable and test target.

### CMake `FetchContent` CMP0169 Policy Warning
* **Symptom:** Newer CMake versions emitted a deprecation warning when calling `FetchContent_Populate()` directly.
* **Resolution:** Guard `cmake_policy(SET CMP0169 OLD)` behind a policy check in `services/cpp-worker/CMakeLists.txt`.

### Tree-sitter Single-Compilation-Unit & Static Grammar Linking
* **Lesson:** Upstream `tree-sitter` compiles its entire C runtime via a single translation unit (`lib/src/lib.c`), avoiding cargo/autotools wrappers. Language grammars (`tree-sitter-python`, `tree-sitter-cpp`) compile cleanly as static C libraries from `parser.c` + `scanner.c` and export `tree_sitter_python()` / `tree_sitter_cpp()` returning `const TSLanguage*`.

### C++20 Zero-Allocation Diff Parsing & Prefix Pitfalls
* **Bug 1 (`extract_paths` prefix typo):** Checking `new_f.starts_with("/b")` missed standard Git diff paths, which use `"b/"` (and `"a/"`).
* **Bug 2 (Headerless unified diffs):** Standard diffs may omit `diff --git` and begin directly with `--- a/` and `+++ b/`. Header validators must inspect both `diff --git` and `---`/`+++` lines.
* **Bug 3 (Premature loop return):** Returning `PatchSecurityStatus::SAFE` inside `while (std::getline(...))` short-circuited after line 1; the `SAFE` return must sit outside the loop.
* **Lesson:** Combining `std::string_view` with `.starts_with()` avoids heap allocations during high-frequency patch header validation.

### Member Variable Shadowing in Constructors
* **Symptom:** `cgroup_created_` remained `false` even when `setup_cgroup()` returned `true`.
* **Root Cause:** Writing `bool cgroup_created_ = setup_cgroup();` inside the constructor body declared a local variable shadowing the class member.
* **Resolution:** Assign directly (`cgroup_created_ = setup_cgroup();`) or initialize in the constructor initializer list.

### C++ Operator Precedence in `read()` Loops
* **Symptom:** Pipe output was read 1 byte at a time instead of full chunks.
* **Root Cause:** In `while (bytes_read = read(...) > 0)`, `>` binds tighter than `=`, assigning boolean `1` to `bytes_read`.
* **Resolution:** Always parenthesize assignments inside conditions: `while ((bytes_read = read(...)) > 0)`.

### RAII Destructor `noexcept` Invariant
* **Lesson:** C++11+ destructors are implicitly `noexcept`. Cleanup inside `~WorkspaceTransaction()` and `reset_workspace()` must never throw—report failures via return codes and `std::cerr` observability logs instead.

---

## 3. POSIX Subprocesses, Pipes & Linux cgroups v2

### Pipe Write-End Inheritance Deadlock
* **Symptom:** `WorkspaceTransaction::apply_patch` hung indefinitely waiting on `git apply`.
* **Root Cause:** The forked child inherited `pipefd[1]` (the write end) and did not close it before `execvp()`. Because an open write descriptor still existed, the kernel never delivered EOF to `git apply`'s stdin while the parent blocked in `waitpid()`.
* **Resolution:** Immediately after `dup2(pipefd[0], STDIN_FILENO)` in the child, close **both** `pipefd[0]` and `pipefd[1]`; in the parent, close `pipefd[0]` before writing and `pipefd[1]` immediately after writing.
* **Invariant:** A pipe reader only receives EOF when **every** write FD across all processes is closed.

### Sequential Subprocess Coordination (`.git/index.lock` Collisions)
* **Lesson:** Dependent Git commands operating on the same repository (e.g., `git reset --hard HEAD` followed by `git clean -fd`) must be strictly serialized with `waitpid()`; otherwise concurrent execution collides on `.git/index.lock`. Encapsulating `fork`/`execvp`/`waitpid` in a shared helper (`execute_git`) keeps call sites clean and consistent.

### Draining Child Output Before `wait4()`
* **Lesson:** Linux pipe buffers have a fixed kernel capacity (typically 64 KB). Always drain stdout/stderr pipes **before** calling `wait4()`; waiting first deadlocks any child process whose output exceeds the kernel pipe buffer.

### `poll()` Timeout Unit Mismatch & Missing EOF Break
* **Bug 1 (Unit mismatch):** Computing `elapsed` in `std::chrono::microseconds` while subtracting from `timeout_ms` (milliseconds) caused processes running >5 ms to be killed immediately with `SIGKILL` (exit 137). Always cast both sides to `std::chrono::milliseconds`.
* **Bug 2 (Spin on EOF):** When `read()` returned `0` (clean EOF), omitting `else { break; }` caused `drain_output()` to spin on the closed FD until the wall-clock deadline killed the process.
* **Lesson:** When polling pipes with deadlines, handle `EINTR` with `continue`, distinguish `ret == 0` (deadline expired -> `SIGKILL`) from `bytes_read <= 0` (clean EOF -> `break`).

### Decoding `wait4()` Status & Kernel Resource Accounting
* **Lesson:** The integer `status` returned by `wait4()` bit-packs exit codes, termination signals, and core-dump flags—always decode it with POSIX macros (`WIFEXITED`, `WEXITSTATUS`, `WIFSIGNALED`, `WTERMSIG`).
* **Lesson:** Prefer kernel-maintained accounting (`struct rusage` via `wait4()` for `ru_utime`/`ru_stime`, and cgroups v2 `memory.peak` / `memory.events`) over userspace polling threads for accurate, zero-overhead telemetry.

### Non-Empty Directory Teardown in Mock/Test Cgroups
* **Symptom:** `std::filesystem::exists(cgroup_path)` remained `true` after `teardown_cgroup()`.
* **Root Cause:** `std::filesystem::remove()` fails with `ENOTEMPTY` when mock sysfs files exist inside a test cgroup directory.
* **Resolution:** Send atomic `cgroup.kill` first, then tear down with `std::filesystem::remove_all()`.

### `nlohmann::json::is_number_unsigned()` Rejects Positive Signed JSON Literals
* **Symptom:** `parse_execution_request` rejected `{"timeoutMs": 4500}` even though `4500` is a positive unsigned value.
* **Root Cause:** `nlohmann::json` parses `4500` constructed from C++ integer literals as `number_integer` (`int64_t`), for which `is_number_unsigned()` returns `false`.
* **Resolution:** Accept `(v.is_number_unsigned() && v.get<uint64_t>() > 0) || (v.is_number_integer() && v.get<int64_t>() > 0)`.

### Subprocess `git reset` Stdout Corrupting NDJSON Daemon Protocol
* **Symptom:** Real subprocess NDJSON test failed with `parse error: invalid literal; last read: 'H'` after the first request.
* **Root Cause:** `git reset --hard HEAD` and `git clean -fd` inside `WorkspaceTransaction` wrote `HEAD is now at ...` to inherited `STDOUT_FILENO`, interleaving plain text into `worker_daemon`'s NDJSON stdout stream.
* **Resolution:** Redirect child `git` `STDOUT_FILENO` to `STDERR_FILENO` via `dup2(STDERR_FILENO, STDOUT_FILENO)` in `WorkspaceTransaction::execute_git()` and `apply_patch()`, keeping `stdout` strictly reserved for NDJSON responses.

### Offline `uv run pytest` Cold Startup Budget in `--network none` Containers
* **Symptom:** Sequential `PUBLIC_RUN` + `HIDDEN_SUBMIT` `uv run pytest` invocations exceeded the 5s wall-clock timeout (`TIME_LIMIT_EXCEEDED`) under cold cache/overlayfs.
* **Resolution:** Pre-sync `.venv` during Docker image build, lock `.venv` read-only, set `UV_OFFLINE=1` and `UV_NO_SYNC=1`, and configure `CODEFORGE_TIMEOUT_MS=10000` in the worker container environment.

### Hidden Test `stderr` Leakage Under `mask_hidden_output`
* **Symptom:** Enabling `CODEFORGE_MASK_HIDDEN_OUTPUT=1` masked `hid_res.stdout_data` with `[hidden test output masked]`, but still appended raw `hid_res.stderr_data` into the response `stderr`.
* **Root Cause:** `ExecutionEngine::execute()` only gated `combined_stdout` on `config_.mask_hidden_output`, leaving `combined_stderr` unmasked for assertion failures or tracebacks emitted on `stderr`.
* **Resolution:** Gate both hidden `stdout` and hidden `stderr` on `config_.mask_hidden_output` (replacing non-empty hidden stderr with `[hidden test stderr masked]`) and cap `combined_stderr` with `append_capped()`.

### Hermetic C++20 Builds vs. `.gitignore`d Build Directories
* **Symptom / Risk:** Keeping `build/` inside a challenge's `.gitignore` preserves compiled `.o` / test binaries across `WorkspaceTransaction` runs (`git clean -fd` skips ignored dirs), allowing stale binaries or coarse mtime resolution to leak one candidate's compiled patch into the next session.
* **Resolution:** Pre-install static GoogleTest (`libgtest.a`, `libgtest_main.a`, `GTestConfig.cmake`) into `/usr/local` during the worker image build and leave `build/` **unignored** in challenge repositories so `~WorkspaceTransaction()`'s `git clean -fd` removes all compiled artifacts hermetically after every run.

### Pipe-EOF Wall-Clock Timeout Bypass (`close(1); close(2)`) & Child `STDIN` Leak
* **Symptom / Risk:** A child process closing `STDOUT_FILENO`/`STDERR_FILENO` caused `drain_output()` to exit on `read() == 0` (EOF) without killing the child, leaving `wait4()` blocked indefinitely past `timeout_ms`. Simultaneously, inheriting `STDIN_FILENO` from `worker_daemon` let child code mutate the shared NDJSON pipe (`O_NONBLOCK`).
* **Resolution:** Track the monotonic deadline across both pipe polling and child exit (`waitid(..., WEXITED | WNOHANG | WNOWAIT)` loop until deadline), redirect child `STDIN_FILENO` to `/dev/null` and `SIGPIPE` to `SIG_DFL`, and use `pipe2(..., O_CLOEXEC)` for separate `stdout`/`stderr` pipes.

---

## Redis Streams & Telemetry Pipeline

### Blocking `XREADGROUP` Connection Isolation, Trimmed PEL Entries & Batch FK Poison Pills
* **Risk 1 (Shared connection stall):** Calling `XREADGROUP ... BLOCK <ms>` on the same `ioredis` connection used by `XADD` and `RedisPatchStore` head-of-line blocks all patch sync and ingestion commands while the consumer waits. Always use a dedicated `redis.duplicate({ commandTimeout: ... })` connection exclusively for blocking stream reads, and omit `BLOCK` entirely when `blockMs <= 0` (`BLOCK 0` blocks indefinitely in Redis).
* **Risk 2 (Redis 7 trimmed pending entries):** When `XADD ... MAXLEN ~` evicts a stream entry while it is still pending in a consumer group PEL, `XAUTOCLAIM` returns `[streamId, null]`. Explicitly `XACK` `null`-payload entries instead of forwarding ghost empty strings to the DLQ.
* **Risk 3 (Single FK poison pill aborting a 500-event batch):** A single orphaned `sessionId` (`Prisma P2003`) inside a micro-batched `createMany` fails the whole batch; on non-transient data/constraint errors (`P2003`, `P2000`, `P2007`, `P2025`, `22P02`), fall back to per-message isolation so valid sibling events commit while only the bad message moves to `telemetry:dlq`.
