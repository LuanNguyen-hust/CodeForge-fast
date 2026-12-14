import type { ExecutionRequest, ExecutionResponse } from '@codeforge/shared-types';
import { AppError, ServiceUnavailableError } from '../errors/app-error';
import type { IWorkerFactory, IWorkerHandle } from './worker-process';

export interface WorkerPoolConfig {
  poolSize: number;
  acquireTimeoutMs: number;
  executionTimeoutMs: number;
  maxQueueSize?: number;
  recycleAfterExecute?: boolean;
  transportGraceMs?: number;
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

const DEFAULT_TRANSPORT_GRACE_MS = 5000;

export class WorkerPoolService {
  private readonly factory: IWorkerFactory;
  private readonly config: WorkerPoolConfig;
  private readonly idleHandles: IWorkerHandle[] = [];
  private readonly busyHandles = new Set<IWorkerHandle>();
  private readonly waiters: PoolWaiter[] = [];
  private readonly pendingSpawns = new Set<Promise<void>>();
  private readonly retryTimers = new Set<NodeJS.Timeout>();
  private workerSeq = 0;
  private totalReplacements = 0;
  private initialized = false;
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;

  constructor(factory: IWorkerFactory, config: WorkerPoolConfig) {
    this.factory = factory;
    this.config = config;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    const spawns = Array.from({ length: this.config.poolSize }, () => this.spawnFreshWorker());
    const settled = await Promise.allSettled(spawns);
    const handles: IWorkerHandle[] = [];
    let firstError: unknown = null;
    for (const item of settled) {
      if (item.status === 'fulfilled') {
        handles.push(item.value);
      } else if (firstError === null) {
        firstError = item.reason;
      }
    }

    if (firstError !== null || this.shuttingDown) {
      await Promise.all(handles.map((h) => h.dispose().catch(() => undefined)));
      if (firstError !== null) {
        throw firstError;
      }
      return;
    }

    this.initialized = true;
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
      this.totalReplacements += 1;
      await candidate.dispose().catch(() => undefined);
      this.replaceInBackground();
    }

    const maxQueueSize = this.config.maxQueueSize ?? Math.max(this.config.poolSize * 8, 16);
    if (this.waiters.length >= maxQueueSize) {
      throw new ServiceUnavailableError('Execution queue is saturated, please retry shortly');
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

    if (!this.config.recycleAfterExecute && handle.isHealthy()) {
      this.assignToWaiterOrIdle(handle);
      return;
    }

    if (!handle.isHealthy()) {
      this.totalReplacements += 1;
    }
    await handle.dispose().catch(() => undefined);
    this.replaceInBackground();
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResponse> {
    const handle = await this.acquire();
    const requestTimeoutMs = request.timeoutMs ?? this.config.executionTimeoutMs;
    const transportGraceMs = this.config.transportGraceMs ?? DEFAULT_TRANSPORT_GRACE_MS;
    const effectiveRequest: ExecutionRequest =
      request.timeoutMs !== undefined ? request : { ...request, timeoutMs: requestTimeoutMs };

    try {
      return await handle.execute(effectiveRequest, requestTimeoutMs + transportGraceMs);
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw new ServiceUnavailableError(
        err instanceof Error ? err.message : 'Execution worker failed unexpectedly'
      );
    } finally {
      await this.release(handle);
    }
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.shuttingDown = true;

    this.shutdownPromise = (async () => {
      for (const timer of this.retryTimers) {
        clearTimeout(timer);
      }
      this.retryTimers.clear();

      while (this.waiters.length > 0) {
        const waiter = this.waiters.shift()!;
        clearTimeout(waiter.timer);
        waiter.reject(new ServiceUnavailableError('Worker pool is shutting down'));
      }

      await Promise.allSettled(Array.from(this.pendingSpawns));

      const all = [...this.idleHandles, ...this.busyHandles];
      this.idleHandles.length = 0;
      this.busyHandles.clear();
      await Promise.all(all.map((h) => h.dispose().catch(() => undefined)));
    })();

    return this.shutdownPromise;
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

  private replaceInBackground(attempt = 0): void {
    if (this.shuttingDown) {
      return;
    }

    const p = this.spawnFreshWorker()
      .then(async (fresh) => {
        if (this.shuttingDown) {
          await fresh.dispose().catch(() => undefined);
          return;
        }
        this.assignToWaiterOrIdle(fresh);
      })
      .catch((err) => {
        if (this.shuttingDown) {
          return;
        }
        if (this.waiters.length > 0) {
          const waiter = this.waiters.shift()!;
          clearTimeout(waiter.timer);
          waiter.reject(
            new ServiceUnavailableError(
              `Failed to replace crashed worker: ${err instanceof Error ? err.message : String(err)}`
            )
          );
        }
        // Retry with bounded exponential backoff so pool capacity never permanently shrinks to 0.
        const backoffMs = Math.min(250 * 2 ** Math.min(attempt, 5), 5000);
        const timer = setTimeout(() => {
          this.retryTimers.delete(timer);
          this.replaceInBackground(attempt + 1);
        }, backoffMs);
        timer.unref();
        this.retryTimers.add(timer);
      })
      .finally(() => {
        this.pendingSpawns.delete(p);
      });

    this.pendingSpawns.add(p);
  }
}
