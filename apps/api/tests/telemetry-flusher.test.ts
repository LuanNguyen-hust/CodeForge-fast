import { describe, expect, it, vi } from 'vitest';
import { loadApiConfig } from '../src/config/env';
import { InMemoryTelemetryRepository } from '../src/repositories/telemetry-repository';
import { TelemetryFlusher } from '../src/services/telemetry_flusher';
import {
  InMemoryTelemetryQueue,
  RedisStreamTelemetryQueue,
  type QueuedTelemetryEnvelope,
  type RedisStreamClientLike,
} from '../src/stores/telemetry-queue';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

function makeEnvelope(
  seqId: number,
  overrides: Partial<QueuedTelemetryEnvelope> = {}
): QueuedTelemetryEnvelope {
  const now = new Date(1_700_000_000_000 + seqId * 100).toISOString();
  return {
    sessionId: SESSION_A,
    source: 'CLIENT',
    seqId,
    eventType: 'FILE_FOCUS',
    clientTs: now,
    receivedAt: now,
    payload: { filePath: 'src/main.py', seqId },
    ...overrides,
  };
}

describe('Telemetry Config Defaults & Bounds', () => {
  it('loads sane telemetry defaults and validates explicit overrides and bounds', () => {
    const defaults = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    });
    expect(defaults.telemetryStreamKey).toBe('telemetry:events');
    expect(defaults.telemetryDlqStreamKey).toBe('telemetry:dlq');
    expect(defaults.telemetryConsumerGroup).toBe('telemetry-flushers');
    expect(defaults.telemetryStreamMaxLen).toBe(100_000);
    expect(defaults.telemetryFlushBatchSize).toBe(500);
    expect(defaults.telemetryFlushIntervalMs).toBe(1000);
    expect(defaults.telemetryMaxDeliveries).toBe(3);
    expect(defaults.telemetryClaimIdleMs).toBe(30_000);
    expect(defaults.telemetryMaxEventsPerRequest).toBe(100);
    expect(defaults.telemetryMaxBatchBytes).toBe(65_536);

    const custom = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
      TELEMETRY_STREAM_KEY: 'custom:stream',
      TELEMETRY_DLQ_STREAM_KEY: 'custom:dlq',
      TELEMETRY_CONSUMER_GROUP: 'custom-group',
      TELEMETRY_STREAM_MAX_LEN: '500',
      TELEMETRY_FLUSH_BATCH_SIZE: '25',
      TELEMETRY_FLUSH_INTERVAL_MS: '100',
      TELEMETRY_MAX_DELIVERIES: '5',
      TELEMETRY_CLAIM_IDLE_MS: '5000',
      TELEMETRY_MAX_EVENTS_PER_REQUEST: '50',
      TELEMETRY_MAX_BATCH_BYTES: '8192',
    });
    expect(custom.telemetryStreamKey).toBe('custom:stream');
    expect(custom.telemetryDlqStreamKey).toBe('custom:dlq');
    expect(custom.telemetryConsumerGroup).toBe('custom-group');
    expect(custom.telemetryStreamMaxLen).toBe(500);
    expect(custom.telemetryFlushBatchSize).toBe(25);
    expect(custom.telemetryFlushIntervalMs).toBe(100);
    expect(custom.telemetryMaxDeliveries).toBe(5);
    expect(custom.telemetryClaimIdleMs).toBe(5000);
    expect(custom.telemetryMaxEventsPerRequest).toBe(50);
    expect(custom.telemetryMaxBatchBytes).toBe(8192);

    expect(() =>
      loadApiConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        TELEMETRY_MAX_EVENTS_PER_REQUEST: '501',
      })
    ).toThrow();
    expect(() =>
      loadApiConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        TELEMETRY_MAX_BATCH_BYTES: '512',
      })
    ).toThrow();
  });
});

describe('TelemetryFlusher & InMemoryTelemetryQueue / Repository', () => {
  it('drains batches, persists events, advances monotonic watermarks, and acks entries', async () => {
    const watermarkUpdates: Array<{ sessionId: string; seqId: number }> = [];
    const queue = new InMemoryTelemetryQueue();
    const repo = new InMemoryTelemetryRepository({
      onWatermarkAdvance: (sessionId, lastFlushedSeqId) => {
        watermarkUpdates.push({ sessionId, seqId: lastFlushedSeqId });
      },
    });
    const flusher = new TelemetryFlusher(queue, repo, {
      batchSize: 50,
      flushIntervalMs: 50,
      maxDeliveries: 3,
      claimIdleMs: 1000,
    });

    await queue.enqueueBatch([makeEnvelope(1), makeEnvelope(2), makeEnvelope(3)]);
    const res1 = await flusher.flushOnce({ blockMs: 0 });
    expect(res1).toEqual({
      claimedCount: 0,
      readCount: 3,
      insertedCount: 3,
      dlqCount: 0,
      ackedCount: 3,
    });
    expect(queue.pending.size).toBe(0);
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(3);
    expect(watermarkUpdates).toEqual([{ sessionId: SESSION_A, seqId: 3 }]);

    // Out-of-order lower seqId or duplicate batch must NOT regress watermark or duplicate rows
    await queue.enqueueBatch([
      makeEnvelope(2),
      makeEnvelope(1),
      makeEnvelope(1, { sessionId: SESSION_B }),
    ]);
    const res2 = await flusher.flushOnce({ blockMs: 0 });
    expect(res2.insertedCount).toBe(1); // Only SESSION_B seqId=1 is new
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(3);
    expect(await repo.getLastFlushedSeqId(SESSION_B)).toBe(1);

    const eventsA = await repo.listBySession(SESSION_A);
    expect(eventsA.map((e) => e.seqId)).toEqual([1, 2, 3]);
    expect(flusher.getMetrics()).toMatchObject({
      running: false,
      flushedEvents: 6,
      flushedBatches: 2,
      dlqEvents: 0,
      failedBatches: 0,
      lastFlushError: null,
    });
  });

  it('keeps CLIENT and SERVER seqIds isolated and assigns sequential SERVER seqIds', async () => {
    const queue = new InMemoryTelemetryQueue();
    const repo = new InMemoryTelemetryRepository();
    const flusher = new TelemetryFlusher(queue, repo, {
      batchSize: 50,
      flushIntervalMs: 50,
      maxDeliveries: 3,
      claimIdleMs: 1000,
    });

    await queue.enqueueBatch([makeEnvelope(1)]);
    await flusher.flushOnce({ blockMs: 0 });

    const s1 = await repo.insertServerEvent({
      sessionId: SESSION_A,
      eventType: 'TEST_EXECUTION',
      payload: { mode: 'PUBLIC_RUN', passedCount: 1 },
    });
    const s2 = await repo.insertServerEvent({
      sessionId: SESSION_A,
      eventType: 'SUBMISSION_BARRIER',
      payload: { satisfied: true },
    });

    expect(s1.seqId).toBe(1);
    expect(s1.source).toBe('SERVER');
    expect(s1.clockSkewMs).toBeNull();
    expect(s2.seqId).toBe(2);
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(1);

    const allEvents = await repo.listBySession(SESSION_A);
    expect(allEvents).toHaveLength(3);
    const serverOnly = await repo.listBySession(SESSION_A, { source: 'SERVER' });
    expect(serverOnly.map((e) => e.seqId)).toEqual([1, 2]);
  });

  it('reclaims stale pending messages after worker crash (XAUTOCLAIM simulation)', async () => {
    const queue = new InMemoryTelemetryQueue();
    const repo = new InMemoryTelemetryRepository();
    const flusher = new TelemetryFlusher(queue, repo, {
      consumerName: 'worker-alive',
      batchSize: 50,
      flushIntervalMs: 50,
      maxDeliveries: 3,
      claimIdleMs: 200,
    });

    await queue.enqueueBatch([makeEnvelope(1), makeEnvelope(2)]);

    // Simulate dead worker reading without acking
    const leaked = await queue.readBatch('worker-dead', 10, 0);
    expect(leaked).toHaveLength(2);
    expect(queue.pending.size).toBe(2);

    // Not stale yet (minIdleMs = 200) -> claimIdleMs check finds 0
    const tooEarly = await flusher.flushOnce({ blockMs: 0, claimIdleMs: 200 });
    expect(tooEarly.claimedCount).toBe(0);
    expect(queue.pending.size).toBe(2);

    // Backdate deliveredAtMs to simulate idle timeout
    for (const entry of queue.pending.values()) {
      entry.deliveredAtMs -= 500;
    }

    const recovered = await flusher.flushOnce({ blockMs: 0, claimIdleMs: 200 });
    expect(recovered).toEqual({
      claimedCount: 2,
      readCount: 0,
      insertedCount: 2,
      dlqCount: 0,
      ackedCount: 2,
    });
    expect(queue.pending.size).toBe(0);
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(2);
  });

  it('isolates malformed poison pills and max-delivery overflows to DLQ without wedging valid events', async () => {
    const queue = new InMemoryTelemetryQueue();
    const repo = new InMemoryTelemetryRepository();
    const flusher = new TelemetryFlusher(queue, repo, {
      batchSize: 50,
      flushIntervalMs: 50,
      maxDeliveries: 2,
      claimIdleMs: 100,
    });

    await queue.enqueueRaw('{not-valid-json');
    await queue.enqueueRaw(JSON.stringify({ ...makeEnvelope(1), seqId: 0 }));
    await queue.enqueueRaw(JSON.stringify({ ...makeEnvelope(2), clientTs: 'not-a-date' }));
    await queue.enqueueBatch([makeEnvelope(3)]);

    const res = await flusher.flushOnce({ blockMs: 0 });
    expect(res).toEqual({
      claimedCount: 0,
      readCount: 4,
      insertedCount: 1,
      dlqCount: 3,
      ackedCount: 4,
    });
    expect(queue.pending.size).toBe(0);
    expect(queue.dlqEntries).toHaveLength(3);
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(3);

    // Simulate a valid event exceeding maxDeliveries (e.g., after repeated crashes)
    await queue.enqueueBatch([makeEnvelope(4)]);
    const leaked = await queue.readBatch('worker-1', 1, 0);
    const entry = queue.pending.get(leaked[0].streamId)!;
    entry.deliveryCount = 2; // next claim increments to 3 > maxDeliveries(2)
    entry.deliveredAtMs -= 500;

    const dlqRes = await flusher.flushOnce({ blockMs: 0, claimIdleMs: 100 });
    expect(dlqRes.dlqCount).toBe(1);
    expect(dlqRes.insertedCount).toBe(0);
    expect(dlqRes.ackedCount).toBe(1);
    expect(queue.pending.size).toBe(0);
    expect(queue.dlqEntries).toHaveLength(4);
    expect(queue.dlqEntries[3].reason).toContain('Exceeded max deliveries');
  });

  it('does NOT ack valid messages when DB persistence fails and retries cleanly on next cycle', async () => {
    const queue = new InMemoryTelemetryQueue();
    const repo = new InMemoryTelemetryRepository();
    const flusher = new TelemetryFlusher(queue, repo, {
      batchSize: 50,
      flushIntervalMs: 50,
      maxDeliveries: 3,
      claimIdleMs: 100,
    });

    await queue.enqueueRaw('corrupted-json');
    await queue.enqueueBatch([makeEnvelope(1), makeEnvelope(2)]);

    repo.forceFailureNextBatch = true;
    await expect(flusher.flushOnce({ blockMs: 0 })).rejects.toThrow(
      'Simulated telemetry repository batch failure'
    );

    // Poison pill was isolated to DLQ & acked, while valid events remain unacked in pending
    expect(queue.dlqEntries).toHaveLength(1);
    expect(queue.pending.size).toBe(2);
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(0);
    expect(flusher.getMetrics().failedBatches).toBe(1);
    expect(flusher.getMetrics().lastFlushError).toContain('Simulated telemetry repository');

    // Backdate pending entries so flusher reclaims and persists them on retry
    for (const entry of queue.pending.values()) {
      entry.deliveredAtMs -= 500;
    }
    const retryRes = await flusher.flushOnce({ blockMs: 0, claimIdleMs: 100 });
    expect(retryRes.insertedCount).toBe(2);
    expect(retryRes.ackedCount).toBe(2);
    expect(queue.pending.size).toBe(0);
    expect(await repo.getLastFlushedSeqId(SESSION_A)).toBe(2);
    expect(flusher.getMetrics().lastFlushError).toBeNull();
  });

  it('enforces exact batchSize boundaries, serializes concurrent flushOnce calls, and trims InMemoryTelemetryQueue maxLen', async () => {
    const queue = new InMemoryTelemetryQueue({ maxLen: 4 });
    const repo = new InMemoryTelemetryRepository();
    const flusher = new TelemetryFlusher(queue, repo, {
      batchSize: 2,
      flushIntervalMs: 50,
      maxDeliveries: 3,
      claimIdleMs: 1000,
    });

    // Overflow maxLen=4 with 6 envelopes -> oldest 2 trimmed, newest 4 retained (seqId 3..6)
    await queue.enqueueBatch([
      makeEnvelope(1),
      makeEnvelope(2),
      makeEnvelope(3),
      makeEnvelope(4),
      makeEnvelope(5),
      makeEnvelope(6),
    ]);
    expect(queue.getUnreadCount()).toBe(4);

    // Concurrent flushOnce calls must serialize cleanly: 2 + 2 + 0
    const [r1, r2, r3] = await Promise.all([
      flusher.flushOnce({ blockMs: 0 }),
      flusher.flushOnce({ blockMs: 0 }),
      flusher.flushOnce({ blockMs: 0 }),
    ]);
    expect([r1.insertedCount, r2.insertedCount, r3.insertedCount]).toEqual([2, 2, 0]);
    const persisted = await repo.listBySession(SESSION_A);
    expect(persisted.map((e) => e.seqId)).toEqual([3, 4, 5, 6]);
  });

  it('supports background start/stop loop and waitForSequenceBarrier (immediate, async wake-up, timeout)', async () => {
    const queue = new InMemoryTelemetryQueue();
    const repo = new InMemoryTelemetryRepository();
    const flusher = new TelemetryFlusher(queue, repo, {
      batchSize: 20,
      flushIntervalMs: 30,
      maxDeliveries: 3,
      claimIdleMs: 1000,
    });

    // 1. expectedClientSeqId <= 0 returns immediately
    const zeroBarrier = await flusher.waitForSequenceBarrier(SESSION_A, 0, 500);
    expect(zeroBarrier).toEqual({
      expectedClientSeqId: 0,
      flushedClientSeqId: 0,
      satisfied: true,
      waitMs: 0,
      telemetryIncomplete: false,
    });

    // 2. Async wake-up via background loop + barrier listener
    await flusher.start();
    await flusher.start(); // idempotent second start
    expect(flusher.getMetrics().running).toBe(true);

    setTimeout(() => {
      void queue.enqueueBatch([makeEnvelope(1), makeEnvelope(2)]);
    }, 25);

    const satisfiedBarrier = await flusher.waitForSequenceBarrier(SESSION_A, 2, 1000);
    expect(satisfiedBarrier.satisfied).toBe(true);
    expect(satisfiedBarrier.telemetryIncomplete).toBe(false);
    expect(satisfiedBarrier.flushedClientSeqId).toBe(2);

    // 3. Immediate return when watermark already satisfied
    const immediateBarrier = await flusher.waitForSequenceBarrier(SESSION_A, 2, 500);
    expect(immediateBarrier.satisfied).toBe(true);
    expect(immediateBarrier.waitMs).toBeLessThan(20);

    // 4. Timeout does not throw and reports telemetryIncomplete: true
    const timedOut = await flusher.waitForSequenceBarrier(SESSION_A, 10, 60);
    expect(timedOut.satisfied).toBe(false);
    expect(timedOut.telemetryIncomplete).toBe(true);
    expect(timedOut.expectedClientSeqId).toBe(10);
    expect(timedOut.flushedClientSeqId).toBe(2);

    await flusher.stop();
    expect(flusher.getMetrics().running).toBe(false);
  });

  it('RedisStreamTelemetryQueue separates write/read clients, omits BLOCK 0, and handles BUSYGROUP & XPENDING', async () => {
    const xgroupCalls: unknown[][] = [];
    const writeCalls: unknown[][] = [];
    const readCalls: unknown[][] = [];

    const writeRedis: RedisStreamClientLike = {
      xgroup: vi.fn(async (...args: unknown[]) => {
        xgroupCalls.push(args);
        throw new Error('BUSYGROUP Consumer Group name already exists');
      }),
      xadd: vi.fn(async (...args: unknown[]) => {
        writeCalls.push(['xadd', ...args]);
        return '1700000000000-0';
      }),
      xreadgroup: vi.fn(async () => null),
      xautoclaim: vi.fn(async () => [
        '0-0',
        [['1700000000000-0', ['payload', JSON.stringify(makeEnvelope(1))]]],
        [],
      ]),
      xpending: vi.fn(async (...args: unknown[]) => {
        if (args.length === 2) {
          return [1, '1700000000000-0', '1700000000000-0', [['c1', '1']]];
        }
        return [['1700000000000-0', 'c1', 5000, 3]];
      }),
      xack: vi.fn(async () => 1),
      xlen: vi.fn(async () => 2),
    };

    const readRedis: RedisStreamClientLike = {
      ...writeRedis,
      xreadgroup: vi.fn(async (...args: unknown[]) => {
        readCalls.push(args);
        return [
          [
            'telemetry:events',
            [
              ['1700000000001-0', ['payload', JSON.stringify(makeEnvelope(2))]],
              ['1700000000002-0', ['payload', '{broken']],
            ],
          ],
        ];
      }),
    };

    const redisQueue = new RedisStreamTelemetryQueue(writeRedis, readRedis, {
      streamKey: 'telemetry:events',
      dlqStreamKey: 'telemetry:dlq',
      consumerGroup: 'telemetry-flushers',
      maxLen: 1000,
    });

    await expect(redisQueue.ensureGroup()).resolves.toBeUndefined();
    expect(xgroupCalls[0]).toEqual([
      'CREATE',
      'telemetry:events',
      'telemetry-flushers',
      '0',
      'MKSTREAM',
    ]);

    const ids = await redisQueue.enqueueBatch([makeEnvelope(1)]);
    expect(ids).toEqual(['1700000000000-0']);
    expect(writeCalls[0]).toEqual([
      'xadd',
      'telemetry:events',
      'MAXLEN',
      '~',
      '1000',
      '*',
      'payload',
      JSON.stringify(makeEnvelope(1)),
    ]);

    // blockMs <= 0 omits BLOCK token so Redis does not block forever
    const msgsNoBlock = await redisQueue.readBatch('c1', 10, 0);
    expect(readCalls[0]).not.toContain('BLOCK');
    expect(msgsNoBlock).toHaveLength(2);
    expect(msgsNoBlock[0].envelope?.seqId).toBe(2);
    expect(msgsNoBlock[1].parseError).toBe('Malformed JSON payload');

    // blockMs > 0 includes BLOCK token on readRedis only
    await redisQueue.readBatch('c1', 10, 500);
    expect(readCalls[1]).toContain('BLOCK');
    expect(readCalls[1]).toContain(500);

    const claimed = await redisQueue.claimStalePending('c2', 30_000, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].deliveryCount).toBe(3);

    expect(await redisQueue.ack(['1700000000000-0'])).toBe(1);
    const dlqId = await redisQueue.sendToDlq(msgsNoBlock[1], 'Malformed JSON payload');
    expect(dlqId).toBe('1700000000000-0');
    expect(await redisQueue.getStats()).toEqual({ pendingApprox: 1, dlqCount: 2 });
  });

  it('isolates P2003 foreign-key poison pills per message without failing sibling valid events in the same batch', async () => {
    const queue = new InMemoryTelemetryQueue();
    const baseRepo = new InMemoryTelemetryRepository();
    const ORPHAN_SESSION = '99999999-9999-4999-8999-999999999999';

    const fkThrowingRepo = {
      ...baseRepo,
      insertBatchAndAdvanceWatermark: vi.fn(async (events) => {
        if (events.some((e) => e.sessionId === ORPHAN_SESSION)) {
          const fkErr = Object.assign(new Error('Foreign key constraint failed on session_id'), {
            code: 'P2003',
          });
          throw fkErr;
        }
        return baseRepo.insertBatchAndAdvanceWatermark(events);
      }),
      insertServerEvent: baseRepo.insertServerEvent.bind(baseRepo),
      getLastFlushedSeqId: baseRepo.getLastFlushedSeqId.bind(baseRepo),
      listBySession: baseRepo.listBySession.bind(baseRepo),
    };

    const flusher = new TelemetryFlusher(queue, fkThrowingRepo, {
      batchSize: 50,
      flushIntervalMs: 50,
      maxDeliveries: 3,
      claimIdleMs: 100,
    });

    await queue.enqueueBatch([
      makeEnvelope(1, { sessionId: SESSION_A }),
      makeEnvelope(1, { sessionId: ORPHAN_SESSION }),
      makeEnvelope(2, { sessionId: SESSION_A }),
    ]);

    const res = await flusher.flushOnce({ blockMs: 0 });
    expect(res).toEqual({
      claimedCount: 0,
      readCount: 3,
      insertedCount: 2,
      dlqCount: 1,
      ackedCount: 3,
    });
    expect(queue.pending.size).toBe(0);
    expect(queue.dlqEntries).toHaveLength(1);
    expect(queue.dlqEntries[0].reason).toContain('Foreign key constraint');
    expect(await baseRepo.getLastFlushedSeqId(SESSION_A)).toBe(2);
    expect((await baseRepo.listBySession(SESSION_A)).map((e) => e.seqId)).toEqual([1, 2]);
  });

  it('acks Redis 7 trimmed/null pending entries during claimStalePending without routing ghost entries to DLQ', async () => {
    const xackCalls: unknown[][] = [];
    const writeRedis: RedisStreamClientLike = {
      xgroup: vi.fn(async () => 'OK'),
      xadd: vi.fn(async () => '1-0'),
      xreadgroup: vi.fn(async () => null),
      xautoclaim: vi.fn(async () => [
        '0-0',
        [
          ['1700000000000-0', null],
          ['1700000000001-0', ['payload', JSON.stringify(makeEnvelope(1))]],
        ],
        [],
      ]),
      xpending: vi.fn(async () => [['1700000000001-0', 'c1', 5000, 2]]),
      xack: vi.fn(async (...args: unknown[]) => {
        xackCalls.push(args);
        return 1;
      }),
      xlen: vi.fn(async () => 0),
    };

    const redisQueue = new RedisStreamTelemetryQueue(writeRedis, writeRedis, {
      streamKey: 'telemetry:events',
      dlqStreamKey: 'telemetry:dlq',
      consumerGroup: 'telemetry-flushers',
      maxLen: 1000,
    });

    const claimed = await redisQueue.claimStalePending('c1', 1000, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].streamId).toBe('1700000000001-0');
    expect(xackCalls).toEqual([['telemetry:events', 'telemetry-flushers', '1700000000000-0']]);
  });
});
