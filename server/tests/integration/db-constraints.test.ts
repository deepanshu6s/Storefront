import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiDbPool } from '../../src/config/db.js';
import { getConfig } from '../../src/config/env.js';
import { runReconciliationChecks } from '../../src/db/reconciliation.js';

interface Fixture {
  userId: string;
  vendorAUserId: string;
  vendorBUserId: string;
  storeAId: string;
  storeBId: string;
  categoryId: string;
  productAId: string;
  productBId: string;
  variantAId: string;
  variantBId: string;
  orderId: string;
  vendorOrderAId: string;
  orderItemAId: string;
  paymentId: string;
}

async function seedFixture(client: PoolClient): Promise<Fixture> {
  const userId = randomUUID();
  const vendorAUserId = randomUUID();
  const vendorBUserId = randomUUID();
  const storeAId = randomUUID();
  const storeBId = randomUUID();
  const categoryId = randomUUID();
  const productAId = randomUUID();
  const productBId = randomUUID();
  const variantAId = randomUUID();
  const variantBId = randomUUID();
  const orderId = randomUUID();
  const vendorOrderAId = randomUUID();
  const orderItemAId = randomUUID();
  const paymentId = randomUUID();

  await client.query(
    `INSERT INTO users (id, email, password_hash, full_name) VALUES
     ($1, $4, 'hash', 'Customer'),
     ($2, $5, 'hash', 'Vendor A'),
     ($3, $6, 'hash', 'Vendor B')`,
    [
      userId,
      vendorAUserId,
      vendorBUserId,
      `cust-${userId}@example.com`,
      `va-${vendorAUserId}@example.com`,
      `vb-${vendorBUserId}@example.com`,
    ],
  );
  await client.query(
    `INSERT INTO stores (id, owner_user_id, name, slug, state, state_code) VALUES
     ($1, $2, 'Store A', $5, 'Maharashtra', 'MH'),
     ($3, $4, 'Store B', $6, 'Karnataka', 'KA')`,
    [
      storeAId,
      vendorAUserId,
      storeBId,
      vendorBUserId,
      `store-a-${storeAId}`,
      `store-b-${storeBId}`,
    ],
  );
  await client.query(`INSERT INTO categories (id, name, slug) VALUES ($1, 'Ceramics', $2)`, [
    categoryId,
    `cat-${categoryId}`,
  ]);
  await client.query(
    `INSERT INTO products (id, store_id, category_id, title, slug, status) VALUES
     ($1, $2, $3, 'Cup A', $6, 'ACTIVE'),
     ($4, $5, $3, 'Cup B', $7, 'ACTIVE')`,
    [
      productAId,
      storeAId,
      categoryId,
      productBId,
      storeBId,
      `cup-a-${productAId}`,
      `cup-b-${productBId}`,
    ],
  );
  await client.query(
    `INSERT INTO product_variants (id, product_id, store_id, sku, title, price_minor) VALUES
     ($1, $2, $3, 'SKU-A', 'Default', 10000),
     ($4, $5, $6, 'SKU-B', 'Default', 20000)`,
    [variantAId, productAId, storeAId, variantBId, productBId, storeBId],
  );
  await client.query(
    `INSERT INTO inventory (variant_id, store_id, on_hand, reserved) VALUES
     ($1, $2, 10, 0),
     ($3, $4, 5, 0)`,
    [variantAId, storeAId, variantBId, storeBId],
  );
  await client.query(
    `INSERT INTO orders (id, order_number, customer_id, status, subtotal_minor, tax_minor, shipping_minor, total_minor, shipping_address_snapshot)
     VALUES ($1, $3, $2, 'PENDING_PAYMENT', 20000, 0, 5000, 25000, '{"state_code":"MH"}'::JSONB)`,
    [orderId, userId, `ORD-${orderId}`],
  );
  await client.query(
    `INSERT INTO vendor_orders (id, order_id, store_id, suborder_number, fulfillment_status, refund_status, subtotal_minor, tax_minor, shipping_minor, total_minor)
     VALUES ($1, $2, $3, $4, 'AWAITING_PAYMENT', 'NONE', 20000, 0, 5000, 25000)`,
    [vendorOrderAId, orderId, storeAId, `SUB-${vendorOrderAId}`],
  );
  await client.query(
    `INSERT INTO order_items (id, vendor_order_id, store_id, variant_id, sku_snapshot, title_snapshot, unit_price_minor, quantity, taxable_amount_minor, tax_classification_code, tax_rate_bps, tax_amount_minor, line_total_minor)
     VALUES ($1, $2, $3, $4, 'SKU-A', 'Cup A', 10000, 2, 20000, 'GST_DEMO_0', 0, 0, 20000)`,
    [orderItemAId, vendorOrderAId, storeAId, variantAId],
  );
  await client.query(
    `INSERT INTO payments (id, order_id, provider, idempotency_key, amount_minor, status)
     VALUES ($1, $2, 'MOCK', $3, 25000, 'INITIALIZING')`,
    [paymentId, orderId, `pi_create:${paymentId}`],
  );

  return {
    userId,
    vendorAUserId,
    vendorBUserId,
    storeAId,
    storeBId,
    categoryId,
    productAId,
    productBId,
    variantAId,
    variantBId,
    orderId,
    vendorOrderAId,
    orderItemAId,
    paymentId,
  };
}

async function expectPgError(
  client: PoolClient,
  savepoint: string,
  fn: () => Promise<unknown>,
  expectedCode: string,
): Promise<void> {
  await client.query(`SAVEPOINT ${savepoint}`);
  try {
    await fn();
    expect.unreachable(`Expected PostgreSQL error ${expectedCode}`);
  } catch (err) {
    const code = (err as { code?: string }).code;
    expect(code).toBe(expectedCode);
  } finally {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
  }
}

describe('PostgreSQL 18 schema constraints & invariants (DOC-05 / TC-03 / TC-37)', () => {
  let pool: Pool;

  beforeAll(() => {
    pool = createApiDbPool(getConfig());
  });

  afterAll(async () => {
    await pool.end();
  });

  async function withRollback(fn: (client: PoolClient, f: Fixture) => Promise<void>) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const fixture = await seedFixture(client);
      await fn(client, fixture);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('rejects negative on_hand and reserved > on_hand (23514)', async () => {
    await withRollback(async (client, f) => {
      await expectPgError(
        client,
        'sp_neg',
        () =>
          client.query(`UPDATE inventory SET on_hand = -1 WHERE variant_id = $1`, [f.variantAId]),
        '23514',
      );
      await expectPgError(
        client,
        'sp_res',
        () =>
          client.query(`UPDATE inventory SET reserved = 11 WHERE variant_id = $1`, [f.variantAId]),
        '23514',
      );
    });
  });

  it('enforces composite ownership FKs across stores, order items, and reservations (TC-03: 23503)', async () => {
    await withRollback(async (client, f) => {
      // Variant from Store B inserted into Store A's vendor_order
      await expectPgError(
        client,
        'sp_oi_store',
        () =>
          client.query(
            `INSERT INTO order_items (vendor_order_id, store_id, variant_id, sku_snapshot, title_snapshot, unit_price_minor, quantity, taxable_amount_minor, tax_classification_code, tax_rate_bps, tax_amount_minor, line_total_minor)
             VALUES ($1, $2, $3, 'SKU-B', 'Cup B', 20000, 1, 20000, 'GST_DEMO_0', 0, 0, 20000)`,
            [f.vendorOrderAId, f.storeAId, f.variantBId],
          ),
        '23503',
      );
      // stock_reservations with mismatched quantity (1 instead of 2)
      await expectPgError(
        client,
        'sp_sr_qty',
        () =>
          client.query(
            `INSERT INTO stock_reservations (order_id, vendor_order_id, order_item_id, variant_id, quantity, status, expires_at)
             VALUES ($1, $2, $3, $4, 1, 'ACTIVE', NOW() + INTERVAL '15 minutes')`,
            [f.orderId, f.vendorOrderAId, f.orderItemAId, f.variantAId],
          ),
        '23503',
      );
      // vendor_ledger_entries with Store B linked to Store A's vendor_order
      await expectPgError(
        client,
        'sp_vle_store',
        () =>
          client.query(
            `INSERT INTO vendor_ledger_entries (store_id, vendor_order_id, entry_type, direction, amount_minor, idempotency_key)
             VALUES ($1, $2, 'ORDER_SALE', 'CREDIT', 20000, 'idem-bad-store')`,
            [f.storeBId, f.vendorOrderAId],
          ),
        '23503',
      );
    });
  });

  it('enforces inventory_movements delta sign CHECK and append-only trigger', async () => {
    await withRollback(async (client, f) => {
      await expectPgError(
        client,
        'sp_mv_sign',
        () =>
          client.query(
            `INSERT INTO inventory_movements (variant_id, store_id, delta, reason_code)
             VALUES ($1, $2, 5, 'SALE')`,
            [f.variantAId, f.storeAId],
          ),
        '23514',
      );
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO inventory_movements (variant_id, store_id, delta, reason_code)
         VALUES ($1, $2, 10, 'INITIAL') RETURNING id`,
        [f.variantAId, f.storeAId],
      );
      await expectPgError(
        client,
        'sp_mv_upd',
        () =>
          client.query(`UPDATE inventory_movements SET delta = 9 WHERE id = $1`, [
            inserted.rows[0]?.id,
          ]),
        '42501',
      );
      await expectPgError(
        client,
        'sp_mv_del',
        () => client.query(`DELETE FROM inventory_movements WHERE id = $1`, [inserted.rows[0]?.id]),
        '42501',
      );
    });
  });

  it('enforces orthogonal vendor_orders states incl. EXPIRED + REFUND_PENDING (TC-37: 23514)', async () => {
    await withRollback(async (client, f) => {
      // Valid reconciliation states
      await client.query(
        `UPDATE vendor_orders SET fulfillment_status = 'EXPIRED', refund_status = 'REFUND_PENDING' WHERE id = $1`,
        [f.vendorOrderAId],
      );
      await client.query(
        `UPDATE vendor_orders SET fulfillment_status = 'EXPIRED', refund_status = 'REFUNDED' WHERE id = $1`,
        [f.vendorOrderAId],
      );
      // Invalid combinations
      await expectPgError(
        client,
        'sp_vo_invalid1',
        () =>
          client.query(
            `UPDATE vendor_orders SET fulfillment_status = 'AWAITING_PAYMENT', refund_status = 'REFUND_PENDING' WHERE id = $1`,
            [f.vendorOrderAId],
          ),
        '23514',
      );
      await expectPgError(
        client,
        'sp_vo_invalid2',
        () =>
          client.query(
            `UPDATE vendor_orders SET fulfillment_status = 'EXPIRED', refund_status = 'PARTIALLY_REFUNDED' WHERE id = $1`,
            [f.vendorOrderAId],
          ),
        '23514',
      );
      await expectPgError(
        client,
        'sp_vo_invalid3',
        () =>
          client.query(
            `UPDATE vendor_orders SET fulfillment_status = 'SHIPPED', shipped_at = NOW(), refund_status = 'CANCELLATION_PENDING' WHERE id = $1`,
            [f.vendorOrderAId],
          ),
        '23514',
      );
    });
  });

  it('blocks MATCH SIMPLE bypass on refunds and enforces global lowercase slug uniqueness', async () => {
    await withRollback(async (client, f) => {
      const reqId = randomUUID();
      await client.query(
        `INSERT INTO refund_requests (id, order_id, vendor_order_id, requested_by, reason, calculated_total_minor)
         VALUES ($1, $2, $3, $4, 'Damaged', 10000)`,
        [reqId, f.orderId, f.vendorOrderAId, f.userId],
      );
      await expectPgError(
        client,
        'sp_match_simple',
        () =>
          client.query(
            `INSERT INTO refunds (refund_request_id, order_id, vendor_order_id, payment_id, amount_minor)
             VALUES ($1, $2, NULL, $3, 10000)`,
            [reqId, f.orderId, f.paymentId],
          ),
        '23514',
      );
      // Duplicate active refund request on same vendor_order rejected (23505)
      await expectPgError(
        client,
        'sp_active_rr',
        () =>
          client.query(
            `INSERT INTO refund_requests (order_id, vendor_order_id, requested_by, reason, calculated_total_minor)
             VALUES ($1, $2, $3, 'Duplicate', 10000)`,
            [f.orderId, f.vendorOrderAId, f.userId],
          ),
        '23505',
      );
      // Case-insensitive product slug uniqueness (23505)
      await expectPgError(
        client,
        'sp_slug',
        () =>
          client.query(
            `INSERT INTO products (store_id, category_id, title, slug)
             VALUES ($1, $2, 'Dup', $3)`,
            [f.storeBId, f.categoryId, `CUP-A-${f.productAId}`.toUpperCase()],
          ),
        '23505',
      );
    });
  });

  it('executes all 14 cross-row reconciliation queries cleanly (0 violations on valid fixture)', async () => {
    await withRollback(async (client, f) => {
      await client.query(
        `INSERT INTO inventory_movements (variant_id, store_id, delta, reason_code)
         VALUES ($1, $2, 10, 'INITIAL'), ($3, $4, 5, 'INITIAL')`,
        [f.variantAId, f.storeAId, f.variantBId, f.storeBId],
      );
      const results = await runReconciliationChecks(client);
      expect(results).toHaveLength(14);
      for (const row of results) {
        expect(row.violationCount, `Reconciliation query #${row.id} (${row.name})`).toBe(0);
      }
    });
  });

  it('enforces inventory reference pair, idempotency, ledger append-only, and outbox lease checks', async () => {
    await withRollback(async (client, f) => {
      const refId = randomUUID();
      await expectPgError(
        client,
        'sp_mv_ref_pair',
        () =>
          client.query(
            `INSERT INTO inventory_movements (variant_id, store_id, delta, reason_code, reference_id)
             VALUES ($1, $2, 1, 'RESTOCK', $3)`,
            [f.variantAId, f.storeAId, refId],
          ),
        '23514',
      );

      await client.query(
        `INSERT INTO inventory_movements (variant_id, store_id, delta, reason_code, reference_type, reference_id)
         VALUES ($1, $2, 1, 'RESTOCK', 'TEST', $3)`,
        [f.variantAId, f.storeAId, refId],
      );
      await expectPgError(
        client,
        'sp_mv_idem_dup',
        () =>
          client.query(
            `INSERT INTO inventory_movements (variant_id, store_id, delta, reason_code, reference_type, reference_id)
             VALUES ($1, $2, 1, 'RESTOCK', 'TEST', $3)`,
            [f.variantAId, f.storeAId, refId],
          ),
        '23505',
      );

      const ledger = await client.query<{ id: string }>(
        `INSERT INTO vendor_ledger_entries (store_id, vendor_order_id, entry_type, direction, amount_minor, idempotency_key)
         VALUES ($1, $2, 'ORDER_SALE', 'CREDIT', 20000, $3) RETURNING id`,
        [f.storeAId, f.vendorOrderAId, `sale:${f.vendorOrderAId}`],
      );
      await expectPgError(
        client,
        'sp_ledger_upd',
        () =>
          client.query(`UPDATE vendor_ledger_entries SET amount_minor = 1 WHERE id = $1`, [
            ledger.rows[0]?.id,
          ]),
        '42501',
      );
      await expectPgError(
        client,
        'sp_outbox_lease',
        () =>
          client.query(
            `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload_json, idempotency_key, status)
             VALUES ('PAYMENT', $1, 'CREATE_PAYMENT_INTENT', '{}'::JSONB, $2, 'PROCESSING')`,
            [f.paymentId, `outbox-bad-${f.paymentId}`],
          ),
        '23514',
      );
    });
  });

  it('detects seeded violations in reconciliation queries #6, #12, #13, and #14', async () => {
    await withRollback(async (client, f) => {
      // Seed paid-then-CANCELLED suborder with non-zero ledger balance (#6)
      await client.query(
        `UPDATE vendor_orders SET fulfillment_status = 'CANCELLED', refund_status = 'REFUNDED' WHERE id = $1`,
        [f.vendorOrderAId],
      );
      await client.query(
        `INSERT INTO vendor_ledger_entries (store_id, vendor_order_id, entry_type, direction, amount_minor, idempotency_key)
         VALUES ($1, $2, 'ORDER_SALE', 'CREDIT', 20000, $3)`,
        [f.storeAId, f.vendorOrderAId, `unreversed:${f.vendorOrderAId}`],
      );
      // Seed RECONCILIATION_REQUIRED refund without OPEN reconciliation record (#13)
      // and settlement NOT in REFUND_HOLD (#14)
      await client.query(
        `INSERT INTO refunds (order_id, vendor_order_id, payment_id, amount_minor, status)
         VALUES ($1, $2, $3, 25000, 'RECONCILIATION_REQUIRED')`,
        [f.orderId, f.vendorOrderAId, f.paymentId],
      );
      await client.query(
        `INSERT INTO vendor_settlements (store_id, vendor_order_id, amount_minor, status)
         VALUES ($1, $2, 20000, 'ELIGIBLE')`,
        [f.storeAId, f.vendorOrderAId],
      );

      const results = await runReconciliationChecks(client);
      const byId = new Map(results.map((r) => [r.id, r.violationCount]));
      expect(byId.get(6)).toBeGreaterThan(0);
      expect(byId.get(12)).toBeGreaterThan(0);
      expect(byId.get(13)).toBeGreaterThan(0);
      expect(byId.get(14)).toBeGreaterThan(0);
    });
  });
});
