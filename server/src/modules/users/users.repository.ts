import type { PoolClient } from 'pg';
import type { Queryable } from '../../db/types.js';

export interface AddressRow {
  id: string;
  user_id: string;
  label: string;
  recipient_name: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  state_code: string;
  postal_code: string;
  country_code: string;
  phone: string;
  is_default: boolean;
  created_at: Date;
}

export interface SessionRow {
  id: string;
  family_id: string;
  device_info: string | null;
  ip_address: string | null;
  created_at: Date;
  expires_at: Date;
}

export interface StoreSummaryRow {
  id: string;
  name: string;
  slug: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

export async function findStoreSummaryByOwner(
  db: Queryable,
  userId: string,
): Promise<StoreSummaryRow | null> {
  const res = await db.query<StoreSummaryRow>(
    `SELECT id, name, slug, status FROM stores WHERE owner_user_id = $1`,
    [userId],
  );
  return res.rows[0] ?? null;
}

export async function updateUserFullName(
  client: PoolClient,
  userId: string,
  fullName: string,
): Promise<void> {
  await client.query(`UPDATE users SET full_name = $2 WHERE id = $1`, [userId, fullName]);
}

export async function listActiveSessionsForUser(
  db: Queryable,
  userId: string,
): Promise<SessionRow[]> {
  const res = await db.query<SessionRow>(
    `SELECT id, family_id, device_info, ip_address, created_at, expires_at
     FROM refresh_tokens
     WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
     ORDER BY created_at DESC`,
    [userId],
  );
  return res.rows;
}

export async function findOwnedSessionFamily(
  client: PoolClient,
  sessionId: string,
  userId: string,
): Promise<string | null> {
  const res = await client.query<{ family_id: string }>(
    `SELECT family_id
     FROM refresh_tokens
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [sessionId, userId],
  );
  return res.rows[0]?.family_id ?? null;
}

export async function listAddressesForUser(db: Queryable, userId: string): Promise<AddressRow[]> {
  const res = await db.query<AddressRow>(
    `SELECT id, user_id, label, recipient_name, line1, line2, city, state, state_code, postal_code, country_code, phone, is_default, created_at
     FROM addresses
     WHERE user_id = $1
     ORDER BY is_default DESC, created_at DESC`,
    [userId],
  );
  return res.rows;
}

export async function countAddressesForUser(client: PoolClient, userId: string): Promise<number> {
  const res = await client.query<{ count: string }>(
    `SELECT COUNT(*)::BIGINT AS count FROM addresses WHERE user_id = $1`,
    [userId],
  );
  return Number(res.rows[0]?.count ?? '0');
}

export async function lockUserRow(client: PoolClient, userId: string): Promise<void> {
  // Serialize concurrent default-address swaps per user to prevent uq_addresses_default_per_user races.
  await client.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);
}

export async function clearDefaultAddress(client: PoolClient, userId: string): Promise<void> {
  await client.query(
    `UPDATE addresses SET is_default = FALSE WHERE user_id = $1 AND is_default = TRUE`,
    [userId],
  );
}

export async function insertAddress(
  client: PoolClient,
  userId: string,
  data: {
    label: string;
    recipientName: string;
    line1: string;
    line2: string | null;
    city: string;
    state: string;
    stateCode: string;
    postalCode: string;
    phone: string;
    isDefault: boolean;
  },
): Promise<AddressRow> {
  const res = await client.query<AddressRow>(
    `INSERT INTO addresses (user_id, label, recipient_name, line1, line2, city, state, state_code, postal_code, country_code, phone, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'IN', $10, $11)
     RETURNING id, user_id, label, recipient_name, line1, line2, city, state, state_code, postal_code, country_code, phone, is_default, created_at`,
    [
      userId,
      data.label,
      data.recipientName,
      data.line1,
      data.line2,
      data.city,
      data.state,
      data.stateCode,
      data.postalCode,
      data.phone,
      data.isDefault,
    ],
  );
  return res.rows[0]!;
}

export async function findOwnedAddressForUpdate(
  client: PoolClient,
  addressId: string,
  userId: string,
): Promise<AddressRow | null> {
  const res = await client.query<AddressRow>(
    `SELECT id, user_id, label, recipient_name, line1, line2, city, state, state_code, postal_code, country_code, phone, is_default, created_at
     FROM addresses
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [addressId, userId],
  );
  return res.rows[0] ?? null;
}

export async function updateAddressRow(
  client: PoolClient,
  addressId: string,
  userId: string,
  data: {
    label: string;
    recipientName: string;
    line1: string;
    line2: string | null;
    city: string;
    state: string;
    stateCode: string;
    postalCode: string;
    phone: string;
    isDefault: boolean;
  },
): Promise<AddressRow> {
  const res = await client.query<AddressRow>(
    `UPDATE addresses
     SET label = $3,
         recipient_name = $4,
         line1 = $5,
         line2 = $6,
         city = $7,
         state = $8,
         state_code = $9,
         postal_code = $10,
         phone = $11,
         is_default = $12
     WHERE id = $1 AND user_id = $2
     RETURNING id, user_id, label, recipient_name, line1, line2, city, state, state_code, postal_code, country_code, phone, is_default, created_at`,
    [
      addressId,
      userId,
      data.label,
      data.recipientName,
      data.line1,
      data.line2,
      data.city,
      data.state,
      data.stateCode,
      data.postalCode,
      data.phone,
      data.isDefault,
    ],
  );
  return res.rows[0]!;
}

export async function deleteOwnedAddress(
  client: PoolClient,
  addressId: string,
  userId: string,
): Promise<boolean> {
  const res = await client.query(`DELETE FROM addresses WHERE id = $1 AND user_id = $2`, [
    addressId,
    userId,
  ]);
  return (res.rowCount ?? 0) > 0;
}
