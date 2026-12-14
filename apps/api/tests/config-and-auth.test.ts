import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config/env';
import { HmacAuthVerifier, issueAccessToken } from '../src/auth/auth-verifier';
import {
  AppError,
  ConflictError,
  NotFoundError,
  PayloadTooLargeError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../src/errors/app-error';

const VALID_UUID = '11111111-2222-4333-8444-555555555555';
const SECRET = 'test-secret-with-at-least-thirty-two-bytes-1234';

describe('loadApiConfig', () => {
  it('loads defaults and parses typed overrides cleanly', () => {
    const cfg = loadApiConfig({
      NODE_ENV: 'test',
      PORT: '4010',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
      REDIS_URL: 'redis://localhost:6380',
      CHALLENGES_ROOT: '/tmp/challenges',
      CORS_ORIGINS: 'http://localhost:3000, https://codeforge.example.com',
      AUTH_TOKEN_SECRET: SECRET,
      ALLOW_DEV_USER_HEADER: 'false',
      PATCH_TTL_SECONDS: '3600',
      MAX_PATCH_BYTES: '131072',
      WORKER_RUNTIME: 'local',
      WORKER_POOL_SIZE: '4',
      WORKER_EXECUTION_TIMEOUT_MS: '12000',
    });

    expect(cfg.port).toBe(4010);
    expect(cfg.corsOrigins).toEqual(['http://localhost:3000', 'https://codeforge.example.com']);
    expect(cfg.allowDevUserHeader).toBe(false);
    expect(cfg.patchTtlSeconds).toBe(3600);
    expect(cfg.maxPatchBytes).toBe(131072);
    expect(cfg.workerRuntime).toBe('local');
    expect(cfg.workerPoolSize).toBe(4);
    expect(cfg.workerExecutionTimeoutMs).toBe(12000);
  });

  it('rejects insecure configuration in production', () => {
    expect(() =>
      loadApiConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        REDIS_URL: 'redis://localhost:6379',
        AUTH_TOKEN_SECRET: 'short',
      })
    ).toThrow();

    expect(() =>
      loadApiConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        REDIS_URL: 'redis://localhost:6379',
        AUTH_TOKEN_SECRET: SECRET,
        ALLOW_DEV_USER_HEADER: 'true',
      })
    ).toThrow();

    expect(() =>
      loadApiConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        REDIS_URL: 'redis://localhost:6379',
        AUTH_TOKEN_SECRET: SECRET,
        ALLOW_DEV_USER_HEADER: 'false',
        WORKER_RUNTIME: 'local',
      })
    ).toThrow();

    expect(() =>
      loadApiConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        WORKER_DOCKER_IMAGE: '--privileged',
      })
    ).toThrow();
  });

  it('rejects missing DATABASE_URL or invalid numeric bounds', () => {
    expect(() =>
      loadApiConfig({
        NODE_ENV: 'development',
        REDIS_URL: 'redis://localhost:6379',
      })
    ).toThrow();

    expect(() =>
      loadApiConfig({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
        WORKER_POOL_SIZE: '0',
      })
    ).toThrow();
  });
});

describe('AppError hierarchy', () => {
  it('maps domain error classes to expected HTTP status codes', () => {
    expect(new ValidationError('bad').statusCode).toBe(400);
    expect(new UnauthorizedError('unauth').statusCode).toBe(401);
    expect(new NotFoundError('missing').statusCode).toBe(404);
    expect(new ConflictError('dup').statusCode).toBe(409);
    expect(new PayloadTooLargeError('big').statusCode).toBe(413);
    expect(new ServiceUnavailableError('busy').statusCode).toBe(503);
    expect(new ValidationError('bad')).toBeInstanceOf(AppError);
  });
});

describe('HmacAuthVerifier', () => {
  it('issues and verifies valid Bearer tokens', () => {
    const verifier = new HmacAuthVerifier({
      secret: SECRET,
      allowDevUserHeader: false,
    });
    const token = issueAccessToken(VALID_UUID, SECRET, 300);
    const user = verifier.verify({ authorization: `Bearer ${token}` });
    expect(user.userId).toBe(VALID_UUID);
  });

  it('rejects missing auth, malformed tokens, tampered signatures, expired tokens, and non-UUID subjects', () => {
    const verifier = new HmacAuthVerifier({
      secret: SECRET,
      allowDevUserHeader: false,
    });

    expect(() => verifier.verify({})).toThrow(UnauthorizedError);
    expect(() => verifier.verify({ authorization: 'Basic abc' })).toThrow(UnauthorizedError);
    expect(() => verifier.verify({ authorization: 'Bearer invalid' })).toThrow(UnauthorizedError);

    const token = issueAccessToken(VALID_UUID, SECRET, 300);
    const [payloadB64, sigB64] = token.split('.');
    const tamperedSig = `${sigB64.slice(0, -1)}${sigB64.endsWith('A') ? 'B' : 'A'}`;
    expect(() => verifier.verify({ authorization: `Bearer ${payloadB64}.${tamperedSig}` })).toThrow(
      UnauthorizedError
    );

    const expired = issueAccessToken(VALID_UUID, SECRET, -10);
    expect(() => verifier.verify({ authorization: `Bearer ${expired}` })).toThrow(UnauthorizedError);

    const badSub = issueAccessToken('not-a-uuid', SECRET, 300);
    expect(() => verifier.verify({ authorization: `Bearer ${badSub}` })).toThrow(UnauthorizedError);
  });

  it('accepts x-user-id header only when allowDevUserHeader is enabled and UUID is valid', () => {
    const devVerifier = new HmacAuthVerifier({
      secret: SECRET,
      allowDevUserHeader: true,
    });
    expect(devVerifier.verify({ 'x-user-id': VALID_UUID }).userId).toBe(VALID_UUID);
    expect(() => devVerifier.verify({ 'x-user-id': 'bad-id' })).toThrow(UnauthorizedError);

    const strictVerifier = new HmacAuthVerifier({
      secret: SECRET,
      allowDevUserHeader: false,
    });
    expect(() => strictVerifier.verify({ 'x-user-id': VALID_UUID })).toThrow(UnauthorizedError);
  });
});
