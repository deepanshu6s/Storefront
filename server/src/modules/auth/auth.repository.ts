import type { PoolClient } from 'pg';
import type { Queryable } from '../../db/types.js';
import type { UserRole } from '../../shared/roles.js';

export type RevokedReason =
  | 'ROTATED'
  | 'LOGOUT'
  | 'LOGOUT_ALL'
  | 'PASSWORD_CHANGE'
  | 'USER_DEACTIVATED'
  | 'ADMIN_REVOKED'
  | 'SESSION_REVOKED'
  | 'REUSE_DETECTED'
  | 'EXPIRED';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface RefreshTokenRow {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  replaced_by_token_id: string | null;
  device_info: string | null;
  ip_address: string | null;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: RevokedReason | null;
  created_at: Date;
}

export async function findUserByEmail(
  db: Queryable,
  normalizedEmail: string,
): Promise<UserRow | null> {
  const res = await db.query<UserRow>(
    `SELECT id, email, password_hash, full_name, is_active, created_at, updated_at
     FROM users
     WHERE LOWER(email) = LOWER($1)`,
    [normalizedEmail],
  );
  return res.rows[0] ?? null;
}

export async function findUserById(db: Queryable, userId: string): Promise<UserRow | null> {
  const res = await db.query<UserRow>(
    `SELECT id, email, password_hash, full_name, is_active, created_at, updated_at
     FROM users
     WHERE id = $1`,
    [userId],
  );
  return res.rows[0] ?? null;
}

export async function getUserRoles(db: Queryable, userId: string): Promise<UserRole[]> {
  const res = await db.query<{ role: UserRole }>(
    `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role ASC`,
    [userId],
  );
  return res.rows.map((row) => row.role);
}

export async function createCustomerUser(
  client: PoolClient,
  params: { email: string; passwordHash: string; fullName: string },
): Promise<UserRow> {
  const res = await client.query<UserRow>(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ($1, $2, $3)
     RETURNING id, email, password_hash, full_name, is_active, created_at, updated_at`,
    [params.email, params.passwordHash, params.fullName],
  );
  const user = res.rows[0]!;
  await client.query(
    `INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, 'CUSTOMER', NULL)`,
    [user.id],
  );
  return user;
}

export async function updatePasswordHash(
  db: Queryable,
  userId: string,
  newPasswordHash: string,
): Promise<void> {
  await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userId, newPasswordHash]);
}

export async function insertRefreshToken(
  client: PoolClient,
  params: {
    id?: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    deviceInfo: string | null;
    ipAddress: string | null;
    expiresAt: Date;
  },
): Promise<RefreshTokenRow> {
  const res = await client.query<RefreshTokenRow>(
    `INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, device_info, ip_address, expires_at)
     VALUES (COALESCE($1::UUID, gen_random_uuid()), $2, $3, $4, $5, $6::INET, $7)
     RETURNING id, user_id, family_id, token_hash, replaced_by_token_id, device_info, ip_address, expires_at, revoked_at, revoked_reason, created_at`,
    [
      params.id ?? null,
      params.userId,
      params.familyId,
      params.tokenHash,
      params.deviceInfo,
      params.ipAddress,
      params.expiresAt,
    ],
  );
  return res.rows[0]!;
}

export async function findRefreshTokenForUpdate(
  client: PoolClient,
  tokenHash: string,
): Promise<RefreshTokenRow | null> {
  const res = await client.query<RefreshTokenRow>(
    `SELECT id, user_id, family_id, token_hash, replaced_by_token_id, device_info, ip_address, expires_at, revoked_at, revoked_reason, created_at
     FROM refresh_tokens
     WHERE token_hash = $1
     FOR UPDATE`,
    [tokenHash],
  );
  return res.rows[0] ?? null;
}

export async function lockRefreshTokenFamily(client: PoolClient, familyId: string): Promise<void> {
  // DB-02: Serialize all mutations within a token family to prevent READ COMMITTED EPQ races
  // where a concurrent rotation inserts a new child token missed by revokeFamily().
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::TEXT, 0))`, [familyId]);
}

export async function findUserForShare(
  client: PoolClient,
  userId: string,
): Promise<UserRow | null> {
  const res = await client.query<UserRow>(
    `SELECT id, email, password_hash, full_name, is_active, created_at, updated_at
     FROM users
     WHERE id = $1
     FOR SHARE`,
    [userId],
  );
  return res.rows[0] ?? null;
}

export async function markTokenRevoked(
  client: PoolClient,
  tokenId: string,
  reason: RevokedReason,
): Promise<void> {
  await client.query(
    `UPDATE refresh_tokens
     SET revoked_at = NOW(), revoked_reason = $2
     WHERE id = $1 AND revoked_at IS NULL`,
    [tokenId, reason],
  );
}

export async function linkReplacedBy(
  client: PoolClient,
  oldTokenId: string,
  newTokenId: string,
): Promise<void> {
  await client.query(
    `UPDATE refresh_tokens
     SET replaced_by_token_id = $2
     WHERE id = $1`,
    [oldTokenId, newTokenId],
  );
}

export async function revokeFamily(
  client: PoolClient,
  familyId: string,
  reason: RevokedReason,
): Promise<number> {
  const res = await client.query(
    `UPDATE refresh_tokens
     SET revoked_at = NOW(), revoked_reason = $2
     WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, reason],
  );
  return res.rowCount ?? 0;
}

export async function revokeAllUserSessions(
  client: PoolClient,
  userId: string,
  reason: RevokedReason,
  excludeFamilyId?: string,
): Promise<number> {
  const res = excludeFamilyId
    ? await client.query(
        `UPDATE refresh_tokens
         SET revoked_at = NOW(), revoked_reason = $2
         WHERE user_id = $1 AND revoked_at IS NULL AND family_id <> $3`,
        [userId, reason, excludeFamilyId],
      )
    : await client.query(
        `UPDATE refresh_tokens
         SET revoked_at = NOW(), revoked_reason = $2
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId, reason],
      );
  return res.rowCount ?? 0;
}

export async function insertAuthAuditLog(
  client: PoolClient,
  params: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null;
    afterState?: Record<string, unknown> | null;
    reason?: string | null;
    ipAddress?: string | null;
    requestId?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (actor_id, actor_role, actor_type, action, entity_type, entity_id, before_state, after_state, reason, ip_address, request_id)
     VALUES ($1, $2, 'USER', $3, $4, $5, $6::JSONB, $7::JSONB, $8, $9::INET, $10)`,
    [
      params.actorId,
      params.actorRole,
      params.action,
      params.entityType,
      params.entityId,
      params.beforeState ? JSON.stringify(params.beforeState) : null,
      params.afterState ? JSON.stringify(params.afterState) : null,
      params.reason ?? null,
      params.ipAddress ?? null,
      params.requestId ?? null,
    ],
  );
}
