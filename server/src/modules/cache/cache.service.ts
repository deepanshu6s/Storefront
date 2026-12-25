import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { AppLogger } from '../../config/logger.js';

export interface CacheGetOrSetOptions {
  baseTtlSeconds: number;
  /** +/- jitter fraction (default 0.15 per DOC-04 §4). */
  jitterFraction?: number;
  /** Single-flight mutex TTL in ms. */
  lockTtlMs?: number;
}

export function computeJitteredTtl(baseTtlSeconds: number, jitterFraction = 0.15): number {
  const safeBase = Math.max(1, Math.floor(baseTtlSeconds));
  const delta = safeBase * jitterFraction;
  const randomized = safeBase + (Math.random() * 2 - 1) * delta;
  return Math.max(1, Math.round(randomized));
}

const RELEASE_LOCK_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export class CacheService {
  private readonly redis: Redis | null;
  private readonly logger: AppLogger;
  public hits = 0;
  public misses = 0;
  public fallbacks = 0;

  constructor(redis: Redis | null, logger: AppLogger) {
    this.redis = redis;
    this.logger = logger;
  }

  /**
   * Cache-aside read helper with TTL jitter, single-flight lock, and graceful
   * PostgreSQL fallback (OD-07 / DOC-04 §4). Never use for stock authority or auth.
   */
  async getOrSet<T>(
    key: string,
    loader: () => Promise<T>,
    options: CacheGetOrSetOptions,
  ): Promise<{ value: T; source: 'cache' | 'origin' | 'fallback' }> {
    if (!this.redis) {
      this.fallbacks += 1;
      return { value: await loader(), source: 'fallback' };
    }

    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      const cached = await this.redis.get(key);
      if (cached !== null) {
        this.hits += 1;
        return { value: JSON.parse(cached) as T, source: 'cache' };
      }
    } catch (err) {
      this.fallbacks += 1;
      this.logger.warn(
        { key, err: err instanceof Error ? err.message : String(err) },
        'Cache read failed; falling back to PostgreSQL',
      );
      return { value: await loader(), source: 'fallback' };
    }

    this.misses += 1;
    const lockKey = `${key}:lock`;
    const lockToken = randomUUID();
    const lockTtlMs = options.lockTtlMs ?? 3000;
    let acquiredLock = false;

    try {
      const result = await this.redis.set(lockKey, lockToken, 'PX', lockTtlMs, 'NX');
      acquiredLock = result === 'OK';
    } catch {
      // Proceed straight to origin on lock error.
    }

    try {
      const value = await loader();
      if (acquiredLock) {
        const ttlSeconds = computeJitteredTtl(options.baseTtlSeconds, options.jitterFraction);
        try {
          await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
        } catch {
          // Cache write failure must never break origin response.
        }
      }
      return { value, source: 'origin' };
    } finally {
      if (acquiredLock) {
        try {
          await this.redis.eval(RELEASE_LOCK_LUA, 1, lockKey, lockToken);
        } catch {
          // Lock expires automatically via PX.
        }
      }
    }
  }

  async invalidate(...keys: string[]): Promise<void> {
    if (!this.redis || keys.length === 0) return;
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect();
      }
      await this.redis.del(...keys);
    } catch (err) {
      this.logger.warn(
        { keys, err: err instanceof Error ? err.message : String(err) },
        'Cache invalidation failed (keys will expire via TTL)',
      );
    }
  }
}
