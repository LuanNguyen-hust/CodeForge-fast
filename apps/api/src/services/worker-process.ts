import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { z } from 'zod';
import {
  ExecutionStatus,
  type ExecutionRequest,
  type ExecutionResponse,
} from '@codeforge/shared-types';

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
  extraEnv?: Record<string, string>;
}

export function buildDockerRunArgs(options: DockerRunArgsOptions): string[] {
  const args: string[] = [
    'run',
    '--rm',
    '-i',
    '--network',
    'none',
    '--pids-limit',
    String(options.pidsLimit),
    '--memory',
    `${options.memoryMb}m`,
    '--cpus',
    String(options.cpus),
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
  ];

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
  peakMemoryKb: z.number().nonnegative(),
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
  private healthy = true;
  private inFlight = false;
  private disposed = false;
  private lineBuffer = '';
  private readonly lineQueue: string[] = [];
  private pendingWaiter: LineWaiter | null = null;
  private stderrTail = '';

  private constructor(id: string, child: ChildProcessWithoutNullStreams) {
    this.id = id;
    this.child = child;
    this.attachListeners();
  }

  static async attach(
    id: string,
    child: ChildProcessWithoutNullStreams,
    startupTimeoutMs: number
  ): Promise<NdjsonProcessWorker> {
    const worker = new NdjsonProcessWorker(id, child);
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

    this.child.stdout.removeAllListeners();
    this.child.stderr.removeAllListeners();
    this.child.removeAllListeners();

    try {
      this.child.stdin.end();
    } catch {
      // Ignore already closed stdin
    }
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }
  }

  private attachListeners(): void {
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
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
      this.stderrTail = (this.stderrTail + chunk).slice(-2048);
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
    } else {
      this.lineQueue.push(line);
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
        if (this.child.exitCode === null && this.child.signalCode === null) {
          this.child.kill('SIGKILL');
        }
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
}

export class DockerWorkerFactory implements IWorkerFactory {
  private readonly cfg: DockerWorkerFactoryConfig;

  constructor(cfg: DockerWorkerFactoryConfig) {
    this.cfg = cfg;
  }

  async spawn(workerId: string): Promise<IWorkerHandle> {
    const args = buildDockerRunArgs({
      image: this.cfg.image,
      memoryMb: this.cfg.memoryMb,
      cpus: this.cfg.cpus,
      pidsLimit: this.cfg.pidsLimit,
      extraEnv: {
        CODEFORGE_TIMEOUT_MS: String(this.cfg.executionTimeoutMs),
        CODEFORGE_MAX_MEMORY_BYTES: String(this.cfg.memoryMb * 1024 * 1024),
        CODEFORGE_MAX_PIDS: String(this.cfg.pidsLimit),
      },
    });
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    return NdjsonProcessWorker.attach(workerId, child, this.cfg.startupTimeoutMs);
  }
}

export interface LocalBinaryWorkerFactoryConfig {
  binaryPath: string;
  workspacesRoot: string;
  cgroupRoot: string;
  startupTimeoutMs: number;
  executionTimeoutMs: number;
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
    ];
    const child = spawn(this.cfg.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        UV_OFFLINE: '1',
        UV_NO_SYNC: '1',
      },
    });
    return NdjsonProcessWorker.attach(workerId, child, this.cfg.startupTimeoutMs);
  }
}
