import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../../db/transaction.js';
import type { Queryable } from '../../db/types.js';
import { AppError } from '../../middleware/errorHandler.js';
import { INDIAN_STATE_NAME_BY_CODE } from '../../shared/indianStates.js';
import type { CreateVendorApplicationBody } from './vendors.validator.js';

export interface VendorApplicationRow {
  id: string;
  user_id: string;
  proposed_store_name: string;
  business_email: string;
  origin_state: string;
  origin_state_code: string;
  description: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewed_by: string | null;
  review_notes: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

export function mapVendorApplication(row: VendorApplicationRow) {
  return {
    id: row.id,
    userId: row.user_id,
    proposedStoreName: row.proposed_store_name,
    businessEmail: row.business_email,
    originState: row.origin_state,
    originStateCode: row.origin_state_code,
    description: row.description,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewNotes: row.review_notes,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

export async function findVendorApplicationsByUser(
  db: Queryable,
  userId: string,
): Promise<VendorApplicationRow[]> {
  const res = await db.query<VendorApplicationRow>(
    `SELECT id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at
     FROM vendor_applications
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );
  return res.rows;
}

export async function hasExistingStore(client: PoolClient, userId: string): Promise<boolean> {
  const res = await client.query(`SELECT 1 FROM stores WHERE owner_user_id = $1`, [userId]);
  return (res.rowCount ?? 0) > 0;
}

export async function hasVendorRole(client: PoolClient, userId: string): Promise<boolean> {
  const res = await client.query(
    `SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'VENDOR'`,
    [userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export function createVendorsService(pool: Pool) {
  async function submitApplication(userId: string, input: CreateVendorApplicationBody) {
    const originState = INDIAN_STATE_NAME_BY_CODE.get(input.originStateCode);
    if (!originState) {
      throw new AppError(400, 'INVALID_STATE_CODE', 'Invalid Indian state or UT code.');
    }

    try {
      const row = await withTransaction(pool, async (client) => {
        // Lock user row to serialize duplicate application attempts.
        await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);

        if ((await hasVendorRole(client, userId)) || (await hasExistingStore(client, userId))) {
          throw new AppError(
            409,
            'ALREADY_VENDOR',
            'Your account already has a vendor store or approved vendor role.',
          );
        }

        const existingRes = await client.query<{ status: string }>(
          `SELECT status FROM vendor_applications WHERE user_id = $1 AND status IN ('PENDING', 'APPROVED')`,
          [userId],
        );
        if (existingRes.rows.some((r) => r.status === 'APPROVED')) {
          throw new AppError(
            409,
            'ALREADY_VENDOR',
            'You already have an approved vendor application.',
          );
        }
        if (existingRes.rows.some((r) => r.status === 'PENDING')) {
          throw new AppError(
            409,
            'APPLICATION_ALREADY_PENDING',
            'You already have a pending vendor application.',
          );
        }

        const res = await client.query<VendorApplicationRow>(
          `INSERT INTO vendor_applications (user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
           RETURNING id, user_id, proposed_store_name, business_email, origin_state, origin_state_code, description, status, reviewed_by, review_notes, reviewed_at, created_at`,
          [
            userId,
            input.proposedStoreName,
            input.businessEmail.toLowerCase(),
            originState,
            input.originStateCode,
            input.description,
          ],
        );
        return res.rows[0]!;
      });

      return mapVendorApplication(row);
    } catch (err) {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: string }).code
          : undefined;
      if (pgCode === '23505') {
        const constraint =
          typeof err === 'object' && err !== null && 'constraint' in err
            ? (err as { constraint?: string }).constraint
            : undefined;
        if (constraint === 'uq_vendor_applications_approved_user') {
          throw new AppError(
            409,
            'ALREADY_VENDOR',
            'You already have an approved vendor application.',
          );
        }
        if (constraint === 'uq_vendor_applications_pending_user') {
          throw new AppError(
            409,
            'APPLICATION_ALREADY_PENDING',
            'You already have a pending vendor application.',
          );
        }
      }
      throw err;
    }
  }

  async function getMyApplications(userId: string) {
    const rows = await findVendorApplicationsByUser(pool, userId);
    return rows.map(mapVendorApplication);
  }

  return { submitApplication, getMyApplications };
}

export type VendorsService = ReturnType<typeof createVendorsService>;
