import { Redis } from 'ioredis';
import type { AppLogger } from './logger.js';

export interface RedisHealthResult {
  ok: boolean;
  enabled: boolean;
  latencyMs: number;
}

export function createRedisClient(
  redisUrl: string,
  enabled: boolean,
  logger: AppLogger,
): Redis | null {
  if (!enabled) {
    return null;
  }

  // OD-07: Fail-fast, cache-only Redis client. Never blocks startup or auth.
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeout: 1000,
    commandTimeout: 500,
    maxRetriesPerRequest: 1,
    retryStrategy(times) {
      if (times > 3) {
        return 5000;
      }
      return Math.min(times * 250, 2000);
    },
  });

  client.on('error', (err) => {
    logger.warn(
      { err: { message: err.message } },
      'Redis unavailable; cache falling back to PostgreSQL',
    );
  });

  return client;
}

export async function checkRedisHealth(client: Redis | null): Promise<RedisHealthResult> {
  if (!client) {
    return { ok: false, enabled: false, latencyMs: 0 };
  }

  const start = performance.now();
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const pong = await client.ping();
    return {
      ok: pong === 'PONG',
      enabled: true,
      latencyMs: Math.round(performance.now() - start),
    };
  } catch {
    return {
      ok: false,
      enabled: true,
      latencyMs: Math.round(performance.now() - start),
    };
  }
}

export async function closeRedisSafely(client: Redis | null): Promise<void> {
  if (!client) return;
  try {
    if (
      client.status === 'ready' ||
      client.status === 'connecting' ||
      client.status === 'reconnecting'
    ) {
      await client.quit();
    } else {
      client.disconnect();
    }
  } catch {
    client.disconnect();
  }
}
