# ADR 0002: Polymorphic Telemetry Storage and Composite B-Tree Indexing

* **Status:** Accepted
* **Date:** 2026-11-04
* **Deciders:** Dave (Nguyen Thanh Luan), Tech Lead

## Context & Problem
CodeForge captures 5 distinct high-frequency telemetry event types during candidate sessions. We need to store these divergent schemas without table bloat, support sub-millisecond timeline reconstruction for the LLM Judge, and prevent connection pool exhaustion during concurrent assessments.

## Decision
1. **Polymorphic Storage:** Use an `event_type VARCHAR(40)` discriminator column paired with a binary `payload JSONB` column in `telemetry_events`.
2. **Composite B-Tree Index:** Create a B-Tree index on `(session_id, seq_id ASC)`.
3. **Write-Behind Ingestion:** Ingest telemetry via Redis Streams / BullMQ; a worker flushes batches into PostgreSQL and updates `sessions.last_flushed_seq_id = N` once per batch.
4. **Consistency Barrier:** Submissions enforce `last_flushed_seq_id >= final_seq_id` before invoking evaluation.

## Consequences & Trade-offs
* **Zero-Sort Reads:** Reconstruction queries (`WHERE session_id = ? ORDER BY seq_id ASC`) traverse the B-Tree in $O(\log N)$ and read leaf nodes sequentially with no in-memory sorting.
* **No Lock Contention:** Eliminates frequent per-event row-level locks on `sessions`, preserving database connection slots under high load.
