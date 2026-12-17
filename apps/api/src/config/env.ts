import path from 'node:path';
import { z } from 'zod';

const BooleanFlagSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val, ctx) => {
    if (val === undefined) return undefined;
    if (typeof val === 'boolean') return val;
    const norm = val.trim().toLowerCase();
    if (norm === 'true' || norm === '1' || norm === 'yes') return true;
    if (norm === 'false' || norm === '0' || norm === 'no') return false;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Invalid boolean value: ${val}` });
    return z.NEVER;
  });

const RawEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    HOST: z.string().min(1).default('0.0.0.0'),
    TRUST_PROXY: BooleanFlagSchema,
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
    CHALLENGES_ROOT: z
      .string()
      .min(1)
      .default(path.resolve(__dirname, '../../../../challenges')),
    CORS_ORIGINS: z.string().default('http://localhost:3000'),
    AUTH_TOKEN_SECRET: z
      .string()
      .min(1)
      .default('dev-only-insecure-secret-change-in-prod-32chars'),
    ALLOW_DEV_USER_HEADER: BooleanFlagSchema,
    AUTH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(3600),
    PATCH_KEY_PREFIX: z.string().min(1).default('session:'),
    PATCH_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
    MAX_PATCH_BYTES: z.coerce.number().int().min(1024).max(10_485_760).default(262_144),
    WORKER_RUNTIME: z.enum(['docker', 'local']).default('docker'),
    WORKER_DOCKER_IMAGE: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,254}$/, 'Invalid WORKER_DOCKER_IMAGE')
      .default('codeforge-worker:latest'),
    WORKER_BINARY_PATH: z
      .string()
      .min(1)
      .default(path.resolve(__dirname, '../../../../services/cpp-worker/build/worker_daemon')),
    WORKER_WORKSPACES_ROOT: z.string().min(1).default('/workspaces'),
    WORKER_CGROUP_ROOT: z.string().min(1).default('/sys/fs/cgroup/codeforge'),
    WORKER_POOL_SIZE: z.coerce.number().int().min(1).max(64).default(2),
    WORKER_ACQUIRE_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
    WORKER_STARTUP_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(10_000),
    WORKER_EXECUTION_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(25_000),
    WORKER_MEMORY_MB: z.coerce.number().int().min(64).max(4096).default(512),
    WORKER_CPUS: z.coerce.number().positive().max(16).default(1.0),
    WORKER_PIDS_LIMIT: z.coerce.number().int().min(8).max(1024).default(96),
    RUN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
    RUN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    SUBMIT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
    SUBMIT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    TELEMETRY_STREAM_KEY: z.string().min(1).default('telemetry:events'),
    TELEMETRY_DLQ_STREAM_KEY: z.string().min(1).default('telemetry:dlq'),
    TELEMETRY_CONSUMER_GROUP: z.string().min(1).default('telemetry-flushers'),
    TELEMETRY_STREAM_MAX_LEN: z.coerce.number().int().min(100).max(5_000_000).default(100_000),
    TELEMETRY_FLUSH_BATCH_SIZE: z.coerce.number().int().min(1).max(5000).default(500),
    TELEMETRY_FLUSH_INTERVAL_MS: z.coerce.number().int().min(50).max(60_000).default(1000),
    TELEMETRY_MAX_DELIVERIES: z.coerce.number().int().min(1).max(20).default(3),
    TELEMETRY_CLAIM_IDLE_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
    TELEMETRY_MAX_EVENTS_PER_REQUEST: z.coerce.number().int().min(1).max(500).default(100),
    TELEMETRY_MAX_BATCH_BYTES: z.coerce.number().int().min(1024).max(1_048_576).default(65_536),
  })
  .superRefine((data, ctx) => {
    const allowDev = data.ALLOW_DEV_USER_HEADER ?? data.NODE_ENV !== 'production';
    if (data.NODE_ENV === 'production') {
      if (allowDev) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ALLOW_DEV_USER_HEADER'],
          message: 'ALLOW_DEV_USER_HEADER must be false in production',
        });
      }
      if (
        data.AUTH_TOKEN_SECRET.length < 32 ||
        data.AUTH_TOKEN_SECRET.includes('dev-only-insecure')
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['AUTH_TOKEN_SECRET'],
          message: 'AUTH_TOKEN_SECRET must be a strong >=32 char secret in production',
        });
      }
      if (data.WORKER_RUNTIME === 'local') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['WORKER_RUNTIME'],
          message: 'WORKER_RUNTIME=local is forbidden in production; use docker',
        });
      }
    }
  });

export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  trustProxy: boolean;
  databaseUrl: string;
  redisUrl: string;
  challengesRoot: string;
  corsOrigins: string[];
  authTokenSecret: string;
  allowDevUserHeader: boolean;
  authTokenTtlSeconds: number;
  patchKeyPrefix: string;
  patchTtlSeconds: number;
  maxPatchBytes: number;
  workerRuntime: 'docker' | 'local';
  workerDockerImage: string;
  workerBinaryPath: string;
  workerWorkspacesRoot: string;
  workerCgroupRoot: string;
  workerPoolSize: number;
  workerAcquireTimeoutMs: number;
  workerStartupTimeoutMs: number;
  workerExecutionTimeoutMs: number;
  workerMemoryMb: number;
  workerCpus: number;
  workerPidsLimit: number;
  runRateLimitMax: number;
  runRateLimitWindowMs: number;
  submitRateLimitMax: number;
  submitRateLimitWindowMs: number;
  telemetryStreamKey: string;
  telemetryDlqStreamKey: string;
  telemetryConsumerGroup: string;
  telemetryStreamMaxLen: number;
  telemetryFlushBatchSize: number;
  telemetryFlushIntervalMs: number;
  telemetryMaxDeliveries: number;
  telemetryClaimIdleMs: number;
  telemetryMaxEventsPerRequest: number;
  telemetryMaxBatchBytes: number;
}

export function loadApiConfig(rawEnv: Record<string, string | undefined> = process.env): ApiConfig {
  const parsed = RawEnvSchema.parse(rawEnv);
  const corsOrigins = parsed.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    host: parsed.HOST,
    trustProxy: parsed.TRUST_PROXY ?? false,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    challengesRoot: path.resolve(parsed.CHALLENGES_ROOT),
    corsOrigins,
    authTokenSecret: parsed.AUTH_TOKEN_SECRET,
    allowDevUserHeader: parsed.ALLOW_DEV_USER_HEADER ?? parsed.NODE_ENV !== 'production',
    authTokenTtlSeconds: parsed.AUTH_TOKEN_TTL_SECONDS,
    patchKeyPrefix: parsed.PATCH_KEY_PREFIX,
    patchTtlSeconds: parsed.PATCH_TTL_SECONDS,
    maxPatchBytes: parsed.MAX_PATCH_BYTES,
    workerRuntime: parsed.WORKER_RUNTIME,
    workerDockerImage: parsed.WORKER_DOCKER_IMAGE,
    workerBinaryPath: path.resolve(parsed.WORKER_BINARY_PATH),
    workerWorkspacesRoot: path.resolve(parsed.WORKER_WORKSPACES_ROOT),
    workerCgroupRoot: parsed.WORKER_CGROUP_ROOT,
    workerPoolSize: parsed.WORKER_POOL_SIZE,
    workerAcquireTimeoutMs: parsed.WORKER_ACQUIRE_TIMEOUT_MS,
    workerStartupTimeoutMs: parsed.WORKER_STARTUP_TIMEOUT_MS,
    workerExecutionTimeoutMs: parsed.WORKER_EXECUTION_TIMEOUT_MS,
    workerMemoryMb: parsed.WORKER_MEMORY_MB,
    workerCpus: parsed.WORKER_CPUS,
    workerPidsLimit: parsed.WORKER_PIDS_LIMIT,
    runRateLimitMax: parsed.RUN_RATE_LIMIT_MAX,
    runRateLimitWindowMs: parsed.RUN_RATE_LIMIT_WINDOW_MS,
    submitRateLimitMax: parsed.SUBMIT_RATE_LIMIT_MAX,
    submitRateLimitWindowMs: parsed.SUBMIT_RATE_LIMIT_WINDOW_MS,
    telemetryStreamKey: parsed.TELEMETRY_STREAM_KEY,
    telemetryDlqStreamKey: parsed.TELEMETRY_DLQ_STREAM_KEY,
    telemetryConsumerGroup: parsed.TELEMETRY_CONSUMER_GROUP,
    telemetryStreamMaxLen: parsed.TELEMETRY_STREAM_MAX_LEN,
    telemetryFlushBatchSize: parsed.TELEMETRY_FLUSH_BATCH_SIZE,
    telemetryFlushIntervalMs: parsed.TELEMETRY_FLUSH_INTERVAL_MS,
    telemetryMaxDeliveries: parsed.TELEMETRY_MAX_DELIVERIES,
    telemetryClaimIdleMs: parsed.TELEMETRY_CLAIM_IDLE_MS,
    telemetryMaxEventsPerRequest: parsed.TELEMETRY_MAX_EVENTS_PER_REQUEST,
    telemetryMaxBatchBytes: parsed.TELEMETRY_MAX_BATCH_BYTES,
  };
}
