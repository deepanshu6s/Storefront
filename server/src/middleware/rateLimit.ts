import { rateLimit } from 'express-rate-limit';
import type { Request, Response } from 'express';

function sendRateLimitError(req: Request, res: Response): void {
  res.status(429).json({
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please wait before trying again.',
      requestId: req.requestId ?? 'unknown',
    },
  });
}

function makeLimiter(windowMs: number, limit: number) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: sendRateLimitError,
  });
}

/**
 * In-memory rate limiters (zero Redis dependency per OD-02).
 * Stricter thresholds on authentication endpoints to mitigate brute-force and scrypt DoS.
 */
export function createRateLimiters(isTest: boolean) {
  const multiplier = isTest ? 50 : 1;
  return {
    login: makeLimiter(15 * 60 * 1000, 10 * multiplier),
    register: makeLimiter(60 * 60 * 1000, 10 * multiplier),
    passwordChange: makeLimiter(15 * 60 * 1000, 5 * multiplier),
    refresh: makeLimiter(15 * 60 * 1000, 60 * multiplier),
    logout: makeLimiter(15 * 60 * 1000, 30 * multiplier),
    apiGeneral: makeLimiter(15 * 60 * 1000, 300 * multiplier),
  };
}

export type AppRateLimiters = ReturnType<typeof createRateLimiters>;
