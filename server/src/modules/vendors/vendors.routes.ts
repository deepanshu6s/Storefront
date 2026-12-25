import { Router, type Request, type RequestHandler, type Response } from 'express';
import { validateRequest } from '../../middleware/validate.js';
import type { VendorsService } from './vendors.service.js';
import {
  createVendorApplicationBodySchema,
  type CreateVendorApplicationBody,
} from './vendors.validator.js';

export function createVendorsRouter(deps: {
  vendorsService: VendorsService;
  requireAuth: RequestHandler;
  requireCustomer: RequestHandler;
}): Router {
  const router = Router();
  router.use(deps.requireAuth);

  router.post(
    '/applications',
    deps.requireCustomer,
    validateRequest({ body: createVendorApplicationBodySchema }),
    async (req: Request, res: Response) => {
      const application = await deps.vendorsService.submitApplication(
        req.user!.id,
        req.body as CreateVendorApplicationBody,
      );
      res.status(201).json({ data: application, meta: { requestId: req.requestId } });
    },
  );

  router.get('/applications/me', async (req: Request, res: Response) => {
    const applications = await deps.vendorsService.getMyApplications(req.user!.id);
    res.status(200).json({ data: applications, meta: { requestId: req.requestId } });
  });

  return router;
}
