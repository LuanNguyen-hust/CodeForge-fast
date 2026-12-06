import type { ExecutionRequest, ExecutionResponse } from '@codeforge/shared-types';
import { ServiceUnavailableError } from '../errors/app-error';
import type { IWorkerFactory, IWorkerHandle } from './worker-process';

export interface WorkerPoolConfig {
  poolSize: number;
  acquireTimeoutMs: number;
  executionTimeoutMs: number;
}

export interface WorkerPoolStats {
  poolSize: number;
  idleCount: number;
  busyCount: number;
  queuedCount: number;
  totalReplacements: number;
}

interface PoolWaiter {
  resolve: (handle: IWorkerHandle) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class WorkerPoolService {
  private readonly factory: IWorkerFactory;
  private readonly config: WorkerPoolConfig;
  private readonly idleHandles: IWorkerHandle[] = [];
  private readonly busyHandles = new Set<IWorkerHandle>();
  private readonly waiters: PoolWaiter[] = [];
  private workerSeq = 0;
  private totalReplacements = 0;
  private initialized = false;
  private shuttingDown = false;

  constructor(factory: IWorkerFactory, config: WorkerPoolConfig) {
    this.factory = factory;
    this.config = config;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const spawns = Array.from({ length: this.config.poolSize }, () => this.spawnFreshWorker());
    const handles = await Promise.all(spawns);
    if (this.shuttingDown) {
      await Promise.all(handles.map((h) => h.dispose()));
      return;
    }
    for (const handle of handles) {
      this.idleHandles.push(handle);
    }
  }

  async acquire(timeoutMs = this.config.acquireTimeoutMs): Promise<IWorkerHandle> {
    if (this.shuttingDown) {
      throw new ServiceUnavailableError('Worker pool is shutting down');
    }

    while (this.idleHandles.length > 0) {
      const candidate = this.idleHandles.shift()!;
      if (candidate.isHealthy()) {
        this.busyHandles.add(candidate);
        return candidate;
      }
      // Replace unhealthy idle worker immediately before returning.
      this.totalReplacements += 1;
      await candidate.dispose().catch(() => undefined);
      const fresh = await this.spawnFreshWorker();
      this.busyHandles.add(fresh);
      return fresh;
    }

    return new Promise<IWorkerHandle>((resolve, reject) => {
      const waiter: PoolWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(waiter);
          if (idx !== -1) {
            this.waiters.splice(idx, 1);
          }
          reject(new ServiceUnavailableError('All execution workers are currently busy'));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  async release(handle: IWorkerHandle): Promise<void> {
    if (!this.busyHandles.has(handle)) {
      return;
    }
    this.busyHandles.delete(handle);

    if (this.shuttingDown) {
      await handle.dispose().catch(() => undefined);
      return;
    }

    if (handle.isHealthy()) {
      this.assignToWaiterOrIdle(handle);
      return;
    }

    this.totalReplacements += 1;
    await handle.dispose().catch(() => undefined);
    this.replaceInBackground();
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResponse> {
    const handle = await this.acquire();
    try {
      const timeoutMs = request.timeoutMs ?? this.config.executionTimeoutMs;
      return await handle.execute(request, timeoutMs);
    } finally {
      await this.release(handle);
    }
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;

    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(new ServiceUnavailableError('Worker pool is shutting down'));
    }

    const all = [...this.idleHandles, ...this.busyHandles];
    this.idleHandles.length = 0;
    this.busyHandles.clear();
    await Promise.all(all.map((h) => h.dispose().catch(() => undefined)));
  }

  getStats(): WorkerPoolStats {
    return {
      poolSize: this.config.poolSize,
      idleCount: this.idleHandles.length,
      busyCount: this.busyHandles.size,
      queuedCount: this.waiters.length,
      totalReplacements: this.totalReplacements,
    };
  }

  private async spawnFreshWorker(): Promise<IWorkerHandle> {
    const workerId = `worker-${++this.workerSeq}`;
    return this.factory.spawn(workerId);
  }

  private assignToWaiterOrIdle(handle: IWorkerHandle): void {
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      this.busyHandles.add(handle);
      waiter.resolve(handle);
      return;
    }
    this.idleHandles.push(handle);
  }

  private replaceInBackground(): void {
    this.spawnFreshWorker()
      .then(async (fresh) => {
        if (this.shuttingDown) {
          await fresh.dispose().catch(() => undefined);
          return;
        }
        this.assignToWaiterOrIdle(fresh);
      })
      .catch((err) => {
        if (this.waiters.length > 0) {
          const waiter = this.waiters.shift()!;
          clearTimeout(waiter.timer);
          waiter.reject(
            new ServiceUnavailableError(
              `Failed to replace crashed worker: ${err instanceof Error ? err.message : String(err)}`
            )
          );
        }
      });
  }
}
