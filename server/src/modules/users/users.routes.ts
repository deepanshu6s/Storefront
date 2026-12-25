import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { AppConfig } from '../../config/env.js';
import type { AppRateLimiters } from '../../middleware/rateLimit.js';
import { validateRequest } from '../../middleware/validate.js';
import { clearAuthCookies } from '../auth/tokens.js';
import type { UsersService } from './users.service.js';
import {
  createAddressBodySchema,
  sessionIdParamSchema,
  updateAddressBodySchema,
  updateProfileBodySchema,
  uuidParamSchema,
  type CreateAddressBody,
  type UpdateAddressBody,
  type UpdateProfileBody,
} from './users.validator.js';

export function createUsersRouter(deps: {
  usersService: UsersService;
  config: AppConfig;
  requireAuth: RequestHandler;
  requireCustomerOrVendor: RequestHandler;
  rateLimiters?: Pick<AppRateLimiters, 'passwordChange'>;
}): Router {
  const router = Router();
  router.use(deps.requireAuth);

  router.get('/', async (req: Request, res: Response) => {
    const profile = await deps.usersService.getProfile(req.user!.id);
    res.status(200).json({ data: profile, meta: { requestId: req.requestId } });
  });

  const passwordLimitMiddleware: RequestHandler = (req, res, next) => {
    const body = req.body as { newPassword?: unknown } | undefined;
    if (body && body.newPassword !== undefined && deps.rateLimiters) {
      deps.rateLimiters.passwordChange(req, res, next);
      return;
    }
    next();
  };

  router.patch(
    '/',
    validateRequest({ body: updateProfileBodySchema }),
    passwordLimitMiddleware,
    async (req: Request, res: Response) => {
      const result = await deps.usersService.updateProfile(
        req.user!.id,
        req.body as UpdateProfileBody,
        { ipAddress: req.ip ?? null, requestId: req.requestId },
      );
      if (result.passwordChanged) {
        clearAuthCookies(res, deps.config);
      }
      res.status(200).json({
        data: {
          ...result.profile,
          reauthenticationRequired: result.passwordChanged,
        },
        meta: { requestId: req.requestId },
      });
    },
  );

  router.get('/sessions', async (req: Request, res: Response) => {
    const sessions = await deps.usersService.listSessions(req.user!.id);
    res.status(200).json({ data: sessions, meta: { requestId: req.requestId } });
  });

  router.delete(
    '/sessions/:sessionId',
    validateRequest({ params: sessionIdParamSchema }),
    async (req: Request, res: Response) => {
      await deps.usersService.revokeSession(req.user!.id, String(req.params.sessionId));
      res.status(200).json({ data: { revoked: true }, meta: { requestId: req.requestId } });
    },
  );

  router.get('/addresses', deps.requireCustomerOrVendor, async (req: Request, res: Response) => {
    const addresses = await deps.usersService.listAddresses(req.user!.id);
    res.status(200).json({ data: addresses, meta: { requestId: req.requestId } });
  });

  router.post(
    '/addresses',
    deps.requireCustomerOrVendor,
    validateRequest({ body: createAddressBodySchema }),
    async (req: Request, res: Response) => {
      const address = await deps.usersService.createAddress(
        req.user!.id,
        req.body as CreateAddressBody,
      );
      res.status(201).json({ data: address, meta: { requestId: req.requestId } });
    },
  );

  router.patch(
    '/addresses/:id',
    deps.requireCustomerOrVendor,
    validateRequest({ params: uuidParamSchema, body: updateAddressBodySchema }),
    async (req: Request, res: Response) => {
      const address = await deps.usersService.updateAddress(
        req.user!.id,
        String(req.params.id),
        req.body as UpdateAddressBody,
      );
      res.status(200).json({ data: address, meta: { requestId: req.requestId } });
    },
  );

  router.delete(
    '/addresses/:id',
    deps.requireCustomerOrVendor,
    validateRequest({ params: uuidParamSchema }),
    async (req: Request, res: Response) => {
      await deps.usersService.deleteAddress(req.user!.id, String(req.params.id));
      res.status(200).json({ data: { deleted: true }, meta: { requestId: req.requestId } });
    },
  );

  return router;
}
