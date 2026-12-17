import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TelemetryIngestRequest,
  TelemetryIngestResponse,
} from '@codeforge/shared-types';
import { ApiClientError } from '../src/lib/api-client';
import {
  TelemetryBatcher,
  type TelemetryStorage,
} from '../src/lib/telemetry-batcher';

class InMemoryStorage implements TelemetryStorage {
  public readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function makeSuccessSender() {
  const calls: Array<{
    request: TelemetryIngestRequest;
    options?: { keepalive?: boolean };
  }> = [];

  const sendBatch = vi.fn(
    async (
      request: TelemetryIngestRequest,
      options?: { keepalive?: boolean }
    ): Promise<TelemetryIngestResponse> => {
      calls.push({ request, options });
      const highestSeqId = request.events.reduce(
        (max, evt) => Math.max(max, evt.seqId),
        0
      );
      return {
        accepted: request.events.length,
        sessionId: request.sessionId,
        highestSeqId,
        receivedAt: '2026-12-17T00:00:00.000Z',
      };
    }
  );

  return { sendBatch, calls };
}

describe('TelemetryBatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Happy Path & Policy Modes', () => {
    it('enforces zero background polling in B2C_TRAIN even after 10 minutes', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
        fileFocusDebounceMs: 100,
        editBurstQuietMs: 200,
      });

      batcher.attachSession('sess-b2c', 'B2C_TRAIN');
      batcher.recordFileFocus('src/a.py', 'code');
      await vi.advanceTimersByTimeAsync(150);
      batcher.recordEditActivity('src/a.py', 'x = 1\n', 'x = 2\n');
      await vi.advanceTimersByTimeAsync(250);
      batcher.recordLifecycle('ACTIVE', 'tab');

      // 3 committed events are durable in WAL, 0 network calls yet
      expect(batcher.getSnapshot().pendingCount).toBe(3);
      expect(sendBatch).not.toHaveBeenCalled();

      // Advance 10 minutes: ZERO background polling in B2C_TRAIN
      await vi.advanceTimersByTimeAsync(600_000);
      expect(sendBatch).not.toHaveBeenCalled();
      expect(batcher.getSnapshot().pendingCount).toBe(3);

      // Explicit flush delivers all 3 events
      await batcher.flushNow();
      expect(sendBatch).toHaveBeenCalledTimes(1);
      expect(sendBatch.mock.calls[0][0].events).toHaveLength(3);
      expect(batcher.getSnapshot().pendingCount).toBe(0);
      expect(batcher.getLastEnqueuedSeqId()).toBe(3);

      batcher.dispose();
    });

    it('flushes at exact B2C_TRAIN batch size boundary (19 buffered -> 20 triggers flush)', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
      });

      batcher.attachSession('sess-cap', 'B2C_TRAIN');

      for (let i = 0; i < 19; i++) {
        batcher.recordLifecycle('ACTIVE', `tick-${i}`);
      }
      expect(batcher.getSnapshot().pendingCount).toBe(19);
      expect(sendBatch).not.toHaveBeenCalled();

      // 20th event crosses maxBatchSize (20) and triggers automatic flush
      batcher.recordLifecycle('ACTIVE', 'tick-19');
      await vi.waitFor(() => expect(sendBatch).toHaveBeenCalledTimes(1));
      expect(sendBatch.mock.calls[0][0].events).toHaveLength(20);
      expect(batcher.getSnapshot().pendingCount).toBe(0);

      batcher.dispose();
    });

    it('flushes when serialized batch crosses maxBatchBytes (32768 bytes)', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
      });

      batcher.attachSession('sess-bytes', 'B2C_TRAIN');

      const hugeReason = 'r'.repeat(18_000);
      batcher.recordLifecycle('ACTIVE', hugeReason);
      expect(sendBatch).not.toHaveBeenCalled();

      batcher.recordLifecycle('ACTIVE', hugeReason);
      await vi.waitFor(() => expect(batcher.getSnapshot().pendingCount).toBe(0));
      // 2 * ~18KB exceeds maxBatchBytes (32768), so flush triggers and splits into 2 byte-safe chunks
      expect(sendBatch).toHaveBeenCalledTimes(2);
      expect(sendBatch.mock.calls[0][0].events).toHaveLength(1);
      expect(sendBatch.mock.calls[1][0].events).toHaveLength(1);
      expect(batcher.getSnapshot().pendingCount).toBe(0);

      batcher.dispose();
    });

    it('uses lazy dirty-age timer (30s) in B2B_OA and stops timers once buffer is clean', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
      });

      batcher.attachSession('sess-oa', 'B2B_OA');

      // Idle buffer for 5 minutes -> 0 flushes
      await vi.advanceTimersByTimeAsync(300_000);
      expect(sendBatch).not.toHaveBeenCalled();

      // 1 event -> waits 30s dirtyFlushIntervalMs, then flushes
      batcher.recordLifecycle('ACTIVE', 'start');
      await vi.advanceTimersByTimeAsync(29_999);
      expect(sendBatch).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(sendBatch).toHaveBeenCalledTimes(1));
      expect(batcher.getSnapshot().pendingCount).toBe(0);

      // Once clean, idle for another 5 minutes -> 0 further flushes
      await vi.advanceTimersByTimeAsync(300_000);
      expect(sendBatch).toHaveBeenCalledTimes(1);

      batcher.dispose();
    });

    it('enforces B2B_OA immediate paste-spike flush at 120 chars (119 buffered, 120 flushes) and ignores paste flush in B2C_TRAIN', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
      });

      // B2B_OA: 119 chars stays buffered
      batcher.attachSession('sess-oa-paste', 'B2B_OA');
      batcher.recordEditActivity('src/main.cpp', '', 'a'.repeat(119), 119);
      expect(sendBatch).not.toHaveBeenCalled();

      // 120 chars triggers immediate EDIT_BURST commit + flush
      batcher.recordPaste('src/main.cpp', 120);
      await vi.waitFor(() => expect(sendBatch).toHaveBeenCalledTimes(1));
      const sentPayload = sendBatch.mock.calls[0][0].events[0].payload;
      expect(sendBatch.mock.calls[0][0].events[0].eventType).toBe('EDIT_BURST');
      expect(sentPayload.maxPasteChunkChars).toBe(120);
      expect(sentPayload.filePath).toBe('src/main.cpp');

      // B2C_TRAIN: immediatePasteFlushChars is null -> 500 chars does NOT force immediate flush
      batcher.attachSession('sess-b2c-paste', 'B2C_TRAIN');
      batcher.recordEditActivity('src/main.cpp', '', 'b'.repeat(500), 500);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sendBatch).toHaveBeenCalledTimes(1); // still only the B2B_OA call

      batcher.dispose();
    });

    it('recovers unacked WAL events across refresh, prunes server-flushed seqIds, and keeps seqIds monotonic', async () => {
      const storage = new InMemoryStorage();
      const firstSender = makeSuccessSender();
      const batcher1 = new TelemetryBatcher({
        sendBatch: firstSender.sendBatch,
        storage,
        fileFocusDebounceMs: 0,
      });

      batcher1.attachSession('sess-wal', 'B2C_TRAIN', 0);
      batcher1.recordFileFocus('src/a.py', 'code'); // seqId 1
      batcher1.recordLifecycle('ACTIVE', 'step-1'); // seqId 2
      batcher1.recordLifecycle('ACTIVE', 'step-2'); // seqId 3
      expect(batcher1.getSnapshot().pendingCount).toBe(3);
      batcher1.dispose(); // simulate page unload before flush

      // Fresh instance after page refresh where server already had seqId <= 1
      const secondSender = makeSuccessSender();
      const batcher2 = new TelemetryBatcher({
        sendBatch: secondSender.sendBatch,
        storage,
        fileFocusDebounceMs: 0,
      });

      batcher2.attachSession('sess-wal', 'B2C_TRAIN', 1);
      await vi.waitFor(() => expect(secondSender.sendBatch).toHaveBeenCalledTimes(1));

      // Only seqId 2 and 3 replayed (seqId 1 pruned)
      const replayed = secondSender.calls[0].request.events;
      expect(replayed.map((e) => e.seqId)).toEqual([2, 3]);

      // Subsequent event gets monotonic seqId 4
      batcher2.recordLifecycle('ACTIVE', 'step-3');
      await batcher2.flushNow();
      expect(secondSender.calls[1].request.events.map((e) => e.seqId)).toEqual([4]);
      expect(batcher2.getLastEnqueuedSeqId()).toBe(4);

      batcher2.dispose();
    });

    it('tracks FILE_FOCUS debounce, rapid tab flips, dwellMs, and EDIT_BURST accumulation/switches', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch, calls } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
        fileFocusDebounceMs: 1_500,
        editBurstQuietMs: 8_000,
      });

      batcher.attachSession('sess-signals', 'B2C_TRAIN');

      // Focus file A at t=0 -> settles after 1500ms
      batcher.recordFileFocus('src/a.py', 'code');
      await vi.advanceTimersByTimeAsync(1_500);

      // Duplicate focus on same file + viewMode is ignored
      batcher.recordFileFocus('src/a.py', 'code');

      // Edit file A twice within quiet window
      await vi.advanceTimersByTimeAsync(2_000); // t=3500
      batcher.recordEditActivity('src/a.py', 'a = 1\n', 'a = 1\nb = 2\n');
      await vi.advanceTimersByTimeAsync(1_000); // t=4500
      batcher.recordEditActivity('src/a.py', 'a = 1\nb = 2\n', 'a = 1\nb = 3\n');

      // Rapidly flip A -> B -> C before 1500ms debounce settles (at t=5000, t=5400)
      await vi.advanceTimersByTimeAsync(500); // t=5000
      batcher.recordFileFocus('src/b.py', 'code');
      await vi.advanceTimersByTimeAsync(400); // t=5400
      batcher.recordFileFocus('src/c.py', 'diff');

      // Wait for focus debounce to settle for C
      await vi.advanceTimersByTimeAsync(1_500);

      // Edit C and call flushNow() immediately before quiet window expires
      batcher.recordEditActivity('src/c.py', 'c = 1\n', 'c = 1\nd = 2\ne = 3\n');
      await batcher.flushNow();

      expect(calls).toHaveLength(1);
      const events = calls[0].request.events;
      expect(events.map((e) => e.eventType)).toEqual([
        'FILE_FOCUS', // a.py
        'EDIT_BURST', // a.py committed when switching away to b.py
        'FILE_FOCUS', // c.py (b.py coalesced away!)
        'EDIT_BURST', // c.py committed on flushNow()
      ]);

      expect(events[0].payload).toMatchObject({
        filePath: 'src/a.py',
        prevFilePath: null,
        dwellMs: 0,
        viewMode: 'code',
      });
      expect(events[1].payload).toMatchObject({
        filePath: 'src/a.py',
        linesAdded: 2,
        linesRemoved: 1,
        editCount: 2,
        durationMs: 1_000,
      });
      expect(events[2].payload).toMatchObject({
        filePath: 'src/c.py',
        prevFilePath: 'src/a.py',
        dwellMs: 5_000,
        viewMode: 'diff',
      });
      expect(events[3].payload).toMatchObject({
        filePath: 'src/c.py',
        linesAdded: 2,
        linesRemoved: 0,
        editCount: 1,
      });

      batcher.dispose();
    });

    it('tracks activeDurationMs across HIDDEN/IDLE/RESUMED and flushes with keepalive on HIDDEN', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch, calls } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
      });

      batcher.attachSession('sess-life', 'B2C_TRAIN');

      // Active for 5s -> HIDDEN
      await vi.advanceTimersByTimeAsync(5_000);
      batcher.recordLifecycle('HIDDEN', 'visibilitychange');

      await vi.waitFor(() => expect(sendBatch).toHaveBeenCalledTimes(1));
      expect(calls[0].options?.keepalive).toBe(true);
      expect(calls[0].request.events[0].payload).toEqual({
        state: 'HIDDEN',
        activeDurationMs: 5_000,
        reason: 'visibilitychange',
      });

      // Hidden for 10s -> active clock stays paused at 5_000ms
      await vi.advanceTimersByTimeAsync(10_000);
      batcher.recordLifecycle('RESUMED', 'visibilitychange');
      // Active for 3s -> IDLE
      await vi.advanceTimersByTimeAsync(3_000);
      batcher.recordLifecycle('IDLE', 'inactivity');

      await batcher.flushNow();
      expect(calls[1].request.events.map((e) => e.payload)).toEqual([
        {
          state: 'RESUMED',
          activeDurationMs: 5_000,
          reason: 'visibilitychange',
        },
        {
          state: 'IDLE',
          activeDurationMs: 8_000,
          reason: 'inactivity',
        },
      ]);

      batcher.dispose();
    });
  });

  describe('Unhappy Paths & Zero-Mutation Invariants', () => {
    it('preserves unacked events in memory & WAL on 500/network failure and succeeds on retry', async () => {
      const storage = new InMemoryStorage();
      const sendBatch = vi
        .fn<
          (
            req: TelemetryIngestRequest,
            opts?: { keepalive?: boolean }
          ) => Promise<TelemetryIngestResponse>
        >()
        .mockRejectedValueOnce(new ApiClientError(500, 'INTERNAL', 'DB down'))
        .mockImplementationOnce(async (req) => ({
          accepted: req.events.length,
          sessionId: req.sessionId,
          highestSeqId: req.events[req.events.length - 1].seqId,
          receivedAt: '2026-12-17T00:00:00.000Z',
        }));

      const batcher = new TelemetryBatcher({ sendBatch, storage });
      batcher.attachSession('sess-retry', 'B2C_TRAIN');
      batcher.recordLifecycle('ACTIVE', 'e1');
      batcher.recordLifecycle('ACTIVE', 'e2');

      await batcher.flushNow();
      expect(sendBatch).toHaveBeenCalledTimes(1);
      expect(batcher.getSnapshot().pendingCount).toBe(2);
      expect(batcher.getSnapshot().lastError).toContain('DB down');

      const walAfterFail = JSON.parse(
        storage.getItem('codeforge:telemetry:v1:sess-retry')!
      );
      expect(walAfterFail.events).toHaveLength(2);

      // Retry delivers both preserved events cleanly
      await batcher.flushNow();
      expect(sendBatch).toHaveBeenCalledTimes(2);
      expect(batcher.getSnapshot().pendingCount).toBe(0);
      expect(batcher.getSnapshot().lastError).toBeNull();

      batcher.dispose();
    });

    it('drops pending queue and clears WAL on 409 Conflict or 404 Not Found to stop retry loops', async () => {
      for (const statusCode of [409, 404] as const) {
        const storage = new InMemoryStorage();
        const sendBatch = vi.fn(async () => {
          throw new ApiClientError(statusCode, 'GONE', 'Session closed');
        });

        const batcher = new TelemetryBatcher({ sendBatch, storage });
        batcher.attachSession(`sess-${statusCode}`, 'B2B_OA');
        batcher.recordLifecycle('ACTIVE', 'e1');

        await batcher.flushNow();
        expect(sendBatch).toHaveBeenCalledTimes(1);
        expect(batcher.getSnapshot().pendingCount).toBe(0);
        expect(
          storage.getItem(`codeforge:telemetry:v1:sess-${statusCode}`)
        ).toBeNull();

        // Advance timers and flush again -> zero additional calls
        await vi.advanceTimersByTimeAsync(120_000);
        await batcher.flushNow();
        expect(sendBatch).toHaveBeenCalledTimes(1);

        batcher.dispose();
      }
    });

    it('degrades gracefully without throwing when localStorage throws QuotaExceededError or contains corrupt JSON', async () => {
      const brokenStorage: TelemetryStorage = {
        getItem: vi.fn(() => '{corrupt json'),
        setItem: vi.fn(() => {
          throw new Error('QuotaExceededError');
        }),
        removeItem: vi.fn(() => {
          throw new Error('SecurityError');
        }),
      };

      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage: brokenStorage,
      });

      expect(() => batcher.attachSession('sess-broken', 'B2C_TRAIN')).not.toThrow();
      expect(() => batcher.recordLifecycle('ACTIVE', 'ok')).not.toThrow();
      expect(batcher.getSnapshot().pendingCount).toBe(1);

      await expect(batcher.flushNow()).resolves.toBeUndefined();
      expect(sendBatch).toHaveBeenCalledTimes(1);
      expect(() => batcher.clearSession('sess-broken')).not.toThrow();

      batcher.dispose();
    });

    it('ignores calls when detached (zero network calls and zero WAL writes)', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({ sendBatch, storage });

      batcher.recordFileFocus('src/a.py');
      batcher.recordEditActivity('src/a.py', '', 'x');
      batcher.recordPaste('src/a.py', 200);
      batcher.recordLifecycle('HIDDEN');
      await batcher.flushNow();

      expect(sendBatch).not.toHaveBeenCalled();
      expect(storage.data.size).toBe(0);
      expect(batcher.getLastEnqueuedSeqId()).toBe(0);
    });
  });

  describe('Edge & Boundary Cases', () => {
    it('makes zero network calls when flushNow() is invoked on an empty buffer', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({ sendBatch, storage });

      batcher.attachSession('sess-empty', 'B2C_TRAIN');
      await batcher.flushNow();
      expect(sendBatch).not.toHaveBeenCalled();
      expect(batcher.getLastEnqueuedSeqId()).toBe(0);

      batcher.dispose();
    });

    it('enforces exact B2B_OA batch size boundary (14 buffered -> 15 triggers flush)', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({ sendBatch, storage });

      batcher.attachSession('sess-oa-cap', 'B2B_OA');
      for (let i = 0; i < 14; i++) {
        batcher.recordLifecycle('ACTIVE', `e-${i}`);
      }
      expect(sendBatch).not.toHaveBeenCalled();
      expect(batcher.getSnapshot().pendingCount).toBe(14);

      batcher.recordLifecycle('ACTIVE', 'e-14');
      await vi.waitFor(() => expect(sendBatch).toHaveBeenCalledTimes(1));
      expect(sendBatch.mock.calls[0][0].events).toHaveLength(15);

      batcher.dispose();
    });

    it('enforces ring buffer cap (maxBufferedEvents) by evicting oldest events when offline', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch, calls } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
        maxBufferedEvents: 5,
      });

      batcher.attachSession('sess-ring', 'B2C_TRAIN');
      for (let i = 1; i <= 8; i++) {
        batcher.recordLifecycle('ACTIVE', `ev-${i}`);
      }

      expect(batcher.getSnapshot().pendingCount).toBe(5);
      await batcher.flushNow();
      expect(calls[0].request.events.map((e) => e.seqId)).toEqual([4, 5, 6, 7, 8]);
      expect(batcher.getLastEnqueuedSeqId()).toBe(8);

      batcher.dispose();
    });

    it('chunks large WAL recovery batches according to policy maxBatchSize and coalesces concurrent flushes', async () => {
      const storage = new InMemoryStorage();
      const preSeededEvents = Array.from({ length: 25 }, (_, i) => ({
        seqId: i + 1,
        eventType: 'SESSION_LIFECYCLE' as const,
        clientTs: '2026-12-17T00:00:00.000Z',
        payload: { state: 'ACTIVE', activeDurationMs: i * 100 },
      }));
      storage.setItem(
        'codeforge:telemetry:v1:sess-chunk',
        JSON.stringify({ nextSeqId: 26, events: preSeededEvents })
      );

      let releaseFirst!: () => void;
      const calls: TelemetryIngestRequest[] = [];
      const sendBatch = vi.fn(async (req: TelemetryIngestRequest) => {
        calls.push(req);
        if (calls.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        return {
          accepted: req.events.length,
          sessionId: req.sessionId,
          highestSeqId: req.events[req.events.length - 1].seqId,
          receivedAt: '2026-12-17T00:00:00.000Z',
        };
      });

      const batcher = new TelemetryBatcher({ sendBatch, storage });
      batcher.attachSession('sess-chunk', 'B2C_TRAIN', 0);

      await vi.waitFor(() => expect(sendBatch).toHaveBeenCalledTimes(1));
      // Concurrent flush while first is in-flight coalesces instead of duplicating chunk 1
      const concurrentFlush = batcher.flushNow();
      releaseFirst();
      await concurrentFlush;

      expect(calls).toHaveLength(2);
      expect(calls[0].events).toHaveLength(20);
      expect(calls[1].events).toHaveLength(5);
      expect(batcher.getSnapshot().pendingCount).toBe(0);

      batcher.dispose();
    });

    it('cancels all pending timers on dispose() and guarantees zero post-dispose calls while keeping WAL intact', async () => {
      const storage = new InMemoryStorage();
      const { sendBatch } = makeSuccessSender();
      const batcher = new TelemetryBatcher({
        sendBatch,
        storage,
        fileFocusDebounceMs: 1_500,
        editBurstQuietMs: 8_000,
      });

      batcher.attachSession('sess-dispose', 'B2B_OA');
      batcher.recordFileFocus('src/a.py', 'code');
      batcher.recordEditActivity('src/a.py', '', 'line 1\n');
      batcher.recordLifecycle('ACTIVE', 'before-dispose');

      batcher.dispose();

      // Advance well past focus debounce, edit quiet window, and B2B_OA dirty flush timer
      await vi.advanceTimersByTimeAsync(120_000);
      expect(sendBatch).not.toHaveBeenCalled();

      // WAL retains committed event for future session recovery
      const raw = storage.getItem('codeforge:telemetry:v1:sess-dispose');
      expect(raw).not.toBeNull();
      expect(JSON.parse(raw!).events).toHaveLength(1);
    });

    it('splits large WAL batches into chunks respecting maxBatchBytes (32768) even when count < maxBatchSize', async () => {
      const storage = new InMemoryStorage();
      const bigEvents = Array.from({ length: 3 }, (_, i) => ({
        seqId: i + 1,
        eventType: 'SESSION_LIFECYCLE' as const,
        clientTs: '2026-12-17T00:00:00.000Z',
        payload: { state: 'ACTIVE', reason: 'x'.repeat(15_000) },
      }));
      storage.setItem(
        'codeforge:telemetry:v1:sess-byte-chunk',
        JSON.stringify({ nextSeqId: 4, events: bigEvents })
      );

      const { sendBatch, calls } = makeSuccessSender();
      const batcher = new TelemetryBatcher({ sendBatch, storage });
      batcher.attachSession('sess-byte-chunk', 'B2C_TRAIN', 0);

      await vi.waitFor(() => expect(batcher.getSnapshot().pendingCount).toBe(0));
      // 3 * ~15KB = ~45KB > 32768 -> split into 2 chunks ([2 events ~30KB], [1 event ~15KB])
      expect(calls).toHaveLength(2);
      for (const call of calls) {
        const serializedBytes = new TextEncoder().encode(JSON.stringify(call.request)).byteLength;
        expect(serializedBytes).toBeLessThanOrEqual(32_768);
      }
      expect(calls.flatMap((c) => c.request.events.map((e) => e.seqId))).toEqual([1, 2, 3]);

      batcher.dispose();
    });
  });
});
