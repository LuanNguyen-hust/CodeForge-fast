import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { HmacAuthVerifier } from './auth/auth-verifier';
import { loadApiConfig } from './config/env';
import { PrismaChallengeRepository } from './repositories/prisma-challenge-repository';
import { PrismaSessionRepository } from './repositories/session-repository';
import { FilesystemChallengeFileProvider } from './services/challenge-file-provider';
import { WorkerPoolService } from './services/worker-pool';
import {
  DockerWorkerFactory,
  LocalBinaryWorkerFactory,
  type IWorkerFactory,
} from './services/worker-process';
import { RedisPatchStore } from './stores/patch-store';
import { buildApp } from './app';

async function main(): Promise<void> {
  const config = loadApiConfig(process.env);
  const prisma = new PrismaClient();
  const redis = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    connectTimeout: 2000,
    commandTimeout: 3000,
  });
  redis.on('error', (err) => {
    console.error('Redis client error:', err.message);
  });

  if (config.workerRuntime === 'docker') {
    await DockerWorkerFactory.reapManagedContainers();
  }

  const workerFactory: IWorkerFactory =
    config.workerRuntime === 'docker'
      ? new DockerWorkerFactory({
          image: config.workerDockerImage,
          memoryMb: config.workerMemoryMb,
          cpus: config.workerCpus,
          pidsLimit: config.workerPidsLimit,
          startupTimeoutMs: config.workerStartupTimeoutMs,
          executionTimeoutMs: config.workerExecutionTimeoutMs,
        })
      : new LocalBinaryWorkerFactory({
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
    recycleAfterExecute: config.workerRuntime === 'docker',
  });

  await prisma.$connect();
  await workerPool.init();

  const app = buildApp({
    config,
    authVerifier: new HmacAuthVerifier({
      secret: config.authTokenSecret,
      allowDevUserHeader: config.allowDevUserHeader,
    }),
    challengeRepo: new PrismaChallengeRepository(prisma),
    sessionRepo: new PrismaSessionRepository(prisma),
    patchStore: new RedisPatchStore(redis, {
      keyPrefix: config.patchKeyPrefix,
      defaultTtlSeconds: config.patchTtlSeconds,
      maxPatchBytes: config.maxPatchBytes,
    }),
    fileProvider: new FilesystemChallengeFileProvider(config.challengesRoot),
    workerPool,
    checkDatabaseHealth: async () => {
      await prisma.$queryRaw`SELECT 1`;
      return true;
    },
    enableLogging: config.nodeEnv !== 'test',
  });

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (signal: string): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      const hardTimeout = setTimeout(() => {
        console.error(`Forced exit after shutdown timeout on ${signal}`);
        process.exit(1);
      }, 15_000);
      hardTimeout.unref();

      app.log.info(`Shutting down on ${signal}`);
      await app.close().catch((err) => console.error('Error closing Fastify app:', err));
      await workerPool.shutdown().catch((err) => console.error('Error shutting down worker pool:', err));
      await redis.quit().catch(() => redis.disconnect());
      await prisma.$disconnect().catch((err) => console.error('Error disconnecting Prisma:', err));
      clearTimeout(hardTimeout);
      process.exit(0);
    })();
    return shutdownPromise;
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: config.host });
}

if (typeof require !== 'undefined' && require.main === module) {
  main().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
