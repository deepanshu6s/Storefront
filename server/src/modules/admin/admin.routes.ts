import { Router, type Request, type RequestHandler, type Response } from 'express';
import { validateRequest } from '../../middleware/validate.js';
import type { AdminService } from './admin.service.js';
import {
  approveVendorApplicationBodySchema,
  listAuditLogsQuerySchema,
  listUsersQuerySchema,
  listVendorApplicationsQuerySchema,
  rejectVendorApplicationBodySchema,
  storeIdParamSchema,
  updateStoreStatusBodySchema,
  updateUserRoleBodySchema,
  updateUserStatusBodySchema,
  userIdParamSchema,
  uuidParamSchema,
  type ListAuditLogsQuery,
  type ListUsersQuery,
  type ListVendorApplicationsQuery,
  type UpdateStoreStatusBody,
  type UpdateUserRoleBody,
  type UpdateUserStatusBody,
} from './admin.validator.js';

function getActor(req: Request) {
  return {
    id: req.user!.id,
    roles: req.user!.roles,
    ipAddress: req.ip ?? null,
    requestId: req.requestId,
  };
}

export function createAdminRouter(deps: {
  adminService: AdminService;
  requireAuth: RequestHandler;
  requireAdminOpsOrSuper: RequestHandler;
  requireSuperAdmin: RequestHandler;
}): Router {
  const router = Router();
  router.use(deps.requireAuth);

  router.get(
    '/vendor-applications',
    deps.requireAdminOpsOrSuper,
    validateRequest({ query: listVendorApplicationsQuerySchema }),
    async (req: Request, res: Response) => {
      const result = await deps.adminService.listVendorApplications(
        req.query as unknown as ListVendorApplicationsQuery,
      );
      res.status(200).json({
        data: result.items,
        meta: { requestId: req.requestId, pagination: result.pagination },
      });
    },
  );

  router.post(
    '/vendor-applications/:id/approve',
    deps.requireAdminOpsOrSuper,
    validateRequest({ params: uuidParamSchema, body: approveVendorApplicationBodySchema }),
    async (req: Request, res: Response) => {
      const body = req.body as { reviewNotes?: string };
      const result = await deps.adminService.approveVendorApplication(
        String(req.params.id),
        getActor(req),
        body.reviewNotes,
      );
      res.status(200).json({ data: result, meta: { requestId: req.requestId } });
    },
  );

  router.post(
    '/vendor-applications/:id/reject',
    deps.requireAdminOpsOrSuper,
    validateRequest({ params: uuidParamSchema, body: rejectVendorApplicationBodySchema }),
    async (req: Request, res: Response) => {
      const body = req.body as { reviewNotes: string };
      const result = await deps.adminService.rejectVendorApplication(
        String(req.params.id),
        getActor(req),
        body.reviewNotes,
      );
      res.status(200).json({ data: result, meta: { requestId: req.requestId } });
    },
  );

  router.get(
    '/vendors/:storeId/status',
    deps.requireAdminOpsOrSuper,
    validateRequest({ params: storeIdParamSchema }),
    async (req: Request, res: Response) => {
      const store = await deps.adminService.getVendorStoreStatus(String(req.params.storeId));
      res.status(200).json({ data: store, meta: { requestId: req.requestId } });
    },
  );

  router.patch(
    '/vendors/:storeId/status',
    deps.requireSuperAdmin,
    validateRequest({ params: storeIdParamSchema, body: updateStoreStatusBodySchema }),
    async (req: Request, res: Response) => {
      const store = await deps.adminService.updateVendorStoreStatus(
        String(req.params.storeId),
        req.body as UpdateStoreStatusBody,
        getActor(req),
      );
      res.status(200).json({ data: store, meta: { requestId: req.requestId } });
    },
  );

  router.get(
    '/users',
    deps.requireAdminOpsOrSuper,
    validateRequest({ query: listUsersQuerySchema }),
    async (req: Request, res: Response) => {
      const result = await deps.adminService.listUsers(req.query as unknown as ListUsersQuery);
      res.status(200).json({
        data: result.items,
        meta: { requestId: req.requestId, pagination: result.pagination },
      });
    },
  );

  router.patch(
    '/users/:userId/status',
    deps.requireAdminOpsOrSuper,
    validateRequest({ params: userIdParamSchema, body: updateUserStatusBodySchema }),
    async (req: Request, res: Response) => {
      const result = await deps.adminService.updateUserStatus(
        String(req.params.userId),
        req.body as UpdateUserStatusBody,
        getActor(req),
      );
      res.status(200).json({ data: result, meta: { requestId: req.requestId } });
    },
  );

  router.patch(
    '/users/:userId/roles',
    deps.requireSuperAdmin,
    validateRequest({ params: userIdParamSchema, body: updateUserRoleBodySchema }),
    async (req: Request, res: Response) => {
      const result = await deps.adminService.updateUserRole(
        String(req.params.userId),
        req.body as UpdateUserRoleBody,
        getActor(req),
      );
      res.status(200).json({ data: result, meta: { requestId: req.requestId } });
    },
  );

  router.get(
    '/audit-logs',
    deps.requireAdminOpsOrSuper,
    validateRequest({ query: listAuditLogsQuerySchema }),
    async (req: Request, res: Response) => {
      const result = await deps.adminService.listAuditLogs(
        req.query as unknown as ListAuditLogsQuery,
      );
      res.status(200).json({
        data: result.items,
        meta: { requestId: req.requestId, pagination: result.pagination },
      });
    },
  );

  return router;
}
