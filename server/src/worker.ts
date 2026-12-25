import { checkDatabaseHealth, createWorkerDbPool } from './config/db.js';
import { getConfig } from './config/env.js';
import { createLogger } from './config/logger.js';

/**
 * Dedicated StoreFront background worker entrypoint (dist/worker.js).
 *
 * Phase 1 establishes the process lifecycle, worker-scoped PostgreSQL pool
 * (max: 5 per DOC-09 §2), health heartbeat, and graceful SIGTERM shutdown.
 * Domain jobs (quarantine cleanup, 60s reservation expiry sweeper, lease-based
 * outbox dispatcher, durable webhook inbox worker) are registered in Phases 3-6.
 */
const HEARTBEAT_INTERVAL_MS = 60_000;

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger(config.logLevel, 'storefront-worker');
  const pool = createWorkerDbPool(config, (err) => {
    logger.error(
      { err: { name: err.name, message: err.message } },
      'Idle worker PostgreSQL client error',
    );
  });

  const initialDb = await checkDatabaseHealth(pool);
  logger.info(
    {
      nodeEnv: config.nodeEnv,
      poolMax: config.dbWorkerPoolMax,
      postgresOk: initialDb.ok,
      latencyMs: initialDb.latencyMs,
      registeredJobs: [],
    },
    'StoreFront worker started in Phase 1 standby mode',
  );

  const heartbeat = setInterval(() => {
    void checkDatabaseHealth(pool).then((db) => {
      if (!db.ok) {
        logger.warn({ latencyMs: db.latencyMs }, 'Worker PostgreSQL heartbeat failed');
      }
    });
  }, HEARTBEAT_INTERVAL_MS);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down StoreFront worker gracefully');
    clearInterval(heartbeat);
    try {
      await pool.end();
      logger.info('StoreFront worker shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'Error during worker shutdown',
      );
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main();
