import {
  getTelemetryPolicy,
  type SessionTelemetryResponse,
  type TelemetryClientEventType,
  type TelemetryEventRecord,
  type TelemetryEventSource,
  type TelemetryIngestRequest,
  type TelemetryIngestResponse,
  type TelemetryServerEventType,
} from '@codeforge/shared-types';
import {
  ConflictError,
  NotFoundError,
  PayloadTooLargeError,
  ValidationError,
} from '../errors/app-error';
import type { ISessionRepository } from '../repositories/session-repository';
import type {
  ITelemetryRepository,
  ListTelemetryOptions,
} from '../repositories/telemetry-repository';
import type {
  ITelemetryQueue,
  QueuedTelemetryEnvelope,
} from '../stores/telemetry-queue';

const ALLOWED_CLIENT_EVENT_TYPES = new Set<TelemetryClientEventType>([
  'FILE_FOCUS',
  'EDIT_BURST',
  'SESSION_LIFECYCLE',
]);

const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export interface TelemetryServiceConfig {
  telemetryMaxEventsPerRequest: number;
  telemetryMaxBatchBytes: number;
}

export class TelemetryService {
  private readonly sessionRepo: ISessionRepository;
  private readonly queue: ITelemetryQueue;
  private readonly telemetryRepo: ITelemetryRepository;
  private readonly config: TelemetryServiceConfig;

  constructor(
    sessionRepo: ISessionRepository,
    queue: ITelemetryQueue,
    telemetryRepo: ITelemetryRepository,
    config: TelemetryServiceConfig
  ) {
    this.sessionRepo = sessionRepo;
    this.queue = queue;
    this.telemetryRepo = telemetryRepo;
    this.config = config;
  }

  async ingestClientBatch(
    userId: string,
    input: TelemetryIngestRequest,
    rawBodyBytes?: number
  ): Promise<TelemetryIngestResponse> {
    const session = await this.sessionRepo.findOwnedById(input.sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }

    if (session.status !== 'ACTIVE') {
      throw new ConflictError(
        'Cannot ingest telemetry for a non-active session',
        'SESSION_NOT_ACTIVE'
      );
    }

    if (!Array.isArray(input.events) || input.events.length === 0) {
      throw new ValidationError('events must be a non-empty array');
    }

    if (input.events.length > this.config.telemetryMaxEventsPerRequest) {
      throw new ValidationError(
        `Telemetry batch exceeds maximum of ${this.config.telemetryMaxEventsPerRequest} events per request`
      );
    }

    const serializedBytes = Buffer.byteLength(JSON.stringify(input), 'utf8');
    const measuredBytes =
      rawBodyBytes !== undefined ? Math.max(rawBodyBytes, serializedBytes) : serializedBytes;
    if (measuredBytes > this.config.telemetryMaxBatchBytes) {
      throw new PayloadTooLargeError(
        `Telemetry batch size (${measuredBytes} bytes) exceeds limit of ${this.config.telemetryMaxBatchBytes} bytes`
      );
    }

    const receivedAtDate = new Date();
    const receivedAt = receivedAtDate.toISOString();
    const receivedAtMs = receivedAtDate.getTime();
    const policy = getTelemetryPolicy(session.mode);

    let prevSeqId = 0;
    const envelopes: QueuedTelemetryEnvelope[] = [];

    for (const event of input.events) {
      if (!ALLOWED_CLIENT_EVENT_TYPES.has(event.eventType)) {
        throw new ValidationError(
          `Event type '${String(event.eventType)}' is not permitted from client ingestion`
        );
      }

      if (!Number.isInteger(event.seqId) || event.seqId <= 0) {
        throw new ValidationError('Each event seqId must be a positive integer');
      }

      if (event.seqId <= prevSeqId) {
        throw new ValidationError(
          'Event seqId values within a batch must be strictly unique and ascending'
        );
      }
      prevSeqId = event.seqId;

      if (
        typeof event.clientTs !== 'string' ||
        !ISO_TIMESTAMP_REGEX.test(event.clientTs) ||
        Number.isNaN(Date.parse(event.clientTs))
      ) {
        throw new ValidationError('Each event clientTs must be a valid ISO-8601 timestamp');
      }

      if (
        typeof event.payload !== 'object' ||
        event.payload === null ||
        Array.isArray(event.payload)
      ) {
        throw new ValidationError('Each event payload must be a JSON object');
      }

      const clientTsMs = Date.parse(event.clientTs);
      const skewMs = receivedAtMs - clientTsMs;
      const payload: Record<string, unknown> = { ...event.payload };
      // Never allow clients to spoof server-reserved clock-skew annotations.
      delete payload._clockSkewFlagged;
      delete payload._clockSkewMs;
      if (
        policy.clockSkewFlagThresholdMs !== null &&
        Math.abs(skewMs) > policy.clockSkewFlagThresholdMs
      ) {
        payload._clockSkewFlagged = true;
        payload._clockSkewMs = skewMs;
      }

      envelopes.push({
        sessionId: session.id,
        source: 'CLIENT',
        seqId: event.seqId,
        eventType: event.eventType,
        clientTs: event.clientTs,
        receivedAt,
        payload,
      });
    }

    await this.queue.enqueueBatch(envelopes);

    return {
      accepted: envelopes.length,
      sessionId: session.id,
      highestSeqId: prevSeqId,
      receivedAt,
    };
  }

  async recordServerEvent(
    sessionId: string,
    eventType: TelemetryServerEventType,
    payload: Record<string, unknown>
  ): Promise<TelemetryEventRecord | null> {
    try {
      return await this.telemetryRepo.insertServerEvent({
        sessionId,
        eventType,
        payload,
      });
    } catch (err) {
      console.error(
        `Non-fatal error recording server telemetry (${eventType}) for session ${sessionId}:`,
        err instanceof Error ? err.message : String(err)
      );
      return null;
    }
  }

  async getSessionTelemetry(
    sessionId: string,
    userId: string,
    query?: ListTelemetryOptions
  ): Promise<SessionTelemetryResponse> {
    const session = await this.sessionRepo.findOwnedById(sessionId, userId);
    if (!session) {
      throw new NotFoundError('Session not found');
    }

    const [lastFlushedSeqId, events] = await Promise.all([
      this.telemetryRepo.getLastFlushedSeqId(session.id),
      this.telemetryRepo.listBySession(session.id, query),
    ]);

    return {
      sessionId: session.id,
      lastFlushedSeqId,
      events,
    };
  }
}
