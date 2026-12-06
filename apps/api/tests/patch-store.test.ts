import { describe, expect, it } from 'vitest';
import { PayloadTooLargeError } from '../src/errors/app-error';
import {
  InMemoryPatchStore,
  RedisPatchStore,
  type RedisClientLike,
} from '../src/stores/patch-store';

function createFakeRedisClient(): {
  client: RedisClientLike;
  calls: Array<{ op: string; args: unknown[] }>;
  data: Map<string, string>;
} {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const data = new Map<string, string>();
  const client: RedisClientLike = {
    async set(key: string, value: string, expiryMode: 'EX', ttl: number) {
      calls.push({ op: 'set', args: [key, value, expiryMode, ttl] });
      data.set(key, value);
      return 'OK';
    },
    async get(key: string) {
      calls.push({ op: 'get', args: [key] });
      return data.get(key) ?? null;
    },
    async del(key: string) {
      calls.push({ op: 'del', args: [key] });
      return data.delete(key) ? 1 : 0;
    },
    async ping() {
      calls.push({ op: 'ping', args: [] });
      return 'PONG';
    },
  };
  return { client, calls, data };
}

describe('RedisPatchStore', () => {
  it('initializes, saves, reads, deletes, and pings using expected Redis key and TTL', async () => {
    const fake = createFakeRedisClient();
    const store = new RedisPatchStore(fake.client, {
      keyPrefix: 'session:',
      defaultTtlSeconds: 3600,
      maxPatchBytes: 1024,
    });

    await store.initPatch('sess-1');
    expect(await store.getPatch('sess-1')).toBe('');
    expect(fake.calls[0]).toEqual({
      op: 'set',
      args: ['session:sess-1:patch', '', 'EX', 3600],
    });

    const saved = await store.savePatch('sess-1', '--- a/x\n+++ b/x\n', 600);
    expect(saved.bytes).toBe(Buffer.byteLength('--- a/x\n+++ b/x\n', 'utf8'));
    expect(await store.getPatch('sess-1')).toBe('--- a/x\n+++ b/x\n');
    expect(fake.calls[2]).toEqual({
      op: 'set',
      args: ['session:sess-1:patch', '--- a/x\n+++ b/x\n', 'EX', 600],
    });

    expect(await store.ping()).toBe(true);
    await store.deletePatch('sess-1');
    expect(await store.getPatch('sess-1')).toBeNull();
  });

  it('enforces exact UTF-8 byte boundary and refuses oversized patches without mutating Redis', async () => {
    const fake = createFakeRedisClient();
    const store = new RedisPatchStore(fake.client, {
      keyPrefix: 'session:',
      defaultTtlSeconds: 600,
      maxPatchBytes: 10,
    });

    const exact = '0123456789';
    await expect(store.savePatch('sess-b', exact)).resolves.toEqual({ bytes: 10 });

    const multiByteOver = '01234567€'; // 8 + 3 = 11 UTF-8 bytes
    await expect(store.savePatch('sess-b', multiByteOver)).rejects.toThrow(PayloadTooLargeError);
    // Original valid patch must remain untouched
    expect(await store.getPatch('sess-b')).toBe(exact);
  });
});

describe('InMemoryPatchStore', () => {
  it('matches RedisPatchStore semantics for missing, empty, oversized, and deleted patches', async () => {
    const store = new InMemoryPatchStore({
      keyPrefix: 'session:',
      defaultTtlSeconds: 600,
      maxPatchBytes: 16,
    });

    expect(await store.getPatch('missing')).toBeNull();
    await store.initPatch('s1');
    expect(await store.getPatch('s1')).toBe('');

    await store.savePatch('s1', 'diff-ok');
    expect(await store.getPatch('s1')).toBe('diff-ok');

    await expect(store.savePatch('s1', '0123456789abcdefX')).rejects.toThrow(PayloadTooLargeError);
    expect(await store.getPatch('s1')).toBe('diff-ok');

    await store.deletePatch('s1');
    expect(await store.getPatch('s1')).toBeNull();
    expect(await store.ping()).toBe(true);
  });
});
