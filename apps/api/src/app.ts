import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import type { IAuthVerifier } from './auth/auth-verifier';
import type { ApiConfig } from './config/env';
import { AppError } from './errors/app-error';
import type { IChallengeRepository } from './repositories/challenge-repository';
import {
  InMemoryCheckpointRepository,
  type ICheckpointRepository,
} from './repositories/checkpoint-repository';
import type { ISessionRepository } from './repositories/session-repository';
import {
  InMemoryTelemetryRepository,
  type ITelemetryRepository,
} from './repositories/telemetry-repository';
import { registerChallengeRoutes } from './routes/challenges';
import { registerCheckpointRoutes } from './routes/checkpoints';
import { registerHealthRoutes } from './routes/health';
import { registerSessionRoutes } from './routes/sessions';
import { registerTelemetryRoutes } from './routes/telemetry';
import type { IChallengeFileProvider } from './services/challenge-file-provider';
import { ChallengeService } from './services/challenge-service';
import { CheckpointService } from './services/checkpoint-service';
import { ExecutionService } from './services/execution-service';
import { SessionService } from './services/session-service';
import { TelemetryService } from './services/telemetry-service';
import { TelemetryFlusher } from './services/telemetry_flusher';
import type { WorkerPoolService } from './services/worker-pool';
import type { IPatchStore } from './stores/patch-store';
import {
  InMemoryTelemetryQueue,
  type ITelemetryQueue,
} from './stores/telemetry-queue';

export interface AppDependencies {
  config: ApiConfig;
  authVerifier: IAuthVerifier;
  challengeRepo: IChallengeRepository;
  sessionRepo: ISessionRepository;
  patchStore: IPatchStore;
  fileProvider: IChallengeFileProvider;
  workerPool: WorkerPoolService;
  checkDatabaseHealth: () => Promise<boolean>;
  telemetryQueue?: ITelemetryQueue;
  telemetryRepo?: ITelemetryRepository;
  telemetryFlusher?: TelemetryFlusher;
  checkpointRepo?: ICheckpointRepository;
  enableLogging?: boolean;
}

export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = Fastify({
    trustProxy: deps.config.trustProxy,
    logger: deps.enableLogging
      ? {
          redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-user-id"]'],
        }
      : false,
    bodyLimit: 65_536,
  });

  app.register(cors, {
    origin: deps.config.corsOrigins.length > 0 ? deps.config.corsOrigins : false,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: deps.config.allowDevUserHeader
      ? ['Content-Type', 'Authorization', 'X-User-Id']
      : ['Content-Type', 'Authorization'],
    exposedHeaders: ['Retry-After'],
  });

  app.register(rateLimit, {
    global: true,
    max: Math.max(deps.config.runRateLimitMax * 2, 300),
    timeWindow: 60_000,
    keyGenerator: (request) => {
      try {
        return `user:${deps.authVerifier.verify(request.headers).userId}`;
      } catch {
        return `ip:${request.ip}`;
      }
    },
  });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: error.code,
        message: error.message,
      });
    }

    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        message: error.issues.map((i) => i.message).join('; '),
      });
    }

    const maybeFastify = error as FastifyError;
    if (maybeFastify.statusCode === 429) {
      return reply.code(429).send({
        error: 'RATE_LIMITED',
        message: 'Too many requests, please retry later',
      });
    }

    if (maybeFastify.statusCode && maybeFastify.statusCode >= 400 && maybeFastify.statusCode < 500) {
      return reply.code(maybeFastify.statusCode).send({
        error: maybeFastify.code ?? 'BAD_REQUEST',
        message: maybeFastify.message,
      });
    }

    request.log.error({ err: error }, 'Unhandled API error');
    return reply.code(500).send({
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
    });
  });

  const telemetryQueue =
    deps.telemetryQueue ??
    new InMemoryTelemetryQueue({ maxLen: deps.config.telemetryStreamMaxLen });
  const telemetryRepo = deps.telemetryRepo ?? new InMemoryTelemetryRepository();
  const telemetryFlusher =
    deps.telemetryFlusher ??
    new TelemetryFlusher(telemetryQueue, telemetryRepo, {
      batchSize: deps.config.telemetryFlushBatchSize,
      flushIntervalMs: deps.config.telemetryFlushIntervalMs,
      maxDeliveries: deps.config.telemetryMaxDeliveries,
      claimIdleMs: deps.config.telemetryClaimIdleMs,
    });
  const telemetryService = new TelemetryService(
    deps.sessionRepo,
    telemetryQueue,
    telemetryRepo,
    {
      telemetryMaxEventsPerRequest: deps.config.telemetryMaxEventsPerRequest,
      telemetryMaxBatchBytes: deps.config.telemetryMaxBatchBytes,
    }
  );

  const checkpointRepo = deps.checkpointRepo ?? new InMemoryCheckpointRepository();
  const checkpointService = new CheckpointService(
    deps.sessionRepo,
    deps.patchStore,
    checkpointRepo,
    telemetryRepo,
    telemetryService,
    {
      maxPatchBytes: deps.config.maxPatchBytes,
    }
  );

  const challengeService = new ChallengeService(deps.challengeRepo, deps.fileProvider);
  const sessionService = new SessionService(deps.challengeRepo, deps.sessionRepo, deps.patchStore);
  const executionService = new ExecutionService(
    deps.sessionRepo,
    deps.challengeRepo,
    deps.patchStore,
    deps.workerPool,
    telemetryService,
    telemetryFlusher,
    checkpointRepo
  );

  app.register(async (instance) => {
    await registerHealthRoutes(instance, {
      patchStore: deps.patchStore,
      workerPool: deps.workerPool,
      checkDatabaseHealth: deps.checkDatabaseHealth,
    });
    await registerChallengeRoutes(instance, challengeService);
    await registerSessionRoutes(instance, {
      config: deps.config,
      authVerifier: deps.authVerifier,
      sessionService,
      executionService,
    });
    await registerCheckpointRoutes(instance, {
      config: deps.config,
      authVerifier: deps.authVerifier,
      checkpointService,
    });
    await registerTelemetryRoutes(instance, {
      config: deps.config,
      authVerifier: deps.authVerifier,
      telemetryService,
    });
  });

  return app;
}
