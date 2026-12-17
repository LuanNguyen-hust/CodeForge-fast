import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ExecutionStatus,
  type ChallengeSummary,
  type ExecutionRequest,
  type ExecutionResponse,
  type SessionMode,
  type SessionStatus,
  type SubmissionRecord,
} from '@codeforge/shared-types';
import { buildApp } from '../src/app';
import { HmacAuthVerifier, issueAccessToken } from '../src/auth/auth-verifier';
import { loadApiConfig, type ApiConfig } from '../src/config/env';
import { ConflictError } from '../src/errors/app-error';
import type {
  ChallengeEntity,
  IChallengeRepository,
  UpsertChallengeInput,
} from '../src/repositories/challenge-repository';
import type {
  CreateSessionInput,
  CreateSubmissionAndMarkSubmittedInput,
  ISessionRepository,
  SessionEntity,
} from '../src/repositories/session-repository';
import { InMemoryTelemetryRepository } from '../src/repositories/telemetry-repository';
import { FilesystemChallengeFileProvider } from '../src/services/challenge-file-provider';
import { TelemetryFlusher } from '../src/services/telemetry_flusher';
import { WorkerPoolService } from '../src/services/worker-pool';
import type { IWorkerFactory, IWorkerHandle } from '../src/services/worker-process';
import { InMemoryPatchStore } from '../src/stores/patch-store';
import { InMemoryTelemetryQueue } from '../src/stores/telemetry-queue';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const CHALLENGE_ID = '33333333-3333-4333-8333-333333333333';
const AUTH_SECRET = 'telemetry-route-test-secret-32-chars-minimum!!';

class InMemoryChallengeRepository implements IChallengeRepository {
  private readonly bySlug = new Map<string, ChallengeEntity>();
  private readonly byId = new Map<string, ChallengeEntity>();

  seed(entity: ChallengeEntity): void {
    this.bySlug.set(entity.slug, entity);
    this.byId.set(entity.id, entity);
  }

  async listChallenges(): Promise<ChallengeSummary[]> {
    return Array.from(this.bySlug.values());
  }

  async findBySlug(slug: string): Promise<ChallengeEntity | null> {
    return this.bySlug.get(slug) ?? null;
  }

  async findById(id: string): Promise<ChallengeEntity | null> {
    return this.byId.get(id) ?? null;
  }

  async upsertChallenge(input: UpsertChallengeInput): Promise<ChallengeSummary> {
    const entity: ChallengeEntity = {
      id: crypto.randomUUID(),
      slug: input.slug,
      title: input.title,
      difficulty: input.difficulty,
      language: input.language,
      bannedPaths: input.bannedPaths,
      createdAt: new Date().toISOString(),
      baseRepoS3Uri: input.baseRepoS3Uri,
      canonicalDiff: input.canonicalDiff,
      rootCauseRubric: input.rootCauseRubric,
    };
    this.seed(entity);
    return entity;
  }
}

class InMemorySessionRepository implements ISessionRepository {
  public readonly sessions = new Map<string, SessionEntity>();
  public readonly submissions: SubmissionRecord[] = [];

  async createSession(input: CreateSessionInput): Promise<SessionEntity> {
    const entity: SessionEntity = {
      id: crypto.randomUUID(),
      userId: input.userId,
      challengeId: input.challengeId,
      challengeSlug: input.challengeSlug,
      mode: input.mode as SessionMode,
      oaAssessmentId: input.oaAssessmentId,
      status: 'ACTIVE' as SessionStatus,
      lastFlushedSeqId: 0,
      startedAt: new Date().toISOString(),
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      submittedAt: null,
    };
    this.sessions.set(entity.id, entity);
    return { ...entity };
  }

  async findOwnedById(sessionId: string, userId: string): Promise<SessionEntity | null> {
    const found = this.sessions.get(sessionId);
    if (!found || found.userId !== userId) {
      return null;
    }
    return { ...found };
  }

  async submitSessionAtomically(
    input: CreateSubmissionAndMarkSubmittedInput
  ): Promise<SubmissionRecord> {
    const found = this.sessions.get(input.sessionId);
    if (!found || found.userId !== input.userId) {
      throw new Error('Session missing inside transaction');
    }
    if (found.status !== 'ACTIVE') {
      throw new ConflictError('Session has already been submitted');
    }
    found.status = 'SUBMITTED';
    found.submittedAt = input.submittedAt.toISOString();

    const record: SubmissionRecord = {
      id: crypto.randomUUID(),
      sessionId: input.sessionId,
      executionStatus: input.executionStatus,
      deterministicPass: input.deterministicPass,
      publicTestsPassed: input.publicTestsPassed,
      hiddenTestsPassed: input.hiddenTestsPassed,
      peakMemoryKb: input.peakMemoryKb,
      cpuTimeUs: input.cpuTimeUs,
      astDiffSummary: input.astDiffSummary,
      createdAt: new Date().toISOString(),
    };
    this.submissions.push(record);
    return record;
  }
}

describe('Telemetry API Routes & Execution Integration', () => {
  let tmpRoot: string;
  let config: ApiConfig;
  let challengeRepo: InMemoryChallengeRepository;
  let sessionRepo: InMemorySessionRepository;
  let patchStore: InMemoryPatchStore;
  let telemetryQueue: InMemoryTelemetryQueue;
  let telemetryRepo: InMemoryTelemetryRepository;
  let telemetryFlusher: TelemetryFlusher;
  let workerPool: WorkerPoolService;
  let ownerToken: string;
  let otherToken: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-telemetry-routes-'));
    const cDir = path.join(tmpRoot, 'py-order-leak');
    await fs.mkdir(path.join(cDir, 'src'), { recursive: true });
    await fs.writeFile(path.join(cDir, 'src', 'order_service.py'), 'pass\n');

    config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:password123@localhost:5432/codeforge',
      REDIS_URL: 'redis://localhost:6379',
      CHALLENGES_ROOT: tmpRoot,
      AUTH_TOKEN_SECRET: AUTH_SECRET,
      ALLOW_DEV_USER_HEADER: 'false',
      MAX_PATCH_BYTES: '4096',
      WORKER_POOL_SIZE: '1',
      TELEMETRY_MAX_EVENTS_PER_REQUEST: '5',
      TELEMETRY_MAX_BATCH_BYTES: '2048',
      TELEMETRY_FLUSH_BATCH_SIZE: '50',
      TELEMETRY_FLUSH_INTERVAL_MS: '50',
    });

    challengeRepo = new InMemoryChallengeRepository();
    challengeRepo.seed({
      id: CHALLENGE_ID,
      slug: 'py-order-leak',
      title: 'Fix Connection Pool Starvation',
      difficulty: 'HARD',
      language: 'python',
      bannedPaths: ['hidden_tests/'],
      createdAt: new Date().toISOString(),
      baseRepoS3Uri: 'local://challenges/py-order-leak',
      canonicalDiff: '',
      rootCauseRubric: {},
    });

    sessionRepo = new InMemorySessionRepository();
    patchStore = new InMemoryPatchStore({
      keyPrefix: config.patchKeyPrefix,
      defaultTtlSeconds: config.patchTtlSeconds,
      maxPatchBytes: config.maxPatchBytes,
    });
    telemetryQueue = new InMemoryTelemetryQueue({ maxLen: config.telemetryStreamMaxLen });
    telemetryRepo = new InMemoryTelemetryRepository({
      onWatermarkAdvance: (sessionId, lastFlushedSeqId) => {
        const s = sessionRepo.sessions.get(sessionId);
        if (s) {
          s.lastFlushedSeqId = Math.max(s.lastFlushedSeqId, lastFlushedSeqId);
        }
      },
    });
    telemetryFlusher = new TelemetryFlusher(telemetryQueue, telemetryRepo, {
      batchSize: config.telemetryFlushBatchSize,
      flushIntervalMs: config.telemetryFlushIntervalMs,
      maxDeliveries: config.telemetryMaxDeliveries,
      claimIdleMs: config.telemetryClaimIdleMs,
    });

    const factory: IWorkerFactory = {
      async spawn(workerId: string): Promise<IWorkerHandle> {
        return {
          id: workerId,
          isHealthy: () => true,
          async execute(req: ExecutionRequest): Promise<ExecutionResponse> {
            return {
              status: ExecutionStatus.PASSED,
              exitCode: 0,
              stdout: 'ok',
              stderr: '',
              outputTruncated: false,
              peakMemoryKb: 2048,
              cpuTimeUs: 900,
              passedCount: req.executionMode === 'PUBLIC_RUN' ? 1 : 2,
              failedCount: 0,
              publicPassedCount: 1,
              publicFailedCount: 0,
              hiddenPassedCount: req.executionMode === 'PUBLIC_RUN' ? 0 : 1,
              hiddenFailedCount: 0,
              astSummary: {
                modifiedFunctions: ['OrderService.process_order'],
                modifiedClasses: ['OrderService'],
                complexityDelta: 1,
                locDelta: 2,
                bannedViolations: [],
                sanitizedDiff: req.gitPatch,
              },
            };
          },
          async dispose() {},
        };
      },
    };

    workerPool = new WorkerPoolService(factory, {
      poolSize: config.workerPoolSize,
      acquireTimeoutMs: config.workerAcquireTimeoutMs,
      executionTimeoutMs: config.workerExecutionTimeoutMs,
    });
    await workerPool.init();

    ownerToken = issueAccessToken(OWNER_ID, AUTH_SECRET, 3600);
    otherToken = issueAccessToken(OTHER_USER_ID, AUTH_SECRET, 3600);
  });

  afterEach(async () => {
    await telemetryFlusher.stop();
    await workerPool.shutdown();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  function createTestApp() {
    return buildApp({
      config,
      authVerifier: new HmacAuthVerifier({
        secret: config.authTokenSecret,
        allowDevUserHeader: config.allowDevUserHeader,
      }),
      challengeRepo,
      sessionRepo,
      patchStore,
      fileProvider: new FilesystemChallengeFileProvider(config.challengesRoot),
      workerPool,
      telemetryQueue,
      telemetryRepo,
      telemetryFlusher,
      checkDatabaseHealth: async () => true,
    });
  }

  async function createSession(
    app: ReturnType<typeof createTestApp>,
    mode: SessionMode = 'B2C_TRAIN'
  ): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode },
    });
    expect(res.statusCode).toBe(201);
    return res.json().id as string;
  }

  it('Happy Path: ingests client batch (202), drains via flusher, emits server events on /run & /submit with barrier, and supports query filters', async () => {
    const app = createTestApp();
    const sessionId = await createSession(app, 'B2C_TRAIN');
    const nowIso = new Date().toISOString();

    const ingestRes = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId,
        events: [
          {
            seqId: 1,
            eventType: 'FILE_FOCUS',
            clientTs: nowIso,
            payload: { filePath: 'src/order_service.py', viewMode: 'code' },
          },
          {
            seqId: 2,
            eventType: 'EDIT_BURST',
            clientTs: nowIso,
            payload: {
              filePath: 'src/order_service.py',
              linesAdded: 3,
              linesRemoved: 1,
              maxPasteChunkChars: 12,
              editCount: 4,
              durationMs: 1500,
            },
          },
        ],
      },
    });
    expect(ingestRes.statusCode).toBe(202);
    expect(ingestRes.json()).toMatchObject({
      accepted: 2,
      sessionId,
      highestSeqId: 2,
    });

    await telemetryFlusher.flushOnce({ blockMs: 0 });

    // Session GET reflects updated lastFlushedSeqId
    const sessionGet = await app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(sessionGet.statusCode).toBe(200);
    expect(sessionGet.json().lastFlushedSeqId).toBe(2);

    // /run emits SERVER TEST_EXECUTION event with seqId=1 (coexisting cleanly with CLIENT seqId=1)
    const runRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/run`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(runRes.statusCode).toBe(200);

    // Enqueue client seqId=3 right before /submit with expectedLastSeqId=3 (barrier drains it!)
    const ingest3 = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId,
        events: [
          {
            seqId: 3,
            eventType: 'SESSION_LIFECYCLE',
            clientTs: nowIso,
            payload: { state: 'ACTIVE' },
          },
        ],
      },
    });
    expect(ingest3.statusCode).toBe(202);

    const submitRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { expectedLastSeqId: 3 },
    });
    expect(submitRes.statusCode).toBe(200);
    const submitBody = submitRes.json();
    expect(submitBody.telemetryBarrier).toMatchObject({
      expectedClientSeqId: 3,
      flushedClientSeqId: 3,
      satisfied: true,
      telemetryIncomplete: false,
    });

    // GET /api/sessions/:id/telemetry returns all 3 CLIENT + 3 SERVER events
    const listAll = await app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}/telemetry`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(listAll.statusCode).toBe(200);
    const allBody = listAll.json();
    expect(allBody.lastFlushedSeqId).toBe(3);
    expect(allBody.events).toHaveLength(6);

    const clientEvents = allBody.events.filter((e: { source: string }) => e.source === 'CLIENT');
    const serverEvents = allBody.events.filter((e: { source: string }) => e.source === 'SERVER');
    expect(clientEvents.map((e: { seqId: number }) => e.seqId)).toEqual([1, 2, 3]);
    expect(serverEvents.map((e: { seqId: number }) => e.seqId)).toEqual([1, 2, 3]);
    expect(serverEvents.map((e: { eventType: string }) => e.eventType)).toEqual([
      'TEST_EXECUTION',
      'TEST_EXECUTION',
      'SUBMISSION_BARRIER',
    ]);
    expect(typeof clientEvents[0].clockSkewMs).toBe('number');
    expect(serverEvents[0].clockSkewMs).toBeNull();

    // Query filters: source, afterSeqId, limit
    const filtered = await app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}/telemetry?source=CLIENT&afterSeqId=1&limit=1`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().events).toHaveLength(1);
    expect(filtered.json().events[0].seqId).toBe(2);
  });

  it('Happy Path: flags large clock skew non-destructively only for B2B_OA sessions', async () => {
    const app = createTestApp();
    const oaSessionId = await createSession(app, 'B2B_OA');
    const b2cSessionId = await createSession(app, 'B2C_TRAIN');
    const skewedTs = new Date(Date.now() - 180_000).toISOString(); // 3 minutes behind (> 60s OA threshold)

    const oaRes = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId: oaSessionId,
        events: [
          {
            seqId: 1,
            eventType: 'FILE_FOCUS',
            clientTs: skewedTs,
            payload: { filePath: 'src/order_service.py', customKey: 'preserved' },
          },
        ],
      },
    });
    expect(oaRes.statusCode).toBe(202);

    const b2cRes = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId: b2cSessionId,
        events: [
          {
            seqId: 1,
            eventType: 'FILE_FOCUS',
            clientTs: skewedTs,
            payload: {
              filePath: 'src/order_service.py',
              _clockSkewFlagged: true,
              _clockSkewMs: 999_999,
            },
          },
        ],
      },
    });
    expect(b2cRes.statusCode).toBe(202);

    await telemetryFlusher.flushOnce({ blockMs: 0 });

    const oaEvents = await telemetryRepo.listBySession(oaSessionId);
    expect(oaEvents[0].payload.customKey).toBe('preserved');
    expect(oaEvents[0].payload._clockSkewFlagged).toBe(true);
    expect(typeof oaEvents[0].payload._clockSkewMs).toBe('number');
    expect(oaEvents[0].payload._clockSkewMs as number).toBeGreaterThan(60_000);

    // Client-supplied _clockSkewFlagged / _clockSkewMs are stripped and never trusted.
    const b2cEvents = await telemetryRepo.listBySession(b2cSessionId);
    expect(b2cEvents[0].payload._clockSkewFlagged).toBeUndefined();
    expect(b2cEvents[0].payload._clockSkewMs).toBeUndefined();
  });

  it('Unhappy Paths: enforces 401/404/409/400/413 guards with ZERO queue or repo mutation on rejected requests', async () => {
    const app = createTestApp();
    const activeSessionId = await createSession(app, 'B2C_TRAIN');
    const submittedSessionId = await createSession(app, 'B2C_TRAIN');
    const validTs = new Date().toISOString();

    // Mark second session submitted
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${submittedSessionId}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    const serverEventsBefore = telemetryRepo.getAllRecords().length;

    const assertZeroQueueMutation = () => {
      expect(telemetryQueue.getUnreadCount()).toBe(0);
      expect(telemetryQueue.pending.size).toBe(0);
      expect(telemetryRepo.getAllRecords()).toHaveLength(serverEventsBefore);
    };

    // 1. 401 Unauthenticated
    const unauthPost = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      payload: {
        sessionId: activeSessionId,
        events: [{ seqId: 1, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} }],
      },
    });
    expect(unauthPost.statusCode).toBe(401);
    assertZeroQueueMutation();

    const unauthGet = await app.inject({
      method: 'GET',
      url: `/api/sessions/${activeSessionId}/telemetry`,
    });
    expect(unauthGet.statusCode).toBe(401);

    // 2. 404 Non-owner IDOR & unknown session
    const idorPost = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${otherToken}` },
      payload: {
        sessionId: activeSessionId,
        events: [{ seqId: 1, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} }],
      },
    });
    expect(idorPost.statusCode).toBe(404);
    assertZeroQueueMutation();

    const idorGet = await app.inject({
      method: 'GET',
      url: `/api/sessions/${activeSessionId}/telemetry`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(idorGet.statusCode).toBe(404);

    const unknownPost = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId: '99999999-9999-4999-8999-999999999999',
        events: [{ seqId: 1, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} }],
      },
    });
    expect(unknownPost.statusCode).toBe(404);
    assertZeroQueueMutation();

    // 3. 409 Non-ACTIVE session (submitted)
    const submittedPost = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId: submittedSessionId,
        events: [{ seqId: 1, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} }],
      },
    });
    expect(submittedPost.statusCode).toBe(409);
    expect(submittedPost.json().error).toBe('SESSION_NOT_ACTIVE');
    assertZeroQueueMutation();

    // 4. 400 Spoofing server/chat eventTypes
    for (const spoofedType of [
      'TEST_EXECUTION',
      'GIT_CHECKPOINT',
      'SUBMISSION_BARRIER',
      'CHAT_INTERACTION',
    ]) {
      const spoofRes = await app.inject({
        method: 'POST',
        url: '/api/v1/telemetry',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          sessionId: activeSessionId,
          events: [{ seqId: 1, eventType: spoofedType, clientTs: validTs, payload: {} }],
        },
      });
      expect(spoofRes.statusCode).toBe(400);
      assertZeroQueueMutation();
    }

    // 5. 400 Invalid payloads: empty events, seqId <= 0, duplicate/descending seqId, invalid clientTs
    const badPayloads = [
      { sessionId: activeSessionId, events: [] },
      {
        sessionId: activeSessionId,
        events: [{ seqId: 0, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} }],
      },
      {
        sessionId: activeSessionId,
        events: [{ seqId: -3, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} }],
      },
      {
        sessionId: activeSessionId,
        events: [
          { seqId: 1, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} },
          { seqId: 1, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} },
        ],
      },
      {
        sessionId: activeSessionId,
        events: [
          { seqId: 5, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} },
          { seqId: 4, eventType: 'FILE_FOCUS', clientTs: validTs, payload: {} },
        ],
      },
      {
        sessionId: activeSessionId,
        events: [{ seqId: 1, eventType: 'FILE_FOCUS', clientTs: 'not-an-iso-date', payload: {} }],
      },
      {
        sessionId: activeSessionId,
        events: [{ seqId: 1, eventType: 'FILE_FOCUS', clientTs: '2026', payload: {} }],
      },
    ];

    for (const payload of badPayloads) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/telemetry',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload,
      });
      expect(res.statusCode).toBe(400);
      assertZeroQueueMutation();
    }

    // 6. 413 Over telemetryMaxBatchBytes (2048)
    const oversizedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        sessionId: activeSessionId,
        events: [
          {
            seqId: 1,
            eventType: 'EDIT_BURST',
            clientTs: validTs,
            payload: { blob: 'x'.repeat(2200) },
          },
        ],
      },
    });
    expect(oversizedRes.statusCode).toBe(413);
    assertZeroQueueMutation();
  });

  it('Edge & Boundary Cases: exact maxEventsPerRequest vs +1, expectedLastSeqId=0, barrier timeout, and non-fatal server hook', async () => {
    const app = createTestApp();
    const sessionId = await createSession(app, 'B2C_TRAIN');
    const validTs = new Date().toISOString();

    const makeEvents = (count: number, startSeq = 1) =>
      Array.from({ length: count }, (_, idx) => ({
        seqId: startSeq + idx,
        eventType: 'FILE_FOCUS' as const,
        clientTs: validTs,
        payload: { idx },
      }));

    // Exceed maxEventsPerRequest (5 + 1 = 6) -> 400 with ZERO events enqueued
    const overMax = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { sessionId, events: makeEvents(6, 1) },
    });
    expect(overMax.statusCode).toBe(400);
    expect(telemetryQueue.getUnreadCount()).toBe(0);

    // Exact maxEventsPerRequest (5) -> 202
    const exactMax = await app.inject({
      method: 'POST',
      url: '/api/v1/telemetry',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { sessionId, events: makeEvents(5, 1) },
    });
    expect(exactMax.statusCode).toBe(202);
    expect(exactMax.json().accepted).toBe(5);
    expect(exactMax.json().highestSeqId).toBe(5);

    await telemetryFlusher.flushOnce({ blockMs: 0 });

    // Invalid query params on GET telemetry -> 400
    const badQuery = await app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}/telemetry?limit=1001`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(badQuery.statusCode).toBe(400);

    // Non-fatal server telemetry hook: DB failure in insertServerEvent must NOT break /run
    const insertSpy = vi
      .spyOn(telemetryRepo, 'insertServerEvent')
      .mockRejectedValueOnce(new Error('Simulated DB hiccup'));
    const runDespiteDbError = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/run`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(runDespiteDbError.statusCode).toBe(200);
    expect(runDespiteDbError.json().status).toBe('PASSED');
    insertSpy.mockRestore();

    // Submit with expectedLastSeqId = 0 returns satisfied immediately
    const zeroSeqSession = await createSession(app, 'B2C_TRAIN');
    const zeroSubmit = await app.inject({
      method: 'POST',
      url: `/api/sessions/${zeroSeqSession}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { expectedLastSeqId: 0 },
    });
    expect(zeroSubmit.statusCode).toBe(200);
    expect(zeroSubmit.json().telemetryBarrier).toEqual({
      expectedClientSeqId: 0,
      flushedClientSeqId: 0,
      satisfied: true,
      waitMs: 0,
      telemetryIncomplete: false,
    });

    // Submit when expectedLastSeqId never arrives times out gracefully without failing submission
    const missingSeqSession = await createSession(app, 'B2C_TRAIN');
    const incompleteSubmit = await app.inject({
      method: 'POST',
      url: `/api/sessions/${missingSeqSession}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { expectedLastSeqId: 42 },
    });
    expect(incompleteSubmit.statusCode).toBe(200);
    expect(incompleteSubmit.json().telemetryBarrier).toMatchObject({
      expectedClientSeqId: 42,
      flushedClientSeqId: 0,
      satisfied: false,
      telemetryIncomplete: true,
    });

    const missingSessionTelemetry = await app.inject({
      method: 'GET',
      url: `/api/sessions/${missingSeqSession}/telemetry?source=SERVER`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(missingSessionTelemetry.statusCode).toBe(200);
    const barrierEvent = missingSessionTelemetry
      .json()
      .events.find((e: { eventType: string }) => e.eventType === 'SUBMISSION_BARRIER');
    expect(barrierEvent.payload).toMatchObject({
      expectedClientSeqId: 42,
      flushedClientSeqId: 0,
      barrierSatisfied: false,
      telemetryIncomplete: true,
    });
  });
});
