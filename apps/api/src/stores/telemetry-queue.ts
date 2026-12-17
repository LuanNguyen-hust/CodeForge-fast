import type {
  TelemetryEventSource,
  TelemetryEventType,
} from '@codeforge/shared-types';
import { ServiceUnavailableError } from '../errors/app-error';

const VALID_SOURCES = new Set<TelemetryEventSource>(['CLIENT', 'SERVER']);
const VALID_EVENT_TYPES = new Set<TelemetryEventType>([
  'FILE_FOCUS',
  'EDIT_BURST',
  'SESSION_LIFECYCLE',
  'TEST_EXECUTION',
  'GIT_CHECKPOINT',
  'SUBMISSION_BARRIER',
  'CHAT_INTERACTION',
]);

export interface QueuedTelemetryEnvelope {
  sessionId: string;
  source: TelemetryEventSource;
  seqId: number;
  eventType: TelemetryEventType;
  clientTs: string;
  receivedAt: string;
  payload: Record<string, unknown>;
}

export interface QueuedTelemetryMessage {
  streamId: string;
  rawPayload: string;
  deliveryCount: number;
  envelope?: QueuedTelemetryEnvelope;
  parseError?: string;
}

export interface TelemetryQueueStats {
  pendingApprox?: number;
  dlqCount?: number;
}

export interface ITelemetryQueue {
  ensureGroup(): Promise<void>;
  enqueueBatch(envelopes: QueuedTelemetryEnvelope[]): Promise<string[]>;
  readBatch(
    consumerName: string,
    count: number,
    blockMs: number
  ): Promise<QueuedTelemetryMessage[]>;
  claimStalePending(
    consumerName: string,
    minIdleMs: number,
    count: number
  ): Promise<QueuedTelemetryMessage[]>;
  ack(streamIds: string[]): Promise<number>;
  sendToDlq(msg: QueuedTelemetryMessage, reason: string): Promise<string>;
  getStats(): Promise<TelemetryQueueStats>;
}

export interface RedisStreamClientLike {
  xgroup(...args: unknown[]): Promise<unknown>;
  xadd(...args: unknown[]): Promise<string | null>;
  xreadgroup(...args: unknown[]): Promise<unknown>;
  xautoclaim(...args: unknown[]): Promise<unknown>;
  xpending(...args: unknown[]): Promise<unknown>;
  xack(...args: unknown[]): Promise<number>;
  xlen(key: string): Promise<number>;
}

export interface RedisStreamTelemetryQueueOptions {
  streamKey: string;
  dlqStreamKey: string;
  consumerGroup: string;
  maxLen: number;
  dlqMaxLen?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseTelemetryEnvelope(rawPayload: string): {
  envelope?: QueuedTelemetryEnvelope;
  parseError?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawPayload);
  } catch {
    return { parseError: 'Malformed JSON payload' };
  }

  if (!isPlainObject(parsed)) {
    return { parseError: 'Telemetry envelope must be a JSON object' };
  }

  const { sessionId, source, seqId, eventType, clientTs, receivedAt, payload } = parsed;

  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    return { parseError: 'Invalid envelope sessionId' };
  }
  if (typeof source !== 'string' || !VALID_SOURCES.has(source as TelemetryEventSource)) {
    return { parseError: 'Invalid envelope source' };
  }
  if (typeof seqId !== 'number' || !Number.isInteger(seqId) || seqId <= 0) {
    return { parseError: 'Invalid envelope seqId' };
  }
  if (
    typeof eventType !== 'string' ||
    !VALID_EVENT_TYPES.has(eventType as TelemetryEventType)
  ) {
    return { parseError: 'Invalid envelope eventType' };
  }
  if (typeof clientTs !== 'string' || Number.isNaN(Date.parse(clientTs))) {
    return { parseError: 'Invalid envelope clientTs' };
  }
  if (typeof receivedAt !== 'string' || Number.isNaN(Date.parse(receivedAt))) {
    return { parseError: 'Invalid envelope receivedAt' };
  }
  if (!isPlainObject(payload)) {
    return { parseError: 'Invalid envelope payload object' };
  }

  return {
    envelope: {
      sessionId,
      source: source as TelemetryEventSource,
      seqId,
      eventType: eventType as TelemetryEventType,
      clientTs,
      receivedAt,
      payload,
    },
  };
}

function extractFieldValue(fields: unknown, targetField: string): string {
  if (!Array.isArray(fields)) {
    return '';
  }
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (String(fields[i]) === targetField) {
      return String(fields[i + 1] ?? '');
    }
  }
  return '';
}

function buildMessage(
  streamId: string,
  rawPayload: string,
  deliveryCount: number
): QueuedTelemetryMessage {
  const parsed = parseTelemetryEnvelope(rawPayload);
  return {
    streamId,
    rawPayload,
    deliveryCount,
    ...(parsed.envelope ? { envelope: parsed.envelope } : {}),
    ...(parsed.parseError ? { parseError: parsed.parseError } : {}),
  };
}

export class RedisStreamTelemetryQueue implements ITelemetryQueue {
  private readonly writeRedis: RedisStreamClientLike;
  private readonly readRedis: RedisStreamClientLike;
  private readonly options: Required<RedisStreamTelemetryQueueOptions>;

  constructor(
    writeRedis: RedisStreamClientLike,
    readRedis: RedisStreamClientLike,
    options: RedisStreamTelemetryQueueOptions
  ) {
    this.writeRedis = writeRedis;
    this.readRedis = readRedis;
    this.options = {
      dlqMaxLen: 10_000,
      ...options,
    };
  }

  async ensureGroup(): Promise<void> {
    try {
      await this.writeRedis.xgroup(
        'CREATE',
        this.options.streamKey,
        this.options.consumerGroup,
        '0',
        'MKSTREAM'
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('BUSYGROUP')) {
        return;
      }
      throw err;
    }
  }

  async enqueueBatch(envelopes: QueuedTelemetryEnvelope[]): Promise<string[]> {
    if (envelopes.length === 0) {
      return [];
    }

    try {
      const ids = await Promise.all(
        envelopes.map((env) =>
          this.writeRedis.xadd(
            this.options.streamKey,
            'MAXLEN',
            '~',
            String(this.options.maxLen),
            '*',
            'payload',
            JSON.stringify(env)
          )
        )
      );
      return ids.map((id) => id ?? '');
    } catch {
      throw new ServiceUnavailableError('Telemetry queue unavailable');
    }
  }

  async readBatch(
    consumerName: string,
    count: number,
    blockMs: number
  ): Promise<QueuedTelemetryMessage[]> {
    if (count <= 0) {
      return [];
    }

    // In Redis, BLOCK 0 blocks indefinitely; omit BLOCK when non-blocking (blockMs <= 0).
    const raw =
      blockMs > 0
        ? await this.readRedis.xreadgroup(
            'GROUP',
            this.options.consumerGroup,
            consumerName,
            'COUNT',
            count,
            'BLOCK',
            blockMs,
            'STREAMS',
            this.options.streamKey,
            '>'
          )
        : await this.readRedis.xreadgroup(
            'GROUP',
            this.options.consumerGroup,
            consumerName,
            'COUNT',
            count,
            'STREAMS',
            this.options.streamKey,
            '>'
          );

    if (!Array.isArray(raw) || raw.length === 0) {
      return [];
    }

    const firstStream = raw[0];
    if (!Array.isArray(firstStream) || !Array.isArray(firstStream[1])) {
      return [];
    }

    const entries = firstStream[1] as unknown[];
    const messages: QueuedTelemetryMessage[] = [];
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const streamId = String(entry[0]);
      const rawPayload = extractFieldValue(entry[1], 'payload');
      messages.push(buildMessage(streamId, rawPayload, 1));
    }
    return messages;
  }

  async claimStalePending(
    consumerName: string,
    minIdleMs: number,
    count: number
  ): Promise<QueuedTelemetryMessage[]> {
    if (count <= 0) {
      return [];
    }

    const raw = await this.writeRedis.xautoclaim(
      this.options.streamKey,
      this.options.consumerGroup,
      consumerName,
      minIdleMs,
      '0-0',
      'COUNT',
      count
    );

    if (!Array.isArray(raw) || !Array.isArray(raw[1]) || raw[1].length === 0) {
      return [];
    }

    const claimedEntries = raw[1] as unknown[];
    const parsedEntries: Array<{ streamId: string; rawPayload: string }> = [];
    const deletedStreamIds: string[] = [];
    for (const entry of claimedEntries) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const streamId = String(entry[0]);
      if (entry[1] === null) {
        // Entry was trimmed from the stream by MAXLEN while still pending; ack to clear PEL.
        deletedStreamIds.push(streamId);
        continue;
      }
      parsedEntries.push({
        streamId,
        rawPayload: extractFieldValue(entry[1], 'payload'),
      });
    }

    if (deletedStreamIds.length > 0) {
      await this.ack(deletedStreamIds).catch(() => 0);
    }

    if (parsedEntries.length === 0) {
      return [];
    }

    const deliveryCounts = await this.lookupPendingDeliveryCounts(
      parsedEntries[0].streamId,
      parsedEntries[parsedEntries.length - 1].streamId,
      Math.max(parsedEntries.length * 2, count)
    );

    return parsedEntries.map((entry) =>
      buildMessage(entry.streamId, entry.rawPayload, deliveryCounts.get(entry.streamId) ?? 2)
    );
  }

  private async lookupPendingDeliveryCounts(
    minId: string,
    maxId: string,
    count: number
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    try {
      const pendingRaw = await this.writeRedis.xpending(
        this.options.streamKey,
        this.options.consumerGroup,
        minId,
        maxId,
        count
      );
      if (Array.isArray(pendingRaw)) {
        for (const row of pendingRaw) {
          if (Array.isArray(row) && row.length >= 4) {
            counts.set(String(row[0]), Number(row[3]) || 1);
          }
        }
      }
    } catch {
      // Fall back to default deliveryCount=2 when XPENDING lookup is unavailable.
    }
    return counts;
  }

  async ack(streamIds: string[]): Promise<number> {
    if (streamIds.length === 0) {
      return 0;
    }
    return this.writeRedis.xack(
      this.options.streamKey,
      this.options.consumerGroup,
      ...streamIds
    );
  }

  async sendToDlq(msg: QueuedTelemetryMessage, reason: string): Promise<string> {
    const dlqId = await this.writeRedis.xadd(
      this.options.dlqStreamKey,
      'MAXLEN',
      '~',
      String(this.options.dlqMaxLen),
      '*',
      'streamId',
      msg.streamId,
      'reason',
      reason,
      'deliveryCount',
      String(msg.deliveryCount),
      'failedAt',
      new Date().toISOString(),
      'rawPayload',
      msg.rawPayload
    );
    return dlqId ?? '';
  }

  async getStats(): Promise<TelemetryQueueStats> {
    const [pendingResult, dlqLen] = await Promise.all([
      this.writeRedis.xpending(this.options.streamKey, this.options.consumerGroup).catch(() => null),
      this.writeRedis.xlen(this.options.dlqStreamKey).catch(() => 0),
    ]);
    const pendingApprox =
      Array.isArray(pendingResult) && pendingResult.length > 0
        ? Number(pendingResult[0]) || 0
        : 0;
    return {
      pendingApprox,
      dlqCount: dlqLen,
    };
  }
}

export interface InMemoryPendingEntry {
  streamId: string;
  rawPayload: string;
  deliveredAtMs: number;
  deliveryCount: number;
  consumer: string;
}

export interface InMemoryDlqEntry {
  dlqId: string;
  streamId: string;
  rawPayload: string;
  reason: string;
  deliveryCount: number;
  failedAt: string;
}

export interface InMemoryTelemetryQueueOptions {
  maxLen?: number;
}

export class InMemoryTelemetryQueue implements ITelemetryQueue {
  private readonly maxLen: number;
  private readonly stream: Array<{ streamId: string; rawPayload: string }> = [];
  private nextUnreadIdx = 0;
  private nextSeq = 1;
  private nextDlqSeq = 1;
  private waiters: Array<() => void> = [];

  public readonly pending = new Map<string, InMemoryPendingEntry>();
  public readonly dlqEntries: InMemoryDlqEntry[] = [];

  constructor(options: InMemoryTelemetryQueueOptions = {}) {
    this.maxLen = options.maxLen ?? 100_000;
  }

  async ensureGroup(): Promise<void> {
    // No-op for in-memory implementation.
  }

  async enqueueBatch(envelopes: QueuedTelemetryEnvelope[]): Promise<string[]> {
    const ids: string[] = [];
    for (const env of envelopes) {
      ids.push(this.pushRaw(JSON.stringify(env)));
    }
    this.notifyWaiters();
    return ids;
  }

  async enqueueRaw(rawPayload: string): Promise<string> {
    const id = this.pushRaw(rawPayload);
    this.notifyWaiters();
    return id;
  }

  private pushRaw(rawPayload: string): string {
    const streamId = `${Date.now()}-${this.nextSeq++}`;
    this.stream.push({ streamId, rawPayload });
    if (this.stream.length > this.maxLen) {
      const overflow = this.stream.length - this.maxLen;
      this.stream.splice(0, overflow);
      this.nextUnreadIdx = Math.max(0, this.nextUnreadIdx - overflow);
    }
    return streamId;
  }

  private notifyWaiters(): void {
    const current = this.waiters;
    this.waiters = [];
    for (const wake of current) {
      wake();
    }
  }

  private waitForMessageOrTimeout(blockMs: number): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        done();
      }, blockMs);
      timer.unref();
      this.waiters.push(done);
    });
  }

  async readBatch(
    consumerName: string,
    count: number,
    blockMs: number
  ): Promise<QueuedTelemetryMessage[]> {
    if (count <= 0) {
      return [];
    }

    if (this.nextUnreadIdx >= this.stream.length && blockMs > 0) {
      await this.waitForMessageOrTimeout(blockMs);
    }

    if (this.nextUnreadIdx >= this.stream.length) {
      return [];
    }

    const now = Date.now();
    const slice = this.stream.slice(this.nextUnreadIdx, this.nextUnreadIdx + count);
    this.nextUnreadIdx += slice.length;

    const messages: QueuedTelemetryMessage[] = [];
    for (const item of slice) {
      const entry: InMemoryPendingEntry = {
        streamId: item.streamId,
        rawPayload: item.rawPayload,
        deliveredAtMs: now,
        deliveryCount: 1,
        consumer: consumerName,
      };
      this.pending.set(item.streamId, entry);
      messages.push(buildMessage(item.streamId, item.rawPayload, 1));
    }
    return messages;
  }

  async claimStalePending(
    consumerName: string,
    minIdleMs: number,
    count: number
  ): Promise<QueuedTelemetryMessage[]> {
    if (count <= 0) {
      return [];
    }

    const now = Date.now();
    const claimed: QueuedTelemetryMessage[] = [];
    for (const entry of this.pending.values()) {
      if (claimed.length >= count) break;
      if (now - entry.deliveredAtMs >= minIdleMs) {
        entry.consumer = consumerName;
        entry.deliveredAtMs = now;
        entry.deliveryCount += 1;
        claimed.push(buildMessage(entry.streamId, entry.rawPayload, entry.deliveryCount));
      }
    }
    return claimed;
  }

  async ack(streamIds: string[]): Promise<number> {
    let acked = 0;
    for (const id of streamIds) {
      if (this.pending.delete(id)) {
        acked += 1;
      }
    }
    return acked;
  }

  async sendToDlq(msg: QueuedTelemetryMessage, reason: string): Promise<string> {
    const dlqId = `dlq-${this.nextDlqSeq++}`;
    this.dlqEntries.push({
      dlqId,
      streamId: msg.streamId,
      rawPayload: msg.rawPayload,
      reason,
      deliveryCount: msg.deliveryCount,
      failedAt: new Date().toISOString(),
    });
    return dlqId;
  }

  async getStats(): Promise<TelemetryQueueStats> {
    return {
      pendingApprox: this.pending.size,
      dlqCount: this.dlqEntries.length,
    };
  }

  getUnreadCount(): number {
    return Math.max(0, this.stream.length - this.nextUnreadIdx);
  }
}
