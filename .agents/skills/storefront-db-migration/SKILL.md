---
name: storefront-db-migration
description: >-
  Use this skill when creating, modifying, reviewing, or verifying PostgreSQL
  migrations, parameterized pg queries, constraints, indexes, or database
  invariants for StoreFront using node-pg-migrate.
---

# StoreFront Database Migration Procedure

Follow this runbook for every schema change or migration in StoreFront. Authoritative reference: [05-database-design.md](../../../docs/05-database-design.md), [03-business-rules-and-state-machines.md](../../../docs/03-business-rules-and-state-machines.md), and [11-open-decisions-and-risk-register.md](../../../docs/11-open-decisions-and-risk-register.md).

## Hard Rules

- **`OD-01` (Zero ORMs):** Use **`node-pg-migrate`** and raw parameterized **`pg`** SQL (`$1, $2`). Do not introduce Prisma, Drizzle, TypeORM, or Knex query builders.
- **No Destructive Production Actions:** Never run `DROP`, `TRUNCATE`, or irreversible migrations against production/shared databases without explicit owner approval.
- **Never Claim Unexecuted Checks:** Only report migrations, rollbacks, and SQL invariant checks that you actually ran.

## Step 1 — Pre-Change Inspection

1. Check existing migrations in `server/migrations/` and current branch status (`git status`).
2. Read the exact table definitions, `CHECK` constraints, partial unique indexes, and composite FKs in `docs/05-database-design.md` (§3–§4).
3. Confirm whether any existing `docs/03`, `docs/05`, `docs/06`, or `docs/07` (`TC-*`) contract changes.

## Step 2 — Author Safe Forward & Rollback Migrations

1. Create a timestamped migration via `node-pg-migrate` in `server/migrations/` (keep `.sql` files LF-terminated per `.gitattributes`).
2. Write both `up` and `down` cleanly:
   - Use `UUID` PKs (`gen_random_uuid()`) and UTC `TIMESTAMPTZ`.
   - Drop dependents before parents in `down` (tables, indexes, constraints, roles/grants).
   - Avoid destructive column drops on populated data without an expand/contract plan.
3. Prefer parameterized SQL (`$1, $2`) in all application repository queries accepting `Pool | PoolClient` so methods compose seamlessly inside `withTransaction()`.

## Step 3 — Enforce Mandatory Invariants

Verify every applicable invariant before running:

- **Composite Ownership FKs (`DOC-05` §4):** Maintain all 15 composite FKs enforcing matching `store_id`, `order_id`, `vendor_order_id`, `payment_id`, and `(order_item_id, variant_id, quantity)`. Add explicit non-null pairing `CHECK`s wherever `MATCH SIMPLE` could bypass a composite FK (e.g., `refund_request_id IS NULL OR vendor_order_id IS NOT NULL`).
- **Inventory & Movements:**
  - `inventory`: `CHECK (on_hand >= 0)`, `CHECK (reserved >= 0)`, `CHECK (reserved <= on_hand)`.
  - `inventory_movements`: `delta <> 0` with `reason_code` sign `CHECK` (physical `on_hand` deltas only), `UNIQUE (reference_type, reference_id, variant_id, reason_code) WHERE reference_id IS NOT NULL`, and `REVOKE UPDATE, DELETE` from the app DB role.
- **INR Monetary & `BIGINT` Rules (`OD-08`):**
  - Store minor units as `BIGINT` (INR paise, `1 INR = 100 paise`) with `currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR')`. No `FLOAT`, `REAL`, `DOUBLE PRECISION`, or `NUMERIC` money math.
  - Cast SQL aggregates explicitly: `COALESCE(SUM(col), 0)::BIGINT`.
  - Use JS `BigInt` in application code (never `Number()` for money) and base-10 integer strings in JSON responses.
- **State Machine & Partial Unique Indexes:**
  - `vendor_orders` enforces orthogonal `fulfillment_status` vs. `refund_status` pairs (`EXPIRED` allowed with `NONE`/`REFUND_PENDING`/`REFUNDED`; `SHIPPED`/`DELIVERED` disallowed with `CANCELLATION_PENDING`).
  - Active-only partial unique indexes on `vendor_applications`, `product_images`, `payments`, `refund_requests`, `refund_attempts`, `refunds`, and `payment_reconciliation_records` (`OPEN`).
  - Worker lease columns (`lease_token`, `claim_version`, `lease_expires_at`) and `CHECK`s on `outbox_events` and `webhook_events`.
  - `vendor_ledger_entries` is append-only (`REVOKE UPDATE, DELETE`) with `idempotency_key UNIQUE`.
- **Uniqueness & Search:** `UNIQUE (LOWER(email))` on `users`, `UNIQUE (LOWER(slug))` on `products`, `UNIQUE (store_id, sku)` on `product_variants`.

## Step 4 — Verify Migrations Against Test PostgreSQL 18

Run against the **local/ephemeral test database** (never production):

1. Apply forward migrations: `npm run migrate:up --workspace=server` (or configured equivalent).
2. Roll back: `npm run migrate:down --workspace=server` (verify clean teardown).
3. Re-apply forward: `npm run migrate:up --workspace=server`.
4. Run DB constraint tests verifying negative cases fail with expected PostgreSQL codes:
   - `23503` for composite FK mismatches (`TC-03`).
   - `23514` for `CHECK` constraint violations (negative stock, `reserved > on_hand`, invalid `vendor_orders` status pairs per `TC-37`, invalid `inventory_movements` delta sign).
   - `23505` for partial unique index collisions (duplicate pending refund request, duplicate active payment, duplicate `idempotency_key`).
5. Execute applicable reconciliation queries from `docs/05-database-design.md` §5 (14 invariants; **0 rows = healthy**).
6. Confirm `git diff --check` passes and no stray temp files remain.

## Step 5 — Document & Review

1. Update `docs/05-database-design.md` (and `docs/03` / `docs/06` / `docs/07` if behavior changed) to stay in sync.
2. When schema/locking/financial tables change, delegate a read-only audit to `.agents/agents/db-integrity-reviewer.md`.
3. Report exact migration file(s), commands executed, DB error codes verified, reconciliation query results, and anything unverified.
