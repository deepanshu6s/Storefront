import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import type { AppConfig } from './config/env.js';
import type { AppLogger } from './config/logger.js';
import { createRequireAuth, requireRoles } from './middleware/auth.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createRateLimiters } from './middleware/rateLimit.js';
import { requestIdMiddleware } from './middleware/requestId.js';
import { createAdminRouter } from './modules/admin/admin.routes.js';
import { createAdminService, type AdminHooks } from './modules/admin/admin.service.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createUsersRouter } from './modules/users/users.routes.js';
import { createUsersService } from './modules/users/users.service.js';
import { createVendorsRouter } from './modules/vendors/vendors.routes.js';
import { createVendorsService } from './modules/vendors/vendors.service.js';

export interface AppDependencies {
  config: AppConfig;
  logger: AppLogger;
  pool: Pool;
  redis: Redis | null;
  adminHooks?: AdminHooks;
}

export function createApp({ config, logger, pool, redis, adminHooks }: AppDependencies) {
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
      allowedHeaders: [
        'Authorization',
        'Content-Type',
        'X-CSRF-Token',
        'Idempotency-Key',
        'X-Request-Id',
      ],
      exposedHeaders: ['X-Request-Id', 'Retry-After'],
    }),
  );

  // Health endpoints (outside /api/v1 per DOC-06 §2.6)
  app.use('/health', createHealthRouter(pool, redis));

  // IMPORTANT (Phase 5 / DOC-06 §1):
  // POST /api/v1/webhooks/stripe MUST be mounted with express.raw({ type: 'application/json' })
  // BEFORE express.json() below so Stripe-Signature receives the exact unparsed buffer.

  app.use(cookieParser());
  app.use(express.json({ limit: '256kb' }));

  const rateLimiters = createRateLimiters(config.nodeEnv === 'test');
  const requireAuth = createRequireAuth(pool, config);
  const requireCustomer = requireRoles('CUSTOMER');
  const requireCustomerOrVendor = requireRoles('CUSTOMER', 'VENDOR');
  const requireAdminOpsOrSuper = requireRoles('ADMIN_OPS', 'SUPER_ADMIN');
  const requireSuperAdmin = requireRoles('SUPER_ADMIN');

  const authService = createAuthService(pool, config);
  const usersService = createUsersService(pool);
  const vendorsService = createVendorsService(pool);
  const adminService = createAdminService(pool, adminHooks);

  // Versioned REST API root
  app.get('/api/v1', (req, res) => {
    res.status(200).json({
      data: {
        name: 'StoreFront API',
        version: 'v1',
        phase: 2,
        currency: 'INR',
        status: 'auth-and-governance',
      },
      meta: {
        requestId: req.requestId,
      },
    });
  });

  app.use('/api/v1', rateLimiters.apiGeneral);
  app.use('/api/v1/auth', createAuthRouter({ authService, config, requireAuth, rateLimiters }));
  app.use(
    '/api/v1/me',
    createUsersRouter({ usersService, config, requireAuth, requireCustomerOrVendor, rateLimiters }),
  );
  app.use('/api/v1/vendor', createVendorsRouter({ vendorsService, requireAuth, requireCustomer }));
  app.use(
    '/api/v1/admin',
    createAdminRouter({ adminService, requireAuth, requireAdminOpsOrSuper, requireSuperAdmin }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, config.nodeEnv));

  return app;
}
