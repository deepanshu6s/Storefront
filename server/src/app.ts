import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import type { AppConfig } from './config/env.js';
import type { AppLogger } from './config/logger.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createHealthRouter } from './modules/health/health.routes.js';

export interface AppDependencies {
  config: AppConfig;
  logger: AppLogger;
  pool: Pool;
  redis: Redis | null;
}

export function createApp({ config, logger, pool, redis }: AppDependencies) {
  const app = express();

  app.disable('x-powered-by');
  if (config.trustProxy !== false) {
    app.set('trust proxy', config.trustProxy);
  }

  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, config.corsOrigins.includes(origin));
      },
      credentials: true,
    }),
  );

  // Health endpoints (outside /api/v1 per DOC-06 §2.6)
  app.use('/health', createHealthRouter(pool, redis));

  // IMPORTANT (Phase 5 / DOC-06 §1):
  // POST /api/v1/webhooks/stripe MUST be mounted with express.raw({ type: 'application/json' })
  // BEFORE express.json() below so Stripe-Signature receives the exact unparsed buffer.

  app.use(express.json({ limit: '256kb' }));

  // Versioned REST API root
  app.get('/api/v1', (req, res) => {
    res.status(200).json({
      data: {
        name: 'StoreFront API',
        version: 'v1',
        phase: 1,
        currency: 'INR',
        status: 'foundation',
      },
      meta: {
        requestId: req.requestId,
      },
    });
  });

  // Minimal structured request completion logging for unexpected/slow paths
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, config.nodeEnv));

  return app;
}
