# Database Design: Storefront — Inventory Platform

**Document ID:** `DOC-05`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Refined Blueprint *(No migrations executed in Phase 0.1)*

---

## 1. Design Principles

1. **PostgreSQL as Single Source of Truth:** All inventory, reservation, order, tax snapshot, and payment states live in PostgreSQL with strict foreign keys, composite ownership FKs, and `CHECK` constraints.
2. **Database Access (`OD-01`):** **`node-postgres` (`pg`) + `node-pg-migrate`** using 100% raw parameterized SQL (`$1, $2`). No ORMs (Prisma/Drizzle/TypeORM) permitted.
3. **Monetary Integrity (`OD-08`):** Every monetary column uses PostgreSQL `BIGINT` in **INR paise** (`1 INR = 100 paise`; e.g., `₹100.00 = 10000`, `₹49.50 = 4950`, `₹1,250.00 = 125000`) paired with `currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR')`. Floating-point types (`FLOAT`, `REAL`, `DOUBLE PRECISION`, `NUMERIC` for money math) are prohibited.
4. **UUID Primary Keys & UTC Timestamps:** `UUID` (`gen_random_uuid()`) for public-facing entities; `TIMESTAMPTZ` in UTC across all tables.

---

## 2. Conceptual Entity-Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ USER_ROLES : assigned
    USERS ||--o{ REFRESH_TOKENS : holds
    USERS ||--o{ ADDRESSES : has
    USERS ||--o{ VENDOR_APPLICATIONS : submits
    USERS ||--o| STORES : owns
    USERS ||--o| CARTS : owns
    USERS ||--o{ ORDERS : places
    USERS ||--o{ AUDIT_LOGS : triggers

    STORES ||--o{ PRODUCTS : lists
    STORES ||--o{ VENDOR_ORDERS : fulfills
    STORES ||--o{ VENDOR_LEDGER_ENTRIES : earns
    STORES ||--o{ VENDOR_SETTLEMENTS : settles_demo

    CATEGORIES ||--o{ CATEGORIES : parent_of
    CATEGORIES ||--o{ PRODUCTS : classifies
    TAX_PROFILES ||--o{ PRODUCT_VARIANTS : classifies

    PRODUCTS ||--o{ PRODUCT_VARIANTS : has
    PRODUCTS ||--o{ PRODUCT_IMAGES : has
    PRODUCT_VARIANTS ||--|| INVENTORY : tracks
    PRODUCT_VARIANTS ||--o{ INVENTORY_MOVEMENTS : logs
    PRODUCT_VARIANTS ||--o{ STOCK_RESERVATIONS : reserves

    CARTS ||--o{ CART_ITEMS : contains
    PRODUCT_VARIANTS ||--o{ CART_ITEMS : referenced_by

    ORDERS ||--o{ VENDOR_ORDERS : splits_into
    ORDERS ||--o{ STOCK_RESERVATIONS : holds
    ORDERS ||--o{ PAYMENTS : paid_by
    ORDERS ||--o{ OUTBOX_EVENTS : triggers
    ORDERS ||--o{ PAYMENT_RECONCILIATION_RECORDS : reconciles

    PAYMENTS ||--o{ PAYMENT_ATTEMPTS : records
    PAYMENTS ||--o{ REFUNDS : funds
    VENDOR_ORDERS ||--o{ ORDER_ITEMS : contains
    ORDER_ITEMS ||--o{ ORDER_ITEM_TAX_COMPONENTS : snapshots
    VENDOR_ORDERS ||--o{ REFUND_REQUESTS : receives
    VENDOR_ORDERS ||--o{ RETURN_REQUESTS : tracks_return
    REFUND_REQUESTS ||--o| REFUNDS : executes
    WEBHOOK_EVENTS }o..o| PAYMENTS : updates
```

---

## 3. Detailed Table Specifications

### 3.1 Identity, Multi-Role Access & Sessions
- **`users`**: `id (PK)`, `email`, `password_hash`, `full_name`, `is_active (BOOLEAN NOT NULL DEFAULT TRUE)`, `created_at`, `updated_at`.
  - *Index:* `UNIQUE (LOWER(email))`. *(No `role` column on `users`.)*
- **`user_roles`**: `user_id (FK -> users)`, `role (TEXT CHECK IN ('CUSTOMER', 'VENDOR', 'ADMIN_OPS', 'SUPER_ADMIN'))`, `granted_by (FK -> users NULLABLE)`, `granted_at (TIMESTAMPTZ NOT NULL DEFAULT NOW())`.
  - *Primary Key:* `PRIMARY KEY (user_id, role)`.
  - *Rule:* Registration inserts `CUSTOMER` only. Vendor approval inserts `VENDOR` while preserving `CUSTOMER`.
- **`refresh_tokens`**: `id (PK)`, `user_id (FK -> users)`, `family_id (UUID NOT NULL)`, `token_hash (UNIQUE NOT NULL)`, `replaced_by_token_id (FK -> refresh_tokens NULLABLE)`, `device_info`, `ip_address`, `expires_at (TIMESTAMPTZ NOT NULL)`, `revoked_at (TIMESTAMPTZ NULLABLE)`, `created_at`.
  - *Indexes:* `(user_id, revoked_at)`, `(family_id)`.
- **`addresses`**: `id (PK)`, `user_id (FK -> users)`, `label`, `recipient_name`, `line1`, `line2`, `city`, `state (TEXT NOT NULL)`, `state_code (CHAR(2) NOT NULL)`, `postal_code (CHAR(6) NOT NULL CHECK (postal_code ~ '^[1-9][0-9]{5}$'))`, `country_code (CHAR(2) NOT NULL DEFAULT 'IN' CHECK (country_code = 'IN'))`, `phone`, `is_default`, `created_at`.

### 3.2 Vendors & Stores (1 Owned Store per Vendor)
- **`vendor_applications`**: `id (PK)`, `user_id (FK -> users)`, `proposed_store_name`, `business_email`, `origin_state (TEXT NOT NULL)`, `origin_state_code (CHAR(2) NOT NULL)`, `description`, `status ('PENDING', 'APPROVED', 'REJECTED')`, `reviewed_by (FK -> users)`, `review_notes`, `reviewed_at`, `created_at`.
  - *Partial Unique Index:* `UNIQUE (user_id) WHERE status = 'PENDING'` (prevents duplicate pending applications).
- **`stores`**: `id (PK)`, `owner_user_id (UNIQUE FK -> users)`, `name`, `slug (UNIQUE)`, `description`, `state (TEXT NOT NULL)`, `state_code (CHAR(2) NOT NULL)`, `flat_shipping_minor (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `free_shipping_threshold_minor (BIGINT NULLABLE CHECK >= 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `logo_s3_key`, `banner_s3_key`, `status ('ACTIVE', 'SUSPENDED')`, `created_at`, `updated_at`.

### 3.3 Catalog, Demo Tax Profiles & Composite Vendor Ownership
- **`categories`**: `id (PK)`, `parent_id (FK -> categories NULLABLE)`, `name`, `slug (UNIQUE)`, `is_active`, `sort_order`.
- **`tax_profiles`** *(Configurable Demo Tax Classifications)*: `id (PK)`, `code (UNIQUE)` (e.g., `'GST_DEMO_0'`, `'GST_DEMO_5'`, `'GST_DEMO_12'`, `'GST_DEMO_18'`), `label`, `rate_bps (INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000))`, `is_demo_only (BOOLEAN NOT NULL DEFAULT TRUE)`, `is_active`, `created_at`, `updated_at`.
- **`products`**: `id (PK)`, `store_id (FK -> stores)`, `category_id (FK -> categories)`, `title`, `slug`, `description`, `status ('DRAFT', 'ACTIVE', 'ARCHIVED', 'MODERATED')`, `created_at`, `updated_at`.
  - *Constraints:* `UNIQUE (id, store_id)` *(for composite FK)*, `UNIQUE (store_id, slug)`.
  - *Indexes:* `(status, category_id)`, `(store_id, status)`, GIN index on `to_tsvector('english', title || ' ' || description)`.
- **`product_variants`**: `id (PK)`, `product_id (NOT NULL)`, `store_id (NOT NULL)`, `tax_profile_id (FK -> tax_profiles NULLABLE)`, `sku`, `title`, `attributes_json (JSONB)`, `price_minor (BIGINT NOT NULL CHECK >= 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `is_active`, `created_at`, `updated_at`.
  - *Composite Ownership Constraints:*
    - `FOREIGN KEY (product_id, store_id) REFERENCES products (id, store_id)` — guarantees variant belongs to the same store as its parent product.
    - `UNIQUE (id, store_id)` — target for `inventory` and `order_items` composite FKs.
    - `UNIQUE (store_id, sku)` — store-scoped SKU uniqueness.
- **`product_images`**: `id (PK)`, `product_id (FK -> products)`, `s3_key`, `alt_text`, `sort_order`, `is_primary`, `created_at`.
  - *Partial Unique Index:* `UNIQUE (product_id) WHERE is_primary = TRUE` (ensures at most one primary image per product).

### 3.4 Inventory & Concurrency Control
- **`inventory`**: `variant_id (PK)`, `store_id (NOT NULL)`, `on_hand (INTEGER NOT NULL DEFAULT 0)`, `reserved (INTEGER NOT NULL DEFAULT 0)`, `low_stock_threshold (INTEGER NOT NULL DEFAULT 5)`, `updated_at`.
  - *Composite Ownership & Integrity Constraints:*
    - `FOREIGN KEY (variant_id, store_id) REFERENCES product_variants (id, store_id)`
    - `UNIQUE (variant_id, store_id)`
    - `CHECK (on_hand >= 0)`, `CHECK (reserved >= 0)`, `CHECK (reserved <= on_hand)`.
- **`inventory_movements`**: `id (PK)`, `variant_id (NOT NULL)`, `store_id (NOT NULL)`, `delta (INTEGER NOT NULL CHECK (delta <> 0))`, `reason_code ('INITIAL', 'RESTOCK', 'SALE', 'DAMAGE', 'SHRINKAGE', 'CORRECTION', 'RETURN', 'CANCELLATION')`, `reference_type`, `reference_id (UUID)`, `actor_id (FK -> users)`, `notes`, `created_at`.
  - *Composite FK:* `FOREIGN KEY (variant_id, store_id) REFERENCES inventory (variant_id, store_id)`.
  - *Idempotency Index:* `UNIQUE (reference_type, reference_id, variant_id, reason_code) WHERE reference_id IS NOT NULL` — prevents duplicate movements on webhook/cancellation retries.
  - *Append-Only Privilege:* `REVOKE UPDATE, DELETE ON inventory_movements FROM app_user` in migration/setup.
- **`stock_reservations`**: `id (PK)`, `order_id (FK -> orders NOT NULL)`, `variant_id (FK -> product_variants NOT NULL)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `status ('ACTIVE', 'COMMITTED', 'RELEASED', 'EXPIRED')`, `expires_at (TIMESTAMPTZ NOT NULL)`, `created_at`, `updated_at`.
  - *Constraints & Indexes:* `UNIQUE (order_id, variant_id)`; partial index `ON stock_reservations (expires_at) WHERE status = 'ACTIVE'`.

### 3.5 Carts, Multi-Vendor Orders & Immutable Tax Snapshots
- **`carts`**: `id (PK)`, `user_id (UNIQUE FK -> users)`, `updated_at`.
- **`cart_items`**: `id (PK)`, `cart_id (FK -> carts)`, `variant_id (FK -> product_variants)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `created_at`, `updated_at`.
  - *Constraint:* `UNIQUE (cart_id, variant_id)`.
- **`orders`** (Parent Order): `id (PK)`, `order_number (UNIQUE)`, `customer_id (FK -> users)`, `status ('PENDING_PAYMENT', 'PAID', 'EXPIRED', 'CANCELLED', 'RECONCILIATION_REQUIRED', 'PARTIALLY_REFUNDED', 'REFUNDED')`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `subtotal_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_minor (BIGINT NOT NULL CHECK >= 0)`, `shipping_minor (BIGINT NOT NULL CHECK >= 0)`, `total_minor (BIGINT NOT NULL CHECK (total_minor = subtotal_minor + tax_minor + shipping_minor))`, `shipping_address_snapshot (JSONB NOT NULL)`, `idempotency_key (UNIQUE NOT NULL)`, `created_at`, `updated_at`.
- **`vendor_orders`** (Vendor Suborder): `id (PK)`, `order_id (FK -> orders)`, `store_id (FK -> stores)`, `suborder_number (UNIQUE)`, `status ('AWAITING_PAYMENT', 'PAID', 'EXPIRED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUND_REQUESTED', 'REFUNDED')`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `subtotal_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_minor (BIGINT NOT NULL CHECK >= 0)`, `shipping_minor (BIGINT NOT NULL CHECK >= 0)`, `total_minor (BIGINT NOT NULL CHECK (total_minor = subtotal_minor + tax_minor + shipping_minor))`, `carrier`, `tracking_number`, `shipped_at`, `delivered_at`, `created_at`, `updated_at`.
  - *Constraints & Indexes:* `UNIQUE (id, store_id)`, index `(store_id, status, created_at DESC)`.
- **`order_items`**: `id (PK)`, `vendor_order_id (NOT NULL)`, `store_id (NOT NULL)`, `variant_id (NOT NULL)`, `sku_snapshot`, `title_snapshot`, `unit_price_minor (BIGINT NOT NULL CHECK >= 0)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `taxable_amount_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_classification_code`, `tax_rate_bps (INTEGER NOT NULL DEFAULT 0)`, `tax_amount_minor (BIGINT NOT NULL DEFAULT 0)`, `line_total_minor (BIGINT NOT NULL CHECK (line_total_minor = taxable_amount_minor + tax_amount_minor))`.
  - *Composite Ownership Constraints:*
    - `FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id)`
    - `FOREIGN KEY (variant_id, store_id) REFERENCES product_variants (id, store_id)` — enforces at DB level that an order item's variant belongs to the exact same store as its `vendor_order`.
- **`order_item_tax_components`**: `id (PK)`, `order_id (FK -> orders)`, `vendor_order_id (FK -> vendor_orders)`, `order_item_id (FK -> order_items)`, `component_type ('CGST', 'SGST', 'IGST')`, `rate_bps (INTEGER NOT NULL CHECK >= 0)`, `taxable_amount_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_amount_minor (BIGINT NOT NULL CHECK >= 0)`, `seller_state (TEXT NOT NULL)`, `delivery_state (TEXT NOT NULL)`, `created_at`.

### 3.6 Payments, Outbox, Webhooks, Refunds, Reconciliation & Simulated Ledger
- **`payments`** (Supports replacement PaymentIntents per order): `id (PK)`, `order_id (FK -> orders)`, `provider ('STRIPE', 'MOCK')`, `provider_intent_id (UNIQUE NULLABLE)`, `idempotency_key (UNIQUE NOT NULL)`, `amount_minor (BIGINT NOT NULL CHECK > 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `status ('INITIALIZING', 'REQUIRES_PAYMENT_METHOD', 'REQUIRES_CONFIRMATION', 'REQUIRES_ACTION', 'PROCESSING', 'REQUIRES_CAPTURE', 'SUCCEEDED', 'CANCELED')`, `created_at`, `updated_at`. *(Note: `client_secret` is never persisted in PostgreSQL; it is returned on immediate outbox dispatch or retrieved via `PaymentProvider.retrievePaymentIntent(provider_intent_id)`.)*
  - *Partial Unique Index:* `UNIQUE (order_id) WHERE status <> 'CANCELED'` — guarantees at most one active PaymentIntent per order while allowing replacement intents after cancellation.
- **`payment_attempts`**: `id (PK)`, `payment_id (FK -> payments)`, `attempt_number (INTEGER NOT NULL)`, `provider_charge_id (UNIQUE NULLABLE)`, `status ('INITIATED', 'REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED')`, `failure_code`, `failure_message`, `created_at`, `updated_at`.
- **`outbox_events`**: `id (PK)`, `aggregate_type ('PAYMENT', 'REFUND')`, `aggregate_id (UUID NOT NULL)`, `event_type ('CREATE_PAYMENT_INTENT', 'CANCEL_PAYMENT_INTENT', 'CREATE_REFUND')`, `payload_json (JSONB NOT NULL)`, `idempotency_key (UNIQUE NOT NULL)`, `status ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED')`, `attempts (INTEGER NOT NULL DEFAULT 0)`, `next_retry_at (TIMESTAMPTZ NOT NULL DEFAULT NOW())`, `last_error`, `locked_at`, `created_at`, `processed_at`.
  - *Index:* Partial index `(next_retry_at) WHERE status IN ('PENDING', 'FAILED')`.
- **`webhook_events`**: `id (PK)`, `provider ('STRIPE')`, `stripe_event_id (UNIQUE NOT NULL)`, `event_type`, `livemode (BOOLEAN NOT NULL)`, `payload_json (JSONB NOT NULL)`, `processing_status ('RECEIVED', 'PROCESSED', 'FAILED')`, `retry_count (INTEGER NOT NULL DEFAULT 0)`, `last_error`, `processed_at (TIMESTAMPTZ)`.
- **`refund_requests`**: `id (PK)`, `order_id (FK -> orders)`, `vendor_order_id (FK -> vendor_orders)`, `requested_by (FK -> users)`, `reason (TEXT NOT NULL)`, `status ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')`, `reviewed_by (FK -> users NULLABLE)`, `review_notes`, `reviewed_at`, `created_at`, `updated_at`.
  - *Partial Unique Index:* `UNIQUE (vendor_order_id) WHERE status IN ('PENDING', 'APPROVED')`.
- **`return_requests`**: `id (PK)`, `order_id (FK -> orders)`, `vendor_order_id (FK -> vendor_orders)`, `refund_request_id (FK -> refund_requests NULLABLE)`, `rma_code (UNIQUE NOT NULL)`, `status ('REQUESTED', 'AUTHORIZED', 'RECEIVED', 'INSPECTED_RESTOCKABLE', 'INSPECTED_NON_RESTOCKABLE', 'REJECTED')`, `inspection_notes`, `inspected_by (FK -> users NULLABLE)`, `restocked_at (TIMESTAMPTZ NULLABLE)`, `created_at`, `updated_at`.
- **`refunds`**: `id (PK)`, `refund_request_id (UNIQUE FK -> refund_requests NULLABLE)`, `order_id (FK -> orders)`, `vendor_order_id (FK -> vendor_orders NULLABLE)`, `payment_id (FK -> payments)`, `provider_refund_id (UNIQUE NULLABLE)`, `idempotency_key (UNIQUE NOT NULL)`, `amount_minor (BIGINT NOT NULL CHECK > 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `status ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED')`, `failure_reason`, `created_at`, `updated_at`. *(Note: `vendor_order_id` is nullable to support order-level `RECONCILIATION_REQUIRED` refunds.)*
  - *Cumulative Cap Guard:* Refund creation locks `payments` row `FOR UPDATE` and verifies `SUM(amount_minor WHERE status IN ('PENDING','PROCESSING','SUCCEEDED')) + new_amount <= payments.amount_minor`.
- **`payment_reconciliation_records`**: `id (PK)`, `order_id (FK -> orders)`, `payment_id (FK -> payments)`, `stripe_event_id (TEXT NULLABLE)`, `issue_type ('STOCK_CONFLICT_AFTER_EXPIRY', 'AMOUNT_MISMATCH', 'UNEXPECTED_LATE_PAYMENT')`, `status ('OPEN', 'AUTO_REFUNDED', 'RESOLVED_BY_ADMIN')`, `notes`, `resolved_by (FK -> users NULLABLE)`, `created_at`, `resolved_at`.
- **`vendor_ledger_entries`** *(Simulated Portfolio Payable Journal)*: `id (PK)`, `store_id (FK -> stores)`, `vendor_order_id (FK -> vendor_orders NULLABLE)`, `entry_type ('ORDER_SALE', 'PLATFORM_COMMISSION', 'SHIPPING_ALLOCATION', 'REFUND_REVERSAL', 'CANCELLATION_REVERSAL', 'ADMIN_ADJUSTMENT', 'SIMULATED_SETTLEMENT')`, `direction ('CREDIT', 'DEBIT')`, `amount_minor (BIGINT NOT NULL CHECK > 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `idempotency_key (UNIQUE NOT NULL)`, `notes`, `created_at`.
  - *Rule:* Append-only journal (`REVOKE UPDATE, DELETE`); vendor net payable = `SUM(CREDIT) - SUM(DEBIT)`.
- **`vendor_settlements`** *(Simulated Portfolio Settlement Records)*: `id (PK)`, `store_id (FK -> stores)`, `vendor_order_id (UNIQUE FK -> vendor_orders)`, `amount_minor (BIGINT NOT NULL CHECK >= 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `status ('PENDING_DELIVERY', 'ELIGIBLE', 'SETTLED_SIMULATED', 'REVERSED')`, `settled_by (FK -> users NULLABLE)`, `settled_at`, `created_at`, `updated_at`.
- **`audit_logs`**: `id (PK)`, `actor_id (FK -> users)`, `actor_role`, `action`, `entity_type`, `entity_id`, `before_state (JSONB)`, `after_state (JSONB)`, `ip_address`, `created_at`.

---

## 4. Transaction Boundaries & Concurrency Notes

| Operation | Transaction Boundary | Locking Strategy |
|---|---|---|
| **Checkout Reservation** | `BEGIN` $\rightarrow$ lock `inventory` $\rightarrow$ insert `orders` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` + `order_item_tax_components` $\rightarrow$ update `inventory.reserved` $\rightarrow$ insert `stock_reservations` $\rightarrow$ insert `payments` + `outbox_events` $\rightarrow$ `COMMIT` | `SELECT ... FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE` |
| **Outbox PaymentIntent Dispatch** | Claim `outbox_events` (`SKIP LOCKED`) $\rightarrow$ **close/commit claim** $\rightarrow$ call `PaymentProvider.createPaymentIntent()` **outside DB tx** $\rightarrow$ update `payments` + `outbox_events` | `FOR UPDATE SKIP LOCKED` + Stripe `idempotencyKey` |
| **Payment Success Webhook** | `BEGIN` $\rightarrow$ `INSERT webhook_events ON CONFLICT DO NOTHING` $\rightarrow$ lock `payments`, `orders`, `inventory` (`ORDER BY variant_id ASC FOR UPDATE`) $\rightarrow$ deduct `on_hand` & `reserved` $\rightarrow$ insert `inventory_movements` + `vendor_ledger_entries` $\rightarrow$ clear `cart_items` $\rightarrow$ `COMMIT` | Unique `stripe_event_id` + deterministic row locks + monotonic state guard |
| **Reservation Expiry Job** | `BEGIN` $\rightarrow$ select expired `ACTIVE` reservations $\rightarrow$ lock `inventory` (`ORDER BY variant_id ASC FOR UPDATE`) $\rightarrow$ release `reserved` $\rightarrow$ mark `EXPIRED` $\rightarrow$ enqueue `CANCEL_PAYMENT_INTENT` outbox $\rightarrow$ `COMMIT` | `FOR UPDATE SKIP LOCKED` on `stock_reservations` + ordered lock on `inventory` |
| **Vendor Stock Adjustment** | `BEGIN` $\rightarrow$ lock single `inventory` row `FOR UPDATE` $\rightarrow$ validate `on_hand + delta >= reserved` $\rightarrow$ update `on_hand` $\rightarrow$ insert `inventory_movements` $\rightarrow$ `COMMIT` | Single-row `FOR UPDATE` + `CHECK` constraint |
