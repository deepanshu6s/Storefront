import type { Pool } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../middleware/errorHandler.js';
import { INDIAN_STATE_NAME_BY_CODE } from '../../shared/indianStates.js';
import {
  findUserById,
  getUserRoles,
  insertAuthAuditLog,
  lockRefreshTokenFamily,
  revokeAllUserSessions,
  revokeFamily,
} from '../auth/auth.repository.js';
import { hashPassword, validatePasswordPolicy, verifyPassword } from '../auth/password.js';
import {
  clearDefaultAddress,
  countAddressesForUser,
  deleteOwnedAddress,
  findOwnedAddressForUpdate,
  findOwnedSessionFamily,
  findStoreSummaryByOwner,
  insertAddress,
  listActiveSessionsForUser,
  listAddressesForUser,
  lockUserRow,
  updateAddressRow,
  updateUserFullName,
  type AddressRow,
} from './users.repository.js';
import type { CreateAddressBody, UpdateAddressBody, UpdateProfileBody } from './users.validator.js';

function mapAddress(row: AddressRow) {
  return {
    id: row.id,
    label: row.label,
    recipientName: row.recipient_name,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    state: row.state,
    stateCode: row.state_code,
    postalCode: row.postal_code,
    countryCode: row.country_code,
    phone: row.phone,
    isDefault: row.is_default,
    createdAt: row.created_at.toISOString(),
  };
}

export function createUsersService(pool: Pool) {
  async function getProfile(userId: string) {
    const user = await findUserById(pool, userId);
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }
    const [roles, store] = await Promise.all([
      getUserRoles(pool, userId),
      findStoreSummaryByOwner(pool, userId),
    ]);
    return {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      isActive: user.is_active,
      roles,
      store: store
        ? {
            id: store.id,
            name: store.name,
            slug: store.slug,
            status: store.status,
          }
        : null,
      createdAt: user.created_at.toISOString(),
    };
  }

  async function updateProfile(
    userId: string,
    input: UpdateProfileBody,
    meta: { ipAddress: string | null; requestId: string },
  ): Promise<{ profile: Awaited<ReturnType<typeof getProfile>>; passwordChanged: boolean }> {
    let newPasswordHash: string | null = null;
    let previousPasswordHash: string | null = null;

    if (input.newPassword !== undefined) {
      // SEC-P2-01: Validate cheap policy checks BEFORE invoking scrypt.
      const policy = validatePasswordPolicy(input.newPassword);
      if (!policy.ok) {
        throw new AppError(400, policy.code, policy.message);
      }
      const user = await findUserById(pool, userId);
      if (!user || !user.is_active) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }
      const currentCheck = await verifyPassword(input.currentPassword!, user.password_hash);
      if (!currentCheck.valid) {
        throw new AppError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
      }
      previousPasswordHash = user.password_hash;
      newPasswordHash = await hashPassword(policy.normalized);
    }

    await withTransaction(pool, async (client) => {
      if (newPasswordHash !== null && previousPasswordHash !== null) {
        // SEC-P2-01: Guard against concurrent deactivation or password change during scrypt window.
        const updated = await client.query(
          `UPDATE users SET password_hash = $2 WHERE id = $1 AND password_hash = $3 AND is_active = TRUE`,
          [userId, newPasswordHash, previousPasswordHash],
        );
        if ((updated.rowCount ?? 0) === 0) {
          throw new AppError(
            409,
            'ACCOUNT_STATE_CHANGED',
            'Account state changed while updating password. Please try again.',
          );
        }
        if (input.fullName !== undefined) {
          await updateUserFullName(client, userId, input.fullName);
        }
        const revokedSessions = await revokeAllUserSessions(client, userId, 'PASSWORD_CHANGE');
        await insertAuthAuditLog(client, {
          actorId: userId,
          actorRole: null,
          action: 'USER_PASSWORD_CHANGED',
          entityType: 'user',
          entityId: userId,
          afterState: { revokedSessions },
          reason: 'User changed password via profile settings.',
          ipAddress: meta.ipAddress,
          requestId: meta.requestId,
        });
      } else if (input.fullName !== undefined) {
        await updateUserFullName(client, userId, input.fullName);
      }
    });

    return {
      profile: await getProfile(userId),
      passwordChanged: newPasswordHash !== null,
    };
  }

  async function listSessions(userId: string) {
    const sessions = await listActiveSessionsForUser(pool, userId);
    return sessions.map((s) => ({
      id: s.id,
      familyId: s.family_id,
      deviceInfo: s.device_info,
      ipAddress: s.ip_address,
      createdAt: s.created_at.toISOString(),
      expiresAt: s.expires_at.toISOString(),
    }));
  }

  async function revokeSession(userId: string, sessionId: string): Promise<void> {
    const found = await withTransaction(pool, async (client) => {
      // Match refresh()'s lock order: non-locking lookup -> family advisory lock -> ownership check -> revoke.
      const lookup = await client.query<{ family_id: string }>(
        `SELECT family_id FROM refresh_tokens WHERE id = $1 AND user_id = $2`,
        [sessionId, userId],
      );
      const familyId = lookup.rows[0]?.family_id;
      if (!familyId) return false;
      await lockRefreshTokenFamily(client, familyId);
      const verifiedFamilyId = await findOwnedSessionFamily(client, sessionId, userId);
      if (!verifiedFamilyId) return false;
      await revokeFamily(client, verifiedFamilyId, 'SESSION_REVOKED');
      return true;
    });
    if (!found) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found.');
    }
  }

  async function listAddresses(userId: string) {
    const rows = await listAddressesForUser(pool, userId);
    return rows.map(mapAddress);
  }

  async function createAddress(userId: string, input: CreateAddressBody) {
    const canonicalState = INDIAN_STATE_NAME_BY_CODE.get(input.stateCode);
    if (!canonicalState) {
      throw new AppError(400, 'INVALID_STATE_CODE', 'Invalid Indian state or UT code.');
    }

    const row = await withTransaction(pool, async (client) => {
      await lockUserRow(client, userId);
      const existingCount = await countAddressesForUser(client, userId);
      const shouldBeDefault = input.isDefault ?? existingCount === 0;
      if (shouldBeDefault) {
        await clearDefaultAddress(client, userId);
      }
      return insertAddress(client, userId, {
        label: input.label,
        recipientName: input.recipientName,
        line1: input.line1,
        line2: input.line2 ?? null,
        city: input.city,
        state: canonicalState,
        stateCode: input.stateCode,
        postalCode: input.postalCode,
        phone: input.phone,
        isDefault: shouldBeDefault,
      });
    });

    return mapAddress(row);
  }

  async function updateAddress(userId: string, addressId: string, input: UpdateAddressBody) {
    const row = await withTransaction(pool, async (client) => {
      await lockUserRow(client, userId);
      const existing = await findOwnedAddressForUpdate(client, addressId, userId);
      if (!existing) {
        return null;
      }

      const nextStateCode = input.stateCode ?? existing.state_code;
      const canonicalState = INDIAN_STATE_NAME_BY_CODE.get(nextStateCode);
      if (!canonicalState) {
        throw new AppError(400, 'INVALID_STATE_CODE', 'Invalid Indian state or UT code.');
      }

      const nextDefault = input.isDefault ?? existing.is_default;
      if (nextDefault && !existing.is_default) {
        await clearDefaultAddress(client, userId);
      }

      return updateAddressRow(client, addressId, userId, {
        label: input.label ?? existing.label,
        recipientName: input.recipientName ?? existing.recipient_name,
        line1: input.line1 ?? existing.line1,
        line2: input.line2 !== undefined ? input.line2 : existing.line2,
        city: input.city ?? existing.city,
        state: canonicalState,
        stateCode: nextStateCode,
        postalCode: input.postalCode ?? existing.postal_code,
        phone: input.phone ?? existing.phone,
        isDefault: nextDefault,
      });
    });

    if (!row) {
      throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
    }
    return mapAddress(row);
  }

  async function deleteAddress(userId: string, addressId: string): Promise<void> {
    const deleted = await withTransaction(pool, async (client) => {
      await lockUserRow(client, userId);
      return deleteOwnedAddress(client, addressId, userId);
    });
    if (!deleted) {
      throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found.');
    }
  }

  return {
    getProfile,
    updateProfile,
    listSessions,
    revokeSession,
    listAddresses,
    createAddress,
    updateAddress,
    deleteAddress,
  };
}

export type UsersService = ReturnType<typeof createUsersService>;
