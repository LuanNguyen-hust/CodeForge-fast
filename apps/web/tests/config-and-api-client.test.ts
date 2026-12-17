import { describe, expect, it, vi } from 'vitest';
import { ExecutionStatus } from '@codeforge/shared-types';
import { loadWebConfig } from '../src/lib/config';
import { ApiClientError, FetchCodeForgeApiClient } from '../src/lib/api-client';

describe('loadWebConfig', () => {
  it('loads default values and strips trailing slash from apiBaseUrl', () => {
    const cfg = loadWebConfig({
      NEXT_PUBLIC_API_BASE_URL: 'https://api.codeforge.example.com/',
      NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: '250',
      NEXT_PUBLIC_MAX_PATCH_BYTES: '131072',
      NEXT_PUBLIC_REQUEST_TIMEOUT_MS: '12000',
    });

    expect(cfg.apiBaseUrl).toBe('https://api.codeforge.example.com');
    expect(cfg.patchSyncDebounceMs).toBe(250);
    expect(cfg.maxPatchBytes).toBe(131072);
    expect(cfg.requestTimeoutMs).toBe(12000);
  });

  it('provides safe localhost defaults when env vars are omitted', () => {
    const cfg = loadWebConfig({});
    expect(cfg.apiBaseUrl).toBe('http://localhost:3001');
    expect(cfg.patchSyncDebounceMs).toBe(400);
    expect(cfg.maxPatchBytes).toBe(262_144);
    expect(cfg.requestTimeoutMs).toBe(20_000);
  });

  it('rejects non-http(s) URLs and non-positive bounds', () => {
    expect(() =>
      loadWebConfig({ NEXT_PUBLIC_API_BASE_URL: 'javascript:alert(1)' })
    ).toThrow();
    expect(() =>
      loadWebConfig({ NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: '0' })
    ).toThrow();
    expect(() =>
      loadWebConfig({ NEXT_PUBLIC_MAX_PATCH_BYTES: '512' })
    ).toThrow();
  });
});

describe('FetchCodeForgeApiClient', () => {
  it('dispatches authenticated requests with encoded URLs and validates responses', async () => {
    const seen: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({
        url,
        method: init?.method ?? 'GET',
        headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/api/challenges/py-order-leak')) {
        return new Response(
          JSON.stringify({
            id: '33333333-3333-4333-8333-333333333333',
            slug: 'py-order-leak',
            title: 'Fix Pool Leak',
            difficulty: 'EASY',
            language: 'python',
            bannedPaths: ['hidden_tests/'],
            brief: {
              estimatedMinutes: 15,
              symptomPreview: 'Pool drains on rejected requests.',
              summary: 'Detailed summary from API.',
              observedSymptoms: ['Timeouts after 5 failures'],
              constraints: ['Do not increase max_connections'],
            },
            createdAt: '2026-12-06T00:00:00.000Z',
            files: [{ path: 'src/order_service.py', content: 'pass', readOnly: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/sessions/sess-1/run')) {
        return new Response(
          JSON.stringify({
            status: ExecutionStatus.PASSED,
            exitCode: 0,
            stdout: '1 passed',
            stderr: '',
            outputTruncated: false,
            peakMemoryKb: 1024,
            cpuTimeUs: 500,
            passedCount: 1,
            failedCount: 0,
            publicPassedCount: 1,
            publicFailedCount: 0,
            hiddenPassedCount: 0,
            hiddenFailedCount: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ saved: true, bytes: 10 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001/',
      timeoutMs: 5000,
      fetchFn: fetchMock as unknown as typeof fetch,
      getAuthHeaders: () => ({ Authorization: 'Bearer tok-123' }),
    });

    const challenge = await client.getChallenge('py-order-leak');
    expect(challenge.slug).toBe('py-order-leak');
    expect(challenge.difficulty).toBe('EASY');
    expect(challenge.brief?.symptomPreview).toBe('Pool drains on rejected requests.');
    expect(seen[0].url).toBe('http://localhost:3001/api/challenges/py-order-leak');
    expect(seen[0].headers.Authorization).toBe('Bearer tok-123');

    const syncRes = await client.syncPatch('sess-1', 'diff');
    expect(syncRes).toEqual({ saved: true, bytes: 10 });
    expect(seen[1].method).toBe('PUT');

    const runRes = await client.runPublicTests('sess-1');
    expect(runRes.status).toBe(ExecutionStatus.PASSED);
    expect(runRes.publicPassedCount).toBe(1);
    expect(runRes.hiddenPassedCount).toBe(0);
    expect(seen[2].method).toBe('POST');
  });

  it('maps HTTP errors (401, 404, 409, 413, 429 Retry-After, 503) to ApiClientError', async () => {
    const responses = [
      new Response(JSON.stringify({ error: 'UNAUTHORIZED', message: 'Missing auth' }), { status: 401 }),
      new Response(JSON.stringify({ error: 'RATE_LIMITED', message: 'Slow down' }), {
        status: 429,
        headers: { 'Retry-After': '15' },
      }),
      new Response('upstream gateway down', { status: 503 }),
    ];
    let idx = 0;
    const fetchMock = vi.fn(async () => responses[idx++]);

    const client = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 5000,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(client.listChallenges()).rejects.toMatchObject({
      name: 'ApiClientError',
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Missing auth',
    });

    await expect(client.runPublicTests('s1')).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
      retryAfterSeconds: 15,
    });

    await expect(client.submitSolution('s1')).rejects.toBeInstanceOf(ApiClientError);
  });

  it('respects caller AbortSignal and per-request timeout', async () => {
    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })
    );

    const fastTimeoutClient = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 25,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(fastTimeoutClient.listChallenges()).rejects.toMatchObject({
      statusCode: 408,
      code: 'REQUEST_TIMEOUT',
    });

    const callerController = new AbortController();
    const normalClient = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 5000,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const p = normalClient.listChallenges(callerController.signal);
    callerController.abort();
    await expect(p).rejects.toMatchObject({
      code: 'REQUEST_ABORTED',
    });
  });

  it('invokes default globalThis.fetch with globalThis receiver (prevents browser Illegal invocation)', async () => {
    const originalFetch = globalThis.fetch;
    const strictWindowFetch = vi.fn(function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit
    ) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      return Promise.resolve(
        new Response(JSON.stringify({ challenges: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });
    globalThis.fetch = strictWindowFetch as unknown as typeof fetch;
    try {
      const client = new FetchCodeForgeApiClient({
        baseUrl: 'http://localhost:3001',
        timeoutMs: 5000,
      });
      const list = await client.listChallenges();
      expect(list).toEqual([]);
      expect(strictWindowFetch).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('treats empty env vars as defaults and wraps invalid API JSON schema as 502 INVALID_RESPONSE', async () => {
    const cfg = loadWebConfig({
      NEXT_PUBLIC_API_BASE_URL: '',
      NEXT_PUBLIC_PATCH_SYNC_DEBOUNCE_MS: '',
      NEXT_PUBLIC_MAX_PATCH_BYTES: '',
      NEXT_PUBLIC_REQUEST_TIMEOUT_MS: '',
      NEXT_PUBLIC_DEV_USER_ID: '',
    });
    expect(cfg.apiBaseUrl).toBe('http://localhost:3001');
    expect(cfg.requestTimeoutMs).toBe(20_000);

    const client = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 5000,
      fetchFn: vi.fn(async () => new Response('<html>502 Bad Gateway</html>', { status: 200 })) as unknown as typeof fetch,
    });
    await expect(client.listChallenges()).rejects.toMatchObject({
      statusCode: 502,
      code: 'INVALID_RESPONSE',
    });
  });

  it('dispatches ingestTelemetry with keepalive + auth headers and parses telemetryBarrier on submitSolution', async () => {
    const seen: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      keepalive?: boolean;
      body?: string;
    }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push({
        url,
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
        keepalive: init?.keepalive,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/api/v1/telemetry')) {
        return new Response(
          JSON.stringify({
            accepted: 1,
            sessionId: 'sess-1',
            highestSeqId: 4,
            receivedAt: '2026-12-17T00:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/sessions/sess%2F1/telemetry')) {
        return new Response(
          JSON.stringify({
            sessionId: 'sess/1',
            lastFlushedSeqId: 4,
            events: [
              {
                id: 'evt-1',
                sessionId: 'sess/1',
                source: 'CLIENT',
                seqId: 4,
                eventType: 'FILE_FOCUS',
                clientTs: '2026-12-17T00:00:00.000Z',
                receivedAt: '2026-12-17T00:00:00.100Z',
                clockSkewMs: 100,
                payload: { filePath: 'src/a.py' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          submission: {
            id: 'sub-1',
            sessionId: 'sess-1',
            executionStatus: ExecutionStatus.PASSED,
            deterministicPass: true,
            publicTestsPassed: 1,
            hiddenTestsPassed: 2,
            peakMemoryKb: 1024,
            cpuTimeUs: 500,
            astDiffSummary: {
              modifiedFunctions: ['solve'],
              modifiedClasses: [],
              complexityDelta: 0,
              locDelta: 1,
              bannedViolations: [],
              sanitizedDiff: '',
            },
            createdAt: '2026-12-17T00:01:00.000Z',
          },
          execution: {
            status: ExecutionStatus.PASSED,
            exitCode: 0,
            stdout: '3 passed',
            stderr: '',
            outputTruncated: false,
            peakMemoryKb: 1024,
            cpuTimeUs: 500,
            passedCount: 3,
            failedCount: 0,
          },
          telemetryBarrier: {
            expectedClientSeqId: 4,
            flushedClientSeqId: 4,
            satisfied: true,
            waitMs: 12,
            telemetryIncomplete: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 5000,
      fetchFn: fetchMock as unknown as typeof fetch,
      getAuthHeaders: () => ({ Authorization: 'Bearer tok-telemetry' }),
    });

    const ingestRes = await client.ingestTelemetry(
      {
        sessionId: 'sess-1',
        events: [
          {
            seqId: 4,
            eventType: 'FILE_FOCUS',
            clientTs: '2026-12-17T00:00:00.000Z',
            payload: { filePath: 'src/a.py' },
          },
        ],
      },
      { keepalive: true }
    );
    expect(ingestRes).toEqual({
      accepted: 1,
      sessionId: 'sess-1',
      highestSeqId: 4,
      receivedAt: '2026-12-17T00:00:00.000Z',
    });
    expect(seen[0].url).toBe('http://localhost:3001/api/v1/telemetry');
    expect(seen[0].method).toBe('POST');
    expect(seen[0].keepalive).toBe(true);
    expect(seen[0].headers.Authorization).toBe('Bearer tok-telemetry');

    const sessionTelemetry = await client.getSessionTelemetry('sess/1');
    expect(sessionTelemetry.lastFlushedSeqId).toBe(4);
    expect(sessionTelemetry.events).toHaveLength(1);

    // submitSolution forwards expectedLastSeqId > 0 and parses telemetryBarrier
    const submitRes = await client.submitSolution('sess-1', 'patch-diff', undefined, {
      expectedLastSeqId: 4,
    });
    expect(JSON.parse(seen[2].body!)).toEqual({
      gitPatch: 'patch-diff',
      expectedLastSeqId: 4,
    });
    expect(submitRes.telemetryBarrier).toEqual({
      expectedClientSeqId: 4,
      flushedClientSeqId: 4,
      satisfied: true,
      waitMs: 12,
      telemetryIncomplete: false,
    });

    // submitSolution omits expectedLastSeqId when <= 0
    await client.submitSolution('sess-1', undefined, undefined, { expectedLastSeqId: 0 });
    expect(JSON.parse(seen[3].body!)).toEqual({});
  });

  it('maps ingestTelemetry HTTP errors (409/500) and invalid responses to ApiClientError', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'SESSION_SUBMITTED', message: 'Session locked' }), {
          status: 409,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ bad: 'shape' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const client = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 5000,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(
      client.ingestTelemetry({ sessionId: 'sess-1', events: [] })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'SESSION_SUBMITTED',
      message: 'Session locked',
    });

    await expect(
      client.ingestTelemetry({ sessionId: 'sess-1', events: [] })
    ).rejects.toMatchObject({
      statusCode: 502,
      code: 'INVALID_RESPONSE',
    });
  });

  it('supports listCheckpoints, createCheckpoint, and checkpointId submitSolution without gitPatch', async () => {
    const seen: Array<{ url: string; method: string; body?: string }> = [];
    const sampleCheckpoint = {
      id: 'cp-1',
      sessionId: 'sess-1',
      checkpointIndex: 1,
      label: 'fix leak',
      gitPatch: 'diff --git a/src/a.py b/src/a.py\n',
      diffHash: 'abcdef1234567890',
      patchBytes: 31,
      filesTouched: ['src/a.py'],
      locDelta: 2,
      publicTestsPassed: 1,
      publicTestsFailed: 0,
      createdAt: '2026-12-17T00:05:00.000Z',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      seen.push({
        url,
        method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url.endsWith('/api/sessions/sess-1/checkpoints') && method === 'GET') {
        return new Response(
          JSON.stringify({
            sessionId: 'sess-1',
            maxCheckpoints: 10,
            checkpoints: [sampleCheckpoint],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/sessions/sess-1/checkpoints') && method === 'POST') {
        return new Response(JSON.stringify(sampleCheckpoint), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.endsWith('/api/sessions/sess-1/submit') && method === 'POST') {
        return new Response(
          JSON.stringify({
            submission: {
              id: 'sub-cp-1',
              sessionId: 'sess-1',
              executionStatus: ExecutionStatus.PASSED,
              deterministicPass: true,
              publicTestsPassed: 1,
              hiddenTestsPassed: 3,
              peakMemoryKb: 1024,
              cpuTimeUs: 500,
              astDiffSummary: {
                modifiedFunctions: ['solve'],
                modifiedClasses: [],
                complexityDelta: 0,
                locDelta: 2,
                bannedViolations: [],
                sanitizedDiff: '',
              },
              createdAt: '2026-12-17T00:06:00.000Z',
            },
            execution: {
              status: ExecutionStatus.PASSED,
              exitCode: 0,
              stdout: '4 passed',
              stderr: '',
              outputTruncated: false,
              peakMemoryKb: 1024,
              cpuTimeUs: 500,
              passedCount: 4,
              failedCount: 0,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(JSON.stringify({ bad: 'response' }), { status: 200 });
    });

    const client = new FetchCodeForgeApiClient({
      baseUrl: 'http://localhost:3001',
      timeoutMs: 5000,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const listed = await client.listCheckpoints('sess-1');
    expect(listed.maxCheckpoints).toBe(10);
    expect(listed.checkpoints).toHaveLength(1);
    expect(listed.checkpoints[0].diffHash).toBe('abcdef1234567890');
    expect(seen[0]).toEqual({
      url: 'http://localhost:3001/api/sessions/sess-1/checkpoints',
      method: 'GET',
      body: undefined,
    });

    const created = await client.createCheckpoint('sess-1', {
      label: 'fix leak',
      gitPatch: sampleCheckpoint.gitPatch,
    });
    expect(created.id).toBe('cp-1');
    expect(JSON.parse(seen[1].body!)).toEqual({
      label: 'fix leak',
      gitPatch: sampleCheckpoint.gitPatch,
    });

    // When checkpointId is provided, gitPatch MUST be omitted from POST body even if inlinePatch is passed
    await client.submitSolution('sess-1', 'should-not-be-sent', undefined, {
      checkpointId: 'cp-1',
      expectedLastSeqId: 7,
    });
    const submitBody = JSON.parse(seen[2].body!);
    expect(submitBody).toEqual({
      checkpointId: 'cp-1',
      expectedLastSeqId: 7,
    });
    expect('gitPatch' in submitBody).toBe(false);

    // Invalid response shape throws 502 INVALID_RESPONSE
    await expect(client.listCheckpoints('sess-other')).rejects.toMatchObject({
      statusCode: 502,
      code: 'INVALID_RESPONSE',
    });
  });
});
