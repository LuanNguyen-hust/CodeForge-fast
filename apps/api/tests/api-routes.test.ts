import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ExecutionStatus,
  type ChallengeSummary,
  type ExecutionRequest,
  type ExecutionResponse,
  type SessionMode,
  type SessionStatus,
  type SubmissionRecord,
} from '@codeforge/shared-types';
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
import { FilesystemChallengeFileProvider } from '../src/services/challenge-file-provider';
import { WorkerPoolService } from '../src/services/worker-pool';
import type { IWorkerFactory, IWorkerHandle } from '../src/services/worker-process';
import { InMemoryPatchStore } from '../src/stores/patch-store';
import { buildApp } from '../src/app';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const CHALLENGE_ID = '33333333-3333-4333-8333-333333333333';
const AUTH_SECRET = 'integration-test-secret-at-least-32-chars!!';

class InMemoryChallengeRepository implements IChallengeRepository {
  private readonly bySlug = new Map<string, ChallengeEntity>();
  private readonly byId = new Map<string, ChallengeEntity>();

  seed(entity: ChallengeEntity): void {
    this.bySlug.set(entity.slug, entity);
    this.byId.set(entity.id, entity);
  }

  async listChallenges(): Promise<ChallengeSummary[]> {
    return Array.from(this.bySlug.values()).map((c) => ({
      id: c.id,
      slug: c.slug,
      title: c.title,
      difficulty: c.difficulty,
      language: c.language,
      bannedPaths: c.bannedPaths,
      ...(c.brief ? { brief: c.brief } : {}),
      createdAt: c.createdAt,
    }));
  }

  async findBySlug(slug: string): Promise<ChallengeEntity | null> {
    return this.bySlug.get(slug) ?? null;
  }

  async findById(id: string): Promise<ChallengeEntity | null> {
    return this.byId.get(id) ?? null;
  }

  async upsertChallenge(input: UpsertChallengeInput): Promise<ChallengeSummary> {
    const existing = this.bySlug.get(input.slug);
    const entity: ChallengeEntity = {
      id: existing?.id ?? crypto.randomUUID(),
      slug: input.slug,
      title: input.title,
      difficulty: input.difficulty,
      language: input.language,
      bannedPaths: input.bannedPaths,
      ...(input.brief ? { brief: input.brief } : {}),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      baseRepoS3Uri: input.baseRepoS3Uri,
      canonicalDiff: input.canonicalDiff,
      rootCauseRubric: input.rootCauseRubric,
    };
    this.seed(entity);
    return entity;
  }
}

interface InMemorySubmissionRow {
  submission: SubmissionRecord;
  finalGitDiff: string;
}

class InMemorySessionRepository implements ISessionRepository {
  public readonly sessions = new Map<string, SessionEntity>();
  public readonly submissions: SubmissionRecord[] = [];
  private readonly submissionDetails = new Map<string, InMemorySubmissionRow>();
  public forceReadError = false;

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
    if (this.forceReadError) {
      throw new Error('SECRET_DB_INTERNAL_ERROR_DO_NOT_LEAK');
    }
    const found = this.sessions.get(sessionId);
    if (!found || found.userId !== userId) {
      return null;
    }
    return { ...found };
  }

  async findLatestSubmissionDetail(sessionId: string) {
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

describe('Control Plane API Routes (M3.1–M3.4)', () => {
  let tmpRoot: string;
  let config: ApiConfig;
  let challengeRepo: InMemoryChallengeRepository;
  let sessionRepo: InMemorySessionRepository;
  let patchStore: InMemoryPatchStore;
  let workerPool: WorkerPoolService;
  let dispatchedRequests: ExecutionRequest[];
  let workerBehavior: (req: ExecutionRequest) => Promise<ExecutionResponse>;
  let ownerToken: string;
  let otherToken: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-api-'));
    const cDir = path.join(tmpRoot, 'py-order-leak');
    await fs.mkdir(path.join(cDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(cDir, 'hidden_tests'), { recursive: true });
    await fs.writeFile(path.join(cDir, 'src', 'order_service.py'), 'class OrderService:\n  pass\n');
    await fs.writeFile(path.join(cDir, 'pyproject.toml'), '[project]\nname="py-order-leak"\n');
    await fs.writeFile(path.join(cDir, 'hidden_tests', 'secret.py'), 'assert False\n');
    await fs.writeFile(path.join(cDir, 'canonical.patch'), 'SECRET_PATCH');

    config = loadApiConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres:password123@localhost:5432/codeforge',
      REDIS_URL: 'redis://localhost:6379',
      CHALLENGES_ROOT: tmpRoot,
      AUTH_TOKEN_SECRET: AUTH_SECRET,
      ALLOW_DEV_USER_HEADER: 'false',
      MAX_PATCH_BYTES: '1024',
      WORKER_POOL_SIZE: '2',
      WORKER_ACQUIRE_TIMEOUT_MS: '150',
      RUN_RATE_LIMIT_MAX: '5',
      RUN_RATE_LIMIT_WINDOW_MS: '60000',
      SUBMIT_RATE_LIMIT_MAX: '5',
      SUBMIT_RATE_LIMIT_WINDOW_MS: '60000',
    });

    challengeRepo = new InMemoryChallengeRepository();
    challengeRepo.seed({
      id: CHALLENGE_ID,
      slug: 'py-order-leak',
      title: 'Fix Connection Pool Starvation',
      difficulty: 'HARD',
      language: 'python',
      bannedPaths: ['hidden_tests/', '.git/', 'pyproject.toml'],
      createdAt: new Date().toISOString(),
      baseRepoS3Uri: 'local://challenges/py-order-leak',
      canonicalDiff: 'SECRET_CANONICAL_DIFF',
      rootCauseRubric: {},
    });

    sessionRepo = new InMemorySessionRepository();
    patchStore = new InMemoryPatchStore({
      keyPrefix: config.patchKeyPrefix,
      defaultTtlSeconds: config.patchTtlSeconds,
      maxPatchBytes: config.maxPatchBytes,
    });

    dispatchedRequests = [];
    workerBehavior = async (req) => ({
      status: ExecutionStatus.PASSED,
      exitCode: 0,
      stdout: req.executionMode === 'PUBLIC_RUN' ? '1 passed' : '2 passed',
      stderr: '',
      outputTruncated: false,
      peakMemoryKb: 4096,
      cpuTimeUs: 1200,
      passedCount: req.executionMode === 'PUBLIC_RUN' ? 1 : 2,
      failedCount: 0,
      publicPassedCount: 1,
      publicFailedCount: 0,
      hiddenPassedCount: req.executionMode === 'PUBLIC_RUN' ? 0 : 1,
      hiddenFailedCount: 0,
      astSummary: {
        modifiedFunctions: ['OrderService.process_order'],
        modifiedClasses: ['OrderService'],
        complexityDelta: 0,
        locDelta: 2,
        bannedViolations: [],
        sanitizedDiff: req.gitPatch,
      },
    });

    const factory: IWorkerFactory = {
      async spawn(workerId: string): Promise<IWorkerHandle> {
        return {
          id: workerId,
          isHealthy: () => true,
          async execute(req) {
            dispatchedRequests.push(req);
            return workerBehavior(req);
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
    await workerPool.shutdown();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  function createTestApp(overrides?: { dbHealth?: () => Promise<boolean> }) {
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
      checkDatabaseHealth: overrides?.dbHealth ?? (async () => true),
    });
  }

  it('serves health checks and exposes baseline security headers', async () => {
    const app = createTestApp();
    const okRes = await app.inject({ method: 'GET', url: '/health' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['x-content-type-options']).toBe('nosniff');
    expect(okRes.headers['x-frame-options']).toBe('DENY');
    expect(okRes.json()).toMatchObject({ status: 'ok', database: 'ok', redis: 'ok' });

    const downApp = createTestApp({ dbHealth: async () => false });
    const downRes = await downApp.inject({ method: 'GET', url: '/health' });
    expect(downRes.statusCode).toBe(503);
  });

  it('returns challenge detail without leaking hidden files or canonical diff', async () => {
    const app = createTestApp();
    const listRes = await app.inject({ method: 'GET', url: '/api/challenges' });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().challenges).toHaveLength(1);

    const res = await app.inject({ method: 'GET', url: '/api/challenges/py-order-leak' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.slug).toBe('py-order-leak');
    expect(body.canonicalDiff).toBeUndefined();
    expect(body.files.map((f: { path: string }) => f.path)).toEqual([
      'pyproject.toml',
      'src/order_service.py',
    ]);
    expect(body.files[0].readOnly).toBe(true);
    expect(body.files[1].readOnly).toBe(false);

    const missing = await app.inject({ method: 'GET', url: '/api/challenges/nope' });
    expect(missing.statusCode).toBe(404);

    const badSlug = await app.inject({ method: 'GET', url: '/api/challenges/bad%20slug' });
    expect(badSlug.statusCode).toBe(400);
  });

  it('enforces auth and IDOR protection on sessions and patch sync', async () => {
    const app = createTestApp();

    // Unauthenticated
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { challengeSlug: 'py-order-leak', mode: 'B2C_TRAIN' },
    });
    expect(unauth.statusCode).toBe(401);

    // Invalid body
    const badReq = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'INVALID' },
    });
    expect(badReq.statusCode).toBe(400);

    // Create session as owner
    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'B2C_TRAIN' },
    });
    expect(created.statusCode).toBe(201);
    const sessionId = created.json().id as string;
    expect(await patchStore.getPatch(sessionId)).toBe('');

    // Non-owner read/write returns 404 and leaves patch untouched
    const otherRead = await app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(otherRead.statusCode).toBe(404);

    const otherPatch = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${sessionId}/patch`,
      headers: { authorization: `Bearer ${otherToken}` },
      payload: { gitPatch: 'pwned' },
    });
    expect(otherPatch.statusCode).toBe(404);
    expect(await patchStore.getPatch(sessionId)).toBe('');

    // Boundary: exact maxPatchBytes (1024) passes, maxPatchBytes + 1 (1025) returns 413 without mutation
    const exactPatch = 'a'.repeat(1024);
    const okPatch = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${sessionId}/patch`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: exactPatch },
    });
    expect(okPatch.statusCode).toBe(200);
    expect(okPatch.json()).toEqual({ saved: true, bytes: 1024 });

    const tooLarge = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${sessionId}/patch`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: 'b'.repeat(1025) },
    });
    expect(tooLarge.statusCode).toBe(413);
    expect(await patchStore.getPatch(sessionId)).toBe(exactPatch);
  });

  it('dispatches PUBLIC_RUN and atomic HIDDEN_SUBMIT, blocking double-submit and post-submit edits', async () => {
    const app = createTestApp();
    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'B2C_TRAIN' },
    });
    const sessionId = created.json().id as string;

    const patch = '--- a/src/order_service.py\n+++ b/src/order_service.py\n';
    await app.inject({
      method: 'PUT',
      url: `/api/sessions/${sessionId}/patch`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: patch },
    });

    // Public run uses stored patch & challenge bannedPaths
    const runRes = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/run`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(runRes.statusCode).toBe(200);
    expect(runRes.json().status).toBe('PASSED');
    expect(dispatchedRequests[0]).toMatchObject({
      challengeId: 'py-order-leak',
      sessionId,
      gitPatch: patch,
      executionMode: 'PUBLIC_RUN',
      bannedPaths: ['hidden_tests/', '.git/', 'pyproject.toml'],
    });

    // Concurrent double submit: exactly one succeeds (200) and one returns 409 Conflict
    const [sub1, sub2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/sessions/${sessionId}/submit`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {},
      }),
      app.inject({
        method: 'POST',
        url: `/api/sessions/${sessionId}/submit`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {},
      }),
    ]);

    const statuses = [sub1.statusCode, sub2.statusCode].sort();
    expect(statuses).toEqual([200, 409]);
    expect(sessionRepo.submissions).toHaveLength(1);

    const winner = sub1.statusCode === 200 ? sub1.json() : sub2.json();
    expect(winner.submission.deterministicPass).toBe(true);
    expect(winner.submission.publicTestsPassed).toBe(1);
    expect(winner.submission.hiddenTestsPassed).toBe(1);
    expect(winner.execution.status).toBe('PASSED');

    // Patch sync and run after submission must fail with 409 Conflict
    const latePatch = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${sessionId}/patch`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: 'late' },
    });
    expect(latePatch.statusCode).toBe(409);

    const lateRun = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/run`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(lateRun.statusCode).toBe(409);
  });

  it('returns 503 when worker pool times out, enforces rate limits (429), and redacts 500 errors', async () => {
    const app = createTestApp();
    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'B2C_TRAIN' },
    });
    const sessionId = created.json().id as string;

    // 1. Worker pool exhaustion -> 503 and session stays ACTIVE (no submission persisted)
    const h1 = await workerPool.acquire();
    const h2 = await workerPool.acquire();
    const busySubmit = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(busySubmit.statusCode).toBe(503);
    expect(sessionRepo.submissions).toHaveLength(0);
    expect(sessionRepo.sessions.get(sessionId)?.status).toBe('ACTIVE');
    await workerPool.release(h1);
    await workerPool.release(h2);

    // 2. Per-route rate limit on /run (RUN_RATE_LIMIT_MAX = 5)
    for (let i = 0; i < 5; i++) {
      const ok = await app.inject({
        method: 'POST',
        url: `/api/sessions/${sessionId}/run`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {},
      });
      expect(ok.statusCode).toBe(200);
    }
    const throttled = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/run`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(throttled.statusCode).toBe(429);

    // 3. Internal error redaction
    sessionRepo.forceReadError = true;
    const errRes = await app.inject({
      method: 'GET',
      url: `/api/sessions/${sessionId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).not.toContain('SECRET_DB_INTERNAL_ERROR_DO_NOT_LEAK');
  });

  it('protects against SERVER_FAILURE submit burn, concurrent session run, expired OA writes, and dead worker pool health', async () => {
    const app = createTestApp();

    // 1. B2B_OA session sets server-side expiresAt and rejects expired edits/runs/submits
    const oaCreated = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'B2B_OA' },
    });
    expect(oaCreated.statusCode).toBe(201);
    const oaSession = oaCreated.json();
    expect(oaSession.expiresAt).toBeTruthy();

    // Force expiration in past beyond submit grace window
    const storedOa = sessionRepo.sessions.get(oaSession.id)!;
    storedOa.expiresAt = new Date(Date.now() - 60_000).toISOString();

    const expiredPatch = await app.inject({
      method: 'PUT',
      url: `/api/sessions/${oaSession.id}/patch`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: 'x' },
    });
    expect(expiredPatch.statusCode).toBe(409);
    expect(expiredPatch.json().error).toBe('SESSION_EXPIRED');

    const expiredSubmit = await app.inject({
      method: 'POST',
      url: `/api/sessions/${oaSession.id}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(expiredSubmit.statusCode).toBe(409);
    expect(sessionRepo.submissions).toHaveLength(0);

    // 2. SERVER_FAILURE on /submit must return 503 and leave session ACTIVE
    const activeRes = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { challengeSlug: 'py-order-leak', mode: 'B2C_TRAIN' },
    });
    const activeId = activeRes.json().id as string;
    const prevBehavior = workerBehavior;
    workerBehavior = async () => ({
      status: ExecutionStatus.SERVER_FAILURE,
      exitCode: -1,
      stdout: '',
      stderr: 'worker crash',
      outputTruncated: false,
      peakMemoryKb: 0,
      cpuTimeUs: 0,
      passedCount: 0,
      failedCount: 0,
    });

    const srvFailSubmit = await app.inject({
      method: 'POST',
      url: `/api/sessions/${activeId}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: '--- a/x\n+++ b/x\n' },
    });
    expect(srvFailSubmit.statusCode).toBe(503);
    expect(sessionRepo.sessions.get(activeId)?.status).toBe('ACTIVE');
    expect(sessionRepo.submissions).toHaveLength(0);

    // 3. Concurrent execution on same session returns 409 Conflict
    workerBehavior = async (req) => {
      await new Promise((r) => setTimeout(r, 60));
      return prevBehavior(req);
    };
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/sessions/${activeId}/run`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {},
      }),
      app.inject({
        method: 'POST',
        url: `/api/sessions/${activeId}/run`,
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {},
      }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);

    // 4. GET /api/sessions/:id returns latestSubmission and finalGitDiff even after Redis TTL expiry
    workerBehavior = async () => ({
      status: ExecutionStatus.FAILED,
      exitCode: 1,
      stdout: '1 failed',
      stderr: '',
      outputTruncated: false,
      peakMemoryKb: 2048,
      cpuTimeUs: 500,
      passedCount: 1,
      failedCount: 1,
      publicPassedCount: 1,
      publicFailedCount: 0,
      hiddenPassedCount: 0,
      hiddenFailedCount: 1,
    });
    const failedSubmit = await app.inject({
      method: 'POST',
      url: `/api/sessions/${activeId}/submit`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { gitPatch: '--- a/src/order_service.py\n+++ b/src/order_service.py\n' },
    });
    expect(failedSubmit.statusCode).toBe(200);
    await patchStore.deletePatch(activeId);
    const refreshed = await app.inject({
      method: 'GET',
      url: `/api/sessions/${activeId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json().latestSubmission?.executionStatus).toBe('FAILED');
    expect(refreshed.json().latestSubmission?.deterministicPass).toBe(false);
    expect(refreshed.json().currentPatch).toContain('order_service.py');

    // 5. /health returns 503 when worker pool has 0 live workers
    await workerPool.shutdown();
    const deadHealth = await app.inject({ method: 'GET', url: '/health' });
    expect(deadHealth.statusCode).toBe(503);
  });
});
