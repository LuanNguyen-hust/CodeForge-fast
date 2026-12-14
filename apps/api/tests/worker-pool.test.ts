import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ExecutionStatus, type ExecutionRequest, type ExecutionResponse } from '@codeforge/shared-types';
import { ServiceUnavailableError } from '../src/errors/app-error';
import {
  buildDockerRunArgs,
  LocalBinaryWorkerFactory,
  NdjsonProcessWorker,
  type IWorkerFactory,
  type IWorkerHandle,
} from '../src/services/worker-process';
import { WorkerPoolService } from '../src/services/worker-pool';

function makeRequest(id: string): ExecutionRequest {
  return {
    challengeId: 'py-order-leak',
    sessionId: id,
    gitPatch: '',
    executionMode: 'PUBLIC_RUN',
  };
}

function makeOkResponse(stdout = 'ok'): ExecutionResponse {
  return {
    status: ExecutionStatus.PASSED,
    exitCode: 0,
    stdout,
    stderr: '',
    outputTruncated: false,
    peakMemoryKb: 1024,
    cpuTimeUs: 500,
    passedCount: 1,
    failedCount: 0,
  };
}

describe('buildDockerRunArgs', () => {
  it('includes mandatory rootless network-none security flags and limits', () => {
    const args = buildDockerRunArgs({
      image: 'codeforge-worker:latest',
      memoryMb: 256,
      cpus: 1.0,
      pidsLimit: 64,
      extraEnv: { CODEFORGE_TIMEOUT_MS: '10000' },
    });

    expect(args).toContain('--network');
    expect(args[args.indexOf('--network') + 1]).toBe('none');
    expect(args).toContain('--pids-limit');
    expect(args[args.indexOf('--pids-limit') + 1]).toBe('64');
    expect(args).toContain('--memory');
    expect(args[args.indexOf('--memory') + 1]).toBe('256m');
    expect(args).toContain('--memory-swap');
    expect(args[args.indexOf('--memory-swap') + 1]).toBe('256m');
    expect(args).toContain('--init');
    expect(args).toContain('--ipc');
    expect(args[args.indexOf('--ipc') + 1]).toBe('none');
    expect(args).toContain('--tmpfs');
    expect(args).toContain('--cap-drop');
    expect(args[args.indexOf('--cap-drop') + 1]).toBe('ALL');
    expect(args).toContain('--security-opt');
    expect(args[args.indexOf('--security-opt') + 1]).toBe('no-new-privileges');
    expect(args[args.length - 1]).toBe('codeforge-worker:latest');
  });
});

describe('NdjsonProcessWorker', () => {
  const inlineWorkerScript = `
    const readline = require('readline');
    console.log(JSON.stringify({ ready: true, worker: 'fake_ndjson' }));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const req = JSON.parse(line);
      if (req.sessionId === 'hang') return;
      if (req.sessionId === 'bad-json') { console.log('{not-json'); return; }
      if (req.sessionId === 'crash') { process.exit(2); }
      console.log(JSON.stringify({
        status: 'PASSED',
        exitCode: 0,
        stdout: 'ran:' + req.sessionId,
        stderr: '',
        outputTruncated: false,
        peakMemoryKb: 512,
        cpuTimeUs: 100,
        passedCount: 1,
        failedCount: 0
      }));
    });
  `;

  it('waits for ready banner and exchanges valid NDJSON request/response', async () => {
    const child = spawn(process.execPath, ['-e', inlineWorkerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const worker = await NdjsonProcessWorker.attach('w-1', child, 3000);
    try {
      expect(worker.isHealthy()).toBe(true);
      const res = await worker.execute(makeRequest('s-1'), 3000);
      expect(res.status).toBe(ExecutionStatus.PASSED);
      expect(res.stdout).toBe('ran:s-1');
    } finally {
      await worker.dispose();
    }
  });

  it('marks worker unhealthy and rejects on invalid JSON, timeout, or process crash', async () => {
    // 1. Bad JSON
    const c1 = spawn(process.execPath, ['-e', inlineWorkerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const w1 = await NdjsonProcessWorker.attach('w-bad', c1, 3000);
    await expect(w1.execute(makeRequest('bad-json'), 2000)).rejects.toThrow();
    expect(w1.isHealthy()).toBe(false);
    await w1.dispose();

    // 2. Timeout
    const c2 = spawn(process.execPath, ['-e', inlineWorkerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const w2 = await NdjsonProcessWorker.attach('w-hang', c2, 3000);
    await expect(w2.execute(makeRequest('hang'), 100)).rejects.toThrow(/timed out/i);
    expect(w2.isHealthy()).toBe(false);
    await w2.dispose();

    // 3. Unexpected exit
    const c3 = spawn(process.execPath, ['-e', inlineWorkerScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const w3 = await NdjsonProcessWorker.attach('w-crash', c3, 3000);
    await expect(w3.execute(makeRequest('crash'), 2000)).rejects.toThrow();
    expect(w3.isHealthy()).toBe(false);
    await w3.dispose();
  });
});

describe('WorkerPoolService', () => {
  function createFakeFactory(
    behavior?: (workerId: string, req: ExecutionRequest) => Promise<ExecutionResponse>
  ): {
    factory: IWorkerFactory;
    spawned: string[];
    disposed: string[];
    handles: Map<string, IWorkerHandle & { setHealthy: (v: boolean) => void }>;
  } {
    const spawned: string[] = [];
    const disposed: string[] = [];
    const handles = new Map<string, IWorkerHandle & { setHealthy: (v: boolean) => void }>();

    const factory: IWorkerFactory = {
      async spawn(workerId: string) {
        spawned.push(workerId);
        let healthy = true;
        const handle: IWorkerHandle & { setHealthy: (v: boolean) => void } = {
          id: workerId,
          isHealthy: () => healthy,
          setHealthy: (v: boolean) => {
            healthy = v;
          },
          async execute(req: ExecutionRequest) {
            if (!healthy) {
              throw new Error('unhealthy worker');
            }
            if (behavior) {
              return behavior(workerId, req);
            }
            return makeOkResponse(workerId);
          },
          async dispose() {
            healthy = false;
            disposed.push(workerId);
          },
        };
        handles.set(workerId, handle);
        return handle;
      },
    };
    return { factory, spawned, disposed, handles };
  }

  it('pre-warms pool, limits concurrency via semaphore, and queues waiting callers', async () => {
    let active = 0;
    let maxObservedActive = 0;
    const fake = createFakeFactory(async (workerId) => {
      active++;
      maxObservedActive = Math.max(maxObservedActive, active);
      await new Promise((r) => setTimeout(r, 30));
      active--;
      return makeOkResponse(workerId);
    });

    const pool = new WorkerPoolService(fake.factory, {
      poolSize: 2,
      acquireTimeoutMs: 2000,
      executionTimeoutMs: 2000,
    });
    await pool.init();

    expect(pool.getStats().idleCount).toBe(2);
    const results = await Promise.all([
      pool.execute(makeRequest('r1')),
      pool.execute(makeRequest('r2')),
      pool.execute(makeRequest('r3')),
      pool.execute(makeRequest('r4')),
    ]);

    expect(results).toHaveLength(4);
    expect(maxObservedActive).toBe(2);
    expect(pool.getStats().idleCount).toBe(2);
    expect(pool.getStats().busyCount).toBe(0);
    await pool.shutdown();
    expect(fake.disposed).toHaveLength(2);
  });

  it('rejects acquire with ServiceUnavailableError when pool stays saturated past acquireTimeoutMs', async () => {
    const fake = createFakeFactory();
    const pool = new WorkerPoolService(fake.factory, {
      poolSize: 1,
      acquireTimeoutMs: 50,
      executionTimeoutMs: 1000,
    });
    await pool.init();

    const held = await pool.acquire();
    await expect(pool.acquire()).rejects.toThrow(ServiceUnavailableError);
    expect(pool.getStats().queuedCount).toBe(0);

    await pool.release(held);
    expect(pool.getStats().idleCount).toBe(1);
    await pool.shutdown();
  });

  it('replaces unhealthy worker on release and unblocks queued waiters', async () => {
    const fake = createFakeFactory(async (workerId, req) => {
      if (req.sessionId === 'boom') {
        fake.handles.get(workerId)?.setHealthy(false);
        throw new Error('worker crashed');
      }
      return makeOkResponse(workerId);
    });

    const pool = new WorkerPoolService(fake.factory, {
      poolSize: 1,
      acquireTimeoutMs: 1000,
      executionTimeoutMs: 1000,
    });
    await pool.init();
    const initialId = fake.spawned[0];

    const crashPromise = pool.execute(makeRequest('boom'));
    const nextPromise = pool.execute(makeRequest('ok-after-crash'));

    await expect(crashPromise).rejects.toThrow('worker crashed');
    const nextRes = await nextPromise;
    expect(nextRes.status).toBe(ExecutionStatus.PASSED);
    expect(nextRes.stdout).not.toBe(initialId);
    expect(fake.disposed).toContain(initialId);
    expect(pool.getStats().totalReplacements).toBe(1);
    expect(pool.getStats().idleCount).toBe(1);

    await pool.shutdown();
  });

  it('recovers pool capacity after transient replacement failure, enforces maxQueueSize, and supports single-use recycling', async () => {
    let failSpawn = false;
    const fake = createFakeFactory();
    const flakyFactory: IWorkerFactory = {
      async spawn(workerId: string) {
        if (failSpawn) {
          throw new Error('transient docker failure');
        }
        return fake.factory.spawn(workerId);
      },
    };

    const pool = new WorkerPoolService(flakyFactory, {
      poolSize: 1,
      acquireTimeoutMs: 500,
      executionTimeoutMs: 500,
      maxQueueSize: 1,
      recycleAfterExecute: true,
    });
    await pool.init();

    // 1. Single-use recycleAfterExecute disposes healthy worker after execute() and replenishes standby
    const first = await pool.execute(makeRequest('recycle-1'));
    expect(first.status).toBe(ExecutionStatus.PASSED);
    await new Promise((r) => setTimeout(r, 30));
    expect(fake.disposed).toHaveLength(1);
    expect(pool.getStats().idleCount).toBe(1);

    // 2. Transient spawn failure retries with backoff instead of permanently leaking pool capacity
    failSpawn = true;
    const held = await pool.acquire();
    fake.handles.get(held.id)?.setHealthy(false);
    await pool.release(held);
    expect(pool.getStats().idleCount).toBe(0);

    failSpawn = false;
    await new Promise((r) => setTimeout(r, 400));
    expect(pool.getStats().idleCount).toBe(1);

    // 3. maxQueueSize bounds waiter heap growth with immediate 503
    const busy = await pool.acquire();
    const queued1 = pool.acquire();
    await expect(pool.acquire()).rejects.toThrow(/saturated/i);
    await pool.release(busy);
    const q1Handle = await queued1;
    await pool.release(q1Handle);

    await pool.shutdown();
  });

  it('strips API secrets from LocalBinaryWorkerFactory child environment and enables hidden masking', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cf-local-env-'));
    const probePath = path.join(tmpDir, 'probe-worker.js');
    const prevDb = process.env.DATABASE_URL;
    const prevSecret = process.env.AUTH_TOKEN_SECRET;
    process.env.DATABASE_URL = 'postgresql://secret-db-creds';
    process.env.AUTH_TOKEN_SECRET = 'super-secret-signing-key-value';
    try {
      await fs.writeFile(
        probePath,
        `#!${process.execPath}
const hasMaskArg = process.argv.includes('--mask-hidden-output');
console.log(JSON.stringify({ ready: true, worker: 'probe' }));
process.stdin.once('data', () => {
  console.log(JSON.stringify({
    status: 'PASSED',
    exitCode: 0,
    stdout: JSON.stringify({
      hasDb: 'DATABASE_URL' in process.env,
      hasSecret: 'AUTH_TOKEN_SECRET' in process.env,
      hasMaskArg,
      maskEnv: process.env.CODEFORGE_MASK_HIDDEN_OUTPUT
    }),
    stderr: '',
    outputTruncated: false,
    peakMemoryKb: 100,
    cpuTimeUs: 10,
    passedCount: 1,
    failedCount: 0
  }));
});
`,
        { mode: 0o755 }
      );
      const factory = new LocalBinaryWorkerFactory({
        binaryPath: probePath,
        workspacesRoot: '/tmp',
        cgroupRoot: '/tmp',
        startupTimeoutMs: 2000,
        executionTimeoutMs: 2000,
      });
      const worker = await factory.spawn('probe-1');
      try {
        const res = await worker.execute(makeRequest('env-check'), 2000);
        const info = JSON.parse(res.stdout) as {
          hasDb: boolean;
          hasSecret: boolean;
          hasMaskArg: boolean;
          maskEnv: string;
        };
        expect(info.hasDb).toBe(false);
        expect(info.hasSecret).toBe(false);
        expect(info.hasMaskArg).toBe(true);
        expect(info.maskEnv).toBe('true');
      } finally {
        await worker.dispose();
      }
    } finally {
      if (prevDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDb;
      if (prevSecret === undefined) delete process.env.AUTH_TOKEN_SECRET;
      else process.env.AUTH_TOKEN_SECRET = prevSecret;
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
