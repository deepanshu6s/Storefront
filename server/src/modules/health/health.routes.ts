import { Router } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { checkDatabaseHealth } from '../../config/db.js';
import { checkRedisHealth } from '../../config/redis.js';

export function createHealthRouter(pool: Pool, redis: Redis | null): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'storefront-api',
      timestamp: new Date().toISOString(),
    });
  });

  // DOC-04 §4 / OD-07: PostgreSQL is critical (503 if down); Redis is optional (degraded if down).
  router.get('/ready', async (_req, res) => {
    const [db, cache] = await Promise.all([checkDatabaseHealth(pool), checkRedisHealth(redis)]);

    if (!db.ok) {
      res.status(503).json({
        status: 'unavailable',
        checks: {
          postgres: { status: 'down', latencyMs: db.latencyMs },
          redis: {
            status: !cache.enabled ? 'disabled' : cache.ok ? 'up' : 'degraded',
            latencyMs: cache.latencyMs,
          },
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const overallStatus = cache.enabled && !cache.ok ? 'degraded' : 'ok';
    res.status(200).json({
      status: overallStatus,
      checks: {
        postgres: { status: 'up', latencyMs: db.latencyMs },
        redis: {
          status: !cache.enabled ? 'disabled' : cache.ok ? 'up' : 'degraded',
          latencyMs: cache.latencyMs,
        },
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
