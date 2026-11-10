# ADR 0001: Stateless Container Runner with C++ Supervisor (1C Evolved)

* **Status:** Accepted
* **Date:** 2026-11-04
* **Deciders:** Dave (Nguyen Thanh Luan), Tech Lead

## Context & Problem
We need isolated, safe, low-latency execution for multi-file repository debugging challenges. We evaluated running persistent per-user microVMs (Firecracker), stateful C++ sandboxes, and stateless container runners.

## Decision
Adopt the **1C Evolved** model:
1. Workspace editing state is decoupled from execution and buffered in Redis as unified `git diff` patches.
2. A warm pool of stateless, network-disabled (`--network none`), rootless Docker containers runs a lightweight C++20 supervisor daemon.
3. The supervisor handles patch injection, `tree-sitter` AST checks, process execution inside `cgroups v2`, and immediate RAII workspace reset (`git reset --hard HEAD && git clean -fdx`).

## Consequences & Trade-offs
* **Latency:** Eliminates the 800ms–2500ms container boot penalty per run, achieving <200ms turnaround on warm containers.
* **Cost:** Eliminates idle RAM consumption from keeping persistent VMs alive while candidates think.
* **Invariants Required:** Workspace reset logic must handle untracked files and build artifacts (`-fdx`), and patch paths must be sanitized against directory traversal prior to `git apply`.
