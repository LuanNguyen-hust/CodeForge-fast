import { z } from 'zod';
import {
  ExecutionStatus,
  type ChallengeDetail,
  type ChallengeSummary,
  type CreateCheckpointRequest,
  type ExecutionResponse,
  type ListCheckpointsResponse,
  type SessionCheckpointRecord,
  type SessionMode,
  type SessionSummary,
  type SessionTelemetryResponse,
  type SubmitSolutionResponse,
  type TelemetryIngestRequest,
  type TelemetryIngestResponse,
} from '@codeforge/shared-types';

export class ApiClientError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface CreateSessionRequest {
  challengeSlug: string;
  mode: SessionMode;
  oaAssessmentId?: string | null;
}

export interface SyncPatchResponse {
  saved: boolean;
  bytes: number;
}

export interface ICodeForgeApiClient {
  listChallenges(signal?: AbortSignal): Promise<ChallengeSummary[]>;
  getChallenge(slug: string, signal?: AbortSignal): Promise<ChallengeDetail>;
  createSession(input: CreateSessionRequest, signal?: AbortSignal): Promise<SessionSummary>;
  getSession(sessionId: string, signal?: AbortSignal): Promise<SessionSummary>;
  syncPatch(
    sessionId: string,
    gitPatch: string,
    signal?: AbortSignal
  ): Promise<SyncPatchResponse>;
  runPublicTests(
    sessionId: string,
    inlinePatch?: string,
    signal?: AbortSignal
  ): Promise<ExecutionResponse>;
  submitSolution(
    sessionId: string,
    inlinePatch?: string,
    signal?: AbortSignal,
    options?: { expectedLastSeqId?: number; checkpointId?: string }
  ): Promise<SubmitSolutionResponse>;
  listCheckpoints?(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<ListCheckpointsResponse>;
  createCheckpoint?(
    sessionId: string,
    input?: CreateCheckpointRequest,
    signal?: AbortSignal
  ): Promise<SessionCheckpointRecord>;
  ingestTelemetry?(
    request: TelemetryIngestRequest,
    options?: { signal?: AbortSignal; keepalive?: boolean }
  ): Promise<TelemetryIngestResponse>;
  getSessionTelemetry?(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<SessionTelemetryResponse>;
}

const ErrorEnvelopeSchema = z.object({
  error: z.string().optional(),
  message: z.string().optional(),
});

const ChallengeBriefSchema = z.object({
  summary: z.string(),
  symptomPreview: z.string(),
  observedSymptoms: z.array(z.string()),
  constraints: z.array(z.string()),
  estimatedMinutes: z.number().int().positive(),
});

const ChallengeSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  difficulty: z.enum(['EASY', 'MEDIUM', 'HARD', 'STAFF']),
  language: z.string(),
  bannedPaths: z.array(z.string()),
  brief: ChallengeBriefSchema.nullable().optional(),
  createdAt: z.string(),
});

const ChallengeDetailSchema = ChallengeSummarySchema.extend({
  files: z.array(
    z.object({
      path: z.string(),
      content: z.string(),
      readOnly: z.boolean(),
    })
  ),
});

const SubmissionRecordSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  executionStatus: z.nativeEnum(ExecutionStatus),
  deterministicPass: z.boolean(),
  publicTestsPassed: z.number().int(),
  hiddenTestsPassed: z.number().int(),
  peakMemoryKb: z.number(),
  cpuTimeUs: z.number(),
  astDiffSummary: z.object({
    modifiedFunctions: z.array(z.string()),
    modifiedClasses: z.array(z.string()),
    complexityDelta: z.number().int(),
    locDelta: z.number().int().optional(),
    bannedViolations: z.array(z.string()),
    sanitizedDiff: z.string(),
  }),
  createdAt: z.string(),
});

const SessionSummarySchema = z.object({
  id: z.string(),
  userId: z.string(),
  challengeId: z.string(),
  challengeSlug: z.string(),
  mode: z.enum(['B2C_TRAIN', 'B2B_OA']),
  oaAssessmentId: z.string().nullable(),
  status: z.enum(['ACTIVE', 'SUBMITTED', 'GRADED']),
  lastFlushedSeqId: z.number().int(),
  startedAt: z.string(),
  expiresAt: z.string().nullable().optional(),
  serverNow: z.string().optional(),
  submittedAt: z.string().nullable(),
  currentPatch: z.string().optional(),
  latestSubmission: SubmissionRecordSchema.nullable().optional(),
});

const AstSummarySchema = z.object({
  modifiedFunctions: z.array(z.string()),
  modifiedClasses: z.array(z.string()),
  complexityDelta: z.number().int(),
  locDelta: z.number().int().optional(),
  bannedViolations: z.array(z.string()),
  sanitizedDiff: z.string(),
});

const ExecutionResponseSchema = z.object({
  status: z.nativeEnum(ExecutionStatus),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  outputTruncated: z.boolean(),
  peakMemoryKb: z.number(),
  cpuTimeUs: z.number(),
  passedCount: z.number().int(),
  failedCount: z.number().int(),
  publicPassedCount: z.number().int().optional(),
  publicFailedCount: z.number().int().optional(),
  hiddenPassedCount: z.number().int().optional(),
  hiddenFailedCount: z.number().int().optional(),
  astSummary: AstSummarySchema.optional(),
});

const TelemetryBarrierStatusSchema = z.object({
  expectedClientSeqId: z.number().int(),
  flushedClientSeqId: z.number().int(),
  satisfied: z.boolean(),
  waitMs: z.number(),
  telemetryIncomplete: z.boolean(),
});

const SubmitSolutionResponseSchema = z.object({
  submission: SubmissionRecordSchema,
  execution: ExecutionResponseSchema,
  telemetryBarrier: TelemetryBarrierStatusSchema.optional(),
});

const TelemetryIngestResponseSchema = z.object({
  accepted: z.number().int().nonnegative(),
  sessionId: z.string(),
  highestSeqId: z.number().int().nonnegative(),
  receivedAt: z.string(),
});

const TelemetryEventRecordSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  source: z.enum(['CLIENT', 'SERVER']),
  seqId: z.number().int(),
  eventType: z.enum([
    'FILE_FOCUS',
    'EDIT_BURST',
    'SESSION_LIFECYCLE',
    'TEST_EXECUTION',
    'GIT_CHECKPOINT',
    'SUBMISSION_BARRIER',
    'CHAT_INTERACTION',
  ]),
  clientTs: z.string(),
  receivedAt: z.string(),
  clockSkewMs: z.number().nullable(),
  payload: z.record(z.unknown()),
});

const SessionTelemetryResponseSchema = z.object({
  sessionId: z.string(),
  lastFlushedSeqId: z.number().int(),
  events: z.array(TelemetryEventRecordSchema),
});

const ListChallengesResponseSchema = z.object({
  challenges: z.array(ChallengeSummarySchema),
});

const SyncPatchResponseSchema = z.object({
  saved: z.boolean(),
  bytes: z.number().int().nonnegative(),
});

const SessionCheckpointRecordSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  checkpointIndex: z.number().int(),
  label: z.string(),
  gitPatch: z.string(),
  diffHash: z.string(),
  patchBytes: z.number().int().nonnegative(),
  filesTouched: z.array(z.string()),
  locDelta: z.number().int(),
  publicTestsPassed: z.number().int().nullable(),
  publicTestsFailed: z.number().int().nullable(),
  createdAt: z.string(),
});

const ListCheckpointsResponseSchema = z.object({
  sessionId: z.string(),
  maxCheckpoints: z.number().int().positive(),
  checkpoints: z.array(SessionCheckpointRecordSchema),
});

export interface FetchApiClientOptions {
  baseUrl: string;
  timeoutMs: number;
  executionTimeoutMs?: number;
  fetchFn?: typeof fetch;
  getAuthHeaders?: () => Record<string, string>;
}

function parseResponseSchema<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ApiClientError(502, 'INVALID_RESPONSE', 'Unexpected API response format');
  }
  return parsed.data;
}

function parseRetryAfterHeader(retryHeader: string | null): number | undefined {
  if (!retryHeader) return undefined;
  const trimmed = retryHeader.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedMs)) {
    return Math.max(0, Math.ceil((parsedMs - Date.now()) / 1000));
  }
  return undefined;
}

export class FetchCodeForgeApiClient implements ICodeForgeApiClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly executionTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly getAuthHeaders: () => Record<string, string>;

  constructor(options: FetchApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs;
    this.executionTimeoutMs = options.executionTimeoutMs ?? options.timeoutMs;
    const providedFetch = options.fetchFn;
    this.fetchFn =
      !providedFetch || providedFetch === globalThis.fetch
        ? (input, init) => globalThis.fetch(input, init)
        : providedFetch;
    this.getAuthHeaders = options.getAuthHeaders ?? (() => ({}));
  }

  async listChallenges(signal?: AbortSignal): Promise<ChallengeSummary[]> {
    const data = await this.requestJson('/api/challenges', { method: 'GET' }, signal);
    return parseResponseSchema(ListChallengesResponseSchema, data).challenges;
  }

  async getChallenge(slug: string, signal?: AbortSignal): Promise<ChallengeDetail> {
    const data = await this.requestJson(
      `/api/challenges/${encodeURIComponent(slug)}`,
      { method: 'GET' },
      signal
    );
    return parseResponseSchema(ChallengeDetailSchema, data);
  }

  async createSession(
    input: CreateSessionRequest,
    signal?: AbortSignal
  ): Promise<SessionSummary> {
    const data = await this.requestJson(
      '/api/sessions',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      signal
    );
    return parseResponseSchema(SessionSummarySchema, data);
  }

  async getSession(sessionId: string, signal?: AbortSignal): Promise<SessionSummary> {
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'GET' },
      signal
    );
    return parseResponseSchema(SessionSummarySchema, data);
  }

  async syncPatch(
    sessionId: string,
    gitPatch: string,
    signal?: AbortSignal
  ): Promise<SyncPatchResponse> {
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/patch`,
      {
        method: 'PUT',
        body: JSON.stringify({ gitPatch }),
      },
      signal
    );
    return parseResponseSchema(SyncPatchResponseSchema, data);
  }

  async runPublicTests(
    sessionId: string,
    inlinePatch?: string,
    signal?: AbortSignal
  ): Promise<ExecutionResponse> {
    const body = inlinePatch !== undefined ? { gitPatch: inlinePatch } : {};
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/run`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      signal,
      this.executionTimeoutMs
    );
    return parseResponseSchema(ExecutionResponseSchema, data);
  }

  async submitSolution(
    sessionId: string,
    inlinePatch?: string,
    signal?: AbortSignal,
    options?: { expectedLastSeqId?: number; checkpointId?: string }
  ): Promise<SubmitSolutionResponse> {
    const body: Record<string, unknown> = {};
    if (options?.checkpointId) {
      body.checkpointId = options.checkpointId;
    } else if (inlinePatch !== undefined) {
      body.gitPatch = inlinePatch;
    }
    if (options?.expectedLastSeqId !== undefined && options.expectedLastSeqId > 0) {
      body.expectedLastSeqId = options.expectedLastSeqId;
    }
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      signal,
      this.executionTimeoutMs
    );
    return parseResponseSchema(SubmitSolutionResponseSchema, data);
  }

  async listCheckpoints(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<ListCheckpointsResponse> {
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
      { method: 'GET' },
      signal
    );
    return parseResponseSchema(ListCheckpointsResponseSchema, data);
  }

  async createCheckpoint(
    sessionId: string,
    input?: CreateCheckpointRequest,
    signal?: AbortSignal
  ): Promise<SessionCheckpointRecord> {
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      },
      signal
    );
    return parseResponseSchema(SessionCheckpointRecordSchema, data);
  }

  async ingestTelemetry(
    request: TelemetryIngestRequest,
    options?: { signal?: AbortSignal; keepalive?: boolean }
  ): Promise<TelemetryIngestResponse> {
    const init: RequestInit = {
      method: 'POST',
      body: JSON.stringify({
        sessionId: request.sessionId,
        events: request.events,
      }),
    };
    if (options?.keepalive !== undefined) {
      init.keepalive = options.keepalive;
    }
    const data = await this.requestJson('/api/v1/telemetry', init, options?.signal);
    return parseResponseSchema(TelemetryIngestResponseSchema, data);
  }

  async getSessionTelemetry(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<SessionTelemetryResponse> {
    const data = await this.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/telemetry`,
      { method: 'GET' },
      signal
    );
    return parseResponseSchema(SessionTelemetryResponseSchema, data);
  }

  private async requestJson(
    path: string,
    init: RequestInit,
    callerSignal?: AbortSignal,
    timeoutOverrideMs?: number
  ): Promise<unknown> {
    if (callerSignal?.aborted) {
      throw new ApiClientError(0, 'REQUEST_ABORTED', 'Request aborted by caller');
    }

    const effectiveTimeoutMs = timeoutOverrideMs ?? this.timeoutMs;
    const controller = new AbortController();
    let timedOut = false;
    let abortedByCaller = false;

    const onCallerAbort = () => {
      abortedByCaller = true;
      controller.abort();
    };
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);

    try {
      const headers: Record<string, string> = {
        ...this.getAuthHeaders(),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };

      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: controller.signal,
      });

      const rawText = await response.text();
      let parsedBody: unknown = undefined;
      if (rawText.length > 0) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      }

      if (!response.ok) {
        const retryAfterSeconds = parseRetryAfterHeader(response.headers.get('Retry-After'));
        const envelope = ErrorEnvelopeSchema.safeParse(parsedBody);
        const code = envelope.success && envelope.data.error ? envelope.data.error : `HTTP_${response.status}`;
        const message =
          envelope.success && envelope.data.message
            ? envelope.data.message
            : response.statusText || `Request failed with status ${response.status}`;
        throw new ApiClientError(response.status, code, message, retryAfterSeconds);
      }

      return parsedBody;
    } catch (err) {
      if (err instanceof ApiClientError) {
        throw err;
      }
      if (abortedByCaller) {
        throw new ApiClientError(0, 'REQUEST_ABORTED', 'Request aborted by caller');
      }
      if (timedOut) {
        throw new ApiClientError(
          408,
          'REQUEST_TIMEOUT',
          `Request timed out after ${effectiveTimeoutMs}ms`
        );
      }
      throw new ApiClientError(
        0,
        'NETWORK_ERROR',
        err instanceof Error ? err.message : 'Network request failed'
      );
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }
}
