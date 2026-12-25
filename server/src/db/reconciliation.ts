import type { Queryable } from './types.js';

export interface ReconciliationQuerySpec {
  id: number;
  name: string;
  sql: string;
}

/**
 * Authoritative 14 cross-row financial and integrity reconciliation invariants (DOC-05 §5).
 * Healthy database state: every query returns 0 rows.
 */
export const RECONCILIATION_QUERIES: ReconciliationQuerySpec[] = [
  {
    id: 1,
    name: 'orders vs vendor_orders totals',
    sql: `
      SELECT o.id
      FROM orders o
      LEFT JOIN vendor_orders vo ON vo.order_id = o.id
      GROUP BY o.id, o.subtotal_minor, o.tax_minor, o.shipping_minor, o.total_minor
      HAVING COALESCE(SUM(vo.subtotal_minor), 0)::BIGINT <> o.subtotal_minor
          OR COALESCE(SUM(vo.tax_minor), 0)::BIGINT <> o.tax_minor
          OR COALESCE(SUM(vo.shipping_minor), 0)::BIGINT <> o.shipping_minor
          OR COALESCE(SUM(vo.total_minor), 0)::BIGINT <> o.total_minor
    `,
  },
  {
    id: 2,
    name: 'vendor_orders vs order_items totals',
    sql: `
      SELECT vo.id
      FROM vendor_orders vo
      LEFT JOIN order_items oi ON oi.vendor_order_id = vo.id
      GROUP BY vo.id, vo.subtotal_minor, vo.tax_minor
      HAVING COALESCE(SUM(oi.taxable_amount_minor), 0)::BIGINT <> vo.subtotal_minor
          OR COALESCE(SUM(oi.tax_amount_minor), 0)::BIGINT <> vo.tax_minor
    `,
  },
  {
    id: 3,
    name: 'order_items vs order_item_tax_components',
    sql: `
      SELECT oi.id
      FROM order_items oi
      LEFT JOIN order_item_tax_components tc ON tc.order_item_id = oi.id
      GROUP BY oi.id, oi.tax_amount_minor, oi.tax_rate_bps
      HAVING COALESCE(SUM(tc.tax_amount_minor), 0)::BIGINT <> oi.tax_amount_minor
          OR (oi.tax_rate_bps > 0 AND COALESCE(SUM(tc.rate_bps), 0)::INTEGER <> oi.tax_rate_bps)
    `,
  },
  {
    id: 4,
    name: 'orders vs active/succeeded payments',
    sql: `
      SELECT p.id
      FROM payments p
      JOIN orders o ON o.id = p.order_id
      WHERE p.status <> 'CANCELED'
        AND p.amount_minor <> o.total_minor
    `,
  },
  {
    id: 5,
    name: 'payments vs cumulative refunds cap',
    sql: `
      SELECT p.id
      FROM payments p
      LEFT JOIN refunds r ON r.payment_id = p.id
        AND r.status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'SUCCEEDED')
      GROUP BY p.id, p.amount_minor
      HAVING COALESCE(SUM(r.amount_minor), 0)::BIGINT > p.amount_minor
    `,
  },
  {
    id: 6,
    name: 'vendor_orders vs vendor_ledger_entries',
    sql: `
      SELECT vo.id
      FROM vendor_orders vo
      LEFT JOIN vendor_ledger_entries vle ON vle.vendor_order_id = vo.id
      WHERE vo.fulfillment_status IN ('PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED')
      GROUP BY vo.id, vo.total_minor
      HAVING COALESCE(
        SUM(vle.amount_minor) FILTER (WHERE vle.entry_type IN ('ORDER_SALE', 'SHIPPING_ALLOCATION')),
        0
      )::BIGINT <> vo.total_minor
      UNION ALL
      SELECT vo.id
      FROM vendor_orders vo
      LEFT JOIN vendor_ledger_entries vle ON vle.vendor_order_id = vo.id
      WHERE vo.fulfillment_status = 'CANCELLED' AND vo.refund_status = 'REFUNDED'
      GROUP BY vo.id
      HAVING (
        COALESCE(SUM(vle.amount_minor) FILTER (WHERE vle.direction = 'CREDIT'), 0)::BIGINT
        - COALESCE(SUM(vle.amount_minor) FILTER (WHERE vle.direction = 'DEBIT'), 0)::BIGINT
      ) <> 0
    `,
  },
  {
    id: 7,
    name: 'inventory.reserved vs active stock_reservations',
    sql: `
      SELECT i.variant_id
      FROM inventory i
      LEFT JOIN stock_reservations sr ON sr.variant_id = i.variant_id AND sr.status = 'ACTIVE'
      GROUP BY i.variant_id, i.reserved
      HAVING i.reserved <> COALESCE(SUM(sr.quantity), 0)::INTEGER
    `,
  },
  {
    id: 8,
    name: 'inventory.on_hand vs inventory_movements sum',
    sql: `
      SELECT i.variant_id
      FROM inventory i
      LEFT JOIN inventory_movements im ON im.variant_id = i.variant_id
      GROUP BY i.variant_id, i.on_hand
      HAVING i.on_hand <> COALESCE(SUM(im.delta), 0)::INTEGER
    `,
  },
  {
    id: 9,
    name: 'order_items vs refund_request_items and shipping cap',
    sql: `
      SELECT oi.id
      FROM order_items oi
      LEFT JOIN refund_request_items rri ON rri.order_item_id = oi.id
      LEFT JOIN refund_requests rr ON rr.id = rri.refund_request_id
        AND rr.status IN ('PENDING', 'APPROVED', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'COMPLETED')
      GROUP BY oi.id, oi.quantity, oi.tax_amount_minor
      HAVING COALESCE(SUM(rri.quantity) FILTER (WHERE rr.id IS NOT NULL), 0)::INTEGER > oi.quantity
          OR COALESCE(SUM(rri.allocated_tax_minor) FILTER (WHERE rr.id IS NOT NULL), 0)::BIGINT > oi.tax_amount_minor
      UNION ALL
      SELECT vo.id
      FROM vendor_orders vo
      LEFT JOIN refund_requests rr ON rr.vendor_order_id = vo.id
        AND rr.status IN ('PENDING', 'APPROVED', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'COMPLETED')
      GROUP BY vo.id, vo.shipping_minor
      HAVING COALESCE(SUM(rr.refund_shipping_minor), 0)::BIGINT > vo.shipping_minor
    `,
  },
  {
    id: 10,
    name: 'order_items vs return_request_items quantity',
    sql: `
      SELECT oi.id
      FROM order_items oi
      LEFT JOIN return_request_items rri ON rri.order_item_id = oi.id
      LEFT JOIN return_requests ret ON ret.id = rri.return_request_id
        AND ret.status <> 'REJECTED'
      GROUP BY oi.id, oi.quantity
      HAVING COALESCE(SUM(rri.requested_quantity) FILTER (WHERE ret.id IS NOT NULL), 0)::INTEGER > oi.quantity
    `,
  },
  {
    id: 11,
    name: 'refund_requests vs items and refunds',
    sql: `
      SELECT rr.id
      FROM refund_requests rr
      LEFT JOIN refund_request_items rri ON rri.refund_request_id = rr.id
      GROUP BY rr.id, rr.refund_shipping_minor, rr.calculated_total_minor
      HAVING rr.calculated_total_minor <> COALESCE(SUM(rri.line_refund_minor), 0)::BIGINT + rr.refund_shipping_minor
      UNION ALL
      SELECT rr.id
      FROM refund_requests rr
      LEFT JOIN refunds r ON r.refund_request_id = rr.id
      WHERE (rr.status IN ('APPROVED', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'COMPLETED', 'FAILED')
             AND (r.id IS NULL OR r.amount_minor <> rr.calculated_total_minor))
         OR (rr.status IN ('PENDING', 'REJECTED', 'CANCELLED') AND r.id IS NOT NULL)
    `,
  },
  {
    id: 12,
    name: 'vendor_orders.refund_status vs refunds',
    sql: `
      SELECT vo.id
      FROM vendor_orders vo
      JOIN orders o ON o.id = vo.order_id
      LEFT JOIN refunds r ON r.vendor_order_id = vo.id
      GROUP BY vo.id, vo.order_id, vo.fulfillment_status, vo.refund_status, vo.total_minor, o.total_minor
      HAVING COALESCE(
               SUM(r.amount_minor) FILTER (
                 WHERE r.status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'SUCCEEDED')
               ),
               0
             )::BIGINT > vo.total_minor
          OR (vo.refund_status = 'NONE' AND COALESCE(
               SUM(r.amount_minor) FILTER (
                 WHERE r.status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'SUCCEEDED')
               ),
               0
             )::BIGINT <> 0)
          OR (vo.refund_status = 'PARTIALLY_REFUNDED'
              AND (COALESCE(SUM(r.amount_minor) FILTER (WHERE r.status = 'SUCCEEDED'), 0)::BIGINT <= 0
                OR COALESCE(SUM(r.amount_minor) FILTER (WHERE r.status = 'SUCCEEDED'), 0)::BIGINT >= vo.total_minor))
          OR (vo.refund_status = 'REFUNDED' AND vo.fulfillment_status <> 'EXPIRED'
              AND COALESCE(SUM(r.amount_minor) FILTER (WHERE r.status = 'SUCCEEDED'), 0)::BIGINT <> vo.total_minor)
          OR (vo.refund_status = 'CANCELLATION_PENDING' AND NOT EXISTS (
                SELECT 1 FROM refunds rx
                WHERE rx.vendor_order_id = vo.id
                  AND rx.status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'FAILED')
              ))
          OR (vo.refund_status = 'REFUND_PENDING' AND NOT EXISTS (
                SELECT 1 FROM refunds rx
                WHERE (rx.vendor_order_id = vo.id
                       AND rx.status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED'))
                   OR (vo.fulfillment_status = 'EXPIRED'
                       AND rx.order_id = vo.order_id
                       AND rx.vendor_order_id IS NULL
                       AND rx.refund_request_id IS NULL
                       AND rx.status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'FAILED'))
              ))
          OR (vo.fulfillment_status = 'EXPIRED' AND vo.refund_status = 'REFUNDED' AND NOT EXISTS (
                SELECT 1 FROM refunds rx
                WHERE rx.order_id = vo.order_id
                  AND rx.vendor_order_id IS NULL
                  AND rx.refund_request_id IS NULL
                  AND rx.status = 'SUCCEEDED'
                  AND rx.amount_minor = o.total_minor
              ))
    `,
  },
  {
    id: 13,
    name: 'refunds vs refund_attempts and reconciliation',
    sql: `
      SELECT r.id
      FROM refunds r
      LEFT JOIN refund_attempts ra ON ra.refund_id = r.id
      GROUP BY r.id, r.status, r.succeeded_provider_refund_id
      HAVING COUNT(ra.id) FILTER (
               WHERE ra.status IN ('PENDING', 'PROCESSING', 'RETRY_PENDING', 'UNCERTAIN_RECONCILIATION', 'SUCCEEDED')
             ) > 1
          OR (r.status = 'SUCCEEDED' AND COUNT(ra.id) FILTER (
               WHERE ra.status = 'SUCCEEDED' AND ra.provider_refund_id = r.succeeded_provider_refund_id
             ) <> 1)
          OR (r.status = 'RECONCILIATION_REQUIRED'
              AND COUNT(ra.id) FILTER (WHERE ra.status = 'UNCERTAIN_RECONCILIATION') <> 1)
          OR (r.status = 'RECONCILIATION_REQUIRED'
              AND (SELECT COUNT(*) FROM payment_reconciliation_records prr
                   WHERE prr.refund_id = r.id AND prr.status = 'OPEN') <> 1)
    `,
  },
  {
    id: 14,
    name: 'vendor_settlements vs vendor_orders refund state',
    sql: `
      SELECT vs.id
      FROM vendor_settlements vs
      JOIN vendor_orders vo ON vo.id = vs.vendor_order_id
      WHERE (vs.status = 'REVERSED' AND vo.refund_status <> 'REFUNDED')
         OR (vs.status <> 'SETTLED_SIMULATED'
             AND (vs.status = 'REFUND_HOLD') <> (vo.refund_status IN ('CANCELLATION_PENDING', 'REFUND_REQUESTED', 'REFUND_PENDING')))
         OR (vs.status NOT IN ('SETTLED_SIMULATED', 'REFUND_HOLD')
             AND EXISTS (
               SELECT 1 FROM refunds r
               WHERE (r.vendor_order_id = vo.id
                      OR (vo.fulfillment_status = 'EXPIRED' AND r.order_id = vo.order_id AND r.vendor_order_id IS NULL))
                 AND r.status = 'RECONCILIATION_REQUIRED'
             ))
    `,
  },
];

export async function runReconciliationChecks(
  db: Queryable,
): Promise<Array<{ id: number; name: string; violationCount: number }>> {
  const results: Array<{ id: number; name: string; violationCount: number }> = [];
  for (const query of RECONCILIATION_QUERIES) {
    const res = await db.query(query.sql);
    results.push({
      id: query.id,
      name: query.name,
      violationCount: res.rowCount ?? 0,
    });
  }
  return results;
}
