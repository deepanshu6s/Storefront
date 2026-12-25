import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createApiDbPool } from '../../src/config/db.js';
import { getConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/config/logger.js';
import { closeRedisSafely, createRedisClient } from '../../src/config/redis.js';

describe('Health and readiness integration (DOC-04 §4 / OD-07 / TC-06)', () => {
  const logger = createLogger('silent', 'test');
  let pool: Pool;
  let redis: Redis | null;

  beforeAll(() => {
    const config = getConfig();
    pool = createApiDbPool(config);
    redis = createRedisClient(config.redisUrl, config.redisEnabled, logger);
  });

  afterAll(async () => {
    await closeRedisSafely(redis);
    await pool.end();
  });

  it('GET /health/live returns 200 ok', async () => {
    const app = createApp({ config: getConfig(), logger, pool, redis });
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('GET /health/ready returns 200 ok when PostgreSQL and Redis are healthy', async () => {
    const app = createApp({ config: getConfig(), logger, pool, redis });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.postgres.status).toBe('up');
    expect(res.body.checks.redis.status).toBe('up');
  });

  it('GET /health/ready returns 200 degraded (NOT 503) when Redis is unreachable', async () => {
    const downRedis = {
      status: 'ready',
      ping: async () => {
        throw new Error('ECONNREFUSED');
      },
    } as unknown as Redis;
    const app = createApp({ config: getConfig(), logger, pool, redis: downRedis });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');
    expect(res.body.checks.postgres.status).toBe('up');
    expect(res.body.checks.redis.status).toBe('degraded');
  });

  it('GET /health/ready returns 503 unavailable when PostgreSQL is down', async () => {
    const downPool = {
      query: async () => {
        throw new Error('ECONNREFUSED');
      },
    } as unknown as Pool;
    const app = createApp({ config: getConfig(), logger, pool: downPool, redis });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
    expect(res.body.checks.postgres.status).toBe('down');
  });

  it('GET /api/v1 returns foundation metadata', async () => {
    const app = createApp({ config: getConfig(), logger, pool, redis });
    const res = await request(app).get('/api/v1');
    expect(res.status).toBe(200);
    expect(res.body.data.currency).toBe('INR');
    expect(res.body.meta.requestId).toMatch(/^req_/);
  });
});
