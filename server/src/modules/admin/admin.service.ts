import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../middleware/errorHandler.js';
import { buildPaginationMeta, type UserRole } from '../../shared/roles.js';
import { appendSlugSuffix, slugifyBase } from '../../shared/slug.js';
import { revokeAllUserSessions } from '../auth/auth.repository.js';
import { mapVendorApplication, type VendorApplicationRow } from '../vendors/vendors.service.js';
import {
  insertAdminAuditLog,
  queryAuditLogs,
  sanitizeAuditJson,
  type AuditActor,
} from './audit.repository.js';
import type {
  ListAuditLogsQuery,
  ListUsersQuery,
  ListVendorApplicationsQuery,
  UpdateStoreStatusBody,
  UpdateUserRoleBody,
  UpdateUserStatusBody,
} from './admin.validator.js';

export interface AdminHooks {
  /** Forward-compatible cache invalidation interface (Phases 3/4). */
  onStoreStatusChanged?: (store: {
    id: string;
    slug: string;
    status: 'ACTIVE' | 'SUSPENDED';
  }) => Promise<void>;
}

const SUPER_ADMIN_LOCK_KEY = 4202_0001;

async function insertStoreWithUniqueSlug(
  client: PoolClient,
  params: {
    ownerUserId: string;
    name: string;
    description: string;
    state: string;
    stateCode: string;
  },
): Promise<{ id: string; slug: string; status: 'ACTIVE' }> {
  const baseSlug = slugifyBase(params.name);
  const candidates = [
    baseSlug,
    appendSlugSuffix(baseSlug),
    appendSlugSuffix(baseSlug),
    appendSlugSuffix(baseSlug),
  ];

  for (const candidate of candidates) {
    // Use SAVEPOINT so a concurrent slug collision never aborts the outer approval transaction.
    await client.query('SAVEPOINT sp_insert_store_slug');
    try {
      const res = await client.query<{ id: string; slug: string; status: 'ACTIVE' }>(
        `INSERT INTO stores (owner_user_id, name, slug, description, state, state_code, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE')
         RETURNING id, slug, status`,
        [
          params.ownerUserId,
          params.name,
          candidate,
          params.description,
          params.state,
          params.stateCode,
        ],
      );
      await client.query('RELEASE SAVEPOINT sp_insert_store_slug');
      return res.rows[0]!;
    } catch (err) {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: string }).code
          : undefined;
      const constraint =
        typeof err === 'object' && err !== null && 'constraint' in err
          ? (err as { constraint?: string }).constraint
          : undefined;
      if (
        pgCode === '23505' &&
        (constraint === 'uq_stores_slug_lower' || constraint === 'stores_slug_key')
      ) {
        await client.query('ROLLBACK TO SAVEPOINT sp_insert_store_slug');
        await client.query('RELEASE SAVEPOINT sp_insert_store_slug');
        continue;
      }
      if (typeof pgCode === 'string' && pgCode.length === 5) {
        try {
          await client.query('ROLLBACK TO SAVEPOINT sp_insert_store_slug');
          await client.query('RELEASE SAVEPOINT sp_insert_store_slug');
        } catch {
          // Preserve original error if transaction/connection is already aborted.
        }
      }
      throw err;
    }
  }
  throw new AppError(409, 'STORE_SLUG_CONFLICT', 'Unable to allocate a unique store slug.');
}

export function createAdminService(pool: Pool, hooks: AdminHooks = {}) {
  async function listVendorApplications(query: ListVendorApplicationsQuery) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (query.status) {
      params.push(query.status);
      conditions.push(`status = $${params.length}`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::BIGINT AS count FROM vendor_applications ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.count ?? '0');

    const offset = (query.page - 1) * query.limit;
    params.push(query.limit, offset);
    const rowsRes = await pool.query<VendorApplicationRow>(
      `SELECT id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at
       FROM vendor_applications
       ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      items: rowsRes.rows.map(mapVendorApplication),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function approveVendorApplication(
    applicationId: string,
    actor: AuditActor,
    reviewNotes?: string,
  ) {
    return withTransaction(pool, async (client) => {
      // 1. Lock application row.
      const appRes = await client.query<VendorApplicationRow>(
        `SELECT id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at
         FROM vendor_applications
         WHERE id = $1
         FOR UPDATE`,
        [applicationId],
      );
      const appRow = appRes.rows[0];
      if (!appRow) {
        throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Vendor application not found.');
      }
      if (appRow.status !== 'PENDING') {
        throw new AppError(
          409,
          'APPLICATION_ALREADY_REVIEWED',
          `Application is already ${appRow.status}.`,
        );
      }
      if (appRow.user_id === actor.id) {
        throw new AppError(
          403,
          'SELF_ACTION_FORBIDDEN',
          'You cannot approve your own application.',
        );
      }

      // Lock applicant user row to serialize store creation and verify applicant is still active (SEC-P2-06).
      const applicantRes = await client.query<{ is_active: boolean }>(
        `SELECT is_active FROM users WHERE id = $1 FOR UPDATE`,
        [appRow.user_id],
      );
      if (!applicantRes.rows[0]?.is_active) {
        throw new AppError(
          409,
          'APPLICANT_ACCOUNT_DISABLED',
          'Cannot approve a vendor application for a deactivated user account.',
        );
      }

      const existingStore = await client.query(`SELECT id FROM stores WHERE owner_user_id = $1`, [
        appRow.user_id,
      ]);
      if ((existingStore.rowCount ?? 0) > 0) {
        throw new AppError(409, 'STORE_ALREADY_EXISTS', 'Applicant already owns a vendor store.');
      }

      // 2. Create ACTIVE store with collision-safe lowercase slug.
      const store = await insertStoreWithUniqueSlug(client, {
        ownerUserId: appRow.user_id,
        name: appRow.proposed_store_name,
        description: appRow.description,
        state: appRow.origin_state,
        stateCode: appRow.origin_state_code,
      });

      // 3. Additive role grant — MUST preserve CUSTOMER role (never delete).
      await client.query(
        `INSERT INTO user_roles (user_id, role, granted_by)
         VALUES ($1, 'VENDOR', $2)
         ON CONFLICT (user_id, role) DO NOTHING`,
        [appRow.user_id, actor.id],
      );

      // 4. Transition application to APPROVED.
      const updatedRes = await client.query<VendorApplicationRow>(
        `UPDATE vendor_applications
         SET status = 'APPROVED',
             reviewed_by = $2,
             review_notes = $3,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at`,
        [applicationId, actor.id, reviewNotes ?? null],
      );
      const updatedApp = updatedRes.rows[0]!;

      // 5. Append audit entry inside same transaction.
      await insertAdminAuditLog(client, {
        actor,
        action: 'VENDOR_APPLICATION_APPROVED',
        entityType: 'vendor_application',
        entityId: applicationId,
        beforeState: { status: appRow.status },
        afterState: {
          status: 'APPROVED',
          storeId: store.id,
          storeSlug: store.slug,
          storeStatus: store.status,
          grantedRole: 'VENDOR',
          applicantUserId: appRow.user_id,
        },
        reason: reviewNotes ?? 'Vendor application approved.',
      });

      return {
        application: mapVendorApplication(updatedApp),
        store,
      };
    });
  }

  async function rejectVendorApplication(
    applicationId: string,
    actor: AuditActor,
    reviewNotes: string,
  ) {
    return withTransaction(pool, async (client) => {
      const appRes = await client.query<VendorApplicationRow>(
        `SELECT id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at
         FROM vendor_applications
         WHERE id = $1
         FOR UPDATE`,
        [applicationId],
      );
      const appRow = appRes.rows[0];
      if (!appRow) {
        throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Vendor application not found.');
      }
      if (appRow.status !== 'PENDING') {
        throw new AppError(
          409,
          'APPLICATION_ALREADY_REVIEWED',
          `Application is already ${appRow.status}.`,
        );
      }
      if (appRow.user_id === actor.id) {
        throw new AppError(403, 'SELF_ACTION_FORBIDDEN', 'You cannot reject your own application.');
      }

      const updatedRes = await client.query<VendorApplicationRow>(
        `UPDATE vendor_applications
         SET status = 'REJECTED',
             reviewed_by = $2,
             review_notes = $3,
             reviewed_at = NOW()
         WHERE id = $1
         RETURNING id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at`,
        [applicationId, actor.id, reviewNotes],
      );
      const updatedApp = updatedRes.rows[0]!;

      await insertAdminAuditLog(client, {
        actor,
        action: 'VENDOR_APPLICATION_REJECTED',
        entityType: 'vendor_application',
        entityId: applicationId,
        beforeState: { status: appRow.status },
        afterState: { status: 'REJECTED', applicantUserId: appRow.user_id },
        reason: reviewNotes,
      });

      return mapVendorApplication(updatedApp);
    });
  }

  async function getVendorStoreStatus(storeId: string) {
    const res = await pool.query<{
      id: string;
      owner_user_id: string;
      name: string;
      slug: string;
      status: 'ACTIVE' | 'SUSPENDED';
      state: string;
      state_code: string;
      updated_at: Date;
    }>(
      `SELECT id, owner_user_id, name, slug, status, state, state_code, updated_at
       FROM stores
       WHERE id = $1`,
      [storeId],
    );
    const store = res.rows[0];
    if (!store) {
      throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found.');
    }
    return {
      id: store.id,
      ownerUserId: store.owner_user_id,
      name: store.name,
      slug: store.slug,
      status: store.status,
      state: store.state,
      stateCode: store.state_code,
      updatedAt: store.updated_at.toISOString(),
    };
  }

  async function updateVendorStoreStatus(
    storeId: string,
    body: UpdateStoreStatusBody,
    actor: AuditActor,
  ) {
    const result = await withTransaction(pool, async (client) => {
      const res = await client.query<{
        id: string;
        slug: string;
        status: 'ACTIVE' | 'SUSPENDED';
        name: string;
      }>(`SELECT id, slug, status, name FROM stores WHERE id = $1 FOR UPDATE`, [storeId]);
      const store = res.rows[0];
      if (!store) {
        throw new AppError(404, 'STORE_NOT_FOUND', 'Store not found.');
      }

      if (store.status !== body.status) {
        await client.query(`UPDATE stores SET status = $2 WHERE id = $1`, [storeId, body.status]);
        await insertAdminAuditLog(client, {
          actor,
          action:
            body.status === 'SUSPENDED' ? 'VENDOR_STORE_SUSPENDED' : 'VENDOR_STORE_REACTIVATED',
          entityType: 'store',
          entityId: storeId,
          beforeState: { status: store.status, slug: store.slug },
          afterState: { status: body.status, slug: store.slug },
          reason: body.reason,
        });
      }

      return { id: store.id, slug: store.slug, name: store.name, status: body.status };
    });

    if (hooks.onStoreStatusChanged) {
      await hooks.onStoreStatusChanged(result);
    }

    return result;
  }

  async function listUsers(query: ListUsersQuery) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (query.search) {
      const escapedSearch = query.search.toLowerCase().replace(/[\\%_]/g, '\\$&');
      params.push(`%${escapedSearch}%`);
      conditions.push(
        `(LOWER(u.email) LIKE $${params.length} ESCAPE '\\' OR LOWER(u.full_name) LIKE $${params.length} ESCAPE '\\')`,
      );
    }
    if (query.isActive !== undefined) {
      params.push(query.isActive === 'true');
      conditions.push(`u.is_active = $${params.length}`);
    }
    if (query.role) {
      params.push(query.role);
      conditions.push(
        `EXISTS (SELECT 1 FROM user_roles urf WHERE urf.user_id = u.id AND urf.role = $${params.length})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::BIGINT AS count FROM users u ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.count ?? '0');

    const offset = (query.page - 1) * query.limit;
    params.push(query.limit, offset);
    const rowsRes = await pool.query<{
      id: string;
      email: string;
      full_name: string;
      is_active: boolean;
      created_at: Date;
      roles: UserRole[];
    }>(
      `SELECT u.id, u.email, u.full_name, u.is_active, u.created_at,
              COALESCE(ARRAY_AGG(ur.role ORDER BY ur.role ASC) FILTER (WHERE ur.role IS NOT NULL), ARRAY[]::TEXT[]) AS roles
       FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       ${whereClause}
       GROUP BY u.id
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      items: rowsRes.rows.map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.full_name,
        isActive: u.is_active,
        roles: u.roles,
        createdAt: u.created_at.toISOString(),
      })),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  async function updateUserStatus(
    targetUserId: string,
    body: UpdateUserStatusBody,
    actor: AuditActor,
  ) {
    if (targetUserId === actor.id) {
      throw new AppError(
        403,
        'SELF_ACTION_FORBIDDEN',
        'You cannot change your own account status.',
      );
    }

    return withTransaction(pool, async (client) => {
      // Serialize privileged status changes against last-SUPER_ADMIN checks.
      await client.query(`SELECT pg_advisory_xact_lock($1)`, [SUPER_ADMIN_LOCK_KEY]);

      const userRes = await client.query<{
        id: string;
        email: string;
        full_name: string;
        is_active: boolean;
      }>(`SELECT id, email, full_name, is_active FROM users WHERE id = $1 FOR UPDATE`, [
        targetUserId,
      ]);
      const target = userRes.rows[0];
      if (!target) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }

      const rolesRes = await client.query<{ role: UserRole }>(
        `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role ASC`,
        [targetUserId],
      );
      const targetRoles = rolesRes.rows.map((r) => r.role);

      // OD-11 boundaries:
      const targetIsSuperAdmin = targetRoles.includes('SUPER_ADMIN');
      const targetIsAdminOps = targetRoles.includes('ADMIN_OPS');
      const actorIsSuperAdmin = actor.roles.includes('SUPER_ADMIN');

      if (targetIsSuperAdmin && !body.isActive) {
        // Protects all SUPER_ADMIN accounts (including the last active SUPER_ADMIN)
        // from deactivation through ordinary HTTP endpoints.
        throw new AppError(
          403,
          'SUPER_ADMIN_PROTECTED',
          'SUPER_ADMIN accounts cannot be deactivated through ordinary admin endpoints.',
        );
      }

      if ((targetIsAdminOps || targetIsSuperAdmin) && !actorIsSuperAdmin) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'ADMIN_OPS can only manage ordinary CUSTOMER and VENDOR accounts.',
        );
      }

      let revokedSessions = 0;
      if (target.is_active !== body.isActive) {
        await client.query(`UPDATE users SET is_active = $2 WHERE id = $1`, [
          targetUserId,
          body.isActive,
        ]);
        if (!body.isActive) {
          revokedSessions = await revokeAllUserSessions(client, targetUserId, 'USER_DEACTIVATED');
        }
        await insertAdminAuditLog(client, {
          actor,
          action: body.isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
          entityType: 'user',
          entityId: targetUserId,
          beforeState: { isActive: target.is_active, roles: targetRoles },
          afterState: { isActive: body.isActive, roles: targetRoles, revokedSessions },
          reason: body.reason,
        });
      }

      return {
        id: target.id,
        email: target.email,
        fullName: target.full_name,
        isActive: body.isActive,
        roles: targetRoles,
        revokedSessions,
      };
    });
  }

  async function updateUserRole(targetUserId: string, body: UpdateUserRoleBody, actor: AuditActor) {
    if (targetUserId === actor.id) {
      throw new AppError(
        403,
        'SELF_ACTION_FORBIDDEN',
        'You cannot modify your own administrative roles.',
      );
    }

    return withTransaction(pool, async (client) => {
      const userRes = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
        [targetUserId],
      );
      if ((userRes.rowCount ?? 0) === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }

      const beforeRes = await client.query<{ role: UserRole }>(
        `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role ASC`,
        [targetUserId],
      );
      const beforeRoles = beforeRes.rows.map((r) => r.role);

      if (body.action === 'GRANT') {
        await client.query(
          `INSERT INTO user_roles (user_id, role, granted_by)
           VALUES ($1, 'ADMIN_OPS', $2)
           ON CONFLICT (user_id, role) DO NOTHING`,
          [targetUserId, actor.id],
        );
      } else {
        await client.query(`DELETE FROM user_roles WHERE user_id = $1 AND role = 'ADMIN_OPS'`, [
          targetUserId,
        ]);
      }

      const afterRes = await client.query<{ role: UserRole }>(
        `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role ASC`,
        [targetUserId],
      );
      const afterRoles = afterRes.rows.map((r) => r.role);

      // Avoid emitting misleading audit rows on no-op GRANT/REVOKE requests.
      if (beforeRoles.join(',') !== afterRoles.join(',')) {
        await insertAdminAuditLog(client, {
          actor,
          action: body.action === 'GRANT' ? 'USER_ROLE_GRANTED' : 'USER_ROLE_REVOKED',
          entityType: 'user',
          entityId: targetUserId,
          beforeState: { roles: beforeRoles },
          afterState: { roles: afterRoles, changedRole: body.role },
          reason: body.reason,
        });
      }

      return { userId: targetUserId, roles: afterRoles };
    });
  }

  async function listAuditLogs(query: ListAuditLogsQuery) {
    const { rows, total } = await queryAuditLogs(pool, query);
    return {
      items: rows.map((row) => ({
        id: row.id,
        actorId: row.actor_id,
        actorRole: row.actor_role,
        actorType: row.actor_type,
        operatorIdentifier: row.operator_identifier,
        authorizedBy: row.authorized_by,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        beforeState: sanitizeAuditJson(row.before_state),
        afterState: sanitizeAuditJson(row.after_state),
        reason: row.reason,
        ipAddress: row.ip_address,
        requestId: row.request_id,
        createdAt: row.created_at.toISOString(),
      })),
      pagination: buildPaginationMeta(query.page, query.limit, total),
    };
  }

  return {
    listVendorApplications,
    approveVendorApplication,
    rejectVendorApplication,
    getVendorStoreStatus,
    updateVendorStoreStatus,
    listUsers,
    updateUserStatus,
    updateUserRole,
    listAuditLogs,
  };
}

export type AdminService = ReturnType<typeof createAdminService>;
