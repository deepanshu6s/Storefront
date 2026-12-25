import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { AppLogger } from '../config/logger.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function getPgCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'Route not found.',
      requestId: req.requestId,
    },
  });
}

export function createErrorHandler(logger: AppLogger, nodeEnv: string) {
  return (err: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const requestId = req.requestId ?? 'unknown';

    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
          requestId,
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed.',
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
          requestId,
        },
      });
      return;
    }

    const pgCode = getPgCode(err);
    if (pgCode === '23505') {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'Resource already exists or violates a uniqueness constraint.',
          requestId,
        },
      });
      return;
    }
    if (pgCode === '23503' || pgCode === '23514' || pgCode === '22P02') {
      res.status(400).json({
        error: {
          code: 'INVALID_REFERENCE_OR_CONSTRAINT',
          message: 'Request violates a data integrity constraint.',
          requestId,
        },
      });
      return;
    }

    // Handle malformed or oversized JSON bodies cleanly without leaking internal parser details.
    if (typeof err === 'object' && err !== null && 'type' in err) {
      const errType = (err as { type?: unknown }).type;
      if (errType === 'entity.parse.failed') {
        res.status(400).json({
          error: {
            code: 'INVALID_JSON',
            message: 'Malformed JSON request body.',
            requestId,
          },
        });
        return;
      }
      if (errType === 'entity.too.large') {
        res.status(413).json({
          error: {
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Request body exceeds the maximum allowed size.',
            requestId,
          },
        });
        return;
      }
    }

    logger.error(
      {
        requestId,
        method: req.method,
        path: req.path,
        err:
          err instanceof Error
            ? { name: err.name, message: err.message }
            : { message: String(err) },
      },
      'Unhandled server error',
    );

    const message =
      nodeEnv === 'production'
        ? 'An unexpected error occurred.'
        : err instanceof Error
          ? err.message
          : 'An unexpected error occurred.';

    res.status(500).json({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message,
        requestId,
      },
    });
  };
}
