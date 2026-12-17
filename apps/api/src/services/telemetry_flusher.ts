import os from 'node:os';
import type { TelemetryBarrierStatus } from '@codeforge/shared-types';
import type {
  ITelemetryRepository,
  PersistTelemetryEventInput,
} from '../repositories/telemetry-repository';
import type {
  ITelemetryQueue,
  QueuedTelemetryMessage,
} from '../stores/telemetry-queue';

export interface TelemetryFlusherOptions {
  consumerName?: string;
  batchSize: number;
  flushIntervalMs: number;
  maxDeliveries: number;
  claimIdleMs: number;
}

export interface FlushOnceOptions {
  blockMs?: number;
  claimIdleMs?: number;
}

export interface FlushCycleResult {
  claimedCount: number;
  readCount: number;
  insertedCount: number;
  dlqCount: number;
  ackedCount: number;
}

export interface TelemetryFlusherMetrics {
  running: boolean;
  flushedEvents: number;
  flushedBatches: number;
  dlqEvents: number;
  failedBatches: number;
  lastFlushError: string | null;
}

type WatermarkListener = (watermark: number) => void;

function isNonTransientDataError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return (
    code === 'P2003' || // Foreign key constraint failed (e.g. deleted session)
    code === 'P2000' || // Value too long for column
    code === 'P2007' || // Data validation error
    code === 'P2025' || // Dependent record not found
    code === '22P02' // Postgres invalid text representation (e.g. invalid UUID)
  );
}

export class TelemetryFlusher {
  private readonly queue: ITelemetryQueue;
  private readonly repo: ITelemetryRepository;
  private readonly options: Required<TelemetryFlusherOptions>;
  private readonly watermarkListeners = new Map<string, Set<WatermarkListener>>();

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private sleepWake: (() => void) | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private lastClaimAt = 0;

  private flushedEvents = 0;
  private flushedBatches = 0;
  private dlqEvents = 0;
  private failedBatches = 0;
  private lastFlushError: string | null = null;

  constructor(
    queue: ITelemetryQueue,
    repo: ITelemetryRepository,
    options: TelemetryFlusherOptions
  ) {
    this.queue = queue;
    this.repo = repo;
    this.options = {
      consumerName: options.consumerName ?? `flusher-${os.hostname()}-${process.pid}`,
      batchSize: options.batchSize,
      flushIntervalMs: options.flushIntervalMs,
      maxDeliveries: options.maxDeliveries,
      claimIdleMs: options.claimIdleMs,
    };
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    await this.queue.ensureGroup();
    this.running = true;
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.sleepWake) {
      const wake = this.sleepWake;
      this.sleepWake = null;
      wake();
    }
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
    await this.flushChain.catch(() => undefined);
  }

  private async runLoop(): Promise<void> {
    while (this.running) {
      try {
        await this.flushOnce({ blockMs: this.options.flushIntervalMs });
      } catch {
        // Error is already recorded in metrics; sleep briefly before retrying.
        if (this.running) {
          await this.sleepInterruptible(this.options.flushIntervalMs);
        }
      }
    }
  }

  private sleepInterruptible(ms: number): Promise<void> {
    if (ms <= 0 || !this.running) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.sleepWake === done) {
          this.sleepWake = null;
        }
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref();
      this.sleepWake = done;
    });
  }

  async flushOnce(options?: FlushOnceOptions): Promise<FlushCycleResult> {
    let resolveResult!: (value: FlushCycleResult) => void;
    let rejectResult!: (reason?: unknown) => void;
    const resultPromise = new Promise<FlushCycleResult>((res, rej) => {
      resolveResult = res;
      rejectResult = rej;
    });

    this.flushChain = this.flushChain.then(async () => {
      try {
        const res = await this.executeFlushCycle(options);
        resolveResult(res);
      } catch (err) {
        rejectResult(err);
      }
    });

    return resultPromise;
  }

  private async executeFlushCycle(options?: FlushOnceOptions): Promise<FlushCycleResult> {
    const now = Date.now();
    const claimIntervalMs = Math.min(this.options.claimIdleMs, this.options.flushIntervalMs);
    const shouldClaim =
      options?.claimIdleMs !== undefined || now - this.lastClaimAt >= claimIntervalMs;

    let claimed: QueuedTelemetryMessage[] = [];
    if (shouldClaim) {
      const idleMs = options?.claimIdleMs ?? this.options.claimIdleMs;
      claimed = await this.queue.claimStalePending(
        this.options.consumerName,
        idleMs,
        this.options.batchSize
      );
      this.lastClaimAt = now;
    }

    const remainingCapacity = Math.max(0, this.options.batchSize - claimed.length);
    const blockMs = claimed.length > 0 ? 0 : (options?.blockMs ?? 0);
    const fresh =
      remainingCapacity > 0
        ? await this.queue.readBatch(this.options.consumerName, remainingCapacity, blockMs)
        : [];

    const messages = [...claimed, ...fresh];
    if (messages.length === 0) {
      return {
        claimedCount: 0,
        readCount: 0,
        insertedCount: 0,
        dlqCount: 0,
        ackedCount: 0,
      };
    }

    const poisonEntries: Array<{ msg: QueuedTelemetryMessage; reason: string }> = [];
    const validMessages: QueuedTelemetryMessage[] = [];

    for (const msg of messages) {
      const invalidReason = this.validateMessageForPersistence(msg);
      if (invalidReason) {
        poisonEntries.push({ msg, reason: invalidReason });
      } else {
        validMessages.push(msg);
      }
    }

    let ackedCount = 0;
    if (poisonEntries.length > 0) {
      const dlqStreamIds: string[] = [];
      for (const { msg, reason } of poisonEntries) {
        await this.queue.sendToDlq(msg, reason);
        dlqStreamIds.push(msg.streamId);
      }
      ackedCount += await this.queue.ack(dlqStreamIds);
      this.dlqEvents += dlqStreamIds.length;
    }

    if (validMessages.length === 0) {
      return {
        claimedCount: claimed.length,
        readCount: fresh.length,
        insertedCount: 0,
        dlqCount: poisonEntries.length,
        ackedCount,
      };
    }

    const persistInputs: PersistTelemetryEventInput[] = validMessages.map((msg) => {
      const env = msg.envelope!;
      return {
        sessionId: env.sessionId,
        source: env.source,
        seqId: env.seqId,
        eventType: env.eventType,
        clientTs: new Date(env.clientTs),
        receivedAt: new Date(env.receivedAt),
        payload: env.payload,
      };
    });

    try {
      const { insertedCount, updatedWatermarks } =
        await this.repo.insertBatchAndAdvanceWatermark(persistInputs);

      ackedCount += await this.queue.ack(validMessages.map((m) => m.streamId));
      this.flushedEvents += validMessages.length;
      this.flushedBatches += 1;
      this.lastFlushError = null;
      this.notifyWatermarkListeners(updatedWatermarks);

      return {
        claimedCount: claimed.length,
        readCount: fresh.length,
        insertedCount,
        dlqCount: poisonEntries.length,
        ackedCount,
      };
    } catch (err) {
      if (isNonTransientDataError(err)) {
        // Isolate bad/orphaned messages individually so one FK/data poison pill never blocks valid events.
        let isolatedInserted = 0;
        let isolatedDlq = 0;
        const mergedWatermarks: Record<string, number> = {};
        const ackableIds: string[] = [];

        for (let i = 0; i < validMessages.length; i += 1) {
          const msg = validMessages[i];
          const input = persistInputs[i];
          try {
            const res = await this.repo.insertBatchAndAdvanceWatermark([input]);
            isolatedInserted += res.insertedCount;
            for (const [sid, wm] of Object.entries(res.updatedWatermarks)) {
              mergedWatermarks[sid] = Math.max(mergedWatermarks[sid] ?? 0, wm);
            }
            ackableIds.push(msg.streamId);
            this.flushedEvents += 1;
          } catch (itemErr) {
            if (isNonTransientDataError(itemErr)) {
              const reason =
                itemErr instanceof Error ? itemErr.message : 'Non-transient persistence error';
              await this.queue.sendToDlq(msg, reason);
              ackableIds.push(msg.streamId);
              isolatedDlq += 1;
              this.dlqEvents += 1;
            } else {
              // Transient error surfaced mid-isolation: ack what already committed/DLQ'd, leave rest pending.
              if (ackableIds.length > 0) {
                ackedCount += await this.queue.ack(ackableIds);
                this.notifyWatermarkListeners(mergedWatermarks);
              }
              this.failedBatches += 1;
              this.lastFlushError = itemErr instanceof Error ? itemErr.message : String(itemErr);
              throw itemErr;
            }
          }
        }

        if (ackableIds.length > 0) {
          ackedCount += await this.queue.ack(ackableIds);
        }
        if (isolatedInserted > 0) {
          this.flushedBatches += 1;
        }
        this.lastFlushError = null;
        this.notifyWatermarkListeners(mergedWatermarks);

        return {
          claimedCount: claimed.length,
          readCount: fresh.length,
          insertedCount: isolatedInserted,
          dlqCount: poisonEntries.length + isolatedDlq,
          ackedCount,
        };
      }

      this.failedBatches += 1;
      this.lastFlushError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  private validateMessageForPersistence(msg: QueuedTelemetryMessage): string | null {
    if (msg.parseError) {
      return msg.parseError;
    }
    if (!msg.envelope) {
      return 'Missing parsed telemetry envelope';
    }
    if (!Number.isInteger(msg.envelope.seqId) || msg.envelope.seqId <= 0) {
      return `Invalid seqId: ${String(msg.envelope.seqId)}`;
    }
    if (
      Number.isNaN(Date.parse(msg.envelope.clientTs)) ||
      Number.isNaN(Date.parse(msg.envelope.receivedAt))
    ) {
      return 'Invalid clientTs or receivedAt timestamp';
    }
    if (msg.deliveryCount > this.options.maxDeliveries) {
      return `Exceeded max deliveries (${msg.deliveryCount} > ${this.options.maxDeliveries})`;
    }
    return null;
  }

  private notifyWatermarkListeners(updatedWatermarks: Record<string, number>): void {
    for (const [sessionId, watermark] of Object.entries(updatedWatermarks)) {
      const listeners = this.watermarkListeners.get(sessionId);
      if (!listeners) continue;
      for (const listener of listeners) {
        listener(watermark);
      }
    }
  }

  async waitForSequenceBarrier(
    sessionId: string,
    expectedClientSeqId: number,
    timeoutMs: number
  ): Promise<TelemetryBarrierStatus> {
    if (expectedClientSeqId <= 0) {
      const flushedClientSeqId = await this.repo.getLastFlushedSeqId(sessionId);
      return {
        expectedClientSeqId: 0,
        flushedClientSeqId,
        satisfied: true,
        waitMs: 0,
        telemetryIncomplete: false,
      };
    }

    const startMs = Date.now();
    let flushed = await this.repo.getLastFlushedSeqId(sessionId);
    if (flushed >= expectedClientSeqId) {
      return {
        expectedClientSeqId,
        flushedClientSeqId: flushed,
        satisfied: true,
        waitMs: Date.now() - startMs,
        telemetryIncomplete: false,
      };
    }

    const deadlineMs = startMs + Math.max(0, timeoutMs);

    await new Promise<void>((resolve) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (pollTimer) clearInterval(pollTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        const set = this.watermarkListeners.get(sessionId);
        if (set) {
          set.delete(onWatermark);
          if (set.size === 0) {
            this.watermarkListeners.delete(sessionId);
          }
        }
        resolve();
      };

      const onWatermark: WatermarkListener = (watermark) => {
        if (watermark >= expectedClientSeqId) {
          finish();
        }
      };

      let listeners = this.watermarkListeners.get(sessionId);
      if (!listeners) {
        listeners = new Set<WatermarkListener>();
        this.watermarkListeners.set(sessionId, listeners);
      }
      listeners.add(onWatermark);

      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        finish();
        return;
      }

      timeoutTimer = setTimeout(finish, remaining);
      timeoutTimer.unref();

      let kickInFlight = false;
      const kickFlush = () => {
        if (settled || kickInFlight) return;
        kickInFlight = true;
        void this.flushOnce({ blockMs: 0 })
          .then(async () => {
            if (settled) return;
            const current = await this.repo.getLastFlushedSeqId(sessionId);
            if (current >= expectedClientSeqId) {
              finish();
            }
          })
          .catch(() => undefined)
          .finally(() => {
            kickInFlight = false;
          });
      };

      kickFlush();
      pollTimer = setInterval(kickFlush, 25);
      pollTimer.unref();
    });

    flushed = await this.repo.getLastFlushedSeqId(sessionId);
    const waitMs = Date.now() - startMs;
    const satisfied = flushed >= expectedClientSeqId;

    return {
      expectedClientSeqId,
      flushedClientSeqId: flushed,
      satisfied,
      waitMs,
      telemetryIncomplete: !satisfied,
    };
  }

  getMetrics(): TelemetryFlusherMetrics {
    return {
      running: this.running,
      flushedEvents: this.flushedEvents,
      flushedBatches: this.flushedBatches,
      dlqEvents: this.dlqEvents,
      failedBatches: this.failedBatches,
      lastFlushError: this.lastFlushError,
    };
  }
}
