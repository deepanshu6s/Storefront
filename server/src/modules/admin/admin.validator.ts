import { z } from 'zod';

export const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

export const storeIdParamSchema = z.object({
  storeId: z.string().uuid(),
});

export const userIdParamSchema = z.object({
  userId: z.string().uuid(),
});

export const listVendorApplicationsQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const approveVendorApplicationBodySchema = z.strictObject({
  reviewNotes: z.string().trim().max(500).optional(),
});

export const rejectVendorApplicationBodySchema = z.strictObject({
  reviewNotes: z.string().trim().min(5).max(500),
});

export const updateStoreStatusBodySchema = z.strictObject({
  status: z.enum(['ACTIVE', 'SUSPENDED']),
  reason: z.string().trim().min(5).max(500),
});

export const listUsersQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  role: z.enum(['CUSTOMER', 'VENDOR', 'ADMIN_OPS', 'SUPER_ADMIN']).optional(),
  isActive: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const updateUserStatusBodySchema = z.strictObject({
  isActive: z.boolean(),
  reason: z.string().trim().min(5).max(500),
});

// OD-11: HTTP API may ONLY grant or revoke ADMIN_OPS; SUPER_ADMIN is strictly forbidden here.
export const updateUserRoleBodySchema = z.strictObject({
  role: z.literal('ADMIN_OPS'),
  action: z.enum(['GRANT', 'REVOKE']),
  reason: z.string().trim().min(5).max(500),
});

export const listAuditLogsQuerySchema = z.object({
  actorId: z.string().uuid().optional(),
  actorType: z.enum(['USER', 'SYSTEM_WORKER', 'OUT_OF_BAND_OPERATOR']).optional(),
  action: z.string().trim().max(100).optional(),
  entityType: z.string().trim().max(100).optional(),
  entityId: z.string().trim().max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type UpdateStoreStatusBody = z.infer<typeof updateStoreStatusBodySchema>;
export type UpdateUserStatusBody = z.infer<typeof updateUserStatusBodySchema>;
export type UpdateUserRoleBody = z.infer<typeof updateUserRoleBodySchema>;
export type ListVendorApplicationsQuery = z.infer<typeof listVendorApplicationsQuerySchema>;
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
