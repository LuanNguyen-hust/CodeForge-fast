import { PayloadTooLargeError, ServiceUnavailableError } from '../errors/app-error';

export interface PatchStoreOptions {
  keyPrefix: string;
  defaultTtlSeconds: number;
  maxPatchBytes: number;
}

export interface IPatchStore {
  initPatch(sessionId: string, ttlSeconds?: number): Promise<void>;
  savePatch(
    sessionId: string,
    gitPatch: string,
    ttlSeconds?: number
  ): Promise<{ bytes: number }>;
  getPatch(sessionId: string): Promise<string | null>;
  deletePatch(sessionId: string): Promise<void>;
  ping(): Promise<boolean>;
}

export interface RedisClientLike {
  set(key: string, value: string, expiryMode: 'EX', ttl: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
  ping(): Promise<string>;
}

function validateAndMeasurePatch(gitPatch: string, maxPatchBytes: number): number {
  const bytes = Buffer.byteLength(gitPatch, 'utf8');
  if (bytes > maxPatchBytes) {
    throw new PayloadTooLargeError(
      `Patch size (${bytes} bytes) exceeds limit of ${maxPatchBytes} bytes`
    );
  }
  return bytes;
}

export class RedisPatchStore implements IPatchStore {
  private readonly redis: RedisClientLike;
  private readonly options: PatchStoreOptions;

  constructor(redis: RedisClientLike, options: PatchStoreOptions) {
    this.redis = redis;
    this.options = options;
  }

  private keyFor(sessionId: string): string {
    return `${this.options.keyPrefix}${sessionId}:patch`;
  }

  async initPatch(sessionId: string, ttlSeconds?: number): Promise<void> {
    const ttl = ttlSeconds ?? this.options.defaultTtlSeconds;
    try {
      await this.redis.set(this.keyFor(sessionId), '', 'EX', ttl);
    } catch {
      throw new ServiceUnavailableError('Patch store unavailable');
    }
  }

  async savePatch(
    sessionId: string,
    gitPatch: string,
    ttlSeconds?: number
  ): Promise<{ bytes: number }> {
    const bytes = validateAndMeasurePatch(gitPatch, this.options.maxPatchBytes);
    const ttl = ttlSeconds ?? this.options.defaultTtlSeconds;
    try {
      await this.redis.set(this.keyFor(sessionId), gitPatch, 'EX', ttl);
    } catch {
      throw new ServiceUnavailableError('Patch store unavailable');
    }
    return { bytes };
  }

  async getPatch(sessionId: string): Promise<string | null> {
    try {
      return await this.redis.get(this.keyFor(sessionId));
    } catch {
      throw new ServiceUnavailableError('Patch store unavailable');
    }
  }

  async deletePatch(sessionId: string): Promise<void> {
    try {
      await this.redis.del(this.keyFor(sessionId));
    } catch {
      throw new ServiceUnavailableError('Patch store unavailable');
    }
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.redis.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }
}

export class InMemoryPatchStore implements IPatchStore {
  private readonly options: PatchStoreOptions;
  private readonly store = new Map<string, string>();

  constructor(options: PatchStoreOptions) {
    this.options = options;
  }

  private keyFor(sessionId: string): string {
    return `${this.options.keyPrefix}${sessionId}:patch`;
  }

  async initPatch(sessionId: string): Promise<void> {
    this.store.set(this.keyFor(sessionId), '');
  }

  async savePatch(sessionId: string, gitPatch: string): Promise<{ bytes: number }> {
    const bytes = validateAndMeasurePatch(gitPatch, this.options.maxPatchBytes);
    this.store.set(this.keyFor(sessionId), gitPatch);
    return { bytes };
  }

  async getPatch(sessionId: string): Promise<string | null> {
    return this.store.get(this.keyFor(sessionId)) ?? null;
  }

  async deletePatch(sessionId: string): Promise<void> {
    this.store.delete(this.keyFor(sessionId));
  }

  async ping(): Promise<boolean> {
    return true;
  }
}
