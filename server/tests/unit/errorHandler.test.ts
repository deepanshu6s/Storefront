import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../../src/config/logger.js';
import {
  AppError,
  createErrorHandler,
  notFoundHandler,
} from '../../src/middleware/errorHandler.js';
import { requestIdMiddleware } from '../../src/middleware/requestId.js';
import { validateRequest } from '../../src/middleware/validate.js';

function buildTestApp(nodeEnv = 'production') {
  const logger = createLogger('silent', 'test');
  const app = express();
  app.use(requestIdMiddleware);
  app.use(express.json());

  app.post(
    '/echo',
    validateRequest({
      body: z.strictObject({ amount_minor: z.string().regex(/^\d+$/) }),
    }),
    (req, res) => res.json({ data: req.body }),
  );
  app.get('/app-error', () => {
    throw new AppError(409, 'CANCELLATION_PENDING', 'Shipment blocked.');
  });
  app.get('/boom', () => {
    throw new Error('sensitive SQL detail SELECT * FROM users');
  });
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, nodeEnv));
  return app;
}

describe('errorHandler and Zod validation middleware', () => {
  it('rejects unknown mutation fields via strict Zod schema', async () => {
    const res = await request(buildTestApp())
      .post('/echo')
      .send({ amount_minor: '1000', store_id: 'attacker-injected' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.requestId).toMatch(/^req_/);
  });

  it('returns standard envelope for AppError', async () => {
    const res = await request(buildTestApp()).get('/app-error');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CANCELLATION_PENDING');
  });

  it('redacts internal error messages in production', async () => {
    const res = await request(buildTestApp('production')).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe('An unexpected error occurred.');
    expect(JSON.stringify(res.body)).not.toContain('SELECT * FROM users');
  });

  it('returns 404 envelope for unknown routes', async () => {
    const res = await request(buildTestApp()).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
