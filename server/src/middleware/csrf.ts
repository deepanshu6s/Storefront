import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import {
  getCsrfCookieName,
  getRefreshCookieName,
  hashRefreshToken,
  verifySignedCsrfToken,
} from '../modules/auth/tokens.js';
import { AppError } from './errorHandler.js';

function extractRequestOrigin(req: Request): string | null {
  const originHeader = req.header('origin');
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      return parsed.origin === originHeader ? parsed.origin : null;
    } catch {
      return null;
    }
  }
  const refererHeader = req.header('referer');
  if (refererHeader) {
    try {
      return new URL(refererHeader).origin;
    } catch {
      return null;
    }
  }
  return null;
}

export function verifyOriginAllowed(req: Request, allowedOrigins: readonly string[]): boolean {
  const origin = extractRequestOrigin(req);
  if (!origin) return false;
  return allowedOrigins.includes(origin);
}

/**
 * Fail-closed Origin/Referer + signed double-submit CSRF middleware (OD-02, OD-12).
 *
 * - `requireRefreshCookie`: true for `/auth/refresh` (always requires valid refresh cookie + bound CSRF).
 *   For `/auth/logout`, when the refresh cookie is absent, Origin/Referer is still verified and the
 *   handler runs idempotently to clear cookies without leaking session details.
 * - For `/auth/logout-all`, authenticated Bearer JWT is already enforced; if a refresh cookie is present,
 *   CSRF binding is verified as well, plus Origin/Referer is always strictly enforced.
 */
export function createCsrfMiddleware(
  config: AppConfig,
  options: { requireRefreshCookie: boolean },
) {
  const refreshCookieName = getRefreshCookieName(config);
  const csrfCookieName = getCsrfCookieName(config);

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!verifyOriginAllowed(req, config.corsOrigins)) {
      next(new AppError(403, 'CSRF_ORIGIN_INVALID', 'Request origin is not permitted.'));
      return;
    }

    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const rawRefreshToken = cookies[refreshCookieName];

    if (!rawRefreshToken) {
      if (options.requireRefreshCookie) {
        next(new AppError(401, 'REFRESH_TOKEN_MISSING', 'Refresh session is missing.'));
        return;
      }
      next();
      return;
    }

    const csrfCookie = cookies[csrfCookieName];
    const csrfHeader = req.header('x-csrf-token');
    const refreshTokenHash = hashRefreshToken(rawRefreshToken);

    if (!verifySignedCsrfToken(csrfCookie, csrfHeader, refreshTokenHash, config.csrfSecret)) {
      next(new AppError(403, 'CSRF_TOKEN_INVALID', 'Invalid or missing CSRF token.'));
      return;
    }

    next();
  };
}
