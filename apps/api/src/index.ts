import { PrismaClient } from '@prisma/client';
import { ExecutionStatus } from '@codeforge/shared-types';

export const prisma = new PrismaClient();

export { ExecutionStatus };
export { buildApp, type AppDependencies } from './app';
export { loadApiConfig, type ApiConfig } from './config/env';
export { HmacAuthVerifier, issueAccessToken, type IAuthVerifier } from './auth/auth-verifier';
export { PrismaChallengeRepository } from './repositories/prisma-challenge-repository';
export {
  PrismaCheckpointRepository,
  InMemoryCheckpointRepository,
  type ICheckpointRepository,
  type CreateCheckpointRecordInput,
  type InMemoryCheckpointRepositoryOptions,
} from './repositories/checkpoint-repository';
export { PrismaSessionRepository } from './repositories/session-repository';
export {
  PrismaTelemetryRepository,
  InMemoryTelemetryRepository,
  type ITelemetryRepository,
} from './repositories/telemetry-repository';
export { FilesystemChallengeFileProvider } from './services/challenge-file-provider';
export {
  CheckpointService,
  computePatchDiffHash,
  summarizeUnifiedDiff,
  type CheckpointServiceConfig,
  type UnifiedDiffSummary,
} from './services/checkpoint-service';
export { TelemetryService } from './services/telemetry-service';
export { TelemetryFlusher } from './services/telemetry_flusher';
export { WorkerPoolService } from './services/worker-pool';
export { DockerWorkerFactory, LocalBinaryWorkerFactory } from './services/worker-process';
export { RedisPatchStore, InMemoryPatchStore } from './stores/patch-store';
export {
  RedisStreamTelemetryQueue,
  InMemoryTelemetryQueue,
  type ITelemetryQueue,
} from './stores/telemetry-queue';
