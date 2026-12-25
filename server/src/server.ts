import { createApp } from './app.js';
import { createApiDbPool } from './config/db.js';
import { getConfig } from './config/env.js';
import { createLogger } from './config/logger.js';
import { closeRedisSafely, createRedisClient } from './config/redis.js';

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger(config.logLevel, 'storefront-api');
  if (config.ephemeralAuthSecrets) {
    logger.warn(
      'JWT_ACCESS_SECRET or CSRF_SECRET not set; using ephemeral per-process dev/test secrets (sessions reset on restart)',
    );
  }
  const pool = createApiDbPool(config, (err) => {
    logger.error({ err: { name: err.name, message: err.message } }, 'Idle PostgreSQL client error');
  });
  const redis = createRedisClient(config.redisUrl, config.redisEnabled, logger);

  const app = createApp({ config, logger, pool, redis });

  const server = app.listen(config.port, config.host, () => {
    logger.info(
      {
        host: config.host,
        port: config.port,
        nodeEnv: config.nodeEnv,
        paymentProvider: config.paymentProvider,
      },
      'StoreFront API listening',
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down StoreFront API gracefully');

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    server.closeIdleConnections();
    server.close(async () => {
      try {
        await closeRedisSafely(redis);
        await pool.end();
        clearTimeout(forceTimer);
        logger.info('StoreFront API shutdown complete');
        process.exit(0);
      } catch (err) {
        logger.error(
          { err: err instanceof Error ? err.message : String(err) },
          'Error during shutdown',
        );
        process.exit(1);
      }
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main();
