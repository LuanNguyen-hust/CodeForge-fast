import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ExecutionStatus,
  type ChallengeDetail,
  type ExecutionResponse,
  type SessionSummary,
  type SubmitSolutionResponse,
} from '@codeforge/shared-types';
import { ApiClientError, type ICodeForgeApiClient } from '../src/lib/api-client';
import { loadWebConfig } from '../src/lib/config';
import { generateUnifiedDiff } from '../src/lib/unified-diff';
import {
  selectActiveFile,
  selectCanEdit,
  selectCanRun,
  selectCanSubmit,
  selectDiffStats,
  selectDirtyFiles,
  selectFileTree,
} from '../src/store/selectors';
import { createWorkspaceStore } from '../src/store/workspace-store';

function makeChallenge(slug = 'py-order-leak'): ChallengeDetail {
  return {
    id: 'ch-1',
    slug,
    title: slug === 'py-order-leak' ? 'Fix Pool Leak' : 'Second Challenge',
    difficulty: 'HARD',
    language: 'python',
    bannedPaths: ['hidden_tests/', '.git/', 'pyproject.toml'],
    createdAt: '2026-12-06T00:00:00.000Z',
    files: [
      { path: 'pyproject.toml', content: '[project]\nname="x"\n', readOnly: true },
      { path: 'src/order_service.py', content: 'def solve():\n    return False\n', readOnly: false },
      { path: 'public_tests/test_a.py', content: 'def test_a(): pass\n', readOnly: false },
    ],
  };
}

function makeSession(overrides?: Partial<SessionSummary>): SessionSummary {
  return {
    id: 'sess-1',
    userId: 'user-1',
    challengeId: 'ch-1',
    challengeSlug: 'py-order-leak',
    mode: 'B2C_TRAIN',
    oaAssessmentId: null,
    status: 'ACTIVE',
    lastFlushedSeqId: 0,
    startedAt: '2026-12-06T00:00:00.000Z',
    submittedAt: null,
    currentPatch: '',
    ...overrides,
  };
}

function makeOkExecution(passedCount = 1): ExecutionResponse {
  return {
    status: ExecutionStatus.PASSED,
    exitCode: 0,
    stdout: `${passedCount} passed`,
    stderr: '',
    outputTruncated: false,
    peakMemoryKb: 2048,
    cpuTimeUs: 1000,
    passedCount,
    failedCount: 0,
    astSummary: {
      modifiedFunctions: ['solve'],
      modifiedClasses: [],
      complexityDelta: 0,
      locDelta: 0,
      bannedViolations: [],
      sanitizedDiff: '',
    },
  };
}

describe('createWorkspaceStore & selectors', () => {
  const config = loadWebConfig({
    NEXT_PUBLIC_API_BASE_URL: 'http://localhost:3001',
    NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: '200',
    NEXT_PUBLIC_MAX_PATCH_BYTES: '65536',
    NEXT_PUBLIC_REQUEST_TIMEOUT_MS: '5000',
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeMockApi(overrides?: Partial<ICodeForgeApiClient>): ICodeForgeApiClient {
    return {
      listChallenges: vi.fn(async () => [makeChallenge()]),
      getChallenge: vi.fn(async (slug) => makeChallenge(slug)),
      createSession: vi.fn(async (input) =>
        makeSession({ challengeSlug: input.challengeSlug, mode: input.mode })
      ),
      getSession: vi.fn(async (id) => makeSession({ id })),
      syncPatch: vi.fn(async (_id, patch) => ({
        saved: true,
        bytes: Buffer.byteLength(patch, 'utf8'),
      })),
      runPublicTests: vi.fn(async () => makeOkExecution(1)),
      submitSolution: vi.fn(async () => {
        const exec = makeOkExecution(2);
        return {
          submission: {
            id: 'sub-1',
            sessionId: 'sess-1',
            executionStatus: ExecutionStatus.PASSED,
            deterministicPass: true,
            publicTestsPassed: 0,
            hiddenTestsPassed: 2,
            peakMemoryKb: 2048,
            cpuTimeUs: 1000,
            astDiffSummary: exec.astSummary!,
            createdAt: '2026-12-06T00:01:00.000Z',
          },
          execution: exec,
        } satisfies SubmitSolutionResponse;
      }),
      ...overrides,
    };
  }

  it('hydrates workspace and re-applies saved Redis patch when resuming a session', async () => {
    const savedPatch = generateUnifiedDiff([
      {
        path: 'src/order_service.py',
        originalContent: 'def solve():\n    return False\n',
        content: 'def solve():\n    return True\n',
      },
    ]);

    const api = makeMockApi({
      getSession: vi.fn(async () =>
        makeSession({ id: 'sess-resumed', currentPatch: savedPatch })
      ),
    });

    const store = createWorkspaceStore({ apiClient: api, config });
    await store.getState().openChallengeWorkspace({
      challengeSlug: 'py-order-leak',
      existingSessionId: 'sess-resumed',
    });

    const state = store.getState();
    expect(state.workspaceStatus).toBe('ready');
    // Selects first editable file rather than readOnly pyproject.toml
    expect(state.activeFilePath).toBe('src/order_service.py');
    expect(state.files['src/order_service.py'].content).toBe('def solve():\n    return True\n');
    expect(state.files['src/order_service.py'].isDirty).toBe(true);
    expect(selectDirtyFiles(state).map((f) => f.path)).toEqual(['src/order_service.py']);
    expect(selectDiffStats(state).modifiedFileCount).toBe(1);
    expect(selectFileTree(state).length).toBeGreaterThan(0);
    store.getState().dispose();
  });

  it('guards against stale async workspace open races', async () => {
    let resolveSlow!: (val: ChallengeDetail) => void;
    const api = makeMockApi({
      getChallenge: vi.fn((slug: string) => {
        if (slug === 'slow-chal') {
          return new Promise<ChallengeDetail>((resolve) => {
            resolveSlow = resolve;
          });
        }
        return Promise.resolve(makeChallenge(slug));
      }),
    });

    const store = createWorkspaceStore({ apiClient: api, config });
    const pSlow = store.getState().openChallengeWorkspace({ challengeSlug: 'slow-chal' });
    const pFast = store.getState().openChallengeWorkspace({ challengeSlug: 'fast-chal' });

    await pFast;
    expect(store.getState().challenge?.slug).toBe('fast-chal');

    resolveSlow(makeChallenge('slow-chal'));
    await pSlow;

    // Late slow-chal resolution MUST NOT overwrite fast-chal!
    expect(store.getState().challenge?.slug).toBe('fast-chal');
    store.getState().dispose();
  });

  it('blocks edits to readOnly files, debounces patch sync, and reverts cleanly', async () => {
    const api = makeMockApi();
    const store = createWorkspaceStore({ apiClient: api, config });
    await store.getState().openChallengeWorkspace({ challengeSlug: 'py-order-leak' });

    // Read-only edit must be ignored with zero mutation or sync
    store.getState().updateFileContent('pyproject.toml', 'hacked');
    expect(store.getState().files['pyproject.toml'].content).toBe('[project]\nname="x"\n');
    expect(store.getState().files['pyproject.toml'].isDirty).toBe(false);
    expect(api.syncPatch).not.toHaveBeenCalled();

    // Valid edit triggers diff & debounced sync
    store.getState().selectFile('src/order_service.py');
    expect(selectActiveFile(store.getState())?.path).toBe('src/order_service.py');
    store.getState().updateFileContent('src/order_service.py', 'def solve():\n    return True\n');

    expect(store.getState().files['src/order_service.py'].isDirty).toBe(true);
    expect(store.getState().currentPatch).toContain('+    return True');
    expect(store.getState().syncStatus).toBe('pending');

    await vi.advanceTimersByTimeAsync(200);
    expect(api.syncPatch).toHaveBeenCalledTimes(1);
    expect(store.getState().syncStatus).toBe('synced');

    // Revert restores pristine buffer and resets patch to ""
    store.getState().revertFile('src/order_service.py');
    expect(store.getState().files['src/order_service.py'].isDirty).toBe(false);
    expect(store.getState().currentPatch).toBe('');
    await vi.advanceTimersByTimeAsync(200);
    expect(api.syncPatch).toHaveBeenLastCalledWith('sess-1', '', expect.any(AbortSignal));

    store.getState().dispose();
  });

  it('flushes patch before runCode, prevents double-submit races, and locks workspace after submitSolution', async () => {
    let resolveRun!: (res: ExecutionResponse) => void;
    const api = makeMockApi({
      runPublicTests: vi.fn(
        () =>
          new Promise<ExecutionResponse>((resolve) => {
            resolveRun = resolve;
          })
      ),
    });

    const store = createWorkspaceStore({ apiClient: api, config });
    await store.getState().openChallengeWorkspace({ challengeSlug: 'py-order-leak' });

    store.getState().updateFileContent('src/order_service.py', 'def solve():\n    return True\n');
    expect(selectCanEdit(store.getState())).toBe(true);
    expect(selectCanRun(store.getState())).toBe(true);
    expect(selectCanSubmit(store.getState())).toBe(true);

    // Start runCode: flushes pending patch BEFORE calling runPublicTests
    const run1 = store.getState().runCode();
    await Promise.resolve();
    await vi.waitFor(() => expect(api.runPublicTests).toHaveBeenCalledTimes(1));
    expect(api.syncPatch).toHaveBeenCalledTimes(1);
    expect(store.getState().executionPhase).toBe('running');
    expect(selectCanRun(store.getState())).toBe(false);

    // Concurrent second runCode must be blocked (double-submit guard)
    const run2 = await store.getState().runCode();
    expect(run2).toBeNull();
    expect(api.runPublicTests).toHaveBeenCalledTimes(1);

    resolveRun(makeOkExecution(1));
    await run1;
    expect(store.getState().executionPhase).toBe('idle');
    expect(store.getState().lastExecution?.passedCount).toBe(1);
    expect(store.getState().executionHistory).toHaveLength(1);

    // Submit solution transitions session to SUBMITTED and disables future edits/runs
    const submitted = await store.getState().submitSolution();
    expect(submitted?.submission.deterministicPass).toBe(true);
    expect(store.getState().session?.status).toBe('SUBMITTED');
    expect(store.getState().lastSubmission?.id).toBe('sub-1');
    expect(selectCanEdit(store.getState())).toBe(false);
    expect(selectCanRun(store.getState())).toBe(false);
    expect(selectCanSubmit(store.getState())).toBe(false);

    // Post-submit edit or run is a safe no-op
    store.getState().updateFileContent('src/order_service.py', 'mutated');
    expect(store.getState().files['src/order_service.py'].content).toBe(
      'def solve():\n    return True\n'
    );
    expect(await store.getState().runCode()).toBeNull();

    store.getState().dispose();
  });

  it('surfaces API rate limit / 503 errors cleanly and cleans up timers on dispose', async () => {
    const api = makeMockApi({
      runPublicTests: vi.fn(async () => {
        throw new ApiClientError(429, 'RATE_LIMITED', 'Too many runs', 10);
      }),
    });

    const store = createWorkspaceStore({ apiClient: api, config });
    await store.getState().openChallengeWorkspace({ challengeSlug: 'py-order-leak' });

    const res = await store.getState().runCode();
    expect(res).toBeNull();
    expect(store.getState().executionPhase).toBe('idle');
    expect(store.getState().executionError).toContain('Too many runs');

    // Dispose cancels pending debounced patch sync
    store.getState().updateFileContent('src/order_service.py', 'def solve():\n    return 1\n');
    store.getState().dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.syncPatch).not.toHaveBeenCalled();
  });

  it('seeds a fresh active session with existing edits and tabs when seedPatch is provided', async () => {
    const seedPatch = generateUnifiedDiff([
      {
        path: 'src/order_service.py',
        originalContent: 'def solve():\n    return False\n',
        content: 'def solve():\n    return True\n',
      },
    ]);

    const api = makeMockApi();
    const store = createWorkspaceStore({ apiClient: api, config });
    await store.getState().openChallengeWorkspace({
      challengeSlug: 'py-order-leak',
      seedPatch,
      preserveOpenTabs: ['pyproject.toml', 'src/order_service.py'],
      preserveActiveFilePath: 'src/order_service.py',
    });

    const state = store.getState();
    expect(state.workspaceStatus).toBe('ready');
    expect(state.session?.status).toBe('ACTIVE');
    expect(state.files['src/order_service.py'].content).toBe('def solve():\n    return True\n');
    expect(state.files['src/order_service.py'].isDirty).toBe(true);
    expect(state.openTabs).toEqual(['pyproject.toml', 'src/order_service.py']);
    expect(state.activeFilePath).toBe('src/order_service.py');
    expect(state.syncStatus).toBe('synced');
    expect(api.syncPatch).toHaveBeenCalledWith('sess-1', state.currentPatch, expect.any(AbortSignal));

    // Non-fatal sync failure during seeding preserves edits and marks syncStatus='error'
    const failingApi = makeMockApi({
      syncPatch: vi.fn(async () => {
        throw new Error('Redis temporarily unavailable');
      }),
    });
    const store2 = createWorkspaceStore({ apiClient: failingApi, config });
    await store2.getState().openChallengeWorkspace({
      challengeSlug: 'py-order-leak',
      seedPatch,
    });
    expect(store2.getState().workspaceStatus).toBe('ready');
    expect(store2.getState().files['src/order_service.py'].content).toBe(
      'def solve():\n    return True\n'
    );
    expect(store2.getState().syncStatus).toBe('error');

    store.getState().dispose();
    store2.getState().dispose();
  });

  it('guards against cross-challenge run/submit corruption, session slug mismatch, and unmemoized selectors', async () => {
    let resolveSlowRun!: (res: ExecutionResponse) => void;
    const api = makeMockApi({
      createSession: vi
        .fn()
        .mockResolvedValueOnce(makeSession({ id: 'sess-A', challengeSlug: 'py-order-leak' }))
        .mockResolvedValueOnce(makeSession({ id: 'sess-B', challengeSlug: 'cpp-ledger' })),
      runPublicTests: vi.fn(
        () =>
          new Promise<ExecutionResponse>((resolve) => {
            resolveSlowRun = resolve;
          })
      ),
      getSession: vi.fn(async () =>
        makeSession({ id: 'sess-wrong', challengeSlug: 'other-challenge' })
      ),
    });

    const store = createWorkspaceStore({ apiClient: api, config });
    await store.getState().openChallengeWorkspace({ challengeSlug: 'py-order-leak' });

    // Memoized selectors stay referentially stable across unrelated calls
    const tree1 = selectFileTree(store.getState());
    const tree2 = selectFileTree(store.getState());
    expect(tree1).toBe(tree2);
    expect(selectDirtyFiles(store.getState())).toBe(selectDirtyFiles(store.getState()));
    expect(selectDiffStats(store.getState())).toBe(selectDiffStats(store.getState()));

    // Start slow run on challenge A, then switch to challenge B before A finishes
    const slowRunPromise = store.getState().runCode();
    await vi.waitFor(() => expect(api.runPublicTests).toHaveBeenCalledTimes(1));
    await store.getState().openChallengeWorkspace({ challengeSlug: 'cpp-ledger' });
    resolveSlowRun(makeOkExecution(99));
    await slowRunPromise;

    // Challenge B's state must not be polluted by Challenge A's aborted/late run
    expect(store.getState().session?.id).toBe('sess-B');
    expect(store.getState().lastExecution).toBeNull();
    expect(store.getState().executionError).toBeNull();

    // Rejects resuming a session whose challengeSlug does not match target challenge
    await store.getState().openChallengeWorkspace({
      challengeSlug: 'py-order-leak',
      existingSessionId: 'sess-wrong',
    });
    expect(store.getState().workspaceStatus).toBe('error');
    expect(store.getState().workspaceError).toContain('other-challenge');

    // dispose() clears stale session and challenge state
    store.getState().dispose();
    expect(store.getState().session).toBeNull();
    expect(store.getState().challenge).toBeNull();
  });

  it('flushes semantic telemetry before runCode, forwards expectedLastSeqId on submitSolution, and clears WAL on success', async () => {
    const callOrder: string[] = [];
    const walMap = new Map<string, string>();
    const telemetryStorage = {
      getItem: vi.fn((k: string) => walMap.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => {
        walMap.set(k, v);
      }),
      removeItem: vi.fn((k: string) => {
        walMap.delete(k);
      }),
    };

    const ingestTelemetry = vi.fn(async (req) => {
      callOrder.push(`telemetry:${req.events.map((e: { eventType: string }) => e.eventType).join(',')}`);
      return {
        accepted: req.events.length,
        sessionId: req.sessionId,
        highestSeqId: req.events[req.events.length - 1].seqId,
        receivedAt: '2026-12-17T00:00:00.000Z',
      };
    });

    const api = makeMockApi({
      ingestTelemetry,
      runPublicTests: vi.fn(async () => {
        callOrder.push('runPublicTests');
        return makeOkExecution(1);
      }),
      submitSolution: vi.fn(async () => {
        callOrder.push('submitSolution');
        const exec = makeOkExecution(2);
        return {
          submission: {
            id: 'sub-1',
            sessionId: 'sess-1',
            executionStatus: ExecutionStatus.PASSED,
            deterministicPass: true,
            publicTestsPassed: 0,
            hiddenTestsPassed: 2,
            peakMemoryKb: 2048,
            cpuTimeUs: 1000,
            astDiffSummary: exec.astSummary!,
            createdAt: '2026-12-17T00:01:00.000Z',
          },
          execution: exec,
          telemetryBarrier: {
            expectedClientSeqId: 5,
            flushedClientSeqId: 5,
            satisfied: true,
            waitMs: 5,
            telemetryIncomplete: false,
          },
        } satisfies SubmitSolutionResponse;
      }),
    });

    const store = createWorkspaceStore({ apiClient: api, config, telemetryStorage });
    await store.getState().openChallengeWorkspace({ challengeSlug: 'py-order-leak' });

    // Read-only paste is ignored (zero telemetry mutation)
    store.getState().recordEditorPaste('pyproject.toml', 250);

    // Valid file focus + view mode + edit + paste
    store.getState().selectFile('public_tests/test_a.py');
    store.getState().setEditorViewMode('diff');
    store.getState().updateFileContent('src/order_service.py', 'def solve():\n    return True\n');
    store.getState().recordEditorPaste('src/order_service.py', 42);

    // No network calls yet in B2C_TRAIN until causal runCode flush
    expect(ingestTelemetry).not.toHaveBeenCalled();

    await store.getState().runCode();
    expect(callOrder[0]).toMatch(/^telemetry:/);
    expect(callOrder[1]).toBe('runPublicTests');
    expect(ingestTelemetry).toHaveBeenCalledTimes(1);

    // Lifecycle + edit before submitSolution
    store.getState().recordLifecycleState('ACTIVE', 'resume-work');
    store.getState().updateFileContent('src/order_service.py', 'def solve():\n    return 42\n');

    await store.getState().submitSolution();
    expect(ingestTelemetry).toHaveBeenCalledTimes(2);
    expect(callOrder[2]).toMatch(/^telemetry:/);
    expect(callOrder[3]).toBe('submitSolution');

    // submitSolution received expectedLastSeqId > 0
    const submitArgs = (api.submitSolution as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(submitArgs[3]).toEqual({ expectedLastSeqId: expect.any(Number) });
    expect(submitArgs[3].expectedLastSeqId).toBeGreaterThan(0);

    // WAL cleared after successful submission
    expect(walMap.has('codeforge:telemetry:v1:sess-1')).toBe(false);

    // Post-submit paste / lifecycle does not trigger new telemetry
    store.getState().recordEditorPaste('src/order_service.py', 500);
    store.getState().recordLifecycleState('HIDDEN', 'visibilitychange');
    expect(ingestTelemetry).toHaveBeenCalledTimes(2);

    store.getState().dispose();
  });

  it('never blocks runCode when telemetry fails and preserves WAL if submitSolution fails', async () => {
    const walMap = new Map<string, string>();
    const telemetryStorage = {
      getItem: (k: string) => walMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        walMap.set(k, v);
      },
      removeItem: (k: string) => {
        walMap.delete(k);
      },
    };

    const api = makeMockApi({
      ingestTelemetry: vi.fn(async () => {
        throw new ApiClientError(500, 'TELEMETRY_DOWN', 'Telemetry DB offline');
      }),
      submitSolution: vi.fn(async () => {
        throw new ApiClientError(503, 'POOL_EXHAUSTED', 'Sandbox busy');
      }),
    });

    const store = createWorkspaceStore({ apiClient: api, config, telemetryStorage });
    await store.getState().openChallengeWorkspace({ challengeSlug: 'py-order-leak' });
    store.getState().updateFileContent('src/order_service.py', 'def solve():\n    return True\n');

    // runCode succeeds even though ingestTelemetry threw 500
    const exec = await store.getState().runCode();
    expect(exec?.status).toBe(ExecutionStatus.PASSED);
    expect(walMap.has('codeforge:telemetry:v1:sess-1')).toBe(true);

    // Failed submitSolution keeps session ACTIVE and preserves telemetry WAL
    const sub = await store.getState().submitSolution();
    expect(sub).toBeNull();
    expect(store.getState().session?.status).toBe('ACTIVE');
    expect(walMap.has('codeforge:telemetry:v1:sess-1')).toBe(true);

    store.getState().dispose();
  });
});
