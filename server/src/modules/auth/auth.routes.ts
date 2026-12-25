import { Router, type RequestHandler } from 'express';
import type { AppConfig } from '../../config/env.js';
import { createCsrfMiddleware } from '../../middleware/csrf.js';
import type { AppRateLimiters } from '../../middleware/rateLimit.js';
import { validateRequest } from '../../middleware/validate.js';
import { createAuthController } from './auth.controller.js';
import type { AuthService } from './auth.service.js';
import { loginBodySchema, registerBodySchema } from './auth.validator.js';

export function createAuthRouter(deps: {
  authService: AuthService;
  config: AppConfig;
  requireAuth: RequestHandler;
  rateLimiters: AppRateLimiters;
}): Router {
  const router = Router();
  const controller = createAuthController(deps.authService, deps.config);
  const csrfRefresh = createCsrfMiddleware(deps.config, { requireRefreshCookie: true });
  const csrfLogout = createCsrfMiddleware(deps.config, { requireRefreshCookie: false });

  router.post(
    '/register',
    deps.rateLimiters.register,
    validateRequest({ body: registerBodySchema }),
    controller.register,
  );

  router.post(
    '/login',
    deps.rateLimiters.login,
    validateRequest({ body: loginBodySchema }),
    controller.login,
  );

  router.post('/refresh', deps.rateLimiters.refresh, csrfRefresh, controller.refresh);

  // OD-12: Works even when the 15m access JWT is expired (refresh cookie + CSRF + Origin).
  router.post('/logout', deps.rateLimiters.logout, csrfLogout, controller.logout);

  router.post(
    '/logout-all',
    deps.rateLimiters.logout,
    deps.requireAuth,
    csrfLogout,
    controller.logoutAll,
  );

  return router;
}
