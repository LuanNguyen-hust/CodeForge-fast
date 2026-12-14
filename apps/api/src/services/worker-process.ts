import crypto from 'node:crypto';
import { execFile as execFileCb, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  ExecutionStatus,
  type ExecutionRequest,
  type ExecutionResponse,
} from '@codeforge/shared-types';

const execFile = promisify(execFileCb);
const MAX_NDJSON_LINE_BYTES = 2 * 1024 * 1024;
const ALLOWED_LOCAL_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'USER',
  'LANG',
  'LC_ALL',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'UV_CACHE_DIR',
  'UV_PYTHON_INSTALL_DIR',
  'CC',
  'CXX',
  'CMAKE_GENERATOR',
] as const;

export interface IWorkerHandle {
  readonly id: string;
  isHealthy(): boolean;
  execute(req: ExecutionRequest, timeoutMs: number): Promise<ExecutionResponse>;
  dispose(): Promise<void>;
}

export interface IWorkerFactory {
  spawn(workerId: string): Promise<IWorkerHandle>;
}

export interface DockerRunArgsOptions {
  image: string;
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  containerName?: string;
  labels?: Record<string, string>;
  extraEnv?: Record<string, string>;
}

export function buildDockerRunArgs(options: DockerRunArgsOptions): string[] {
  const args: string[] = [
    'run',
    '--rm',
    '-i',
    '--init',
    '--network',
    'none',
    '--ipc',
    'none',
    '--pids-limit',
    String(options.pidsLimit),
    '--memory',
    `${options.memoryMb}m`,
    '--memory-swap',
    `${options.memoryMb}m`,
    '--cpus',
    String(options.cpus),
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--ulimit',
    'core=0',
    '--ulimit',
    'fsize=67108864',
    '--ulimit',
    'nofile=256:256',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=64m',
  ];

  if (options.containerName) {
    args.push('--name', options.containerName);
  }

  if (options.labels) {
    for (const [k, v] of Object.entries(options.labels)) {
      if (k && v !== undefined) {
        args.push('--label', `${k}=${v}`);
      }
    }
  }

  if (options.extraEnv) {
    for (const [key, value] of Object.entries(options.extraEnv)) {
      if (key && value !== undefined) {
        args.push('-e', `${key}=${value}`);
      }
    }
  }

  args.push(options.image);
  return args;
}

const AstDiffSummarySchema = z.object({
  modifiedFunctions: z.array(z.string()),
  modifiedClasses: z.array(z.string()),
  complexityDelta: z.number().int(),
  locDelta: z.number().int().optional(),
  bannedViolations: z.array(z.string()),
  sanitizedDiff: z.string(),
});

export const ExecutionResponseSchema: z.ZodType<ExecutionResponse> = z.object({
  status: z.nativeEnum(ExecutionStatus),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  outputTruncated: z.boolean(),
  peakMemoryKb: z.number().int().nonnegative().max(2_147_483_647),
  cpuTimeUs: z.number().nonnegative(),
  passedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  publicPassedCount: z.number().int().nonnegative().optional(),
  publicFailedCount: z.number().int().nonnegative().optional(),
  hiddenPassedCount: z.number().int().nonnegative().optional(),
  hiddenFailedCount: z.number().int().nonnegative().optional(),
  astSummary: AstDiffSummarySchema.optional(),
});

const ReadyBannerSchema = z.object({
  ready: z.literal(true),
  worker: z.string().min(1),
});

interface LineWaiter {
  resolve: (line: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class NdjsonProcessWorker implements IWorkerHandle {
  public readonly id: string;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly onDisposeHook?: () => Promise<void> | void;
  private healthy = true;
  private inFlight = false;
  private disposed = false;
  private lineBuffer = '';
  private readonly lineQueue: string[] = [];
  private pendingWaiter: LineWaiter | null = null;
  private stderrTail = '';

  private constructor(
    id: string,
    child: ChildProcessWithoutNullStreams,
    onDisposeHook?: () => Promise<void> | void
  ) {
    this.id = id;
    this.child = child;
    this.onDisposeHook = onDisposeHook;
    this.attachListeners();
  }

  static async attach(
    id: string,
    child: ChildProcessWithoutNullStreams,
    startupTimeoutMs: number,
    onDisposeHook?: () => Promise<void> | void
  ): Promise<NdjsonProcessWorker> {
    const worker = new NdjsonProcessWorker(id, child, onDisposeHook);
    try {
      const readyLine = await worker.readNextLine(startupTimeoutMs, 'startup');
      const parsed: unknown = JSON.parse(readyLine);
      ReadyBannerSchema.parse(parsed);
      return worker;
    } catch (err) {
      await worker.dispose();
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  isHealthy(): boolean {
    return this.healthy && !this.disposed;
  }

  async execute(req: ExecutionRequest, timeoutMs: number): Promise<ExecutionResponse> {
    if (!this.isHealthy()) {
      throw new Error(`Worker ${this.id} is not healthy`);
    }
    if (this.inFlight) {
      throw new Error(`Worker ${this.id} already has an execution in flight`);
    }
    if (this.lineQueue.length > 0) {
      this.healthy = false;
      throw new Error(`Worker ${this.id} protocol desync: unexpected buffered stdout`);
    }

    this.inFlight = true;
    try {
      const line = `${JSON.stringify(req)}\n`;
      await this.writeLine(line);
      const rawResponse = await this.readNextLine(timeoutMs, 'execution');
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawResponse);
      } catch (err) {
        this.healthy = false;
        throw new Error(`Worker ${this.id} emitted invalid JSON: ${(err as Error).message}`);
      }
      const validated = ExecutionResponseSchema.safeParse(parsedJson);
      if (!validated.success) {
        this.healthy = false;
        throw new Error(`Worker ${this.id} response failed schema validation`);
      }
      return validated.data;
    } finally {
      this.inFlight = false;
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.healthy = false;

    if (this.pendingWaiter) {
      clearTimeout(this.pendingWaiter.timer);
      const waiter = this.pendingWaiter;
      this.pendingWaiter = null;
      waiter.reject(new Error(`Worker ${this.id} disposed`));
    }

    this.lineBuffer = '';
    this.lineQueue.length = 0;
    this.stderrTail = '';

    this.child.stdout.removeAllListeners();
    this.child.stderr.removeAllListeners();
    this.child.removeAllListeners();
    this.child.stdin.removeAllListeners();
    // Keep no-op error handlers so late async EPIPE/stream errors cannot crash the process.
    const noop = () => undefined;
    this.child.on('error', noop);
    this.child.stdin.on('error', noop);

    try {
      this.child.stdin.end();
    } catch {
      // Ignore already closed stdin
    }
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }

    if (this.onDisposeHook) {
      try {
        await this.onDisposeHook();
      } catch {
        // Best-effort external cleanup (e.g. docker rm -f)
      }
    }
  }

  private attachListeners(): void {
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      if (this.disposed) return;
      if (this.lineBuffer.length + chunk.length > MAX_NDJSON_LINE_BYTES) {
        this.failPending(`Worker ${this.id} exceeded max NDJSON frame size (${MAX_NDJSON_LINE_BYTES} bytes)`);
        void this.dispose();
        return;
      }
      this.lineBuffer += chunk;
      let newlineIdx = this.lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = this.lineBuffer.slice(0, newlineIdx).replace(/\r$/, '');
        this.lineBuffer = this.lineBuffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          this.deliverLine(line);
        }
        newlineIdx = this.lineBuffer.indexOf('\n');
      }
    });

    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      if (this.disposed) return;
      this.stderrTail = (this.stderrTail + chunk).slice(-2048);
    });

    this.child.stdin.on('error', (err) => {
      this.failPending(`Worker ${this.id} stdin error: ${err.message}`);
    });

    this.child.on('error', (err) => {
      this.failPending(`Worker ${this.id} process error: ${err.message}`);
    });

    this.child.on('exit', (code, signal) => {
      const detail = this.stderrTail ? ` (${this.stderrTail.trim()})` : '';
      this.failPending(
        `Worker ${this.id} exited unexpectedly (code=${code}, signal=${signal})${detail}`
      );
    });
  }

  private deliverLine(line: string): void {
    if (this.pendingWaiter) {
      const waiter = this.pendingWaiter;
      this.pendingWaiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(line);
    } else if (this.lineQueue.length < 32) {
      this.lineQueue.push(line);
    } else {
      this.failPending(`Worker ${this.id} overflowed unsolicited stdout line queue`);
      void this.dispose();
    }
  }

  private failPending(reason: string): void {
    this.healthy = false;
    if (this.pendingWaiter) {
      const waiter = this.pendingWaiter;
      this.pendingWaiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
  }

  private writeLine(payload: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.child.stdin.writable) {
        this.healthy = false;
        reject(new Error(`Worker ${this.id} stdin is not writable`));
        return;
      }
      this.child.stdin.write(payload, 'utf8', (err) => {
        if (err) {
          this.healthy = false;
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  private readNextLine(timeoutMs: number, phase: 'startup' | 'execution'): Promise<string> {
    if (this.lineQueue.length > 0) {
      const next = this.lineQueue.shift()!;
      return Promise.resolve(next);
    }
    if (!this.healthy || this.disposed) {
      return Promise.reject(new Error(`Worker ${this.id} terminated before ${phase} response`));
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingWaiter) {
          this.pendingWaiter = null;
        }
        this.healthy = false;
        void this.dispose();
        reject(new Error(`Worker ${this.id} ${phase} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pendingWaiter = { resolve, reject, timer };
    });
  }
}

export interface DockerWorkerFactoryConfig {
  image: string;
  memoryMb: number;
  cpus: number;
  pidsLimit: number;
  startupTimeoutMs: number;
  executionTimeoutMs: number;
  instanceId?: string;
}

export class DockerWorkerFactory implements IWorkerFactory {
  private readonly cfg: DockerWorkerFactoryConfig;
  private readonly instanceId: string;

  constructor(cfg: DockerWorkerFactoryConfig) {
    this.cfg = cfg;
    this.instanceId = cfg.instanceId ?? crypto.randomUUID().slice(0, 8);
  }

  async spawn(workerId: string): Promise<IWorkerHandle> {
    const safeWorkerId = workerId.replace(/[^a-zA-Z0-9_.-]/g, '-');
    const containerName = `codeforge-w-${this.instanceId}-${safeWorkerId}`;
    const args = buildDockerRunArgs({
      image: this.cfg.image,
      memoryMb: this.cfg.memoryMb,
      cpus: this.cfg.cpus,
      pidsLimit: this.cfg.pidsLimit,
      containerName,
      labels: {
        'codeforge.managed': 'true',
        'codeforge.instance': this.instanceId,
      },
      extraEnv: {
        CODEFORGE_TIMEOUT_MS: String(this.cfg.executionTimeoutMs),
        CODEFORGE_MAX_MEMORY_BYTES: String(this.cfg.memoryMb * 1024 * 1024),
        CODEFORGE_MAX_PIDS: String(this.cfg.pidsLimit),
        CODEFORGE_MASK_HIDDEN_OUTPUT: 'true',
      },
    });
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    return NdjsonProcessWorker.attach(workerId, child, this.cfg.startupTimeoutMs, async () => {
      await execFile('docker', ['rm', '-f', containerName], { timeout: 5000 }).catch(() => undefined);
    });
  }

  static async reapManagedContainers(): Promise<void> {
    try {
      const { stdout } = await execFile(
        'docker',
        ['ps', '-aq', '--filter', 'label=codeforge.managed=true'],
        { timeout: 5000 }
      );
      const ids = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (ids.length > 0) {
        await execFile('docker', ['rm', '-f', ...ids], { timeout: 10000 }).catch(() => undefined);
      }
    } catch {
      // Ignore if docker daemon is unreachable
    }
  }
}

export interface LocalBinaryWorkerFactoryConfig {
  binaryPath: string;
  workspacesRoot: string;
  cgroupRoot: string;
  startupTimeoutMs: number;
  executionTimeoutMs: number;
}

function buildSanitizedLocalEnv(): Record<string, string> {
  const safeEnv: Record<string, string> = {
    UV_OFFLINE: '1',
    UV_NO_SYNC: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    CODEFORGE_MASK_HIDDEN_OUTPUT: 'true',
  };
  for (const key of ALLOWED_LOCAL_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined) {
      safeEnv[key] = val;
    }
  }
  return safeEnv;
}

export class LocalBinaryWorkerFactory implements IWorkerFactory {
  private readonly cfg: LocalBinaryWorkerFactoryConfig;

  constructor(cfg: LocalBinaryWorkerFactoryConfig) {
    this.cfg = cfg;
  }

  async spawn(workerId: string): Promise<IWorkerHandle> {
    const args = [
      '--workspaces-root',
      this.cfg.workspacesRoot,
      '--cgroup-root',
      this.cfg.cgroupRoot,
      '--timeout-ms',
      String(this.cfg.executionTimeoutMs),
      '--mask-hidden-output',
    ];
    const child = spawn(this.cfg.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      env: buildSanitizedLocalEnv(),
    });
    return NdjsonProcessWorker.attach(workerId, child, this.cfg.startupTimeoutMs, () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Process group may already have exited
        }
      }
    });
  }
}
