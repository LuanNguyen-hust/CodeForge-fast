import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  TelemetryEventRecord,
  TelemetryEventSource,
  TelemetryEventType,
  TelemetryServerEventType,
} from '@codeforge/shared-types';

export interface PersistTelemetryEventInput {
  sessionId: string;
  source: TelemetryEventSource;
  seqId: number;
  eventType: TelemetryEventType;
  clientTs: Date;
  receivedAt: Date;
  payload: Record<string, unknown>;
}

export interface InsertServerEventInput {
  sessionId: string;
  eventType: TelemetryServerEventType;
  clientTs?: Date;
  receivedAt?: Date;
  payload: Record<string, unknown>;
}

export interface ListTelemetryOptions {
  afterSeqId?: number;
  source?: TelemetryEventSource;
  limit?: number;
}

export interface InsertBatchResult {
  insertedCount: number;
  updatedWatermarks: Record<string, number>;
}

export interface ITelemetryRepository {
  insertBatchAndAdvanceWatermark(
    events: PersistTelemetryEventInput[]
  ): Promise<InsertBatchResult>;
  insertServerEvent(input: InsertServerEventInput): Promise<TelemetryEventRecord>;
  getLastFlushedSeqId(sessionId: string): Promise<number>;
  listBySession(
    sessionId: string,
    options?: ListTelemetryOptions
  ): Promise<TelemetryEventRecord[]>;
}

function mapPayloadRecord(payload: unknown): Record<string, unknown> {
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    return payload as Record<string, unknown>;
  }
  return {};
}

function computeMaxClientSeqBySession(
  events: PersistTelemetryEventInput[]
): Map<string, number> {
  const maxBySession = new Map<string, number>();
  for (const event of events) {
    if (event.source !== 'CLIENT') continue;
    const prev = maxBySession.get(event.sessionId) ?? 0;
    if (event.seqId > prev) {
      maxBySession.set(event.sessionId, event.seqId);
    }
  }
  return maxBySession;
}

export class PrismaTelemetryRepository implements ITelemetryRepository {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async insertBatchAndAdvanceWatermark(
    events: PersistTelemetryEventInput[]
  ): Promise<InsertBatchResult> {
    if (events.length === 0) {
      return { insertedCount: 0, updatedWatermarks: {} };
    }

    const clientMaxBySession = computeMaxClientSeqBySession(events);

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.telemetryEvent.createMany({
        data: events.map((event) => ({
          sessionId: event.sessionId,
          source: event.source,
          seqId: event.seqId,
          eventType: event.eventType,
          clientTs: event.clientTs,
          receivedAt: event.receivedAt,
          payload: event.payload as Prisma.InputJsonValue,
        })),
        skipDuplicates: true,
      });

      const updatedWatermarks: Record<string, number> = {};
      for (const [sessionId, maxSeq] of clientMaxBySession.entries()) {
        const rows = await tx.$queryRaw<Array<{ last_flushed_seq_id: number }>>`
          UPDATE sessions
          SET last_flushed_seq_id = GREATEST(last_flushed_seq_id, ${maxSeq}::int)
          WHERE id = ${sessionId}::uuid
          RETURNING last_flushed_seq_id
        `;
        if (rows.length > 0) {
          updatedWatermarks[sessionId] = rows[0].last_flushed_seq_id;
        }
      }

      return {
        insertedCount: created.count,
        updatedWatermarks,
      };
    });
  }

  async insertServerEvent(input: InsertServerEventInput): Promise<TelemetryEventRecord> {
    const receivedAt = input.receivedAt ?? new Date();
    const clientTs = input.clientTs ?? receivedAt;
    const maxAttempts = 5;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const row = await this.prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<Array<{ next_seq: number }>>`
            SELECT COALESCE(MAX(seq_id), 0) + 1 AS next_seq
            FROM telemetry_events
            WHERE session_id = ${input.sessionId}::uuid
              AND source = 'SERVER'::"TelemetryEventSource"
          `;
          const nextSeq = Number(rows[0]?.next_seq ?? 1);

          return tx.telemetryEvent.create({
            data: {
              sessionId: input.sessionId,
              source: 'SERVER',
              seqId: nextSeq,
              eventType: input.eventType,
              clientTs,
              receivedAt,
              payload: input.payload as Prisma.InputJsonValue,
            },
          });
        });

        return {
          id: row.id.toString(),
          sessionId: row.sessionId,
          source: row.source as TelemetryEventSource,
          seqId: row.seqId,
          eventType: row.eventType as TelemetryEventType,
          clientTs: row.clientTs.toISOString(),
          receivedAt: row.receivedAt.toISOString(),
          clockSkewMs: null,
          payload: mapPayloadRecord(row.payload),
        };
      } catch (err) {
        const isUniqueCollision =
          err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
        if (isUniqueCollision && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }

    throw new Error('Failed to allocate unique SERVER telemetry seqId after retries');
  }

  async getLastFlushedSeqId(sessionId: string): Promise<number> {
    const row = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { lastFlushedSeqId: true },
    });
    return row?.lastFlushedSeqId ?? 0;
  }

  async listBySession(
    sessionId: string,
    options?: ListTelemetryOptions
  ): Promise<TelemetryEventRecord[]> {
    const rows = await this.prisma.telemetryEvent.findMany({
      where: {
        sessionId,
        ...(options?.source ? { source: options.source } : {}),
        ...(options?.afterSeqId !== undefined ? { seqId: { gt: options.afterSeqId } } : {}),
      },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      take: options?.limit ?? 500,
    });

    return rows.map((row) => ({
      id: row.id.toString(),
      sessionId: row.sessionId,
      source: row.source as TelemetryEventSource,
      seqId: row.seqId,
      eventType: row.eventType as TelemetryEventType,
      clientTs: row.clientTs.toISOString(),
      receivedAt: row.receivedAt.toISOString(),
      clockSkewMs:
        row.source === 'CLIENT'
          ? row.receivedAt.getTime() - row.clientTs.getTime()
          : null,
      payload: mapPayloadRecord(row.payload),
    }));
  }
}

export interface InMemoryTelemetryRepositoryOptions {
  onWatermarkAdvance?: (sessionId: string, lastFlushedSeqId: number) => void;
}

export class InMemoryTelemetryRepository implements ITelemetryRepository {
  private readonly records: TelemetryEventRecord[] = [];
  private readonly seenKeys = new Set<string>();
  private readonly watermarks = new Map<string, number>();
  private readonly onWatermarkAdvance?: (sessionId: string, lastFlushedSeqId: number) => void;
  private nextId = 1n;

  public forceFailureNextBatch = false;

  constructor(options: InMemoryTelemetryRepositoryOptions = {}) {
    this.onWatermarkAdvance = options.onWatermarkAdvance;
  }

  async insertBatchAndAdvanceWatermark(
    events: PersistTelemetryEventInput[]
  ): Promise<InsertBatchResult> {
    if (this.forceFailureNextBatch) {
      this.forceFailureNextBatch = false;
      throw new Error('Simulated telemetry repository batch failure');
    }

    if (events.length === 0) {
      return { insertedCount: 0, updatedWatermarks: {} };
    }

    let insertedCount = 0;
    for (const event of events) {
      const dedupKey = `${event.sessionId}:${event.source}:${event.seqId}`;
      if (this.seenKeys.has(dedupKey)) {
        continue;
      }
      this.seenKeys.add(dedupKey);
      const id = (this.nextId++).toString();
      this.records.push({
        id,
        sessionId: event.sessionId,
        source: event.source,
        seqId: event.seqId,
        eventType: event.eventType,
        clientTs: event.clientTs.toISOString(),
        receivedAt: event.receivedAt.toISOString(),
        clockSkewMs:
          event.source === 'CLIENT'
            ? event.receivedAt.getTime() - event.clientTs.getTime()
            : null,
        payload: { ...event.payload },
      });
      insertedCount += 1;
    }

    const updatedWatermarks: Record<string, number> = {};
    const clientMaxBySession = computeMaxClientSeqBySession(events);
    for (const [sessionId, maxSeq] of clientMaxBySession.entries()) {
      const prev = this.watermarks.get(sessionId) ?? 0;
      const next = Math.max(prev, maxSeq);
      this.watermarks.set(sessionId, next);
      updatedWatermarks[sessionId] = next;
      if (next > prev) {
        this.onWatermarkAdvance?.(sessionId, next);
      }
    }

    return { insertedCount, updatedWatermarks };
  }

  async insertServerEvent(input: InsertServerEventInput): Promise<TelemetryEventRecord> {
    const receivedAt = input.receivedAt ?? new Date();
    const clientTs = input.clientTs ?? receivedAt;

    let maxSeq = 0;
    for (const rec of this.records) {
      if (rec.sessionId === input.sessionId && rec.source === 'SERVER' && rec.seqId > maxSeq) {
        maxSeq = rec.seqId;
      }
    }
    const nextSeq = maxSeq + 1;
    const dedupKey = `${input.sessionId}:SERVER:${nextSeq}`;
    this.seenKeys.add(dedupKey);

    const record: TelemetryEventRecord = {
      id: (this.nextId++).toString(),
      sessionId: input.sessionId,
      source: 'SERVER',
      seqId: nextSeq,
      eventType: input.eventType,
      clientTs: clientTs.toISOString(),
      receivedAt: receivedAt.toISOString(),
      clockSkewMs: null,
      payload: { ...input.payload },
    };
    this.records.push(record);
    return { ...record, payload: { ...record.payload } };
  }

  async getLastFlushedSeqId(sessionId: string): Promise<number> {
    return this.watermarks.get(sessionId) ?? 0;
  }

  async listBySession(
    sessionId: string,
    options?: ListTelemetryOptions
  ): Promise<TelemetryEventRecord[]> {
    const limit = options?.limit ?? 500;
    return this.records
      .filter((rec) => {
        if (rec.sessionId !== sessionId) return false;
        if (options?.source && rec.source !== options.source) return false;
        if (options?.afterSeqId !== undefined && rec.seqId <= options.afterSeqId) return false;
        return true;
      })
      .sort((a, b) => {
        const tsDiff = Date.parse(a.receivedAt) - Date.parse(b.receivedAt);
        if (tsDiff !== 0) return tsDiff;
        const aId = BigInt(a.id);
        const bId = BigInt(b.id);
        return aId < bId ? -1 : aId > bId ? 1 : 0;
      })
      .slice(0, limit)
      .map((rec) => ({ ...rec, payload: { ...rec.payload } }));
  }

  getAllRecords(): TelemetryEventRecord[] {
    return this.records.map((rec) => ({ ...rec, payload: { ...rec.payload } }));
  }
}
