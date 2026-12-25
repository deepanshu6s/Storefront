import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import type { AppConfig } from '../config/env.js';
import { AppError } from './errorHandler.js';
import { verifyAccessToken } from '../modules/auth/tokens.js';
import type { UserRole } from '../shared/roles.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  roles: UserRole[];
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthenticatedUser;
    vendorStoreId?: string;
  }
}

export function createRequireAuth(pool: Pool, config: AppConfig) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const header = req.header('authorization');
      if (!header || !header.startsWith('Bearer ')) {
        throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required.');
      }
      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required.');
      }

      let verified;
      try {
        verified = await verifyAccessToken(token, config);
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? (err as { code?: string }).code
            : undefined;
        if (code === 'ERR_JWT_EXPIRED') {
          throw new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired.');
        }
        throw new AppError(401, 'TOKEN_INVALID', 'Invalid access token.');
      }

      // OD-02: Always re-check users.is_active and live user_roles in PostgreSQL (zero Redis dependency).
      const userRes = await pool.query<{
        id: string;
        email: string;
        full_name: string;
        is_active: boolean;
      }>(`SELECT id, email, full_name, is_active FROM users WHERE id = $1`, [verified.userId]);

      const userRow = userRes.rows[0];
      if (!userRow) {
        throw new AppError(401, 'TOKEN_INVALID', 'Invalid access token.');
      }
      if (!userRow.is_active) {
        throw new AppError(401, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
      }

      const rolesRes = await pool.query<{ role: UserRole }>(
        `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role ASC`,
        [userRow.id],
      );

      req.user = {
        id: userRow.id,
        email: userRow.email,
        fullName: userRow.full_name,
        roles: rolesRes.rows.map((r) => r.role),
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'AUTH_REQUIRED', 'Authentication is required.'));
      return;
    }
    const permitted = allowedRoles.some((role) => req.user!.roles.includes(role));
    if (!permitted) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
      return;
    }
    next();
  };
}

export function createRequireActiveVendor(pool: Pool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError(401, 'AUTH_REQUIRED', 'Authentication is required.');
      }
      if (!req.user.roles.includes('VENDOR')) {
        throw new AppError(403, 'FORBIDDEN', 'Vendor role is required.');
      }
      // Derive store_id exclusively from authenticated user_id -> stores.owner_user_id.
      const storeRes = await pool.query<{ id: string; status: string }>(
        `SELECT id, status FROM stores WHERE owner_user_id = $1`,
        [req.user.id],
      );
      const store = storeRes.rows[0];
      if (!store || store.status !== 'ACTIVE') {
        throw new AppError(403, 'VENDOR_STORE_INACTIVE', 'An active vendor store is required.');
      }
      req.vendorStoreId = store.id;
      next();
    } catch (err) {
      next(err);
    }
  };
}
