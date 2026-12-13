# Database Design: Storefront — Inventory Platform

**Document ID:** `DOC-05`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review *(No migrations executed in Phase 0)*

---

## 1. Design Principles

1. **PostgreSQL as Single Source of Truth:** All inventory, reservation, order, and payment states live in PostgreSQL with strict foreign keys and `CHECK` constraints.
2. **Monetary Integrity:** Every monetary column uses `BIGINT` (or `INTEGER`) in **minor units** (e.g., cents) paired with `currency CHAR(3)` (ISO 4217). Floating-point types (`FLOAT`, `REAL`, `DOUBLE PRECISION`) are strictly prohibited for money.
3. **UUID Primary Keys:** `UUID` (`gen_random_uuid()`) for all public-facing entities to prevent sequential ID enumeration.
4. **Timestamps:** `TIMESTAMPTZ` (`created_at`, `updated_at`) in UTC across all tables.

---

## 2. Conceptual Entity-Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ ADDRESSES : has
    USERS ||--o{ VENDOR_APPLICATIONS : submits
    USERS ||--o| STORES : owns
    USERS ||--o| CARTS : owns
    USERS ||--o{ ORDERS : places
    USERS ||--o{ AUDIT_LOGS : triggers

    STORES ||--o{ PRODUCTS : lists
    STORES ||--o{ VENDOR_ORDERS : fulfills
    CATEGORIES ||--o{ CATEGORIES : parent_of
    CATEGORIES ||--o{ PRODUCTS : classifies

    PRODUCTS ||--o{ PRODUCT_VARIANTS : has
    PRODUCTS ||--o{ PRODUCT_IMAGES : has
    PRODUCT_VARIANTS ||--|| INVENTORY : tracks
    PRODUCT_VARIANTS ||--o{ INVENTORY_MOVEMENTS : logs
    PRODUCT_VARIANTS ||--o{ STOCK_RESERVATIONS : reserves

    CARTS ||--o{ CART_ITEMS : contains
    PRODUCT_VARIANTS ||--o{ CART_ITEMS : referenced_by

    ORDERS ||--o{ VENDOR_ORDERS : splits_into
    ORDERS ||--o{ PAYMENTS : paid_by
    VENDOR_ORDERS ||--o{ ORDER_ITEMS : contains
    VENDOR_ORDERS ||--o{ REFUNDS : may_have
    PAYMENTS ||--o{ REFUNDS : funds
    WEBHOOK_EVENTS }o..o| PAYMENTS : updates
```

---

## 3. Detailed Table Specifications

### 3.1 Identity & Access
- **`users`**: `id (PK)`, `email (UNIQUE)`, `password_hash`, `full_name`, `role` (`CUSTOMER`, `VENDOR`, `ADMIN_OPS`, `SUPER_ADMIN`), `is_active`, `created_at`, `updated_at`.
  - *Index:* Unique index on `LOWER(email)`.
- **`refresh_tokens`** *(if JWT + refresh cookie is chosen)*: `id (PK)`, `user_id (FK -> users)`, `token_hash (UNIQUE)`, `expires_at`, `revoked_at`, `created_at`.
- **`addresses`**: `id (PK)`, `user_id (FK -> users)`, `label`, `recipient_name`, `line1`, `line2`, `city`, `state`, `postal_code`, `country_code`, `phone`, `is_default`, `created_at`.

### 3.2 Vendors & Stores
- **`vendor_applications`**: `id (PK)`, `user_id (FK -> users)`, `proposed_store_name`, `business_email`, `description`, `status` (`PENDING`, `APPROVED`, `REJECTED`), `reviewed_by (FK -> users)`, `review_notes`, `reviewed_at`, `created_at`.
- **`stores`**: `id (PK)`, `owner_user_id (UNIQUE FK -> users)`, `name`, `slug (UNIQUE)`, `description`, `logo_s3_key`, `banner_s3_key`, `status` (`ACTIVE`, `SUSPENDED`), `created_at`, `updated_at`.

### 3.3 Catalog & Media
- **`categories`**: `id (PK)`, `parent_id (FK -> categories, NULLABLE)`, `name`, `slug (UNIQUE)`, `is_active`, `sort_order`.
- **`products`**: `id (PK)`, `store_id (FK -> stores)`, `category_id (FK -> categories)`, `title`, `slug`, `description`, `status` (`DRAFT`, `ACTIVE`, `ARCHIVED`, `MODERATED`), `created_at`, `updated_at`.
  - *Constraint:* `UNIQUE (store_id, slug)`.
  - *Indexes:* `(status, category_id)`, `(store_id, status)`, GIN index on `to_tsvector('english', title || ' ' || description)` for full-text search.
- **`product_variants`**: `id (PK)`, `product_id (FK -> products)`, `sku`, `title` (e.g., "Ocean Blue / M"), `attributes_json (JSONB)`, `price_minor (BIGINT CHECK >= 0)`, `currency (CHAR(3))`, `is_active`, `created_at`, `updated_at`.
  - *Constraint:* Store-scoped SKU uniqueness enforced via `store_id` denormalized or indexed trigger/constraint `UNIQUE (store_id, sku)` (recommended: include `store_id (FK -> stores)` on `product_variants` for direct ownership checks & `UNIQUE (store_id, sku)`).
- **`product_images`**: `id (PK)`, `product_id (FK -> products)`, `s3_key`, `alt_text`, `sort_order`, `is_primary`, `created_at`.

### 3.4 Inventory & Concurrency Control
- **`inventory`**: `variant_id (PK, FK -> product_variants)`, `store_id (FK -> stores)`, `on_hand (INTEGER NOT NULL DEFAULT 0)`, `reserved (INTEGER NOT NULL DEFAULT 0)`, `low_stock_threshold (INTEGER NOT NULL DEFAULT 5)`, `updated_at`.
  - *Critical Constraints:*
    - `CHECK (on_hand >= 0)`
    - `CHECK (reserved >= 0)`
    - `CHECK (reserved <= on_hand)`
- **`inventory_movements`**: `id (PK)`, `variant_id (FK -> product_variants)`, `store_id (FK -> stores)`, `delta (INTEGER NOT NULL)`, `reason_code` (`INITIAL`, `RESTOCK`, `SALE`, `DAMAGE`, `SHRINKAGE`, `CORRECTION`, `RETURN`), `reference_type`, `reference_id`, `actor_id (FK -> users)`, `notes`, `created_at`.
  - *Rule:* Append-only; no `UPDATE` or `DELETE` permitted in application layer.
- **`stock_reservations`**: `id (PK)`, `order_id (FK -> orders)`, `variant_id (FK -> product_variants)`, `quantity (INTEGER CHECK > 0)`, `status` (`ACTIVE`, `COMMITTED`, `RELEASED`, `EXPIRED`), `expires_at (TIMESTAMPTZ)`, `created_at`, `updated_at`.
  - *Index:* Partial index `ON stock_reservations (expires_at) WHERE status = 'ACTIVE'` for fast expiration sweeps.

### 3.5 Carts & Multi-Vendor Orders
- **`carts`**: `id (PK)`, `user_id (UNIQUE FK -> users)`, `updated_at`.
- **`cart_items`**: `id (PK)`, `cart_id (FK -> carts)`, `variant_id (FK -> product_variants)`, `quantity (INTEGER CHECK > 0)`, `created_at`, `updated_at`.
  - *Constraint:* `UNIQUE (cart_id, variant_id)`.
- **`orders`** (Parent Order): `id (PK)`, `order_number (UNIQUE)`, `customer_id (FK -> users)`, `status` (`PENDING_PAYMENT`, `PAID`, `PAYMENT_FAILED`, `EXPIRED`, `PARTIALLY_REFUNDED`, `REFUNDED`), `currency (CHAR(3))`, `subtotal_minor (BIGINT)`, `shipping_minor (BIGINT)`, `total_minor (BIGINT)`, `shipping_address_snapshot (JSONB)`, `idempotency_key (UNIQUE)`, `created_at`, `updated_at`.
- **`vendor_orders`** (Vendor Suborder): `id (PK)`, `order_id (FK -> orders)`, `store_id (FK -> stores)`, `suborder_number (UNIQUE)`, `status` (`AWAITING_PAYMENT`, `PAID`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `REFUND_REQUESTED`, `REFUNDED`), `subtotal_minor (BIGINT)`, `shipping_minor (BIGINT)`, `total_minor (BIGINT)`, `carrier`, `tracking_number`, `shipped_at`, `delivered_at`, `created_at`, `updated_at`.
  - *Index:* `(store_id, status, created_at DESC)` for vendor operations dashboard.
- **`order_items`**: `id (PK)`, `vendor_order_id (FK -> vendor_orders)`, `variant_id (FK -> product_variants)`, `sku_snapshot`, `title_snapshot`, `unit_price_minor (BIGINT)`, `quantity (INTEGER CHECK > 0)`, `line_total_minor (BIGINT)`.

### 3.6 Payments, Webhooks, Refunds & Audit
- **`payments`**: `id (PK)`, `order_id (UNIQUE FK -> orders)`, `provider` (`STRIPE`), `stripe_payment_intent_id (UNIQUE)`, `amount_minor (BIGINT)`, `currency (CHAR(3))`, `status` (`REQUIRES_PAYMENT`, `PROCESSING`, `SUCCEEDED`, `FAILED`, `CANCELLED`), `failure_code`, `failure_message`, `created_at`, `updated_at`.
- **`webhook_events`**: `id (PK)`, `stripe_event_id (UNIQUE NOT NULL)`, `event_type`, `payload_json (JSONB)`, `processed_at (TIMESTAMPTZ)`.
- **`refunds`**: `id (PK)`, `order_id (FK -> orders)`, `vendor_order_id (FK -> vendor_orders)`, `payment_id (FK -> payments)`, `stripe_refund_id (UNIQUE)`, `amount_minor (BIGINT CHECK > 0)`, `reason`, `status` (`REQUESTED`, `APPROVED`, `REJECTED`, `SUCCEEDED`, `FAILED`), `requested_by (FK -> users)`, `reviewed_by (FK -> users)`, `created_at`, `updated_at`.
- **`audit_logs`**: `id (PK)`, `actor_id (FK -> users)`, `actor_role`, `action`, `entity_type`, `entity_id`, `before_state (JSONB)`, `after_state (JSONB)`, `ip_address`, `created_at`.

---

## 4. Transaction Boundaries & Concurrency Notes

| Operation | Transaction Boundary | Locking Strategy |
|---|---|---|
| **Checkout Reservation** | `BEGIN` $\rightarrow$ lock `inventory` $\rightarrow$ update `reserved` $\rightarrow$ insert `stock_reservations` + `orders` + `vendor_orders` + `order_items` $\rightarrow$ `COMMIT` | `SELECT ... FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE` |
| **Payment Success Webhook** | `BEGIN` $\rightarrow$ `INSERT webhook_events ON CONFLICT DO NOTHING` $\rightarrow$ lock `inventory` (`ORDER BY variant_id ASC FOR UPDATE`) $\rightarrow$ deduct `on_hand` & `reserved` $\rightarrow$ insert `inventory_movements` $\rightarrow$ update `orders`/`vendor_orders`/`payments` $\rightarrow$ `COMMIT` | Unique constraint on `stripe_event_id` + deterministic row locks |
| **Reservation Expiry Job** | `BEGIN` $\rightarrow$ select expired `ACTIVE` reservations $\rightarrow$ lock `inventory` (`ORDER BY variant_id ASC FOR UPDATE`) $\rightarrow$ release `reserved` $\rightarrow$ mark `EXPIRED` $\rightarrow$ `COMMIT` | `FOR UPDATE SKIP LOCKED` on `stock_reservations` + ordered lock on `inventory` |
| **Vendor Stock Adjustment** | `BEGIN` $\rightarrow$ lock single `inventory` row `FOR UPDATE` $\rightarrow$ validate `on_hand + delta >= reserved` $\rightarrow$ update `on_hand` $\rightarrow$ insert `inventory_movements` $\rightarrow$ `COMMIT` | Single-row `FOR UPDATE` + `CHECK` constraint |
