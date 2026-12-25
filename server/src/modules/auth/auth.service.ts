import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AppConfig } from '../../config/env.js';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { UserRole } from '../../shared/roles.js';
import {
  createCustomerUser,
  findRefreshTokenForUpdate,
  findUserByEmail,
  findUserForShare,
  getUserRoles,
  insertAuthAuditLog,
  insertRefreshToken,
  linkReplacedBy,
  lockRefreshTokenFamily,
  markTokenRevoked,
  revokeAllUserSessions,
  revokeFamily,
  updatePasswordHash,
} from './auth.repository.js';
import {
  hashPassword,
  validatePasswordPolicy,
  verifyAgainstDummy,
  verifyPassword,
} from './password.js';
import { generateRefreshToken, hashRefreshToken, signAccessToken } from './tokens.js';

export interface SafeUserDTO {
  id: string;
  email: string;
  fullName: string;
  roles: UserRole[];
  isActive: boolean;
}

export interface AuthSessionResult {
  user: SafeUserDTO;
  accessToken: string;
  expiresInSeconds: number;
  rawRefreshToken: string;
  refreshTokenHash: string;
}

export interface RequestMeta {
  deviceInfo: string | null;
  ipAddress: string | null;
  requestId: string;
}

function sanitizeDeviceInfo(userAgent: string | undefined): string | null {
  if (!userAgent) return null;
  const trimmed = userAgent.trim().slice(0, 200);
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function createAuthService(pool: Pool, config: AppConfig) {
  function buildExpiry(): Date {
    return new Date(Date.now() + config.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
  }

  async function register(
    input: { email: string; password: string; fullName: string },
    meta: RequestMeta,
  ): Promise<AuthSessionResult> {
    const policy = validatePasswordPolicy(input.password);
    if (!policy.ok) {
      throw new AppError(400, policy.code, policy.message);
    }

    const email = normalizeEmail(input.email);
    const passwordHash = await hashPassword(policy.normalized);
    const { rawToken, tokenHash } = generateRefreshToken();
    const familyId = randomUUID();

    try {
      const user = await withTransaction(pool, async (client) => {
        const created = await createCustomerUser(client, {
          email,
          passwordHash,
          fullName: input.fullName.trim(),
        });
        await insertRefreshToken(client, {
          userId: created.id,
          familyId,
          tokenHash,
          deviceInfo: sanitizeDeviceInfo(meta.deviceInfo ?? undefined),
          ipAddress: meta.ipAddress,
          expiresAt: buildExpiry(),
        });
        return created;
      });

      const signed = await signAccessToken(user.id, config);
      return {
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          roles: ['CUSTOMER'],
          isActive: user.is_active,
        },
        accessToken: signed.token,
        expiresInSeconds: signed.expiresInSeconds,
        rawRefreshToken: rawToken,
        refreshTokenHash: tokenHash,
      };
    } catch (err) {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: string }).code
          : undefined;
      if (pgCode === '23505') {
        throw new AppError(
          409,
          'EMAIL_ALREADY_REGISTERED',
          'An account with this email already exists.',
        );
      }
      throw err;
    }
  }

  async function login(
    input: { email: string; password: string },
    meta: RequestMeta,
  ): Promise<AuthSessionResult> {
    const email = normalizeEmail(input.email);
    const user = await findUserByEmail(pool, email);

    if (!user) {
      await verifyAgainstDummy(input.password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const verification = await verifyPassword(input.password, user.password_hash);
    if (!verification.valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (!user.is_active) {
      throw new AppError(401, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
    }

    const upgradedHash = verification.needsRehash ? await hashPassword(input.password) : null;
    const { rawToken, tokenHash } = generateRefreshToken();
    const familyId = randomUUID();

    const roles = await withTransaction(pool, async (client) => {
      // DB-05: Re-check is_active under row lock to prevent issuing sessions to concurrently deactivated users.
      const lockedUser = await findUserForShare(client, user.id);
      if (!lockedUser || !lockedUser.is_active) {
        throw new AppError(401, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
      }
      if (upgradedHash) {
        await updatePasswordHash(client, user.id, upgradedHash);
      }
      await insertRefreshToken(client, {
        userId: user.id,
        familyId,
        tokenHash,
        deviceInfo: sanitizeDeviceInfo(meta.deviceInfo ?? undefined),
        ipAddress: meta.ipAddress,
        expiresAt: buildExpiry(),
      });
      return getUserRoles(client, user.id);
    });

    const signed = await signAccessToken(user.id, config);
    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        roles,
        isActive: user.is_active,
      },
      accessToken: signed.token,
      expiresInSeconds: signed.expiresInSeconds,
      rawRefreshToken: rawToken,
      refreshTokenHash: tokenHash,
    };
  }

  /**
   * Transactional refresh with strict replay detection (OD-02, OD-10, OD-12).
   *
   * Returns a discriminated outcome from `withTransaction` so security revocations
   * (family revocation + audit_logs) ALWAYS commit BEFORE throwing HTTP 401.
   */
  async function refresh(rawRefreshToken: string, meta: RequestMeta): Promise<AuthSessionResult> {
    const presentedHash = hashRefreshToken(rawRefreshToken);

    type RefreshOutcome =
      | { status: 'ok'; result: AuthSessionResult }
      | { status: 'invalid' }
      | { status: 'expired' }
      | { status: 'revoked' }
      | { status: 'reused' }
      | { status: 'disabled' };

    const outcome = await withTransaction<RefreshOutcome>(pool, async (client) => {
      // Look up family_id first so we acquire the family advisory lock consistently before row locks.
      const lookupRes = await client.query<{ family_id: string }>(
        `SELECT family_id FROM refresh_tokens WHERE token_hash = $1`,
        [presentedHash],
      );
      const familyId = lookupRes.rows[0]?.family_id;
      if (!familyId) {
        return { status: 'invalid' };
      }
      await lockRefreshTokenFamily(client, familyId);

      const tokenRow = await findRefreshTokenForUpdate(client, presentedHash);
      if (!tokenRow) {
        return { status: 'invalid' };
      }

      // True replay detection: distinguish ROTATED replay from ordinary logout/deactivation/revocation.
      const isRotatedReplay =
        tokenRow.replaced_by_token_id !== null || tokenRow.revoked_reason === 'ROTATED';

      if (isRotatedReplay) {
        const revokedCount = await revokeFamily(client, tokenRow.family_id, 'REUSE_DETECTED');
        await insertAuthAuditLog(client, {
          actorId: tokenRow.user_id,
          actorRole: null,
          action: 'REFRESH_TOKEN_REUSE_DETECTED',
          entityType: 'refresh_token_family',
          entityId: tokenRow.family_id,
          afterState: {
            revokedActiveTokens: revokedCount,
            reusedTokenId: tokenRow.id,
          },
          reason: 'Previously rotated refresh token presented again; family revoked.',
          ipAddress: meta.ipAddress,
          requestId: meta.requestId,
        });
        return { status: 'reused' };
      }

      if (tokenRow.revoked_at !== null) {
        return { status: 'revoked' };
      }

      if (tokenRow.expires_at.getTime() <= Date.now()) {
        await markTokenRevoked(client, tokenRow.id, 'EXPIRED');
        return { status: 'expired' };
      }

      // DB-05: Lock user row FOR SHARE so deactivation cannot race with issuing a replacement token.
      const user = await findUserForShare(client, tokenRow.user_id);
      if (!user || !user.is_active) {
        await revokeFamily(client, tokenRow.family_id, 'USER_DEACTIVATED');
        return { status: 'disabled' };
      }

      // Exact order to satisfy uq_refresh_tokens_one_active_per_family and chk_refresh_tokens_rotated_revoked:
      // 1) Revoke old row (ROTATED) -> 2) Insert new child row -> 3) Link replaced_by_token_id.
      const newTokenId = randomUUID();
      const { rawToken: newRawToken, tokenHash: newTokenHash } = generateRefreshToken();

      await markTokenRevoked(client, tokenRow.id, 'ROTATED');
      await insertRefreshToken(client, {
        id: newTokenId,
        userId: user.id,
        familyId: tokenRow.family_id,
        tokenHash: newTokenHash,
        deviceInfo: sanitizeDeviceInfo(meta.deviceInfo ?? undefined) ?? tokenRow.device_info,
        ipAddress: meta.ipAddress,
        expiresAt: buildExpiry(),
      });
      await linkReplacedBy(client, tokenRow.id, newTokenId);

      const roles = await getUserRoles(client, user.id);
      const signed = await signAccessToken(user.id, config);

      return {
        status: 'ok',
        result: {
          user: {
            id: user.id,
            email: user.email,
            fullName: user.full_name,
            roles,
            isActive: user.is_active,
          },
          accessToken: signed.token,
          expiresInSeconds: signed.expiresInSeconds,
          rawRefreshToken: newRawToken,
          refreshTokenHash: newTokenHash,
        },
      };
    });

    if (outcome.status === 'ok') {
      return outcome.result;
    }
    if (outcome.status === 'reused') {
      throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session revoked due to security check.');
    }
    if (outcome.status === 'disabled') {
      throw new AppError(401, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
    }
    if (outcome.status === 'expired') {
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh session has expired.');
    }
    throw new AppError(401, 'REFRESH_TOKEN_INVALID', 'Refresh session is no longer valid.');
  }

  /**
   * Idempotent logout supporting expired access JWTs (OD-12).
   * Never reveals whether a specific session or user existed.
   */
  async function logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return;
    const tokenHash = hashRefreshToken(rawRefreshToken);
    await withTransaction(pool, async (client) => {
      const lookup = await client.query<{ family_id: string }>(
        `SELECT family_id FROM refresh_tokens WHERE token_hash = $1`,
        [tokenHash],
      );
      const familyId = lookup.rows[0]?.family_id;
      if (!familyId) return;
      await lockRefreshTokenFamily(client, familyId);
      await revokeFamily(client, familyId, 'LOGOUT');
    });
  }

  async function logoutAll(userId: string): Promise<void> {
    await withTransaction(pool, async (client) => {
      await revokeAllUserSessions(client, userId, 'LOGOUT_ALL');
    });
  }

  return { register, login, refresh, logout, logoutAll };
}

export type AuthService = ReturnType<typeof createAuthService>;
