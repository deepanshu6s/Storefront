import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/config/logger.js';
import { CacheService, computeJitteredTtl } from '../../src/modules/cache/cache.service.js';

describe('CacheService (OD-07 graceful fallback)', () => {
  const logger = createLogger('silent', 'test');

  it('computes bounded TTL jitter within +/-15%', () => {
    for (let i = 0; i < 50; i += 1) {
      const ttl = computeJitteredTtl(100, 0.15);
      expect(ttl).toBeGreaterThanOrEqual(85);
      expect(ttl).toBeLessThanOrEqual(115);
    }
  });

  it('falls back to origin when Redis client is null', async () => {
    const cache = new CacheService(null, logger);
    const res = await cache.getOrSet('sf:v1:catalog:test', async () => ({ items: [1, 2] }), {
      baseTtlSeconds: 60,
    });
    expect(res).toEqual({ value: { items: [1, 2] }, source: 'fallback' });
    expect(cache.fallbacks).toBe(1);
  });

  it('falls back to origin when Redis get throws', async () => {
    const failingRedis = {
      status: 'ready',
      get: vi.fn().mockRejectedValue(new Error('Connection refused')),
    } as unknown as Redis;
    const cache = new CacheService(failingRedis, logger);
    const res = await cache.getOrSet('sf:v1:catalog:test', async () => 'from-pg', {
      baseTtlSeconds: 60,
    });
    expect(res).toEqual({ value: 'from-pg', source: 'fallback' });
    expect(cache.fallbacks).toBe(1);
  });

  it('returns cached value on hit without invoking loader', async () => {
    const hittingRedis = {
      status: 'ready',
      get: vi.fn().mockResolvedValue(JSON.stringify({ ok: true })),
    } as unknown as Redis;
    const loader = vi.fn().mockResolvedValue({ ok: false });
    const cache = new CacheService(hittingRedis, logger);
    const res = await cache.getOrSet('sf:v1:catalog:hit', loader, { baseTtlSeconds: 60 });
    expect(res).toEqual({ value: { ok: true }, source: 'cache' });
    expect(loader).not.toHaveBeenCalled();
    expect(cache.hits).toBe(1);
  });
});
