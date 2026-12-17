import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ExecutionStatus,
  MAX_CHECKPOINT_LABEL_LENGTH,
  MAX_SESSION_CHECKPOINTS,
  type ChallengeSummary,
  type ExecutionRequest,
  type ExecutionResponse,
  type ListCheckpointsResponse,
  type SessionCheckpointRecord,
  type SessionMode,
  type SessionStatus,
  type SubmissionRecord,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import { buildApp } from '../src/app';
import { HmacAuthVerifier, issueAccessToken } from '../src/auth/auth-verifier';
import { loadApiConfig, type ApiConfig } from '../src/config/env';
import { ConflictError, NotFoundError } from '../src/errors/app-error';
import type {
  ChallengeEntity,
  IChallengeRepository,
  UpsertChallengeInput,
} from '../src/repositories/challenge-repository';
import { InMemoryCheckpointRepository } from '../src/repositories/checkpoint-repository';
import type {
  CreateSessionInput,
  CreateSubmissionAndMarkSubmittedInput,
  ISessionRepository,
  SessionEntity,
  SubmissionDetailRecord,
} from '../src/repositories/session-repository';
import { InMemoryTelemetryRepository } from '../src/repositories/telemetry-repository';
import { FilesystemChallengeFileProvider } from '../src/services/challenge-file-provider';
import {
  computePatchDiffHash,
  summarizeUnifiedDiff,
} from '../src/services/checkpoint-service';
import { WorkerPoolService } from '../src/services/worker-pool';
import type { IWorkerFactory, IWorkerHandle } from '../src/services/worker-process';
import { InMemoryPatchStore } from '../src/stores/patch-store';
import { InMemoryTelemetryQueue } from '../src/stores/telemetry-queue';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const CHALLENGE_ID = '33333333-3333-4333-8333-333333333333';
const AUTH_SECRET = 'checkpoint-route-test-secret-32-chars-minimum!!';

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
  public readonly submissionDetails = new Map<string, SubmissionDetailRecord>();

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

  async findLatestSubmissionDetail(sessionId: string): Promise<SubmissionDetailRecord | null> {
    return this.submissionDetails.get(sessionId) ?? null;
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
    this.submissionDetails.set(input.sessionId, {
      submission: record,
      finalGitDiff: input.finalGitDiff,
    });
    return record;
  }
}

const PATCH_A =
  'diff --git a/src/order_service.py b/src/order_service.py\n' +
  '--- a/src/order_service.py\n' +
  '+++ b/src/order_service.py\n' +
  '@@ -1,2 +1,3 @@\n' +
  ' class OrderService:\n' +
  '-  pass\n' +
  '+  def release(self):\n' +
  '+    return True\n';

const PATCH_B =
  'diff --git a/src/order_service.py b/src/order_service.py\n' +
  '--- a/src/order_service.py\n' +
  '+++ b/src/order_service.py\n' +
  '@@ -1,2 +1,2 @@\n' +
  ' class OrderService:\n' +
  '-  pass\n' +
  '+  def broken(self): return False\n';

describe('Checkpoint Diff Utilities (Unit)', () => {
  it('computes deterministic SHA-256 diffHash and handles empty patch', () => {
    const emptySummary = summarizeUnifiedDiff('');
    expect(emptySummary).toEqual({
      filesTouched: [],
      locDelta: 0,
      patchBytes: 0,
    });
    expect(computePatchDiffHash('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
  });

  it('summarizes added, modified, deleted, and multi-file diffs without counting header lines', () => {
    const multiFilePatch = [
      'diff --git a/src/added.ts b/src/added.ts',
      '--- /dev/null',
      '+++ b/src/added.ts',
      '@@ -0,0 +1,2 @@',
      '+export const a = 1;',
      '+export const b = 2;',
      'diff --git a/src/modified.ts b/src/modified.ts',
      '--- a/src/modified.ts',
      '+++ b/src/modified.ts',
      '@@ -1,3 +1,3 @@',
      ' const x = 1;',
      '-const y = 2;',
      '+const y = 3;',
      '+const z = "++ not a header";',
      'diff --git a/src/deleted.ts b/src/deleted.ts',
      '--- a/src/deleted.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-old1();',
      '-old2();',
    ].join('\n');

    const summary = summarizeUnifiedDiff(multiFilePatch);
    expect(summary.filesTouched).toEqual(['src/added.ts', 'src/modified.ts', 'src/deleted.ts']);
    // added: 2 + 2 = 4; removed: 1 + 2 = 3 => locDelta = +1
    expect(summary.locDelta).toBe(1);
    expect(summary.patchBytes).toBe(Buffer.byteLength(multiFilePatch, 'utf8'));
  });

  it('InMemoryCheckpointRepository enforces getSessionStatus when configured', async () => {
    const statuses = new Map<string, SessionStatus>([
      ['active-id', 'ACTIVE'],
      ['submitted-id', 'SUBMITTED'],
    ]);
    const repo = new InMemoryCheckpointRepository({
      getSessionStatus: (id) => statuses.get(id) ?? null,
    });

    await expect(
      repo.createCheckpointAtomically({
        sessionId: 'missing-id',
        maxCheckpoints: 10,
        gitPatch: '',
        diffHash: computePatchDiffHash(''),
        patchBytes: 0,
        filesTouched: [],
        locDelta: 0,
        publicTestsPassed: null,
        publicTestsFailed: null,
      })
    ).rejects.toThrow(NotFoundError);

    await expect(
      repo.createCheckpointAtomically({
        sessionId: 'submitted-id',
        maxCheckpoints: 10,
        gitPatch: '',
        diffHash: computePatchDiffHash(''),
        patchBytes: 0,
        filesTouched: [],
        locDelta: 0,
        publicTestsPassed: null,
        publicTestsFailed: null,
      })
    ).rejects.toThrow(ConflictError);
  });
});

describe('Candidate Session Checkpoints API Routes (ADR 0004)', () => {
  let tmpRoot: string;
  let config: ApiConfig;
  let challengeRepo: InMemoryChallengeRepository;
  let sessionRepo: InMemorySessionRepository;
  let checkpointRepo: InMemoryCheckpointRepository;
  let patchStore: InMemoryPatchStore;
  let telemetryQueue: InMemoryTelemetryQueue;
  let telemetryRepo: InMemoryTelemetryRepository;
  let workerPool: WorkerPoolService;
  let dispatchedRequests: ExecutionRequest[];
  let workerBehavior: (req: ExecutionRequest) => Promise<ExecutionResponse>;
  let ownerToken: string;
  let otherToken: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-checkpoints-'));
    const cDir = path.join(tmpRoot, 'py-order-leak');
    await fs.mkdir(path.join(cDir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(cDir, 'src', 'order_service.py'),
      'class OrderService:\n  pass\n'
    );

    config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:password123@localhost:5432/codeforge',
      REDIS_URL: 'redis://localhost:6379',
      CHALLENGES_ROOT: tmpRoot,
      AUTH_TOKEN_SECRET: AUTH_SECRET,
      ALLOW_DEV_USER_HEADER: 'false',
      MAX_PATCH_BYTES: '1024',
      WORKER_POOL_SIZE: '1',
      RUN_RATE_LIMIT_MAX: '20',
      SUBMIT_RATE_LIMIT_MAX: '20',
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
    checkpointRepo = new InMemoryCheckpointRepository({
      getSessionStatus: (id) => sessionRepo.sessions.get(id)?.status ?? null,
    });
    patchStore = new InMemoryPatchStore({
      keyPrefix: config.patchKeyPrefix,
      defaultTtlSeconds: config.patchTtlSeconds,
      maxPatchBytes: config.maxPatchBytes,
    });
    telemetryQueue = new InMemoryTelemetryQueue({ maxLen: config.telemetryStreamMaxLen });
    telemetryRepo = new InMemoryTelemetryRepository();

    dispatchedRequests = [];
    workerBehavior = async (req) => ({
      status: req.gitPatch === PATCH_A ? ExecutionStatus.PASSED : ExecutionStatus.FAILED,
      exitCode: req.gitPatch === PATCH_A ? 0 : 1,
      stdout: 'ok',
      stderr: '',
      outputTruncated: false,
      peakMemoryKb: 4096,
      cpuTimeUs: 1200,
      passedCount: req.gitPatch === PATCH_A ? 3 : 1,
      failedCount: req.gitPatch === PATCH_A ? 0 : 2,
      publicPassedCount: req.gitPatch === PATCH_A ? 3 : 1,
      ...(req.executionMode === 'HIDDEN_SUBMIT'
        ? { hiddenPassedCount: req.gitPatch === PATCH_A ? 5 : 0 }
        : {}),
      astSummary: {
        modifiedFunctions: ['OrderService.release'],
        modifiedClasses: ['OrderService'],
        complexityDelta: 1,
        locDelta: 1,
        bannedViolations: [],
        sanitizedDiff: req.gitPatch,
      },
    });

    const factory: IWorkerFactory = {
      async spawn(workerId: string): Promise<IWorkerHandle> {
        return {
          id: workerId,
          isHealthy: () => true,
          async execute(req: ExecutionRequest) {
            dispatchedRequests.push(req);
            return workerBehavior(req);
          },
          async dispose() {},
        };
      },
    };
    workerPool = new WorkerPoolService(factory, {
      poolSize: 1,
      acquireTimeoutMs: 500,
      executionTimeoutMs: 1000,
    });
    await workerPool.init();

    ownerToken = issueAccessToken(OWNER_ID, AUTH_SECRET, 3600);
    otherToken = issueAccessToken(OTHER_USER_ID, AUTH_SECRET, 3600);
  });

  afterEach(async () => {
    await workerPool.shutdown();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  function createTestApp() {
    return buildApp({
      config,
      authVerifier: new HmacAuthVerifier({
        secret: AUTH_SECRET,
        allowDevUserHeader: false,
      }),
      challengeRepo,
      sessionRepo,
      checkpointRepo,
      patchStore,
      fileProvider: new FilesystemChallengeFileProvider(tmpRoot),
      workerPool,
      telemetryQueue,
      telemetryRepo,
      checkDatabaseHealth: async () => true,
    });
  }

  async function createSession(app: ReturnType<typeof createTestApp>, token = ownerToken) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${token}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'B2C_TRAIN' },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string };
  }

  describe('Pillar 1: Happy Path', () => {
    it('lists empty checkpoints, creates checkpoints without invoking worker, and emits GIT_CHECKPOINT telemetry', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        const initialListRes = await app.inject({
          method: 'GET',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect(initialListRes.statusCode).toBe(200);
        const initialList = initialListRes.json() as ListCheckpointsResponse;
        expect(initialList).toEqual({
          sessionId: session.id,
          maxCheckpoints: MAX_SESSION_CHECKPOINTS,
          checkpoints: [],
        });

        const createRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {
            label: 'Fix connection release',
            gitPatch: PATCH_A,
          },
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json() as SessionCheckpointRecord;

        expect(created.sessionId).toBe(session.id);
        expect(created.checkpointIndex).toBe(1);
        expect(created.label).toBe('Fix connection release');
        expect(created.gitPatch).toBe(PATCH_A);
        expect(created.diffHash).toBe(computePatchDiffHash(PATCH_A));
        expect(created.patchBytes).toBe(Buffer.byteLength(PATCH_A, 'utf8'));
        expect(created.filesTouched).toEqual(['src/order_service.py']);
        expect(created.locDelta).toBe(1);
        expect(created.publicTestsPassed).toBeNull();
        expect(created.publicTestsFailed).toBeNull();
        expect(Number.isNaN(Date.parse(created.createdAt))).toBe(false);

        // No hidden-test oracle: worker must NEVER be invoked when saving checkpoints.
        expect(dispatchedRequests).toHaveLength(0);

        // Inline gitPatch synced into patchStore.
        expect(await patchStore.getPatch(session.id)).toBe(PATCH_A);

        // Server-authoritative GIT_CHECKPOINT telemetry emitted with isUserSaved: true.
        const serverEvents = await telemetryRepo.listBySession(session.id, { source: 'SERVER' });
        expect(serverEvents).toHaveLength(1);
        expect(serverEvents[0].eventType).toBe('GIT_CHECKPOINT');
        expect(serverEvents[0].payload).toEqual({
          checkpointId: created.id,
          checkpointIndex: 1,
          label: 'Fix connection release',
          diffHash: created.diffHash,
          patchBytes: created.patchBytes,
          filesTouched: ['src/order_service.py'],
          locDelta: 1,
          publicTestsPassed: null,
          publicTestsFailed: null,
          isUserSaved: true,
        });
      } finally {
        await app.close();
      }
    });

    it('attaches tamper-proof public test counts only when diffHash matches a server PUBLIC_RUN', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        // Run public tests with PATCH_A -> server records TEST_EXECUTION with diffHash(PATCH_A).
        const runRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/run`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { gitPatch: PATCH_A },
        });
        expect(runRes.statusCode).toBe(200);

        // Save checkpoint #1 using stored PATCH_A (no inline gitPatch) -> attaches public counts!
        const cp1Res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Verified green' },
        });
        expect(cp1Res.statusCode).toBe(201);
        const cp1 = cp1Res.json() as SessionCheckpointRecord;
        expect(cp1.publicTestsPassed).toBe(3);
        expect(cp1.publicTestsFailed).toBe(0);
        expect(cp1.diffHash).toBe(computePatchDiffHash(PATCH_A));

        // Modify patch to PATCH_B without re-running public tests -> counts reset to null!
        const cp2Res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: '   ', gitPatch: PATCH_B },
        });
        expect(cp2Res.statusCode).toBe(201);
        const cp2 = cp2Res.json() as SessionCheckpointRecord;
        expect(cp2.checkpointIndex).toBe(2);
        expect(cp2.label).toBe('Checkpoint #2');
        expect(cp2.publicTestsPassed).toBeNull();
        expect(cp2.publicTestsFailed).toBeNull();

        // Omitted label also defaults cleanly to Checkpoint #3.
        const cp3Res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {},
        });
        expect(cp3Res.statusCode).toBe(201);
        expect((cp3Res.json() as SessionCheckpointRecord).label).toBe('Checkpoint #3');

        // Listing returns all checkpoints ordered by checkpointIndex asc.
        const listRes = await app.inject({
          method: 'GET',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect(listRes.statusCode).toBe(200);
        const list = listRes.json() as ListCheckpointsResponse;
        expect(list.checkpoints.map((c) => c.checkpointIndex)).toEqual([1, 2, 3]);
      } finally {
        await app.close();
      }
    });

    it('submitting with checkpointId evaluates the checkpoint patch instead of live workspace patch', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        // Save passing checkpoint #1 with PATCH_A.
        const cpRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Stable fix', gitPatch: PATCH_A },
        });
        expect(cpRes.statusCode).toBe(201);
        const checkpoint = cpRes.json() as SessionCheckpointRecord;

        // Overwrite live workspace patch with broken PATCH_B.
        const syncRes = await app.inject({
          method: 'PUT',
          url: `/api/sessions/${session.id}/patch`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { gitPatch: PATCH_B },
        });
        expect(syncRes.statusCode).toBe(200);
        expect(await patchStore.getPatch(session.id)).toBe(PATCH_B);

        // Submit promoting checkpoint #1.
        const submitRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/submit`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { checkpointId: checkpoint.id },
        });
        expect(submitRes.statusCode).toBe(200);
        const submitBody = submitRes.json() as SubmitSolutionResponse;

        expect(submitBody.execution.status).toBe(ExecutionStatus.PASSED);
        expect(submitBody.submission.deterministicPass).toBe(true);
        expect(submitBody.submission.hiddenTestsPassed).toBe(5);
        expect(dispatchedRequests).toHaveLength(1);
        expect(dispatchedRequests[0].executionMode).toBe('HIDDEN_SUBMIT');
        expect(dispatchedRequests[0].gitPatch).toBe(PATCH_A);

        // Persisted Submission.finalGitDiff and patchStore match promoted checkpoint.
        const detail = await sessionRepo.findLatestSubmissionDetail(session.id);
        expect(detail?.finalGitDiff).toBe(PATCH_A);
        expect(await patchStore.getPatch(session.id)).toBe(PATCH_A);

        // Server TEST_EXECUTION event records diffHash of promoted checkpoint.
        const serverEvents = await telemetryRepo.listBySession(session.id, { source: 'SERVER' });
        const submitExecEvent = serverEvents.find(
          (e) => e.eventType === 'TEST_EXECUTION' && e.payload.mode === 'HIDDEN_SUBMIT'
        );
        expect(submitExecEvent?.payload.diffHash).toBe(checkpoint.diffHash);
      } finally {
        await app.close();
      }
    });
  });

  describe('Pillar 2: Unhappy Paths + Zero-Mutation Verification', () => {
    it('returns 401 when unauthenticated on GET/POST checkpoints with zero mutations', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        const getRes = await app.inject({
          method: 'GET',
          url: `/api/sessions/${session.id}/checkpoints`,
        });
        expect(getRes.statusCode).toBe(401);

        const postRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          payload: { label: 'Sneaky', gitPatch: PATCH_A },
        });
        expect(postRes.statusCode).toBe(401);

        expect(await checkpointRepo.listBySession(session.id)).toHaveLength(0);
        expect(await telemetryRepo.listBySession(session.id)).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it('returns 404 on non-owner IDOR and unknown session UUID with zero mutations', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        // Non-owner GET
        const idorGet = await app.inject({
          method: 'GET',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${otherToken}` },
        });
        expect(idorGet.statusCode).toBe(404);

        // Non-owner POST
        const idorPost = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${otherToken}` },
          payload: { label: 'Stolen', gitPatch: PATCH_A },
        });
        expect(idorPost.statusCode).toBe(404);

        // Unknown session UUID
        const unknownId = crypto.randomUUID();
        const missingGet = await app.inject({
          method: 'GET',
          url: `/api/sessions/${unknownId}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect(missingGet.statusCode).toBe(404);

        const missingPost = await app.inject({
          method: 'POST',
          url: `/api/sessions/${unknownId}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Missing' },
        });
        expect(missingPost.statusCode).toBe(404);

        expect(await checkpointRepo.listBySession(session.id)).toHaveLength(0);
        expect(await telemetryRepo.listBySession(session.id)).toHaveLength(0);
        expect(await patchStore.getPatch(session.id)).toBe('');
      } finally {
        await app.close();
      }
    });

    it('returns 409 SESSION_NOT_ACTIVE when creating checkpoint on SUBMITTED session with zero mutations', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        // Save 1 checkpoint before submitting, then submit.
        const cp1Res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Before submit', gitPatch: PATCH_A },
        });
        expect(cp1Res.statusCode).toBe(201);

        const submitRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/submit`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {},
        });
        expect(submitRes.statusCode).toBe(200);

        const eventsBefore = (await telemetryRepo.listBySession(session.id, { source: 'SERVER' }))
          .filter((e) => e.eventType === 'GIT_CHECKPOINT').length;

        const postAfterSubmit = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Too late', gitPatch: PATCH_B },
        });
        expect(postAfterSubmit.statusCode).toBe(409);
        expect(postAfterSubmit.json().error).toBe('SESSION_NOT_ACTIVE');

        // Zero checkpoint/telemetry/patch mutation after rejected call.
        expect(await checkpointRepo.listBySession(session.id)).toHaveLength(1);
        const eventsAfter = (await telemetryRepo.listBySession(session.id, { source: 'SERVER' }))
          .filter((e) => e.eventType === 'GIT_CHECKPOINT').length;
        expect(eventsAfter).toBe(eventsBefore);
        expect(await patchStore.getPatch(session.id)).toBe(PATCH_A);
      } finally {
        await app.close();
      }
    });

    it('returns 400 for invalid UUIDs, oversized label, invalid submit checkpointId, and conflicting gitPatch+checkpointId', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        const badGetUuid = await app.inject({
          method: 'GET',
          url: '/api/sessions/not-a-uuid/checkpoints',
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        expect(badGetUuid.statusCode).toBe(400);

        const badPostUuid = await app.inject({
          method: 'POST',
          url: '/api/sessions/not-a-uuid/checkpoints',
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Valid' },
        });
        expect(badPostUuid.statusCode).toBe(400);

        const tooLongLabel = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'x'.repeat(MAX_CHECKPOINT_LABEL_LENGTH + 1), gitPatch: PATCH_A },
        });
        expect(tooLongLabel.statusCode).toBe(400);

        // Save one valid checkpoint so we can test conflicting submit payload.
        const cpRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Valid', gitPatch: PATCH_A },
        });
        expect(cpRes.statusCode).toBe(201);
        const cpId = (cpRes.json() as SessionCheckpointRecord).id;

        const invalidSubmitCpUuid = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/submit`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { checkpointId: 'not-a-uuid' },
        });
        expect(invalidSubmitCpUuid.statusCode).toBe(400);

        const conflictingSubmit = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/submit`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { checkpointId: cpId, gitPatch: PATCH_B },
        });
        expect(conflictingSubmit.statusCode).toBe(400);

        // Zero submission mutation and zero worker execution!
        expect(sessionRepo.sessions.get(session.id)?.status).toBe('ACTIVE');
        expect(sessionRepo.submissions).toHaveLength(0);
        expect(dispatchedRequests).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it('returns 404 when submitting a missing checkpointId or another session checkpointId (cross-session IDOR)', async () => {
      const app = createTestApp();
      try {
        const session1 = await createSession(app);
        const session2 = await createSession(app);

        const cp1Res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session1.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Session 1 cp', gitPatch: PATCH_A },
        });
        expect(cp1Res.statusCode).toBe(201);
        const cp1Id = (cp1Res.json() as SessionCheckpointRecord).id;

        // Missing checkpointId on session2
        const missingCpSubmit = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session2.id}/submit`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { checkpointId: crypto.randomUUID() },
        });
        expect(missingCpSubmit.statusCode).toBe(404);

        // Cross-session IDOR: submitting session1's checkpointId against session2
        const crossSessionSubmit = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session2.id}/submit`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { checkpointId: cp1Id },
        });
        expect(crossSessionSubmit.statusCode).toBe(404);

        // Both sessions remain ACTIVE with 0 submissions and 0 worker calls.
        expect(sessionRepo.sessions.get(session1.id)?.status).toBe('ACTIVE');
        expect(sessionRepo.sessions.get(session2.id)?.status).toBe('ACTIVE');
        expect(sessionRepo.submissions).toHaveLength(0);
        expect(dispatchedRequests).toHaveLength(0);
      } finally {
        await app.close();
      }
    });

    it('returns 413 when checkpoint gitPatch exceeds maxPatchBytes with zero mutations', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);
        const oversizedPatch = `+${'a'.repeat(config.maxPatchBytes + 1)}`;

        const res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Too big', gitPatch: oversizedPatch },
        });
        expect(res.statusCode).toBe(413);
        expect(res.json().error).toBe('PAYLOAD_TOO_LARGE');

        expect(await checkpointRepo.listBySession(session.id)).toHaveLength(0);
        expect(await telemetryRepo.listBySession(session.id)).toHaveLength(0);
        expect(await patchStore.getPatch(session.id)).toBe('');
      } finally {
        await app.close();
      }
    });
  });

  describe('Pillar 3: Edge & Boundary Cases', () => {
    it('allows exactly 10 checkpoints and rejects the 11th with 409 CHECKPOINT_LIMIT_REACHED and zero mutations', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        for (let i = 1; i <= MAX_SESSION_CHECKPOINTS; i += 1) {
          const res = await app.inject({
            method: 'POST',
            url: `/api/sessions/${session.id}/checkpoints`,
            headers: { authorization: `Bearer ${ownerToken}` },
            payload: { label: `Step ${i}`, gitPatch: PATCH_A },
          });
          expect(res.statusCode).toBe(201);
          expect((res.json() as SessionCheckpointRecord).checkpointIndex).toBe(i);
        }

        const eleventhRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Step 11', gitPatch: PATCH_B },
        });
        expect(eleventhRes.statusCode).toBe(409);
        expect(eleventhRes.json().error).toBe('CHECKPOINT_LIMIT_REACHED');

        // Count stays 10, no 11th telemetry event, patchStore unchanged from 10th checkpoint.
        expect(await checkpointRepo.listBySession(session.id)).toHaveLength(MAX_SESSION_CHECKPOINTS);
        const cpEvents = (await telemetryRepo.listBySession(session.id, { source: 'SERVER' }))
          .filter((e) => e.eventType === 'GIT_CHECKPOINT');
        expect(cpEvents).toHaveLength(MAX_SESSION_CHECKPOINTS);
        expect(await patchStore.getPatch(session.id)).toBe(PATCH_A);
      } finally {
        await app.close();
      }
    });

    it('accepts exact 80-char trimmed label and rejects 81-char label', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);
        const exact80 = 'b'.repeat(MAX_CHECKPOINT_LABEL_LENGTH);

        const okRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: `  ${exact80}  ` },
        });
        expect(okRes.statusCode).toBe(201);
        expect((okRes.json() as SessionCheckpointRecord).label).toBe(exact80);

        const failRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'b'.repeat(MAX_CHECKPOINT_LABEL_LENGTH + 1) },
        });
        expect(failRes.statusCode).toBe(400);
        expect(await checkpointRepo.listBySession(session.id)).toHaveLength(1);
      } finally {
        await app.close();
      }
    });

    it('allows empty baseline patch checkpoint with empty filesTouched and zero locDelta/patchBytes', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        const res = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Baseline', gitPatch: '' },
        });
        expect(res.statusCode).toBe(201);
        const cp = res.json() as SessionCheckpointRecord;
        expect(cp.gitPatch).toBe('');
        expect(cp.filesTouched).toEqual([]);
        expect(cp.locDelta).toBe(0);
        expect(cp.patchBytes).toBe(0);
        expect(cp.diffHash).toBe(computePatchDiffHash(''));
      } finally {
        await app.close();
      }
    });

    it('marks non-PASSED COMPILE_ERROR runs as failed (not 0 failed), ignores SERVER_FAILURE, and preserves live draft on 503 checkpoint submit', async () => {
      const app = createTestApp();
      try {
        const session = await createSession(app);

        // Simulate COMPILE_ERROR public run with failedCount=0
        await telemetryRepo.insertServerEvent({
          sessionId: session.id,
          eventType: 'TEST_EXECUTION',
          payload: {
            mode: 'PUBLIC_RUN',
            status: ExecutionStatus.COMPILE_ERROR,
            passedCount: 0,
            failedCount: 0,
            diffHash: computePatchDiffHash(PATCH_A),
          },
        });

        const cpCompileErr = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Compile fail', gitPatch: PATCH_A },
        });
        expect(cpCompileErr.statusCode).toBe(201);
        expect((cpCompileErr.json() as SessionCheckpointRecord).publicTestsPassed).toBe(0);
        expect((cpCompileErr.json() as SessionCheckpointRecord).publicTestsFailed).toBe(1);

        // Simulate SERVER_FAILURE public run on PATCH_B -> treated as untested (null)
        await telemetryRepo.insertServerEvent({
          sessionId: session.id,
          eventType: 'TEST_EXECUTION',
          payload: {
            mode: 'PUBLIC_RUN',
            status: ExecutionStatus.SERVER_FAILURE,
            passedCount: 0,
            failedCount: 0,
            diffHash: computePatchDiffHash(PATCH_B),
          },
        });
        const cpServerFail = await app.inject({
          method: 'POST',
          url: `/api/sessions/${session.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Worker hiccup', gitPatch: PATCH_B },
        });
        expect(cpServerFail.statusCode).toBe(201);
        expect((cpServerFail.json() as SessionCheckpointRecord).publicTestsPassed).toBeNull();
        expect((cpServerFail.json() as SessionCheckpointRecord).publicTestsFailed).toBeNull();

        // Reject saving checkpoint on expired OA session (409 SESSION_EXPIRED)
        const expiredSession = await sessionRepo.createSession({
          userId: OWNER_ID,
          challengeId: CHALLENGE_ID,
          challengeSlug: 'py-order-leak',
          mode: 'B2B_OA',
          oaAssessmentId: null,
          expiresAt: new Date(Date.now() - 10_000),
        });
        const expiredRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${expiredSession.id}/checkpoints`,
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: { label: 'Too late', gitPatch: PATCH_A },
        });
        expect(expiredRes.statusCode).toBe(409);
        expect(expiredRes.json().error).toBe('SESSION_EXPIRED');
        expect(await checkpointRepo.listBySession(expiredSession.id)).toHaveLength(0);
      } finally {
        await app.close();
      }
    });
  });
});
