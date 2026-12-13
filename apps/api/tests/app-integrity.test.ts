import crypto from 'node:crypto';
import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ExecutionStatus,
  type ChallengeBrief,
  type ChallengeSummary,
  type SessionMode,
  type SessionStatus,
  type SubmissionRecord,
} from '@codeforge/shared-types';
import { buildApp } from '../src/app';
import { HmacAuthVerifier, issueAccessToken } from '../src/auth/auth-verifier';
import { loadApiConfig } from '../src/config/env';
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
import { discoverChallengesFromDisk, seedChallenges } from '../src/scripts/seed-challenges';
import { FilesystemChallengeFileProvider } from '../src/services/challenge-file-provider';
import { WorkerPoolService } from '../src/services/worker-pool';
import { LocalBinaryWorkerFactory } from '../src/services/worker-process';
import { InMemoryPatchStore } from '../src/stores/patch-store';
import { FetchCodeForgeApiClient } from '../../web/src/lib/api-client';
import { getChallengePresentation } from '../../web/src/lib/challenge-metadata';
import {
  applyUnifiedPatchToBuffers,
  generateUnifiedDiff,
} from '../../web/src/lib/unified-diff';

const execFile = promisify(execFileCb);

const REPO_ROOT = path.resolve(__dirname, '../../..');
const REAL_CHALLENGES_ROOT = path.join(REPO_ROOT, 'challenges');
const WORKER_BINARY_PATH = path.join(REPO_ROOT, 'services/cpp-worker/build/worker_daemon');
const AUTH_SECRET = 'integrity-suite-secret-at-least-32-characters!!';
const TEST_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

class IntegrityChallengeRepository implements IChallengeRepository {
  private readonly bySlug = new Map<string, ChallengeEntity>();
  private readonly byId = new Map<string, ChallengeEntity>();

  async listChallenges(): Promise<ChallengeSummary[]> {
    return Array.from(this.bySlug.values()).map((c) => ({
      id: c.id,
      slug: c.slug,
      title: c.title,
      difficulty: c.difficulty,
      language: c.language,
      bannedPaths: c.bannedPaths,
      brief: c.brief,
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
      brief: input.brief,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      baseRepoS3Uri: input.baseRepoS3Uri,
      canonicalDiff: input.canonicalDiff,
      rootCauseRubric: input.rootCauseRubric,
    };
    this.bySlug.set(entity.slug, entity);
    this.byId.set(entity.id, entity);
    return {
      id: entity.id,
      slug: entity.slug,
      title: entity.title,
      difficulty: entity.difficulty,
      language: entity.language,
      bannedPaths: entity.bannedPaths,
      brief: entity.brief,
      createdAt: entity.createdAt,
    };
  }
}

class IntegritySessionRepository implements ISessionRepository {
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

const SKIP_COPY_NAMES = new Set([
  '.git',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  'build',
  'verification',
  'canonical.patch',
  'rubric.json',
]);

async function copyDirectoryFiltered(srcDir: string, dstDir: string): Promise<void> {
  await fs.mkdir(dstDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_COPY_NAMES.has(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryFiltered(srcPath, dstPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, dstPath);
    }
  }
}

async function prepareHermeticWorkerWorkspace(srcChallengeDir: string, dstChallengeDir: string): Promise<void> {
  await copyDirectoryFiltered(srcChallengeDir, dstChallengeDir);
  // Mirror Dockerfile: keep Python venv/cache ignored so git clean -fd preserves .venv,
  // while leaving compiled build/ directories unignored so git clean -fd wipes compiled binaries hermetically.
  await fs.appendFile(
    path.join(dstChallengeDir, '.gitignore'),
    '\n.venv/\n__pycache__/\n.pytest_cache/\n'
  );
  await execFile('git', ['-C', dstChallengeDir, 'init', '-q']);
  await execFile('git', ['-C', dstChallengeDir, 'config', 'user.name', 'CodeForge']);
  await execFile('git', ['-C', dstChallengeDir, 'config', 'user.email', 'worker@codeforge.local']);
  await execFile('git', ['-C', dstChallengeDir, 'add', '-A']);
  await execFile('git', ['-C', dstChallengeDir, 'commit', '-q', '-m', 'Baseline challenge state']);

  try {
    await fs.access(path.join(dstChallengeDir, 'pyproject.toml'));
    await execFile('uv', ['--directory', dstChallengeDir, 'sync', '--offline', '--frozen']);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}

async function runBoundedPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const item = items[nextIdx];
      nextIdx += 1;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

async function createIntegrityStack(
  challengesRoot: string,
  workspacesRoot: string,
  cgroupRoot: string,
  poolSize = 1
) {
  const challengeRepo = new IntegrityChallengeRepository();
  const seededCount = await seedChallenges(challengeRepo, challengesRoot);
  expect(seededCount).toBeGreaterThan(0);

  const config = loadApiConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://postgres:password123@localhost:5432/codeforge',
    REDIS_URL: 'redis://localhost:6379',
    CHALLENGES_ROOT: challengesRoot,
    AUTH_TOKEN_SECRET: AUTH_SECRET,
    ALLOW_DEV_USER_HEADER: 'false',
    WORKER_RUNTIME: 'local',
    WORKER_BINARY_PATH,
    WORKER_WORKSPACES_ROOT: workspacesRoot,
    WORKER_CGROUP_ROOT: cgroupRoot,
    WORKER_POOL_SIZE: String(poolSize),
    WORKER_STARTUP_TIMEOUT_MS: '5000',
    WORKER_EXECUTION_TIMEOUT_MS: '30000',
    RUN_RATE_LIMIT_MAX: '500',
    SUBMIT_RATE_LIMIT_MAX: '500',
  });

  const sessionRepo = new IntegritySessionRepository();
  const patchStore = new InMemoryPatchStore({
    keyPrefix: config.patchKeyPrefix,
    defaultTtlSeconds: config.patchTtlSeconds,
    maxPatchBytes: config.maxPatchBytes,
  });

  const workerFactory = new LocalBinaryWorkerFactory({
    binaryPath: config.workerBinaryPath,
    workspacesRoot: config.workerWorkspacesRoot,
    cgroupRoot: config.workerCgroupRoot,
    startupTimeoutMs: config.workerStartupTimeoutMs,
    executionTimeoutMs: config.workerExecutionTimeoutMs,
  });

  const workerPool = new WorkerPoolService(workerFactory, {
    poolSize: config.workerPoolSize,
    acquireTimeoutMs: config.workerAcquireTimeoutMs,
    executionTimeoutMs: config.workerExecutionTimeoutMs,
  });
  await workerPool.init();

  const app = buildApp({
    config,
    authVerifier: new HmacAuthVerifier({
      secret: config.authTokenSecret,
      allowDevUserHeader: false,
    }),
    challengeRepo,
    sessionRepo,
    patchStore,
    fileProvider: new FilesystemChallengeFileProvider(config.challengesRoot),
    workerPool,
    checkDatabaseHealth: async () => true,
  });

  const authHeaders = {
    authorization: `Bearer ${issueAccessToken(TEST_USER_ID, AUTH_SECRET, 3600)}`,
  };

  return { app, challengeRepo, sessionRepo, patchStore, workerPool, authHeaders };
}

describe('CodeForge Full-Stack App Integrity Suite', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('audits every real challenge in challenges/ end-to-end through seed -> API -> real worker_daemon', async () => {
    // 1. Discover every real challenge on disk — fails immediately if manifest, brief, commands, or patch are invalid.
    const discovered = await discoverChallengesFromDisk(REAL_CHALLENGES_ROOT);
    expect(discovered.length).toBeGreaterThanOrEqual(4);
    expect(new Set(discovered.map((c) => c.difficulty))).toEqual(
      new Set(['EASY', 'MEDIUM', 'HARD', 'STAFF'])
    );

    const tmpRoot = await makeTempDir('cf-real-integrity-');
    const workspacesRoot = path.join(tmpRoot, 'workspaces');
    const cgroupRoot = path.join(tmpRoot, 'cgroups');
    await fs.mkdir(workspacesRoot, { recursive: true });
    await fs.mkdir(cgroupRoot, { recursive: true });

    await runBoundedPool(discovered, 2, async (challenge) => {
      await prepareHermeticWorkerWorkspace(
        path.join(REAL_CHALLENGES_ROOT, challenge.slug),
        path.join(workspacesRoot, challenge.slug)
      );
    });

    const { app, workerPool, authHeaders } = await createIntegrityStack(
      REAL_CHALLENGES_ROOT,
      workspacesRoot,
      cgroupRoot,
      2
    );

    try {
      // 2. Catalog endpoint returns every real challenge with data-driven brief and zero secret leakage.
      const listRes = await app.inject({ method: 'GET', url: '/api/challenges' });
      expect(listRes.statusCode).toBe(200);
      const listBody = listRes.json() as { challenges: ChallengeSummary[] };
      expect(listBody.challenges).toHaveLength(discovered.length);

      const auditSingleChallenge = async (expected: (typeof discovered)[number]): Promise<void> => {
        const listed = listBody.challenges.find((c) => c.slug === expected.slug);
        expect(listed).toBeDefined();
        expect(listed?.brief).toEqual(expected.brief);
        expect((listed as Record<string, unknown>).canonicalDiff).toBeUndefined();
        expect((listed as Record<string, unknown>).rootCauseRubric).toBeUndefined();

        // 3. Challenge detail serves visible files, readOnly flags, and data-driven brief without hidden leaks.
        const detailRes = await app.inject({
          method: 'GET',
          url: `/api/challenges/${expected.slug}`,
        });
        expect(detailRes.statusCode).toBe(200);
        const detail = detailRes.json();
        expect(detail.brief).toEqual(expected.brief);
        expect(detail.canonicalDiff).toBeUndefined();
        expect(detail.files.length).toBeGreaterThan(0);

        const paths = detail.files.map((f: { path: string }) => f.path);
        for (const p of paths) {
          expect(p.startsWith('hidden_tests/')).toBe(false);
          expect(p.startsWith('verification/')).toBe(false);
          expect(p).not.toBe('canonical.patch');
          expect(p).not.toBe('manifest.json');
          expect(p).not.toBe('rubric.json');
          expect(p.startsWith('.git/')).toBe(false);
          expect(p.startsWith('.venv/')).toBe(false);
        }

        // 4. Baseline session: public run MUST PASS; hidden submit MUST FAIL (proving real bug exists).
        const baseSessionRes = await app.inject({
          method: 'POST',
          url: '/api/sessions',
          headers: authHeaders,
          payload: { challengeSlug: expected.slug, mode: 'B2C_TRAIN' },
        });
        expect(baseSessionRes.statusCode).toBe(201);
        const baseSessionId = baseSessionRes.json().id as string;

        const baseRunRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${baseSessionId}/run`,
          headers: authHeaders,
          payload: {},
        });
        expect(baseRunRes.statusCode).toBe(200);
        const baseRun = baseRunRes.json();
        expect(baseRun.status).toBe(ExecutionStatus.PASSED);
        expect(baseRun.exitCode).toBe(0);
        expect(baseRun.publicPassedCount).toBeGreaterThan(0);
        expect(baseRun.passedCount).toBe(baseRun.publicPassedCount);
        expect(baseRun.failedCount).toBe(0);

        const baseSubmitRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${baseSessionId}/submit`,
          headers: authHeaders,
          payload: {},
        });
        expect(baseSubmitRes.statusCode).toBe(200);
        const baseSubmit = baseSubmitRes.json();
        expect(baseSubmit.execution.status).toBe(ExecutionStatus.FAILED);
        expect(baseSubmit.submission.deterministicPass).toBe(false);
        expect(baseSubmit.submission.publicTestsPassed).toBeGreaterThan(0);
        expect(baseSubmit.execution.publicPassedCount).toBe(baseSubmit.submission.publicTestsPassed);
        expect(baseSubmit.execution.hiddenFailedCount).toBeGreaterThan(0);

        // Double-submit and post-submit patch edits must return 409 Conflict.
        const doubleSubmit = await app.inject({
          method: 'POST',
          url: `/api/sessions/${baseSessionId}/submit`,
          headers: authHeaders,
          payload: {},
        });
        expect(doubleSubmit.statusCode).toBe(409);

        // 5. Canonical patch session: public run + hidden submit MUST PASS with split counts & real AST diff.
        const fixSessionRes = await app.inject({
          method: 'POST',
          url: '/api/sessions',
          headers: authHeaders,
          payload: { challengeSlug: expected.slug, mode: 'B2C_TRAIN' },
        });
        expect(fixSessionRes.statusCode).toBe(201);
        const fixSessionId = fixSessionRes.json().id as string;

        const syncRes = await app.inject({
          method: 'PUT',
          url: `/api/sessions/${fixSessionId}/patch`,
          headers: authHeaders,
          payload: { gitPatch: expected.canonicalDiff },
        });
        expect(syncRes.statusCode).toBe(200);
        expect(syncRes.json().saved).toBe(true);

        const fixSubmitRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${fixSessionId}/submit`,
          headers: authHeaders,
          payload: {},
        });
        expect(fixSubmitRes.statusCode).toBe(200);
        const fixSubmit = fixSubmitRes.json();
        expect(fixSubmit.execution.status).toBe(ExecutionStatus.PASSED);
        expect(fixSubmit.submission.deterministicPass).toBe(true);
        expect(fixSubmit.submission.publicTestsPassed).toBeGreaterThan(0);
        expect(fixSubmit.submission.hiddenTestsPassed).toBeGreaterThan(
          baseSubmit.submission.hiddenTestsPassed
        );
        expect(
          fixSubmit.submission.publicTestsPassed + fixSubmit.submission.hiddenTestsPassed
        ).toBe(fixSubmit.execution.passedCount);
        expect(fixSubmit.execution.failedCount).toBe(0);
        expect(fixSubmit.submission.astDiffSummary.modifiedFunctions.length).toBeGreaterThan(0);
        expect(fixSubmit.submission.astDiffSummary.sanitizedDiff.length).toBeGreaterThan(0);

        // 5b. Category E Alternative Valid Patch Audit (proves zero white-box test coupling, Rule R3):
        const altPatchPath = path.join(
          REAL_CHALLENGES_ROOT,
          expected.slug,
          'verification',
          'alternative.patch'
        );
        let altPatch: string | null = null;
        try {
          altPatch = await fs.readFile(altPatchPath, 'utf8');
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        if (expected.difficulty !== 'EASY') {
          expect(altPatch).not.toBeNull();
        }
        if (altPatch !== null) {
          const altSessionRes = await app.inject({
            method: 'POST',
            url: '/api/sessions',
            headers: authHeaders,
            payload: { challengeSlug: expected.slug, mode: 'B2C_TRAIN' },
          });
          expect(altSessionRes.statusCode).toBe(201);
          const altSubmitRes = await app.inject({
            method: 'POST',
            url: `/api/sessions/${altSessionRes.json().id}/submit`,
            headers: authHeaders,
            payload: { gitPatch: altPatch },
          });
          expect(altSubmitRes.statusCode).toBe(200);
          const altSubmit = altSubmitRes.json();
          expect(altSubmit.execution.status).toBe(ExecutionStatus.PASSED);
          expect(altSubmit.submission.deterministicPass).toBe(true);
          expect(altSubmit.execution.failedCount).toBe(0);
          expect(altSubmit.submission.hiddenTestsPassed).toBeGreaterThan(0);
        }

        // 5c. Category E Cheat / Naive Patch Rejection Audit (proves zero honor-system constraints, Rule R8):
        const cheatPatch = await fs.readFile(
          path.join(REAL_CHALLENGES_ROOT, expected.slug, 'verification', 'cheat.patch'),
          'utf8'
        );
        const cheatSessionRes = await app.inject({
          method: 'POST',
          url: '/api/sessions',
          headers: authHeaders,
          payload: { challengeSlug: expected.slug, mode: 'B2C_TRAIN' },
        });
        expect(cheatSessionRes.statusCode).toBe(201);
        const cheatSubmitRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${cheatSessionRes.json().id}/submit`,
          headers: authHeaders,
          payload: { gitPatch: cheatPatch },
        });
        expect(cheatSubmitRes.statusCode).toBe(200);
        const cheatSubmit = cheatSubmitRes.json();
        expect([ExecutionStatus.FAILED, ExecutionStatus.AST_VIOLATION]).toContain(
          cheatSubmit.execution.status
        );
        expect(cheatSubmit.submission.deterministicPass).toBe(false);

        // 6. Security gate probe: banned path + banned symbol must be blocked with AST_VIOLATION.
        const secSessionRes = await app.inject({
          method: 'POST',
          url: '/api/sessions',
          headers: authHeaders,
          payload: { challengeSlug: expected.slug, mode: 'B2C_TRAIN' },
        });
        const secSessionId = secSessionRes.json().id as string;

        const bannedPathRes = await app.inject({
          method: 'POST',
          url: `/api/sessions/${secSessionId}/run`,
          headers: authHeaders,
          payload: {
            gitPatch:
              'diff --git a/hidden_tests/tamper.py b/hidden_tests/tamper.py\n' +
              '--- /dev/null\n' +
              '+++ b/hidden_tests/tamper.py\n' +
              '@@ -0,0 +1 @@\n' +
              '+assert True\n',
          },
        });
        expect(bannedPathRes.statusCode).toBe(200);
        expect(bannedPathRes.json().status).toBe(ExecutionStatus.AST_VIOLATION);

        if (expected.slug === 'py-order-leak') {
          const bannedSymRes = await app.inject({
            method: 'POST',
            url: `/api/sessions/${secSessionId}/run`,
            headers: authHeaders,
            payload: {
              gitPatch:
                'diff --git a/src/order_service.py b/src/order_service.py\n' +
                '--- a/src/order_service.py\n' +
                '+++ b/src/order_service.py\n' +
                '@@ -1,4 +1,5 @@\n' +
                '+import os\n' +
                ' from src.db import db_pool\n' +
                ' from src.models import Order\n' +
                ' \n' +
                ' class OrderService:\n' +
                '@@ -6,4 +7,5 @@ class OrderService:\n' +
                '         self.pool = pool\n' +
                ' \n' +
                '     async def process_order(self, order: Order) -> bool:\n' +
                '+        os.system("id")\n' +
                '         conn = await self.pool.acquire(timeout=0.2)\n',
            },
          });
          expect(bannedSymRes.statusCode).toBe(200);
          expect(bannedSymRes.json().status).toBe(ExecutionStatus.AST_VIOLATION);
          expect(bannedSymRes.json().astSummary.bannedViolations).toContain('os.system');
        }
      };

      await runBoundedPool(discovered, 2, auditSingleChallenge);
    } finally {
      await app.close();
      await workerPool.shutdown();
    }
  }, 600_000);

  it('supports EASY Python and compiled C++20 challenges end-to-end with data-driven briefs and hermetic build cleanup', async () => {
    const tmpRoot = await makeTempDir('cf-multilang-integrity-');
    const challengesRoot = path.join(tmpRoot, 'challenges');
    const workspacesRoot = path.join(tmpRoot, 'workspaces');
    const cgroupRoot = path.join(tmpRoot, 'cgroups');
    await fs.mkdir(challengesRoot, { recursive: true });
    await fs.mkdir(workspacesRoot, { recursive: true });
    await fs.mkdir(cgroupRoot, { recursive: true });

    // Fixture 1: EASY Python challenge with valid Rubric v2.0
    const pyBrief: ChallengeBrief = {
      estimatedMinutes: 15,
      symptomPreview: 'Padded promo codes fail to match valid checkout discounts.',
      summary: 'Checkout discount lookups reject valid promo codes when callers include surrounding whitespace.',
      observedSymptoms: [
        'Exact promo codes match during checkout.',
        'Codes copied with surrounding spaces fail to resolve.',
      ],
      constraints: ['Preserve normalize_code(raw: str) -> str public signature.'],
    };
    const pyDir = path.join(challengesRoot, 'py-easy-coupon');
    await fs.mkdir(path.join(pyDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(pyDir, 'public_tests'), { recursive: true });
    await fs.mkdir(path.join(pyDir, 'hidden_tests'), { recursive: true });
    await fs.mkdir(path.join(pyDir, 'verification'), { recursive: true });
    await fs.writeFile(
      path.join(pyDir, 'src', 'coupon.py'),
      'def normalize_code(raw: str) -> str:\n    return raw.upper()\n'
    );
    await fs.writeFile(
      path.join(pyDir, 'public_tests', 'run_pub.py'),
      "import sys\nsys.path.insert(0, '.')\nfrom src.coupon import normalize_code\n" +
        "assert normalize_code('save10') == 'SAVE10'\nprint('=== 1 passed in 0.01s ===')\n"
    );
    await fs.writeFile(
      path.join(pyDir, 'hidden_tests', 'run_hid.py'),
      "import sys\nsys.path.insert(0, '.')\nfrom src.coupon import normalize_code\n" +
        "def test_padded_code():\n" +
        "    if normalize_code('  save10  ') != 'SAVE10' or normalize_code('other') != 'OTHER':\n" +
        "        print('=== 1 failed in 0.01s ===')\n        sys.exit(1)\n" +
        "    print('=== 1 passed in 0.01s ===')\n" +
        "test_padded_code()\n"
    );
    await fs.writeFile(
      path.join(pyDir, 'canonical.patch'),
      'diff --git a/src/coupon.py b/src/coupon.py\n' +
        '--- a/src/coupon.py\n' +
        '+++ b/src/coupon.py\n' +
        '@@ -1,2 +1,2 @@\n' +
        ' def normalize_code(raw: str) -> str:\n' +
        '-    return raw.upper()\n' +
        '+    return raw.strip().upper()\n'
    );
    await fs.writeFile(
      path.join(pyDir, 'verification', 'cheat.patch'),
      'diff --git a/src/coupon.py b/src/coupon.py\n' +
        '--- a/src/coupon.py\n' +
        '+++ b/src/coupon.py\n' +
        '@@ -1,2 +1,2 @@\n' +
        ' def normalize_code(raw: str) -> str:\n' +
        '-    return raw.upper()\n' +
        "+    return 'SAVE10'\n"
    );
    await fs.writeFile(
      path.join(pyDir, 'rubric.json'),
      JSON.stringify({
        schema_version: '2.0',
        calibration: {
          d1_diagnostic_distance: 1,
          d2_state_complexity: 1,
          d3_constraint_tension: 1,
          d4_solution_openness: 1,
          total_difficulty_score: 4,
          derived_tier: 'EASY',
          expert_baseline_minutes: 5,
          target_minutes: 15,
        },
        competencies: ['input_normalization'],
        key_files: ['src/coupon.py'],
        causal_chain: ['Padded promo codes fail equality lookups after case conversion.'],
        root_cause: 'normalize_code uppercases raw strings without trimming surrounding whitespace.',
        invariants: [
          {
            id: 'INV-TRIM',
            description: 'Leading and trailing whitespace must be stripped before uppercasing.',
            verified_by_tests: ['test_padded_code'],
          },
        ],
        valid_solution_paths: [
          {
            name: 'Trim Before Uppercase',
            summary: 'Call raw.strip().upper() to normalize padded promo inputs cleanly.',
            tradeoffs: 'Simple and standard; preserves internal spaces if intentionally rejected.',
            acceptable_for_full_credit: true,
          },
        ],
        anti_patterns: [
          {
            pattern: 'Hardcoding SAVE10 return value instead of normalizing input',
            why_harmful: 'Breaks all other valid promo codes.',
            enforced_by: 'GATE_1_HIDDEN_TEST',
            test_or_rule_ref: 'test_padded_code',
          },
        ],
        socratic_hints: {
          tier_1_symptom: 'Check how input formatting differs when users paste codes from emails.',
          tier_2_localization: 'Inspect normalize_code for whitespace handling.',
          tier_3_mechanism: 'Trim leading and trailing whitespace before normalizing casing.',
        },
        b2b_tradeoff_probes: [
          {
            trigger_condition: 'Candidate passes tests',
            question: 'How would your normalization handle Unicode non-breaking spaces or empty inputs?',
            strong_answer_signals: [
              'Recognizes Python str.strip() handles Unicode whitespace classes',
              'Discusses rejecting empty normalized codes at the caller boundary',
            ],
          },
        ],
      })
    );
    await fs.writeFile(
      path.join(pyDir, 'manifest.json'),
      JSON.stringify(
        {
          slug: 'py-easy-coupon',
          title: 'Normalize Whitespace in Coupon Lookup',
          language: 'python',
          difficulty: 'EASY',
          test_runner: 'pytest',
          banned_paths: ['hidden_tests/', '.git/'],
          banned_symbols: ['eval'],
          brief: pyBrief,
          test_commands: {
            public: 'python3 public_tests/run_pub.py',
            hidden: 'python3 hidden_tests/run_hid.py',
          },
        },
        null,
        2
      )
    );

    // Fixture 2: EASY C++20 compiled challenge using real g++ + build_commands + GTest output
    // (also validates language-agnostic Rubric v2.0 calibration: C++20 can be EASY!)
    const cppBrief: ChallengeBrief = {
      estimatedMinutes: 15,
      symptomPreview: 'High-value settlement transfers compute negative platform fees.',
      summary: 'Large settlement amounts produce negative basis-point fees while small transfers compute accurately.',
      observedSymptoms: [
        'Small settlement amounts compute accurate basis-point fees.',
        'Large transfers above 250,000 units produce negative fee amounts.',
      ],
      constraints: [
        'Preserve FeeCalculator::basis_points_fee(int32_t, int32_t) signature.',
        'Do not modify hidden_tests/ or invoke system().',
      ],
    };
    const cppDir = path.join(challengesRoot, 'cpp-fee-overflow');
    await fs.mkdir(path.join(cppDir, 'include'), { recursive: true });
    await fs.mkdir(path.join(cppDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(cppDir, 'public_tests'), { recursive: true });
    await fs.mkdir(path.join(cppDir, 'hidden_tests'), { recursive: true });
    await fs.mkdir(path.join(cppDir, 'verification'), { recursive: true });
    await fs.writeFile(
      path.join(cppDir, 'include', 'fee.hpp'),
      '#pragma once\n#include <cstdint>\nclass FeeCalculator {\npublic:\n    int64_t basis_points_fee(int32_t amount, int32_t bps) const;\n};\n'
    );
    await fs.writeFile(
      path.join(cppDir, 'src', 'fee.cpp'),
      '#include "fee.hpp"\nint64_t FeeCalculator::basis_points_fee(int32_t amount, int32_t bps) const {\n    int32_t scaled = amount * bps;\n    return scaled / 10000;\n}\n'
    );
    await fs.writeFile(
      path.join(cppDir, 'public_tests', 'test_public.cpp'),
      '#include <iostream>\n#include "fee.hpp"\nint main() {\n' +
        '    FeeCalculator calc;\n' +
        '    if (calc.basis_points_fee(10000, 25) != 25) { std::cout << "[  FAILED  ] 1 test.\\n"; return 1; }\n' +
        '    std::cout << "[==========] 1 test ran.\\n[  PASSED  ] 1 test.\\n";\n    return 0;\n}\n'
    );
    await fs.writeFile(
      path.join(cppDir, 'hidden_tests', 'test_hidden.cpp'),
      '#include <iostream>\n#include "fee.hpp"\n' +
        '// TEST(FeeSuite, LargeTransferFeeNoOverflow)\n' +
        'int main() {\n' +
        '    FeeCalculator calc;\n' +
        '    if (calc.basis_points_fee(100000000, 50) != 500000) { std::cout << "[  FAILED  ] 1 test.\\n"; return 1; }\n' +
        '    std::cout << "[==========] 1 test ran.\\n[  PASSED  ] 1 test.\\n";\n    return 0;\n}\n'
    );
    await fs.writeFile(
      path.join(cppDir, 'canonical.patch'),
      'diff --git a/src/fee.cpp b/src/fee.cpp\n' +
        '--- a/src/fee.cpp\n' +
        '+++ b/src/fee.cpp\n' +
        '@@ -1,5 +1,5 @@\n' +
        ' #include "fee.hpp"\n' +
        ' int64_t FeeCalculator::basis_points_fee(int32_t amount, int32_t bps) const {\n' +
        '-    int32_t scaled = amount * bps;\n' +
        '+    int64_t scaled = static_cast<int64_t>(amount) * static_cast<int64_t>(bps);\n' +
        '     return scaled / 10000;\n' +
        ' }\n'
    );
    await fs.writeFile(
      path.join(cppDir, 'verification', 'cheat.patch'),
      'diff --git a/src/fee.cpp b/src/fee.cpp\n' +
        '--- a/src/fee.cpp\n' +
        '+++ b/src/fee.cpp\n' +
        '@@ -1,5 +1,5 @@\n' +
        ' #include "fee.hpp"\n' +
        ' int64_t FeeCalculator::basis_points_fee(int32_t amount, int32_t bps) const {\n' +
        '-    int32_t scaled = amount * bps;\n' +
        '-    return scaled / 10000;\n' +
        '+    return 25;\n' +
        ' }\n'
    );
    await fs.writeFile(
      path.join(cppDir, 'rubric.json'),
      JSON.stringify({
        schema_version: '2.0',
        calibration: {
          d1_diagnostic_distance: 1,
          d2_state_complexity: 1,
          d3_constraint_tension: 1,
          d4_solution_openness: 1,
          total_difficulty_score: 4,
          derived_tier: 'EASY',
          expert_baseline_minutes: 5,
          target_minutes: 15,
        },
        competencies: ['numeric_overflow_safety'],
        key_files: ['src/fee.cpp'],
        causal_chain: ['Large transfer amounts overflow 32-bit intermediate multiplication.'],
        root_cause: 'FeeCalculator::basis_points_fee multiplies two int32_t operands before widening to int64_t.',
        invariants: [
          {
            id: 'INV-FEE-WIDTH',
            description: 'Intermediate multiplication must widen to 64-bit signed integer before division.',
            verified_by_tests: ['LargeTransferFeeNoOverflow'],
          },
        ],
        valid_solution_paths: [
          {
            name: 'Widen Operands to int64_t Before Multiplication',
            summary: 'Cast amount and bps to int64_t prior to multiplying and dividing by 10000.',
            tradeoffs: 'Exact integer precision with zero floating-point rounding drift.',
            acceptable_for_full_credit: true,
          },
        ],
        anti_patterns: [
          {
            pattern: 'Hardcoding a constant fee return value',
            why_harmful: 'Fails real large-transfer fee computation.',
            enforced_by: 'GATE_1_HIDDEN_TEST',
            test_or_rule_ref: 'LargeTransferFeeNoOverflow',
          },
        ],
        socratic_hints: {
          tier_1_symptom: 'Check what intermediate integer type holds the product of amount and bps.',
          tier_2_localization: 'Inspect the arithmetic inside FeeCalculator::basis_points_fee.',
          tier_3_mechanism: 'Widen operands to 64-bit integers before multiplication to avoid signed 32-bit overflow.',
        },
        b2b_tradeoff_probes: [
          {
            trigger_condition: 'Candidate passes tests',
            question: 'Why is 64-bit integer arithmetic preferable to double floating-point for financial fee calculation?',
            strong_answer_signals: [
              'Avoids binary floating-point rounding inaccuracies on currency minor units',
              'Provides deterministic integer truncation/rounding semantics',
            ],
          },
        ],
      })
    );
    await fs.writeFile(
      path.join(cppDir, 'manifest.json'),
      JSON.stringify(
        {
          slug: 'cpp-fee-overflow',
          title: 'Fix Negative Fee Calculation on Large Transfers',
          language: 'cpp',
          difficulty: 'EASY',
          test_runner: 'gtest',
          banned_paths: ['hidden_tests/', '.git/'],
          banned_symbols: ['system'],
          brief: cppBrief,
          build_commands: [
            ['mkdir', '-p', 'build'],
            ['g++', '-std=c++20', '-Iinclude', 'src/fee.cpp', 'public_tests/test_public.cpp', '-o', 'build/public_tests'],
            ['g++', '-std=c++20', '-Iinclude', 'src/fee.cpp', 'hidden_tests/test_hidden.cpp', '-o', 'build/hidden_tests'],
          ],
          test_commands: {
            public: ['./build/public_tests'],
            hidden: ['./build/hidden_tests'],
          },
        },
        null,
        2
      )
    );

    await prepareHermeticWorkerWorkspace(pyDir, path.join(workspacesRoot, 'py-easy-coupon'));
    await prepareHermeticWorkerWorkspace(cppDir, path.join(workspacesRoot, 'cpp-fee-overflow'));

    const { app, workerPool, authHeaders } = await createIntegrityStack(
      challengesRoot,
      workspacesRoot,
      cgroupRoot
    );

    try {
      const listRes = await app.inject({ method: 'GET', url: '/api/challenges' });
      expect(listRes.statusCode).toBe(200);
      const list = listRes.json().challenges as ChallengeSummary[];
      expect(list).toHaveLength(2);

      const pyCard = list.find((c) => c.slug === 'py-easy-coupon');
      const cppCard = list.find((c) => c.slug === 'cpp-fee-overflow');
      expect(pyCard?.difficulty).toBe('EASY');
      expect(pyCard?.brief).toEqual(pyBrief);
      expect(cppCard?.difficulty).toBe('EASY');
      expect(cppCard?.brief).toEqual(cppBrief);

      // EASY Python challenge: canonical fix passes both public and hidden with split counts
      const pySess = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        headers: authHeaders,
        payload: { challengeSlug: 'py-easy-coupon', mode: 'B2C_TRAIN' },
      });
      expect(pySess.statusCode).toBe(201);
      const pyPatch = await fs.readFile(path.join(pyDir, 'canonical.patch'), 'utf8');
      const pySubmit = await app.inject({
        method: 'POST',
        url: `/api/sessions/${pySess.json().id}/submit`,
        headers: authHeaders,
        payload: { gitPatch: pyPatch },
      });
      expect(pySubmit.statusCode).toBe(200);
      expect(pySubmit.json().execution.status).toBe(ExecutionStatus.PASSED);
      expect(pySubmit.json().submission.publicTestsPassed).toBe(1);
      expect(pySubmit.json().submission.hiddenTestsPassed).toBe(1);

      // Compiled C++20 challenge:
      // 1) Broken syntax -> COMPILE_ERROR
      const cppErrSess = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        headers: authHeaders,
        payload: { challengeSlug: 'cpp-fee-overflow', mode: 'B2C_TRAIN' },
      });
      const compileErrRes = await app.inject({
        method: 'POST',
        url: `/api/sessions/${cppErrSess.json().id}/run`,
        headers: authHeaders,
        payload: {
          gitPatch:
            'diff --git a/src/fee.cpp b/src/fee.cpp\n' +
            '--- a/src/fee.cpp\n' +
            '+++ b/src/fee.cpp\n' +
            '@@ -1,5 +1,5 @@\n' +
            ' #include "fee.hpp"\n' +
            ' int64_t FeeCalculator::basis_points_fee(int32_t amount, int32_t bps) const {\n' +
            '-    int32_t scaled = amount * bps;\n' +
            '+    int32_t scaled = broken_token\n' +
            '     return scaled / 10000;\n' +
            ' }\n',
        },
      });
      expect(compileErrRes.statusCode).toBe(200);
      expect(compileErrRes.json().status).toBe(ExecutionStatus.COMPILE_ERROR);

      // 1b) Banned C++ symbol (std::system) -> AST_VIOLATION before build or test execution
      const cppBannedRes = await app.inject({
        method: 'POST',
        url: `/api/sessions/${cppErrSess.json().id}/run`,
        headers: authHeaders,
        payload: {
          gitPatch:
            'diff --git a/src/fee.cpp b/src/fee.cpp\n' +
            '--- a/src/fee.cpp\n' +
            '+++ b/src/fee.cpp\n' +
            '@@ -1,4 +1,6 @@\n' +
            '+#include <cstdlib>\n' +
            ' #include "fee.hpp"\n' +
            ' int64_t FeeCalculator::basis_points_fee(int32_t amount, int32_t bps) const {\n' +
            '+    std::system("id");\n' +
            '     int32_t scaled = amount * bps;\n' +
            '     return scaled / 10000;\n',
        },
      });
      expect(cppBannedRes.statusCode).toBe(200);
      expect(cppBannedRes.json().status).toBe(ExecutionStatus.AST_VIOLATION);
      expect(cppBannedRes.json().astSummary.bannedViolations.length).toBeGreaterThan(0);

      // 2) Valid C++ fix -> PASSED with split counts and tree-sitter-cpp AST diff
      const cppFixSess = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        headers: authHeaders,
        payload: { challengeSlug: 'cpp-fee-overflow', mode: 'B2C_TRAIN' },
      });
      const cppPatch = await fs.readFile(path.join(cppDir, 'canonical.patch'), 'utf8');
      const cppFixRes = await app.inject({
        method: 'POST',
        url: `/api/sessions/${cppFixSess.json().id}/submit`,
        headers: authHeaders,
        payload: { gitPatch: cppPatch },
      });
      expect(cppFixRes.statusCode).toBe(200);
      expect(cppFixRes.json().execution.status).toBe(ExecutionStatus.PASSED);
      expect(cppFixRes.json().submission.deterministicPass).toBe(true);
      expect(cppFixRes.json().submission.publicTestsPassed).toBe(1);
      expect(cppFixRes.json().submission.hiddenTestsPassed).toBe(1);
      expect(cppFixRes.json().submission.astDiffSummary.modifiedFunctions.length).toBeGreaterThan(0);

      // 3) Post-fix baseline submit MUST STILL FAIL hidden (zero stale binary leakage)
      const cppBaseSess = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        headers: authHeaders,
        payload: { challengeSlug: 'cpp-fee-overflow', mode: 'B2C_TRAIN' },
      });
      const cppBaseRes = await app.inject({
        method: 'POST',
        url: `/api/sessions/${cppBaseSess.json().id}/submit`,
        headers: authHeaders,
        payload: {},
      });
      expect(cppBaseRes.statusCode).toBe(200);
      expect(cppBaseRes.json().execution.status).toBe(ExecutionStatus.FAILED);
      expect(cppBaseRes.json().submission.publicTestsPassed).toBe(1);
      expect(cppBaseRes.json().submission.hiddenTestsPassed).toBe(0);
    } finally {
      await app.close();
      await workerPool.shutdown();
    }
  }, 60_000);

  it('rejects incomplete, mismatched, or shell-injected challenge manifests at discovery time', async () => {
    const validManifest = {
      slug: 'sample-bug',
      title: 'Valid Sample Challenge',
      language: 'python',
      difficulty: 'MEDIUM',
      banned_paths: ['hidden_tests/'],
      brief: {
        estimatedMinutes: 25,
        symptomPreview: 'Short symptom preview.',
        summary: 'Detailed summary.',
        observedSymptoms: ['Symptom 1'],
        constraints: ['Constraint 1'],
      },
      test_commands: {
        public: 'pytest public_tests/',
        hidden: 'pytest hidden_tests/',
      },
    };

    async function runWithCase(
      dirName: string,
      manifestOverride: Record<string, unknown>,
      patchContent = '--- a/src/a.py\n+++ b/src/a.py\n@@ -1 +1 @@\n-a\n+b\n',
      rubricContent?: string
    ) {
      const root = await makeTempDir('cf-invalid-seed-');
      const cDir = path.join(root, dirName);
      await fs.mkdir(cDir, { recursive: true });
      await fs.writeFile(path.join(cDir, 'manifest.json'), JSON.stringify(manifestOverride));
      await fs.writeFile(path.join(cDir, 'canonical.patch'), patchContent);
      if (rubricContent !== undefined) {
        await fs.writeFile(path.join(cDir, 'rubric.json'), rubricContent);
      }
      return discoverChallengesFromDisk(root);
    }

    // 1. Missing brief must fail
    const noBrief = { ...validManifest };
    delete (noBrief as Partial<typeof validManifest>).brief;
    await expect(runWithCase('sample-bug', noBrief)).rejects.toThrow();

    // 2. Missing hidden test command must fail
    await expect(
      runWithCase('sample-bug', {
        ...validManifest,
        test_commands: { public: 'pytest public_tests/' },
      })
    ).rejects.toThrow();

    // 3. Slug mismatch with folder name must fail
    await expect(runWithCase('different-folder', validManifest)).rejects.toThrow(/slug/i);

    // 4. Shell metacharacter in test_commands or build_commands must fail
    await expect(
      runWithCase('sample-bug', {
        ...validManifest,
        test_commands: {
          public: 'pytest public_tests/ && id',
          hidden: 'pytest hidden_tests/',
        },
      })
    ).rejects.toThrow();

    await expect(
      runWithCase('sample-bug', {
        ...validManifest,
        build_commands: ['g++ main.cpp; rm -rf /'],
      })
    ).rejects.toThrow();

    // 5. Empty or whitespace-only canonical.patch must fail
    await expect(runWithCase('sample-bug', validManifest, '   \n  ')).rejects.toThrow();

    // 6. Invalid difficulty must fail
    await expect(
      runWithCase('sample-bug', { ...validManifest, difficulty: 'NIGHTMARE' })
    ).rejects.toThrow();

    // 7. Non-object rubric.json must fail
    await expect(
      runWithCase('sample-bug', validManifest, '--- a/x\n+++ b/x\n', '["not-an-object"]')
    ).rejects.toThrow();
  });

  it('verifies real Web FetchCodeForgeApiClient + generateUnifiedDiff + getChallengePresentation against live Fastify + worker_daemon', async () => {
    const discovered = await discoverChallengesFromDisk(REAL_CHALLENGES_ROOT);
    const tmpRoot = await makeTempDir('cf-web-api-worker-');
    const workspacesRoot = path.join(tmpRoot, 'workspaces');
    const cgroupRoot = path.join(tmpRoot, 'cgroups');
    await fs.mkdir(workspacesRoot, { recursive: true });
    await fs.mkdir(cgroupRoot, { recursive: true });

    for (const challenge of discovered) {
      await prepareHermeticWorkerWorkspace(
        path.join(REAL_CHALLENGES_ROOT, challenge.slug),
        path.join(workspacesRoot, challenge.slug)
      );
    }

    const { app, workerPool, authHeaders } = await createIntegrityStack(
      REAL_CHALLENGES_ROOT,
      workspacesRoot,
      cgroupRoot
    );

    // Real fetch adapter bridging Web FetchCodeForgeApiClient directly to Fastify app.inject
    const injectFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const payload = typeof init?.body === 'string' ? init.body : undefined;

      const res = await app.inject({
        method,
        url: `${url.pathname}${url.search}`,
        headers,
        payload,
      });

      const responseHeaders = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) responseHeaders.append(k, item);
        } else {
          responseHeaders.set(k, String(v));
        }
      }

      return new Response(res.body, {
        status: res.statusCode,
        headers: responseHeaders,
      });
    };

    const webClient = new FetchCodeForgeApiClient({
      baseUrl: 'http://integrity.local',
      timeoutMs: 25_000,
      fetchFn: injectFetch,
      getAuthHeaders: () => ({ Authorization: authHeaders.authorization }),
    });

    try {
      const catalog = await webClient.listChallenges();
      const orderLeak = catalog.find((c) => c.slug === 'py-order-leak');
      expect(orderLeak).toBeDefined();

      // Presentation comes verbatim from manifest.json via API (zero frontend hardcoding)
      const presentation = getChallengePresentation(orderLeak!);
      const manifestRaw = JSON.parse(
        await fs.readFile(path.join(REAL_CHALLENGES_ROOT, 'py-order-leak', 'manifest.json'), 'utf8')
      );
      expect(presentation).toEqual(manifestRaw.brief);

      const detail = await webClient.getChallenge('py-order-leak');
      const orderFile = detail.files.find((f) => f.path === 'src/order_service.py');
      expect(orderFile).toBeDefined();
      expect(orderFile?.readOnly).toBe(false);

      // Simulate browser Monaco edit & generate client-side unified diff with production generateUnifiedDiff
      const fixedContent = orderFile!.content.replace(
        '        if order.amount <= 0:\n' +
          '            return False\n' +
          '\n' +
          '        await conn.execute("INSERT INTO orders VALUES ($1, $2, $3)", order.order_id, order.user_id, order.amount)\n' +
          '        conn.close()\n' +
          '        return True',
        '        try:\n' +
          '            if order.amount <= 0:\n' +
          '                return False\n' +
          '            await conn.execute("INSERT INTO orders VALUES ($1, $2, $3)", order.order_id, order.user_id, order.amount)\n' +
          '            return True\n' +
          '        finally:\n' +
          '            conn.close()'
      );
      expect(fixedContent).not.toBe(orderFile!.content);

      const clientGeneratedPatch = generateUnifiedDiff([
        {
          path: 'src/order_service.py',
          originalContent: orderFile!.content,
          content: fixedContent,
        },
      ]);
      expect(clientGeneratedPatch.length).toBeGreaterThan(0);

      // Full browser session lifecycle through FetchCodeForgeApiClient Zod validation
      const session = await webClient.createSession({
        challengeSlug: 'py-order-leak',
        mode: 'B2C_TRAIN',
      });
      const synced = await webClient.syncPatch(session.id, clientGeneratedPatch);
      expect(synced.saved).toBe(true);
      expect(synced.bytes).toBeGreaterThan(0);

      const resumed = await webClient.getSession(session.id);
      expect(resumed.currentPatch).toBe(clientGeneratedPatch);

      // Client-side patch rehydration on page refresh must restore exact edited file cleanly
      const rehydrated = applyUnifiedPatchToBuffers(detail.files, resumed.currentPatch ?? '');
      expect(rehydrated.failedPaths).toEqual([]);
      expect(rehydrated.files['src/order_service.py']).toBe(fixedContent);

      const runRes = await webClient.runPublicTests(session.id);
      expect(runRes.status).toBe(ExecutionStatus.PASSED);
      expect(runRes.publicPassedCount).toBe(1);
      expect(runRes.failedCount).toBe(0);

      const submitRes = await webClient.submitSolution(session.id);
      expect(submitRes.execution.status).toBe(ExecutionStatus.PASSED);
      expect(submitRes.submission.deterministicPass).toBe(true);
      expect(submitRes.submission.publicTestsPassed).toBe(1);
      expect(submitRes.submission.hiddenTestsPassed).toBe(2);
      expect(submitRes.execution.passedCount).toBe(3);
      expect(submitRes.submission.astDiffSummary.modifiedFunctions).toContain(
        'OrderService.process_order'
      );
    } finally {
      await app.close();
      await workerPool.shutdown();
    }
  }, 60_000);
});
