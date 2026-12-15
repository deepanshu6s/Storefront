# Database Design: Storefront — Inventory Platform

**Document ID:** `DOC-05`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint *(No migrations executed in Phase 0.2.1)*

---

## 1. Design Principles

1. **PostgreSQL as Single Source of Truth:** All inventory, reservation, order, tax snapshot, and payment states live in PostgreSQL with strict foreign keys, composite ownership FKs, and `CHECK` constraints.
2. **Database Access (`OD-01`):** **`node-postgres` (`pg`) + `node-pg-migrate`** using 100% raw parameterized SQL (`$1, $2`). No ORMs (Prisma/Drizzle/TypeORM) permitted.
3. **Monetary Integrity (`OD-08` & JS/JSON Boundary):** Every monetary column uses PostgreSQL `BIGINT` in **INR paise** (`1 INR = 100 paise`; e.g., `₹100.00 = 10000`) paired with `currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR')`. Floating-point types (`FLOAT`, `REAL`, `DOUBLE PRECISION`, `NUMERIC` for money math) are prohibited. Because `node-postgres` (`pg`) returns `INT8` (`OID 20`) as base-10 strings and JS `Number` loses precision above `Number.MAX_SAFE_INTEGER`, all server financial math uses JS `BigInt`, aggregate SQL queries explicitly cast `COALESCE(SUM(col), 0)::BIGINT`, and REST JSON serializes all `*_minor` fields as base-10 integer strings.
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
    USERS ||--o{ CHECKOUT_IDEMPOTENCY_KEYS : scopes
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
    ORDER_ITEMS ||--|| STOCK_RESERVATIONS : reserves_item
    ORDER_ITEMS ||--o{ ORDER_ITEM_TAX_COMPONENTS : snapshots
    VENDOR_ORDERS ||--o{ REFUND_REQUESTS : receives
    REFUND_REQUESTS ||--o{ REFUND_REQUEST_ITEMS : specifies
    VENDOR_ORDERS ||--o{ RETURN_REQUESTS : tracks_return
    RETURN_REQUESTS ||--o{ RETURN_REQUEST_ITEMS : specifies
    REFUND_REQUESTS ||--o| REFUNDS : executes
    REFUNDS ||--o{ REFUND_ATTEMPTS : attempts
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
  - *Constraints & Indexes:* `UNIQUE (id, store_id)` *(for composite FK)*, **`UNIQUE (LOWER(slug))`** *(global case-insensitive slug uniqueness; service appends short deterministic/random suffix on title collision so `/products/:slug` is unambiguous)*, `(status, category_id)`, `(store_id, status)`, GIN index on `to_tsvector('english', title || ' ' || description)`.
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
  - *Sign Convention:* `delta` records physical **`on_hand` changes only** (`delta > 0`: `INITIAL`, `RESTOCK`, `RETURN`, `CANCELLATION`, `+CORRECTION`; `delta < 0`: `SALE`, `DAMAGE`, `SHRINKAGE`, `-CORRECTION`). Provisional `ACTIVE`/`RELEASED`/`EXPIRED` reservation changes mutate only `inventory.reserved` and **never** insert `inventory_movements`.
  - *Composite FK:* `FOREIGN KEY (variant_id, store_id) REFERENCES inventory (variant_id, store_id)`.
  - *Idempotency Index:* `UNIQUE (reference_type, reference_id, variant_id, reason_code) WHERE reference_id IS NOT NULL` — prevents duplicate movements on webhook/cancellation retries.
  - *Append-Only Privilege:* `REVOKE UPDATE, DELETE ON inventory_movements FROM app_user` in migration/setup.
- **`stock_reservations`**: `id (PK)`, `order_id (NOT NULL)`, `vendor_order_id (NOT NULL)`, `order_item_id (NOT NULL)`, `variant_id (NOT NULL)`, `quantity (INTEGER NOT NULL CHECK (quantity > 0))`, `status ('ACTIVE', 'COMMITTED', 'RELEASED', 'EXPIRED')`, `expires_at (TIMESTAMPTZ NOT NULL)`, `created_at`, `updated_at`.
  - *Recovery Transition:* Late-payment recovery transitions existing `EXPIRED` rows to `COMMITTED` in place (preserving `UNIQUE (order_item_id)`) and decrements `on_hand` only without touching `reserved`.
  - *Constraints & Composite FKs:* `UNIQUE (order_item_id)`, `UNIQUE (order_id, variant_id)`, `FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id)`, `FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id)`, `FOREIGN KEY (order_item_id, variant_id, quantity) REFERENCES order_items (id, variant_id, quantity)` — guarantees a reservation cannot exist for a variant not in that order item or with a mismatched quantity.
  - *Index:* Partial index `ON stock_reservations (expires_at ASC) WHERE status = 'ACTIVE'`.

### 3.5 Carts, Multi-Vendor Orders & Immutable Tax Snapshots
- **`carts`**: `id (PK)`, `user_id (UNIQUE FK -> users)`, `updated_at`.
- **`cart_items`**: `id (PK)`, `cart_id (FK -> carts)`, `variant_id (FK -> product_variants)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `created_at`, `updated_at`.
  - *Constraint:* `UNIQUE (cart_id, variant_id)`.
- **`checkout_idempotency_keys`** *(Authoritative Checkout Idempotency Store)*: `id (PK)`, `customer_id (FK -> users NOT NULL)`, `idempotency_key (UUID NOT NULL)`, `request_fingerprint (CHAR(64) NOT NULL)` *(SHA-256 of canonicalized request payload)*, `status ('IN_PROGRESS', 'COMPLETED', 'FAILED')`, `lease_token (UUID NULLABLE)`, `locked_until (TIMESTAMPTZ NULLABLE)`, `order_id (NULLABLE)`, `response_status_code (INTEGER NULLABLE)`, `response_body (JSONB NULLABLE)`, `created_at`, `updated_at`, `expires_at (TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours')`.
  - *Constraints & Composite FK:* `UNIQUE (customer_id, idempotency_key)`, `CHECK (status <> 'IN_PROGRESS' OR (lease_token IS NOT NULL AND locked_until IS NOT NULL))`, `CHECK (status <> 'COMPLETED' OR (order_id IS NOT NULL AND response_status_code IS NOT NULL AND response_body IS NOT NULL))`, `FOREIGN KEY (order_id, customer_id) REFERENCES orders (id, customer_id)`.
- **`orders`** (Parent Order): `id (PK)`, `order_number (UNIQUE)`, `customer_id (FK -> users)`, `status ('PENDING_PAYMENT', 'PAID', 'EXPIRED', 'CANCELLED', 'RECONCILIATION_REQUIRED', 'PARTIALLY_REFUNDED', 'REFUNDED')`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `subtotal_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_minor (BIGINT NOT NULL CHECK >= 0)`, `shipping_minor (BIGINT NOT NULL CHECK >= 0)`, `total_minor (BIGINT NOT NULL CHECK (total_minor = subtotal_minor + tax_minor + shipping_minor))`, `shipping_address_snapshot (JSONB NOT NULL)`, `created_at`, `updated_at`.
  - *Constraints:* `UNIQUE (id, customer_id)` *(for `checkout_idempotency_keys` composite FK)*.
- **`vendor_orders`** (Vendor Suborder — Separated Fulfillment & Refund Lifecycles): `id (PK)`, `order_id (FK -> orders)`, `store_id (FK -> stores)`, `suborder_number (UNIQUE)`, `fulfillment_status ('AWAITING_PAYMENT', 'EXPIRED', 'CANCELLED', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED')`, `refund_status ('NONE', 'CANCELLATION_PENDING', 'REFUND_REQUESTED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED')`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `subtotal_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_minor (BIGINT NOT NULL CHECK >= 0)`, `shipping_minor (BIGINT NOT NULL CHECK >= 0)`, `total_minor (BIGINT NOT NULL CHECK (total_minor = subtotal_minor + tax_minor + shipping_minor))`, `carrier`, `tracking_number`, `shipped_at`, `delivered_at`, `created_at`, `updated_at`.
  - *Constraints & Indexes:* `UNIQUE (id, store_id)`, `UNIQUE (id, order_id)`, `CHECK ((fulfillment_status <> 'AWAITING_PAYMENT' OR refund_status = 'NONE') AND (fulfillment_status <> 'EXPIRED' OR refund_status IN ('NONE', 'REFUND_PENDING', 'REFUNDED')))` *(allows expired suborders awaiting or completing late-payment stock-conflict refunds while rejecting invalid combinations)*, `CHECK (fulfillment_status <> 'SHIPPED' OR shipped_at IS NOT NULL)`, `CHECK (fulfillment_status <> 'DELIVERED' OR delivered_at IS NOT NULL)`, index `(store_id, fulfillment_status, refund_status, created_at DESC)`.
- **`order_items`**: `id (PK)`, `vendor_order_id (NOT NULL)`, `store_id (NOT NULL)`, `variant_id (NOT NULL)`, `sku_snapshot`, `title_snapshot`, `unit_price_minor (BIGINT NOT NULL CHECK >= 0)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `taxable_amount_minor (BIGINT NOT NULL CHECK (taxable_amount_minor = unit_price_minor * quantity::BIGINT))`, `tax_classification_code`, `tax_rate_bps (INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000))`, `tax_amount_minor (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `line_total_minor (BIGINT NOT NULL CHECK (line_total_minor = taxable_amount_minor + tax_amount_minor))`.
  - *Composite Ownership & Uniqueness Constraints:*
    - `UNIQUE (id, vendor_order_id)`, `UNIQUE (vendor_order_id, variant_id)`, `UNIQUE (id, variant_id, quantity)`
    - `FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id)`
    - `FOREIGN KEY (variant_id, store_id) REFERENCES product_variants (id, store_id)` — enforces at DB level that an order item's variant belongs to the exact same store as its `vendor_order`.
- **`order_item_tax_components`**: `id (PK)`, `order_id (NOT NULL)`, `vendor_order_id (NOT NULL)`, `order_item_id (NOT NULL)`, `component_type ('CGST', 'SGST', 'IGST')`, `rate_bps (INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000))`, `taxable_amount_minor (BIGINT NOT NULL CHECK >= 0)`, `tax_amount_minor (BIGINT NOT NULL CHECK >= 0)`, `seller_state_code (CHAR(2) NOT NULL)`, `delivery_state_code (CHAR(2) NOT NULL)`, `created_at`.
  - *Constraints & Composite FKs:* `UNIQUE (order_item_id, component_type)`, `FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id)`, `FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id)`.

### 3.6 Payments, Outbox, Webhooks, Refunds, Reconciliation & Simulated Ledger
- **`payments`** (Supports replacement PaymentIntents per order): `id (PK)`, `order_id (FK -> orders)`, `provider ('STRIPE', 'MOCK')`, `provider_intent_id (UNIQUE NULLABLE)`, `idempotency_key (UNIQUE NOT NULL)`, `amount_minor (BIGINT NOT NULL CHECK > 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `status ('INITIALIZING', 'REQUIRES_PAYMENT_METHOD', 'REQUIRES_CONFIRMATION', 'REQUIRES_ACTION', 'PROCESSING', 'REQUIRES_CAPTURE', 'SUCCEEDED', 'CANCELED')`, `cancel_requested_at (TIMESTAMPTZ NULLABLE)`, `created_at`, `updated_at`. *(Note: `client_secret` is never persisted in PostgreSQL; it is retrieved on demand via `PaymentProvider.retrievePaymentIntent(provider_intent_id)` only while `orders.status = 'PENDING_PAYMENT'`, `payments.status <> 'CANCELED'`, `cancel_requested_at IS NULL`, and reservation is active. `cancel_requested_at` prevents a late `CREATE_PAYMENT_INTENT` completion from leaving an uncanceled Stripe `PaymentIntent`.)*
  - *Constraints & Indexes:* `UNIQUE (id, order_id)` *(for composite FK)*; partial unique index `UNIQUE (order_id) WHERE status <> 'CANCELED'` — guarantees at most one active PaymentIntent per order while allowing replacement intents after cancellation.
- **`payment_attempts`**: `id (PK)`, `payment_id (FK -> payments)`, `attempt_number (INTEGER NOT NULL CHECK > 0)`, `provider_charge_id (UNIQUE NULLABLE)`, `stripe_event_id (FK -> webhook_events(stripe_event_id) NULLABLE)`, `status ('INITIATED', 'REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED')`, `is_retryable (BOOLEAN NOT NULL DEFAULT TRUE)`, `failure_code`, `failure_message`, `created_at`, `updated_at`.
  - *Constraints & Indexes:* `UNIQUE (payment_id, attempt_number)`, partial unique index `UNIQUE (payment_id) WHERE status = 'SUCCEEDED'` *(enforces finality)*, index `(stripe_event_id) WHERE stripe_event_id IS NOT NULL`.
- **`outbox_events`** *(Fenced Lease-Based Reliable Outbox)*: `id (PK)`, `aggregate_type ('PAYMENT', 'REFUND')`, `aggregate_id (UUID NOT NULL)`, `event_type ('CREATE_PAYMENT_INTENT', 'CANCEL_PAYMENT_INTENT', 'CREATE_REFUND')`, `payload_json (JSONB NOT NULL)`, `idempotency_key (UNIQUE NOT NULL)`, `status ('PENDING', 'PROCESSING', 'RETRY_PENDING', 'SUCCEEDED', 'FAILED_PERMANENTLY', 'RECONCILED')`, `locked_by (TEXT NULLABLE)`, `locked_at (TIMESTAMPTZ NULLABLE)`, `lease_token (UUID NULLABLE)`, `lease_expires_at (TIMESTAMPTZ NULLABLE)`, `claim_version (INTEGER NOT NULL DEFAULT 0 CHECK >= 0)`, `attempts (INTEGER NOT NULL DEFAULT 0 CHECK >= 0)`, `max_attempts (INTEGER NOT NULL DEFAULT 5 CHECK > 0)`, `next_retry_at (TIMESTAMPTZ NOT NULL DEFAULT NOW())`, `last_attempt_at (TIMESTAMPTZ NULLABLE)`, `last_error (TEXT NULLABLE)`, `created_at`, `processed_at`.
  - *Constraints & Indexes:* `CHECK ((aggregate_type = 'PAYMENT' AND event_type IN ('CREATE_PAYMENT_INTENT', 'CANCEL_PAYMENT_INTENT')) OR (aggregate_type = 'REFUND' AND event_type = 'CREATE_REFUND'))`, `CHECK (status <> 'PROCESSING' OR (locked_by IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL))`, partial index `(next_retry_at ASC) WHERE status IN ('PENDING', 'RETRY_PENDING')`, partial index `(lease_expires_at ASC) WHERE status = 'PROCESSING'`.
- **`webhook_events`** *(Fenced Durable Webhook Inbox)*: `id (PK)`, `provider ('STRIPE')`, `stripe_event_id (UNIQUE NOT NULL)`, `event_type (TEXT NOT NULL)`, `livemode (BOOLEAN NOT NULL)`, `payload_json (JSONB NULLABLE)`, `payload_scrubbed_at (TIMESTAMPTZ NULLABLE)`, `processing_status ('RECEIVED', 'PROCESSING', 'PROCESSED', 'RETRY_PENDING', 'FAILED_PERMANENTLY')`, `locked_by (TEXT NULLABLE)`, `lease_token (UUID NULLABLE)`, `lease_expires_at (TIMESTAMPTZ NULLABLE)`, `claim_version (INTEGER NOT NULL DEFAULT 0 CHECK >= 0)`, `attempts (INTEGER NOT NULL DEFAULT 0 CHECK >= 0)`, `max_attempts (INTEGER NOT NULL DEFAULT 8 CHECK > 0)`, `next_retry_at (TIMESTAMPTZ NOT NULL DEFAULT NOW())`, `last_error (TEXT NULLABLE)`, `received_at (TIMESTAMPTZ NOT NULL DEFAULT NOW())`, `processed_at (TIMESTAMPTZ NULLABLE)`.
  - *Constraints & Indexes:* `CHECK (processing_status <> 'PROCESSED' OR processed_at IS NOT NULL)`, `CHECK (processing_status <> 'FAILED_PERMANENTLY' OR payload_json IS NOT NULL)`, `CHECK ((payload_scrubbed_at IS NULL) = (payload_json IS NOT NULL))`, `CHECK (processing_status <> 'PROCESSING' OR (locked_by IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL))`, partial index `(next_retry_at ASC) WHERE processing_status IN ('RECEIVED', 'RETRY_PENDING')`, partial index `(lease_expires_at ASC) WHERE processing_status = 'PROCESSING'`.
- **`refund_requests`**: `id (PK)`, `order_id (NOT NULL)`, `vendor_order_id (NOT NULL)`, `requested_by (FK -> users)`, `reason (TEXT NOT NULL)`, `refund_shipping_minor (BIGINT NOT NULL DEFAULT 0 CHECK >= 0)`, `calculated_total_minor (BIGINT NOT NULL CHECK > 0)`, `status ('PENDING', 'APPROVED', 'PROCESSING', 'COMPLETED', 'FAILED', 'REJECTED', 'CANCELLED')`, `reviewed_by (FK -> users NULLABLE)`, `review_notes`, `reviewed_at`, `created_at`, `updated_at`.
  - *Constraints & Composite FKs:* `UNIQUE (id, vendor_order_id)`, `FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id)`, active-only partial unique index `UNIQUE (vendor_order_id) WHERE status IN ('PENDING', 'APPROVED', 'PROCESSING')` *(allows sequential partial refunds after `COMPLETED`/`REJECTED`/`CANCELLED`/`FAILED`)*.
- **`refund_request_items`**: `id (PK)`, `refund_request_id (NOT NULL)`, `vendor_order_id (NOT NULL)`, `order_item_id (NOT NULL)`, `quantity (INTEGER NOT NULL CHECK > 0)`, `unit_refund_subtotal_minor (BIGINT NOT NULL CHECK >= 0)`, `allocated_tax_minor (BIGINT NOT NULL CHECK >= 0)`, `line_refund_minor (BIGINT NOT NULL CHECK > 0)`, `reason_code`.
  - *Composite FKs:* `UNIQUE (refund_request_id, order_item_id)`, `FOREIGN KEY (refund_request_id, vendor_order_id) REFERENCES refund_requests (id, vendor_order_id)`, `FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id)`.
- **`return_requests`**: `id (PK)`, `order_id (NOT NULL)`, `vendor_order_id (NOT NULL)`, `refund_request_id (NULLABLE)`, `rma_code (UNIQUE NOT NULL)`, `status ('REQUESTED', 'AUTHORIZED', 'RECEIVED', 'INSPECTED_RESTOCKABLE', 'INSPECTED_NON_RESTOCKABLE', 'PARTIALLY_INSPECTED', 'REJECTED')`, `inspection_notes`, `inspected_by (FK -> users NULLABLE)`, `restocked_at (TIMESTAMPTZ NULLABLE)`, `created_at`, `updated_at`.
  - *Composite FKs:* `UNIQUE (id, vendor_order_id)`, `FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id)`, `FOREIGN KEY (refund_request_id, vendor_order_id) REFERENCES refund_requests (id, vendor_order_id)`.
- **`return_request_items`**: `id (PK)`, `return_request_id (NOT NULL)`, `vendor_order_id (NOT NULL)`, `order_item_id (NOT NULL)`, `requested_quantity (INTEGER NOT NULL CHECK > 0)`, `approved_quantity (INTEGER NULLABLE CHECK >= 0)`, `inspection_result ('PENDING', 'RESTOCKABLE', 'NON_RESTOCKABLE')`, `restocked_quantity (INTEGER NOT NULL DEFAULT 0 CHECK >= 0)`, `restocked_at (TIMESTAMPTZ NULLABLE)`.
  - *Composite FKs & Checks:* `UNIQUE (return_request_id, order_item_id)`, `CHECK (approved_quantity IS NULL OR approved_quantity <= requested_quantity)`, `CHECK (restocked_quantity <= COALESCE(approved_quantity, requested_quantity))`, `FOREIGN KEY (return_request_id, vendor_order_id) REFERENCES return_requests (id, vendor_order_id)`, `FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id)`.
- **`refunds`** *(Logical Refund Record — 1 per `refund_request_id`, pre-ship cancel, or reconciliation refund)*: `id (PK)`, `refund_request_id (UNIQUE NULLABLE)`, `order_id (NOT NULL)`, `vendor_order_id (NULLABLE)`, `payment_id (NOT NULL)`, `amount_minor (BIGINT NOT NULL CHECK > 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `status ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED')`, `succeeded_provider_refund_id (UNIQUE NULLABLE)`, `failure_reason`, `created_at`, `updated_at`.
  - *Composite FKs & Checks:* `UNIQUE (id, payment_id, order_id)` *(for `refund_attempts`)*, `CHECK (refund_request_id IS NULL OR vendor_order_id IS NOT NULL)` *(prevents `MATCH SIMPLE` bypass)*, `FOREIGN KEY (payment_id, order_id) REFERENCES payments (id, order_id)`, `FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id)`, `FOREIGN KEY (refund_request_id, vendor_order_id) REFERENCES refund_requests (id, vendor_order_id)`.
  - *Cumulative Cap Guard:* Refund creation and retry lock `payments` row `FOR UPDATE` and verify `COALESCE(SUM(amount_minor) FILTER (WHERE status IN ('PENDING','PROCESSING','SUCCEEDED')), 0)::BIGINT + new_or_retried_amount <= payments.amount_minor`.
- **`refund_attempts`** *(External Provider Attempt History — 1:N under `refunds`)*: `id (PK)`, `refund_id (NOT NULL)`, `payment_id (NOT NULL)`, `order_id (NOT NULL)`, `attempt_number (INTEGER NOT NULL CHECK > 0)`, `idempotency_key (UNIQUE NOT NULL)` *(format: `'refund:' || refund_id || ':attempt:' || attempt_number`)*, `provider_refund_id (UNIQUE NULLABLE)`, `stripe_event_id (FK -> webhook_events(stripe_event_id) NULLABLE)`, `status ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN_RECONCILIATION')`, `failure_type ('TRANSIENT', 'PERMANENT', 'UNCERTAIN' NULLABLE)`, `failure_code`, `failure_message`, `created_at`, `updated_at`.
  - *Constraints & Composite FKs:* `UNIQUE (refund_id, attempt_number)`, partial unique index `UNIQUE (refund_id) WHERE status IN ('PENDING', 'PROCESSING')` *(at most one active provider attempt per logical refund)*, partial unique index `UNIQUE (refund_id) WHERE status = 'SUCCEEDED'` *(at most one succeeded provider refund)*, `FOREIGN KEY (refund_id, payment_id, order_id) REFERENCES refunds (id, payment_id, order_id)`, `FOREIGN KEY (payment_id, order_id) REFERENCES payments (id, order_id)`. *(Each retry creates a new `refund_attempts` row and enqueues `outbox_events` with `aggregate_type = 'REFUND'`, `aggregate_id = refund_attempt_id`, `idempotency_key = 'outbox:refund:' || refund_attempt_id`.)*
- **`payment_reconciliation_records`**: `id (PK)`, `order_id (NOT NULL)`, `payment_id (NOT NULL)`, `stripe_event_id (TEXT NULLABLE)`, `issue_type ('STOCK_CONFLICT_AFTER_EXPIRY', 'AMOUNT_MISMATCH', 'UNEXPECTED_LATE_PAYMENT', 'OUTBOX_RETRY_EXHAUSTED', 'WEBHOOK_DEAD_LETTER')`, `status ('OPEN', 'AUTO_REFUNDED', 'RESOLVED_BY_ADMIN')`, `notes`, `resolved_by (FK -> users NULLABLE)`, `created_at`, `resolved_at`.
  - *Composite FK:* `FOREIGN KEY (payment_id, order_id) REFERENCES payments (id, order_id)`.
- **`vendor_ledger_entries`** *(Auditable Vendor Payable Subledger — Portfolio Model)*: `id (PK)`, `store_id (FK -> stores NOT NULL)`, `vendor_order_id (NULLABLE)`, `entry_type ('ORDER_SALE', 'PLATFORM_COMMISSION', 'SHIPPING_ALLOCATION', 'COMMISSION_REVERSAL', 'REFUND_REVERSAL', 'CANCELLATION_REVERSAL', 'ADMIN_ADJUSTMENT', 'SIMULATED_SETTLEMENT')`, `direction ('CREDIT', 'DEBIT')`, `amount_minor (BIGINT NOT NULL CHECK > 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `idempotency_key (UNIQUE NOT NULL)`, `notes`, `created_at`.
  - *Composite FK & Rules:* `FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id)`, `CHECK (entry_type IN ('ADMIN_ADJUSTMENT', 'SIMULATED_SETTLEMENT') OR vendor_order_id IS NOT NULL)`; append-only (`REVOKE UPDATE, DELETE`); vendor net payable = `COALESCE(SUM(amount_minor) FILTER (WHERE direction='CREDIT'), 0)::BIGINT - COALESCE(SUM(amount_minor) FILTER (WHERE direction='DEBIT'), 0)::BIGINT`.
- **`vendor_settlements`** *(Simulated Portfolio Settlement Records)*: `id (PK)`, `store_id (FK -> stores NOT NULL)`, `vendor_order_id (UNIQUE NOT NULL)`, `amount_minor (BIGINT NOT NULL CHECK >= 0)`, `currency (CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'))`, `status ('PENDING_DELIVERY', 'ELIGIBLE', 'REFUND_HOLD', 'SETTLED_SIMULATED', 'REVERSED')`, `settled_by (FK -> users NULLABLE)`, `settled_at`, `created_at`, `updated_at`.
  - *Composite FK & Hold/Reversal Rules:* `FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id)`. Entering `CANCELLATION_PENDING`, `REFUND_REQUESTED`, or `REFUND_PENDING` places `vendor_settlements` in `'REFUND_HOLD'` (blocking simulated settlement). `REFUND_HOLD` transitions to `'REVERSED'` **only** when a full suborder refund confirms (`refunds.status = 'SUCCEEDED'`), and returns to `'ELIGIBLE'`/`'PENDING_DELIVERY'` if a partial refund succeeds or a refund fails/rejects. If a refund succeeds after `'SETTLED_SIMULATED'`, `status` remains `'SETTLED_SIMULATED'` and `vendor_ledger_entries` appends clawback entries.
- **`audit_logs`**: `id (PK)`, `actor_id (FK -> users)`, `actor_role`, `action`, `entity_type`, `entity_id`, `before_state (JSONB)`, `after_state (JSONB)`, `ip_address`, `created_at`.

---

## 4. Composite Foreign-Key Matrix

| Child Table | Parent Unique Key | Child Columns | Parent Columns | Business Rule Protected | Invalid Combination Rejected |
|---|---|---|---|---|---|
| `product_variants` | `products (id, store_id)` | `(product_id, store_id)` | `(id, store_id)` | Variant belongs to the same store as its parent product. | Variant of Store A attached to Product of Store B |
| `inventory` | `product_variants (id, store_id)` | `(variant_id, store_id)` | `(id, store_id)` | Inventory row matches variant's store. | Inventory of Store A pointing to Variant of Store B |
| `inventory_movements` | `inventory (variant_id, store_id)` | `(variant_id, store_id)` | `(variant_id, store_id)` | Movement matches inventory's variant and store. | Movement for Store A variant logged under Store B |
| `order_items` | `vendor_orders (id, store_id)` & `product_variants (id, store_id)` | `(vendor_order_id, store_id)` & `(variant_id, store_id)` | `(id, store_id)` & `(id, store_id)` | Order item's variant belongs to the exact same store as its `vendor_order`. | Store B variant inserted into Store A's `vendor_order` |
| `order_item_tax_components` | `vendor_orders (id, order_id)` & `order_items (id, vendor_order_id)` | `(vendor_order_id, order_id)` & `(order_item_id, vendor_order_id)` | `(id, order_id)` & `(id, vendor_order_id)` | Tax component belongs to exact item, suborder, and parent order. | `order_id = OrderA` with `vendor_order_id = VO_B` or `order_item_id = Item_B` |
| `stock_reservations` | `vendor_orders (id, order_id)` & `order_items (id, vendor_order_id)` & `order_items (id, variant_id, quantity)` | `(vendor_order_id, order_id)`, `(order_item_id, vendor_order_id)`, `(order_item_id, variant_id, quantity)` | `(id, order_id)`, `(id, vendor_order_id)`, `(id, variant_id, quantity)` | Reservation matches exact order item, variant, and quantity. | Reserving a variant not in the order or mismatched quantity |
| `refund_requests` | `vendor_orders (id, order_id)` | `(vendor_order_id, order_id)` | `(id, order_id)` | Refund request references a suborder of `order_id`. | `order_id = OrderA` with `vendor_order_id = VO_B` |
| `refund_request_items` | `refund_requests (id, vendor_order_id)` & `order_items (id, vendor_order_id)` | `(refund_request_id, vendor_order_id)` & `(order_item_id, vendor_order_id)` | `(id, vendor_order_id)` & `(id, vendor_order_id)` | Requested refund item belongs to the same suborder as the refund request. | Item from `VO_B` attached to refund request for `VO_A` |
| `return_requests` | `vendor_orders (id, order_id)` & `refund_requests (id, vendor_order_id)` | `(vendor_order_id, order_id)` & `(refund_request_id, vendor_order_id)` | `(id, order_id)` & `(id, vendor_order_id)` | Return request and optional refund request share the same suborder and order. | `refund_request_id` from `VO_B` linked to return for `VO_A` |
| `return_request_items` | `return_requests (id, vendor_order_id)` & `order_items (id, vendor_order_id)` | `(return_request_id, vendor_order_id)` & `(order_item_id, vendor_order_id)` | `(id, vendor_order_id)` & `(id, vendor_order_id)` | Returned item belongs to the same suborder as the return request. | Item from `VO_B` attached to return for `VO_A` |
| `refunds` | `payments (id, order_id)`, `vendor_orders (id, order_id)`, `refund_requests (id, vendor_order_id)` | `(payment_id, order_id)`, `(vendor_order_id, order_id)`, `(refund_request_id, vendor_order_id)` | `(id, order_id)`, `(id, order_id)`, `(id, vendor_order_id)` | Payment, suborder, and refund request belong to the exact same order/suborder. | Refund using `Payment_B` for `Order_A`, or `Req_B` with `VO_A` |
| `refund_attempts` | `refunds (id, payment_id, order_id)`, `payments (id, order_id)` | `(refund_id, payment_id, order_id)`, `(payment_id, order_id)` | `(id, payment_id, order_id)`, `(id, order_id)` | Every external refund attempt belongs to its exact logical refund, payment, and order. | `RefundAttempt` linked to `Refund_A` with `Payment_B` |
| `payment_reconciliation_records` | `payments (id, order_id)` | `(payment_id, order_id)` | `(id, order_id)` | Reconciliation record's payment belongs to `order_id`. | `order_id = OrderA` with `payment_id = Payment_B` |
| `vendor_ledger_entries` | `vendor_orders (id, store_id)` | `(vendor_order_id, store_id)` | `(id, store_id)` | Order-linked ledger entry uses the suborder's `store_id`. | `store_id = StoreA` with `vendor_order_id = VO_of_StoreB` |
| `vendor_settlements` | `vendor_orders (id, store_id)` | `(vendor_order_id, store_id)` | `(id, store_id)` | Settlement's suborder belongs to `store_id`. | `store_id = StoreA` with `vendor_order_id = VO_of_StoreB` |

---

## 5. Transaction Boundaries, Locking & Reconciliation Queries

| Operation | Transaction Boundary | Locking Strategy |
|---|---|---|
| **Checkout Reservation (New Order)** | **Tx 1:** Claim `checkout_idempotency_keys` (`IN_PROGRESS`, `lease_token`) $\rightarrow$ `COMMIT`. **Tx 2:** Lock `inventory` $\rightarrow$ insert `orders` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` + tax $\rightarrow$ update `reserved` $\rightarrow$ insert `stock_reservations`, `payments`, `outbox_events` $\rightarrow$ update idempotency (`COMPLETED`, fenced) $\rightarrow$ `COMMIT`. **Tx 3 (on Tx 2 rollback):** Update idempotency (`FAILED`, fenced) $\rightarrow$ `COMMIT`. | `SELECT ... FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE` *(no existing `orders` row to lock)* |
| **Outbox Worker Dispatch** | Claim `outbox_events` (`SKIP LOCKED`, `lease_token`, `claim_version + 1`) $\rightarrow$ **`COMMIT` claim** $\rightarrow$ call `PaymentProvider` **outside DB tx** $\rightarrow$ update `payments`/`refunds` + `outbox_events` (fenced by `lease_token` + `claim_version` + `lease_expires_at > NOW()`; 0 rows $\rightarrow$ `ROLLBACK`) | `FOR UPDATE SKIP LOCKED` + `lease_token` / `claim_version` fencing + Stripe `idempotencyKey` |
| **Durable Webhook Inbox Ingestion** | Verify raw-body sig + `livemode` $\rightarrow$ `BEGIN` $\rightarrow$ `INSERT webhook_events ON CONFLICT (stripe_event_id) DO NOTHING` $\rightarrow$ `COMMIT` $\rightarrow$ `200 OK` | `UNIQUE (stripe_event_id)` *(no domain locks in HTTP handler)* |
| **Webhook Inbox Worker** | Claim `webhook_events` (`SKIP LOCKED`, `lease_token`, `claim_version + 1`) $\rightarrow$ **`COMMIT` claim** $\rightarrow$ `BEGIN` domain tx $\rightarrow$ lock in global order (`orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` $\rightarrow$ `inventory` $\rightarrow$ `stock_reservations`) $\rightarrow$ apply changes + mark `PROCESSED` (fenced; 0 rows $\rightarrow$ `ROLLBACK`) $\rightarrow$ `COMMIT` | Deterministic global lock order + `lease_token`/`claim_version` fencing + monotonic state guard |
| **Reservation Expiry Job** | Select expired `ACTIVE` candidates (no lock) $\rightarrow$ `BEGIN` $\rightarrow$ lock `orders` (`SKIP LOCKED`) $\rightarrow$ `payments` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)` $\rightarrow$ release `reserved`, mark `EXPIRED`, enqueue `CANCEL_PAYMENT_INTENT` $\rightarrow$ `COMMIT` | Two-step candidate select + complete global lock hierarchy |
| **Vendor Stock Adjustment** | `BEGIN` $\rightarrow$ lock single `inventory` row `FOR UPDATE` $\rightarrow$ validate `on_hand + delta >= reserved` $\rightarrow$ update `on_hand` $\rightarrow$ insert `inventory_movements` $\rightarrow$ `COMMIT` | Single-row `FOR UPDATE` + `CHECK` constraint |

### Cross-Row Financial & Integrity Reconciliation Queries (12 Invariants — 0 Rows = Healthy)
*(Note: Cross-row aggregates are enforced transactionally under row locks and verified via reconciliation queries, not single-row `CHECK` constraints.)*
1. **`orders` vs `vendor_orders`:** `SUM(vendor_orders.{subtotal,tax,shipping,total}_minor)::BIGINT` = `orders.{subtotal,tax,shipping,total}_minor`.
2. **`vendor_orders` vs `order_items`:** `SUM(order_items.taxable_amount_minor)::BIGINT = vendor_orders.subtotal_minor` and `SUM(order_items.tax_amount_minor)::BIGINT = vendor_orders.tax_minor`.
3. **`order_items` vs `order_item_tax_components`:** `SUM(tax_amount_minor)::BIGINT = order_items.tax_amount_minor` and `SUM(rate_bps) = order_items.tax_rate_bps` (when `rate_bps > 0`).
4. **`orders` vs `payments`:** Active/succeeded `payments.amount_minor = orders.total_minor`.
5. **`payments` vs `refunds`:** `COALESCE(SUM(refunds.amount_minor) FILTER (WHERE status IN ('PENDING','PROCESSING','SUCCEEDED')), 0)::BIGINT <= payments.amount_minor`.
6. **`vendor_orders` vs `vendor_ledger_entries`:** For `PAID`/`PROCESSING`/`SHIPPED`/`DELIVERED` suborders, `ORDER_SALE + SHIPPING_ALLOCATION` credits = `vendor_orders.total_minor`.
7. **`inventory.reserved` vs `stock_reservations`:** `inventory.reserved = COALESCE(SUM(stock_reservations.quantity) FILTER (WHERE status = 'ACTIVE'), 0)::INTEGER`.
8. **`inventory.on_hand` vs `inventory_movements`:** `inventory.on_hand = COALESCE(SUM(inventory_movements.delta), 0)::INTEGER`.
9. **`order_items` vs `refund_request_items`:** `COALESCE(SUM(rri.quantity) FILTER (WHERE rr.status IN ('PENDING','APPROVED','PROCESSING','COMPLETED')), 0)::INTEGER <= order_items.quantity` and `SUM(allocated_tax_minor)::BIGINT <= order_items.tax_amount_minor`.
10. **`order_items` vs `return_request_items`:** Active/inspected returned quantities `<= order_items.quantity`.
11. **`refund_requests` vs `refund_request_items` & `refunds`:** `refund_requests.calculated_total_minor = COALESCE(SUM(rri.line_refund_minor), 0)::BIGINT + refund_shipping_minor` and matches `refunds.amount_minor`.
12. **`vendor_orders.refund_status` vs `refunds`:** `PARTIALLY_REFUNDED` has `0 < SUM(SUCCEEDED refunds) < vendor_orders.total_minor`; `NONE` has `SUM(SUCCEEDED refunds) = 0`.
13. **`refunds` vs `refund_attempts`:** Every `SUCCEEDED` `refunds` row has exactly `1` `SUCCEEDED` `refund_attempts` row with matching `provider_refund_id`, and `0` rows have `> 1` `PENDING`/`PROCESSING`/`SUCCEEDED` attempts.
14. **`vendor_settlements` vs `vendor_orders`:** `REVERSED` only exists when `vendor_orders.refund_status = 'REFUNDED'` (`refunds.status = 'SUCCEEDED'`); `REFUND_HOLD` exists only when `vendor_orders.refund_status IN ('CANCELLATION_PENDING', 'REFUND_REQUESTED', 'REFUND_PENDING')`.
