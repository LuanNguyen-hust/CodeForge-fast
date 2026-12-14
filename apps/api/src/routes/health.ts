import type { FastifyInstance } from 'fastify';
import type { WorkerPoolService } from '../services/worker-pool';
import type { IPatchStore } from '../stores/patch-store';

export interface HealthRouteDeps {
  patchStore: IPatchStore;
  workerPool: WorkerPoolService;
  checkDatabaseHealth: () => Promise<boolean>;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  deps: HealthRouteDeps
): Promise<void> {
  app.get('/health', async (_request, reply) => {
    const [dbOk, redisOk] = await Promise.all([
      deps.checkDatabaseHealth().catch(() => false),
      deps.patchStore.ping().catch(() => false),
    ]);
    const poolStats = deps.workerPool.getStats();
    const poolHealthy = poolStats.poolSize === 0 || poolStats.idleCount + poolStats.busyCount > 0;
    const healthy = dbOk && redisOk && poolHealthy;

    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      database: dbOk ? 'ok' : 'down',
      redis: redisOk ? 'ok' : 'down',
      workerPool: poolStats,
    });
  });
}
