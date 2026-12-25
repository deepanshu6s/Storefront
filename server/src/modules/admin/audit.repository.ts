import type { PoolClient } from 'pg';
import type { Queryable } from '../../db/types.js';
import type { UserRole } from '../../shared/roles.js';

export interface AuditActor {
  id: string;
  roles: UserRole[];
  ipAddress: string | null;
  requestId: string;
}

export function pickPrimaryAdminRole(roles: readonly UserRole[]): string {
  if (roles.includes('SUPER_ADMIN')) return 'SUPER_ADMIN';
  if (roles.includes('ADMIN_OPS')) return 'ADMIN_OPS';
  return roles[0] ?? 'UNKNOWN';
}

const REDACTED_JSON_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'currentpassword',
  'newpassword',
  'token',
  'tokenhash',
  'token_hash',
  'refreshtoken',
  'refresh_token',
  'accesstoken',
  'access_token',
  'csrftoken',
  'csrf_token',
  'secret',
  'client_secret',
]);

export function sanitizeAuditJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(sanitizeAuditJson);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_JSON_KEYS.has(key.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeAuditJson(val);
      }
    }
    return out;
  }
  return value;
}

export async function insertAdminAuditLog(
  client: PoolClient,
  params: {
    actor: AuditActor;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    reason?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (
       actor_id,
       actor_role,
       actor_type,
       action,
       entity_type,
       entity_id,
       before_state,
       after_state,
       reason,
       ip_address,
       request_id
     )
     VALUES ($1, $2, 'USER', $3, $4, $5, $6::JSONB, $7::JSONB, $8, $9::INET, $10)`,
    [
      params.actor.id,
      pickPrimaryAdminRole(params.actor.roles),
      params.action,
      params.entityType,
      params.entityId,
      params.beforeState ? JSON.stringify(sanitizeAuditJson(params.beforeState)) : null,
      params.afterState ? JSON.stringify(sanitizeAuditJson(params.afterState)) : null,
      params.reason ?? null,
      params.actor.ipAddress,
      params.actor.requestId,
    ],
  );
}

export interface AuditLogRow {
  id: string;
  actor_id: string | null;
  actor_role: string | null;
  actor_type: 'USER' | 'SYSTEM_WORKER' | 'OUT_OF_BAND_OPERATOR';
  operator_identifier: string | null;
  authorized_by: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  reason: string | null;
  ip_address: string | null;
  request_id: string | null;
  created_at: Date;
}

export async function queryAuditLogs(
  db: Queryable,
  filters: {
    actorId?: string;
    actorType?: string;
    action?: string;
    entityType?: string;
    entityId?: string;
    from?: string;
    to?: string;
    page: number;
    limit: number;
  },
): Promise<{ rows: AuditLogRow[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.actorId) {
    params.push(filters.actorId);
    conditions.push(`actor_id = $${params.length}`);
  }
  if (filters.actorType) {
    params.push(filters.actorType);
    conditions.push(`actor_type = $${params.length}`);
  }
  if (filters.action) {
    params.push(filters.action);
    conditions.push(`action = $${params.length}`);
  }
  if (filters.entityType) {
    params.push(filters.entityType);
    conditions.push(`entity_type = $${params.length}`);
  }
  if (filters.entityId) {
    params.push(filters.entityId);
    conditions.push(`entity_id = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    conditions.push(`created_at >= $${params.length}::TIMESTAMPTZ`);
  }
  if (filters.to) {
    params.push(filters.to);
    conditions.push(`created_at <= $${params.length}::TIMESTAMPTZ`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await db.query<{ count: string }>(
    `SELECT COUNT(*)::BIGINT AS count FROM audit_logs ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? '0');

  const offset = (filters.page - 1) * filters.limit;
  params.push(filters.limit, offset);
  const rowsRes = await db.query<AuditLogRow>(
    `SELECT id, actor_id, actor_role, actor_type, operator_identifier, authorized_by, action, entity_type, entity_id, before_state, after_state, reason, ip_address, request_id, created_at
     FROM audit_logs
     ${whereClause}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return { rows: rowsRes.rows, total };
}
