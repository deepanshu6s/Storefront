-- Up Migration
-- StoreFront Phase 1 Initial Schema (Authoritative Blueprint: DOC-05 / DOC-03 / OD-01..OD-08)
-- PostgreSQL 18 | INR paise (BIGINT) | 15 Composite Ownership FKs | Append-Only Ledgers

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Shared trigger helpers
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_append_only_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % operations are prohibited', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- 3.1 Identity, Multi-Role Access & Sessions
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_users_email_lower ON users (LOWER(email));

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_roles (
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('CUSTOMER', 'VENDOR', 'ADMIN_OPS', 'SUPER_ADMIN')),
  granted_by UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  family_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  replaced_by_token_id UUID NULL REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  device_info TEXT NULL,
  ip_address INET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_refresh_tokens_user_revoked ON refresh_tokens (user_id, revoked_at);
CREATE INDEX idx_refresh_tokens_family ON refresh_tokens (family_id);

CREATE TABLE addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  recipient_name TEXT NOT NULL,
  line1 TEXT NOT NULL,
  line2 TEXT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  state_code CHAR(2) NOT NULL CHECK (state_code ~ '^[A-Z]{2}$'),
  postal_code CHAR(6) NOT NULL CHECK (postal_code ~ '^[1-9][0-9]{5}$'),
  country_code CHAR(2) NOT NULL DEFAULT 'IN' CHECK (country_code = 'IN'),
  phone TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_addresses_user ON addresses (user_id);

-- ---------------------------------------------------------------------------
-- 3.2 Vendors & Stores (1 Owned Store per Vendor)
-- ---------------------------------------------------------------------------

CREATE TABLE vendor_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  proposed_store_name TEXT NOT NULL,
  business_email TEXT NOT NULL,
  origin_state TEXT NOT NULL,
  origin_state_code CHAR(2) NOT NULL CHECK (origin_state_code ~ '^[A-Z]{2}$'),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  review_notes TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_vendor_applications_pending_user
  ON vendor_applications (user_id) WHERE status = 'PENDING';

CREATE TABLE stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL UNIQUE REFERENCES users (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  state_code CHAR(2) NOT NULL CHECK (state_code ~ '^[A-Z]{2}$'),
  flat_shipping_minor BIGINT NOT NULL DEFAULT 0 CHECK (flat_shipping_minor >= 0),
  free_shipping_threshold_minor BIGINT NULL CHECK (free_shipping_threshold_minor IS NULL OR free_shipping_threshold_minor >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  logo_s3_key TEXT NULL,
  banner_s3_key TEXT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_stores_updated_at
  BEFORE UPDATE ON stores
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 3.3 Catalog, Demo Tax Profiles & Composite Vendor Ownership
-- ---------------------------------------------------------------------------

CREATE TABLE categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id UUID NULL REFERENCES categories (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE tax_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
  is_demo_only BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_tax_profiles_updated_at
  BEFORE UPDATE ON tax_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores (id) ON DELETE RESTRICT,
  category_id UUID NOT NULL REFERENCES categories (id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED', 'MODERATED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_products_id_store UNIQUE (id, store_id)
);

CREATE UNIQUE INDEX uq_products_slug_lower ON products (LOWER(slug));
CREATE INDEX idx_products_status_category ON products (status, category_id);
CREATE INDEX idx_products_store_status ON products (store_id, status);
CREATE INDEX idx_products_fts ON products USING GIN (
  to_tsvector('english', COALESCE(title, '') || ' ' || COALESCE(description, ''))
);

CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL,
  store_id UUID NOT NULL,
  tax_profile_id UUID NULL REFERENCES tax_profiles (id) ON DELETE RESTRICT,
  sku TEXT NOT NULL,
  title TEXT NOT NULL,
  attributes_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Composite FK #1: variant belongs to the same store as its parent product
  CONSTRAINT fk_product_variants_product_store
    FOREIGN KEY (product_id, store_id) REFERENCES products (id, store_id) ON DELETE RESTRICT,
  CONSTRAINT uq_product_variants_id_store UNIQUE (id, store_id),
  CONSTRAINT uq_product_variants_store_sku UNIQUE (store_id, sku)
);

CREATE TRIGGER trg_product_variants_updated_at
  BEFORE UPDATE ON product_variants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE product_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  s3_key TEXT NOT NULL,
  alt_text TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_product_images_primary
  ON product_images (product_id) WHERE is_primary = TRUE;

-- ---------------------------------------------------------------------------
-- 3.4 Inventory (Part 1: inventory & append-only inventory_movements)
-- ---------------------------------------------------------------------------

CREATE TABLE inventory (
  variant_id UUID PRIMARY KEY,
  store_id UUID NOT NULL,
  on_hand INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_inventory_reserved_lte_on_hand CHECK (reserved <= on_hand),
  -- Composite FK #2: inventory row matches variant's store
  CONSTRAINT fk_inventory_variant_store
    FOREIGN KEY (variant_id, store_id) REFERENCES product_variants (id, store_id) ON DELETE RESTRICT,
  CONSTRAINT uq_inventory_variant_store UNIQUE (variant_id, store_id)
);

CREATE TRIGGER trg_inventory_updated_at
  BEFORE UPDATE ON inventory
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL,
  store_id UUID NOT NULL,
  delta INTEGER NOT NULL CHECK (delta <> 0),
  reason_code TEXT NOT NULL CHECK (
    reason_code IN ('INITIAL', 'RESTOCK', 'SALE', 'DAMAGE', 'SHRINKAGE', 'CORRECTION', 'RETURN', 'CANCELLATION')
  ),
  reference_type TEXT NULL,
  reference_id UUID NULL,
  actor_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_inventory_movements_reference_pair CHECK (
    reference_id IS NULL OR reference_type IS NOT NULL
  ),
  CONSTRAINT chk_inventory_movements_delta_sign CHECK (
    (reason_code IN ('INITIAL', 'RESTOCK', 'RETURN', 'CANCELLATION') AND delta > 0) OR
    (reason_code IN ('SALE', 'DAMAGE', 'SHRINKAGE') AND delta < 0) OR
    (reason_code = 'CORRECTION' AND delta <> 0)
  ),
  -- Composite FK #3: movement matches inventory's variant and store
  CONSTRAINT fk_inventory_movements_inventory_store
    FOREIGN KEY (variant_id, store_id) REFERENCES inventory (variant_id, store_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_inventory_movements_idempotency
  ON inventory_movements (reference_type, reference_id, variant_id, reason_code)
  WHERE reference_id IS NOT NULL;

CREATE INDEX idx_inventory_movements_variant_created
  ON inventory_movements (variant_id, created_at DESC);

CREATE TRIGGER trg_inventory_movements_append_only
  BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

-- ---------------------------------------------------------------------------
-- 3.5 Carts, Multi-Vendor Orders, Tax Snapshots & Stock Reservations
-- ---------------------------------------------------------------------------

CREATE TABLE carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_carts_updated_at
  BEFORE UPDATE ON carts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE cart_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id UUID NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES product_variants (id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_cart_items_cart_variant UNIQUE (cart_id, variant_id)
);

CREATE TRIGGER trg_cart_items_updated_at
  BEFORE UPDATE ON cart_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  customer_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (
    status IN (
      'PENDING_PAYMENT',
      'PAID',
      'EXPIRED',
      'CANCELLED',
      'RECONCILIATION_REQUIRED',
      'PARTIALLY_REFUNDED',
      'REFUNDED'
    )
  ),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  subtotal_minor BIGINT NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor BIGINT NOT NULL CHECK (tax_minor >= 0),
  shipping_minor BIGINT NOT NULL CHECK (shipping_minor >= 0),
  total_minor BIGINT NOT NULL CHECK (total_minor = subtotal_minor + tax_minor + shipping_minor),
  shipping_address_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_orders_id_customer UNIQUE (id, customer_id)
);

CREATE INDEX idx_orders_customer_created ON orders (customer_id, created_at DESC);

CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE checkout_idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  idempotency_key UUID NOT NULL,
  request_fingerprint CHAR(64) NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
  lease_token UUID NULL,
  locked_until TIMESTAMPTZ NULL,
  order_id UUID NULL,
  response_status_code INTEGER NULL,
  response_body JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  CONSTRAINT uq_checkout_idem_customer_key UNIQUE (customer_id, idempotency_key),
  CONSTRAINT chk_checkout_idem_in_progress CHECK (
    status <> 'IN_PROGRESS' OR (lease_token IS NOT NULL AND locked_until IS NOT NULL)
  ),
  CONSTRAINT chk_checkout_idem_completed CHECK (
    status <> 'COMPLETED' OR (
      order_id IS NOT NULL AND response_status_code IS NOT NULL AND response_body IS NOT NULL
    )
  ),
  CONSTRAINT fk_checkout_idem_order_customer
    FOREIGN KEY (order_id, customer_id) REFERENCES orders (id, customer_id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_checkout_idempotency_keys_updated_at
  BEFORE UPDATE ON checkout_idempotency_keys
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE vendor_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  store_id UUID NOT NULL REFERENCES stores (id) ON DELETE RESTRICT,
  suborder_number TEXT NOT NULL UNIQUE,
  fulfillment_status TEXT NOT NULL CHECK (
    fulfillment_status IN (
      'AWAITING_PAYMENT', 'EXPIRED', 'CANCELLED', 'PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'
    )
  ),
  refund_status TEXT NOT NULL DEFAULT 'NONE' CHECK (
    refund_status IN (
      'NONE', 'CANCELLATION_PENDING', 'REFUND_REQUESTED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'
    )
  ),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  subtotal_minor BIGINT NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor BIGINT NOT NULL CHECK (tax_minor >= 0),
  shipping_minor BIGINT NOT NULL CHECK (shipping_minor >= 0),
  total_minor BIGINT NOT NULL CHECK (total_minor = subtotal_minor + tax_minor + shipping_minor),
  carrier TEXT NULL,
  tracking_number TEXT NULL,
  shipped_at TIMESTAMPTZ NULL,
  delivered_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_vendor_orders_id_store UNIQUE (id, store_id),
  CONSTRAINT uq_vendor_orders_id_order UNIQUE (id, order_id),
  CONSTRAINT uq_vendor_orders_order_store UNIQUE (order_id, store_id),
  CONSTRAINT chk_vendor_orders_orthogonal_states CHECK (
    (fulfillment_status = 'AWAITING_PAYMENT' AND refund_status = 'NONE') OR
    (fulfillment_status = 'EXPIRED' AND refund_status IN ('NONE', 'REFUND_PENDING', 'REFUNDED')) OR
    (fulfillment_status = 'CANCELLED' AND refund_status IN ('NONE', 'REFUNDED')) OR
    (fulfillment_status IN ('PAID', 'PROCESSING') AND refund_status IN ('NONE', 'CANCELLATION_PENDING')) OR
    (fulfillment_status IN ('SHIPPED', 'DELIVERED') AND refund_status IN ('NONE', 'REFUND_REQUESTED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED'))
  ),
  CONSTRAINT chk_vendor_orders_shipped_at CHECK (
    fulfillment_status NOT IN ('SHIPPED', 'DELIVERED') OR shipped_at IS NOT NULL
  ),
  CONSTRAINT chk_vendor_orders_delivered_at CHECK (
    fulfillment_status <> 'DELIVERED' OR (delivered_at IS NOT NULL AND delivered_at >= shipped_at)
  )
);

CREATE INDEX idx_vendor_orders_store_status
  ON vendor_orders (store_id, fulfillment_status, refund_status, created_at DESC);

CREATE TRIGGER trg_vendor_orders_updated_at
  BEFORE UPDATE ON vendor_orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_order_id UUID NOT NULL,
  store_id UUID NOT NULL,
  variant_id UUID NOT NULL,
  sku_snapshot TEXT NOT NULL,
  title_snapshot TEXT NOT NULL,
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  taxable_amount_minor BIGINT NOT NULL CHECK (taxable_amount_minor = unit_price_minor * quantity::BIGINT),
  tax_classification_code TEXT NOT NULL,
  tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  tax_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_amount_minor >= 0),
  line_total_minor BIGINT NOT NULL CHECK (line_total_minor = taxable_amount_minor + tax_amount_minor),
  CONSTRAINT uq_order_items_id_vo UNIQUE (id, vendor_order_id),
  CONSTRAINT uq_order_items_vo_variant UNIQUE (vendor_order_id, variant_id),
  CONSTRAINT uq_order_items_id_variant_qty UNIQUE (id, variant_id, quantity),
  -- Composite FK #4: order item's variant belongs to the exact same store as its vendor_order
  CONSTRAINT fk_order_items_vo_store
    FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id) ON DELETE RESTRICT,
  CONSTRAINT fk_order_items_variant_store
    FOREIGN KEY (variant_id, store_id) REFERENCES product_variants (id, store_id) ON DELETE RESTRICT
);

CREATE TABLE order_item_tax_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  vendor_order_id UUID NOT NULL,
  order_item_id UUID NOT NULL,
  component_type TEXT NOT NULL CHECK (component_type IN ('CGST', 'SGST', 'IGST')),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  taxable_amount_minor BIGINT NOT NULL CHECK (taxable_amount_minor >= 0),
  tax_amount_minor BIGINT NOT NULL CHECK (tax_amount_minor >= 0),
  seller_state_code CHAR(2) NOT NULL CHECK (seller_state_code ~ '^[A-Z]{2}$'),
  delivery_state_code CHAR(2) NOT NULL CHECK (delivery_state_code ~ '^[A-Z]{2}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_order_item_tax_comp_type UNIQUE (order_item_id, component_type),
  CONSTRAINT chk_tax_component_state_rule CHECK (
    (seller_state_code = delivery_state_code AND component_type IN ('CGST', 'SGST')) OR
    (seller_state_code <> delivery_state_code AND component_type = 'IGST')
  ),
  -- Composite FK #5: tax component matches exact item, suborder, and parent order
  CONSTRAINT fk_tax_comp_vo_order
    FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_tax_comp_item_vo
    FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id) ON DELETE RESTRICT
);

CREATE TABLE stock_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  vendor_order_id UUID NOT NULL,
  order_item_id UUID NOT NULL UNIQUE,
  variant_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'COMMITTED', 'RELEASED', 'EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_stock_reservations_order_variant UNIQUE (order_id, variant_id),
  -- Composite FK #6: reservation matches exact order item, variant, quantity, and suborder
  CONSTRAINT fk_stock_res_vo_order
    FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_res_item_vo
    FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_stock_res_item_variant_qty
    FOREIGN KEY (order_item_id, variant_id, quantity) REFERENCES order_items (id, variant_id, quantity) ON DELETE RESTRICT
);

CREATE INDEX idx_stock_reservations_active_expires
  ON stock_reservations (expires_at ASC) WHERE status = 'ACTIVE';

CREATE TRIGGER trg_stock_reservations_updated_at
  BEFORE UPDATE ON stock_reservations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 3.6 Webhooks, Payments, Outbox, Refunds, Reconciliation & Simulated Ledger
-- ---------------------------------------------------------------------------

CREATE TABLE webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL DEFAULT 'STRIPE' CHECK (provider IN ('STRIPE')),
  stripe_event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  livemode BOOLEAN NOT NULL,
  payload_json JSONB NULL,
  payload_scrubbed_at TIMESTAMPTZ NULL,
  processing_status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (
    processing_status IN ('RECEIVED', 'PROCESSING', 'PROCESSED', 'RETRY_PENDING', 'FAILED_PERMANENTLY')
  ),
  locked_by TEXT NULL,
  lease_token UUID NULL,
  lease_expires_at TIMESTAMPTZ NULL,
  claim_version INTEGER NOT NULL DEFAULT 0 CHECK (claim_version >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 8 CHECK (max_attempts > 0),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL,
  CONSTRAINT chk_webhook_processed_at CHECK (
    processing_status <> 'PROCESSED' OR processed_at IS NOT NULL
  ),
  CONSTRAINT chk_webhook_failed_payload_kept CHECK (
    processing_status <> 'FAILED_PERMANENTLY' OR payload_json IS NOT NULL
  ),
  CONSTRAINT chk_webhook_payload_scrub_parity CHECK (
    (payload_scrubbed_at IS NULL) = (payload_json IS NOT NULL)
  ),
  CONSTRAINT chk_webhook_processing_lease CHECK (
    processing_status <> 'PROCESSING' OR (
      locked_by IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL
    )
  )
);

CREATE INDEX idx_webhook_events_pending_retry
  ON webhook_events (next_retry_at ASC) WHERE processing_status IN ('RECEIVED', 'RETRY_PENDING');
CREATE INDEX idx_webhook_events_processing_lease
  ON webhook_events (lease_expires_at ASC) WHERE processing_status = 'PROCESSING';

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('STRIPE', 'MOCK')),
  provider_intent_id TEXT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status TEXT NOT NULL CHECK (
    status IN (
      'INITIALIZING',
      'REQUIRES_PAYMENT_METHOD',
      'REQUIRES_CONFIRMATION',
      'REQUIRES_ACTION',
      'PROCESSING',
      'REQUIRES_CAPTURE',
      'SUCCEEDED',
      'CANCELED'
    )
  ),
  cancel_requested_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_payments_id_order UNIQUE (id, order_id),
  CONSTRAINT chk_payments_intent_id_required CHECK (
    status IN ('INITIALIZING', 'CANCELED') OR provider_intent_id IS NOT NULL
  )
);

CREATE UNIQUE INDEX uq_payments_one_active_per_order
  ON payments (order_id) WHERE status <> 'CANCELED';

CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payment_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES payments (id) ON DELETE RESTRICT,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  provider_charge_id TEXT NULL UNIQUE,
  stripe_event_id TEXT NULL REFERENCES webhook_events (stripe_event_id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (
    status IN ('INITIATED', 'REQUIRES_ACTION', 'PROCESSING', 'SUCCEEDED', 'FAILED')
  ),
  is_retryable BOOLEAN NOT NULL DEFAULT TRUE,
  failure_code TEXT NULL,
  failure_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_payment_attempts_payment_num UNIQUE (payment_id, attempt_number)
);

CREATE UNIQUE INDEX uq_payment_attempts_one_succeeded
  ON payment_attempts (payment_id) WHERE status = 'SUCCEEDED';
CREATE INDEX idx_payment_attempts_stripe_event
  ON payment_attempts (stripe_event_id) WHERE stripe_event_id IS NOT NULL;

CREATE TRIGGER trg_payment_attempts_updated_at
  BEFORE UPDATE ON payment_attempts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE outbox_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type TEXT NOT NULL CHECK (aggregate_type IN ('PAYMENT', 'REFUND')),
  aggregate_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('CREATE_PAYMENT_INTENT', 'CANCEL_PAYMENT_INTENT', 'CREATE_REFUND')
  ),
  payload_json JSONB NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'RETRY_PENDING', 'SUCCEEDED', 'FAILED_PERMANENTLY', 'RECONCILED')
  ),
  locked_by TEXT NULL,
  locked_at TIMESTAMPTZ NULL,
  lease_token UUID NULL,
  lease_expires_at TIMESTAMPTZ NULL,
  claim_version INTEGER NOT NULL DEFAULT 0 CHECK (claim_version >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_attempt_at TIMESTAMPTZ NULL,
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL,
  CONSTRAINT chk_outbox_aggregate_event CHECK (
    (aggregate_type = 'PAYMENT' AND event_type IN ('CREATE_PAYMENT_INTENT', 'CANCEL_PAYMENT_INTENT')) OR
    (aggregate_type = 'REFUND' AND event_type = 'CREATE_REFUND')
  ),
  CONSTRAINT chk_outbox_processing_lease CHECK (
    status <> 'PROCESSING' OR (
      locked_by IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL
    )
  )
);

CREATE INDEX idx_outbox_events_pending_retry
  ON outbox_events (next_retry_at ASC) WHERE status IN ('PENDING', 'RETRY_PENDING');
CREATE INDEX idx_outbox_events_processing_lease
  ON outbox_events (lease_expires_at ASC) WHERE status = 'PROCESSING';

CREATE TABLE refund_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  vendor_order_id UUID NOT NULL,
  requested_by UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  refund_shipping_minor BIGINT NOT NULL DEFAULT 0 CHECK (refund_shipping_minor >= 0),
  calculated_total_minor BIGINT NOT NULL CHECK (calculated_total_minor > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN (
      'PENDING',
      'APPROVED',
      'PROCESSING',
      'RECONCILIATION_REQUIRED',
      'COMPLETED',
      'FAILED',
      'REJECTED',
      'CANCELLED'
    )
  ),
  reviewed_by UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  review_notes TEXT NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_refund_requests_id_vo UNIQUE (id, vendor_order_id),
  -- Composite FK #7: refund request references a suborder of order_id
  CONSTRAINT fk_refund_requests_vo_order
    FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_refund_requests_active_vo
  ON refund_requests (vendor_order_id)
  WHERE status IN ('PENDING', 'APPROVED', 'PROCESSING', 'RECONCILIATION_REQUIRED');

CREATE TRIGGER trg_refund_requests_updated_at
  BEFORE UPDATE ON refund_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refund_request_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_request_id UUID NOT NULL,
  vendor_order_id UUID NOT NULL,
  order_item_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_refund_subtotal_minor BIGINT NOT NULL CHECK (unit_refund_subtotal_minor >= 0),
  allocated_tax_minor BIGINT NOT NULL CHECK (allocated_tax_minor >= 0),
  line_refund_minor BIGINT NOT NULL CHECK (line_refund_minor > 0),
  reason_code TEXT NOT NULL,
  CONSTRAINT uq_refund_request_items_req_item UNIQUE (refund_request_id, order_item_id),
  -- Composite FK #8: requested refund item belongs to the same suborder as the refund request
  CONSTRAINT fk_refund_req_items_req_vo
    FOREIGN KEY (refund_request_id, vendor_order_id) REFERENCES refund_requests (id, vendor_order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_refund_req_items_item_vo
    FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id) ON DELETE RESTRICT
);

CREATE TABLE return_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  vendor_order_id UUID NOT NULL,
  refund_request_id UUID NULL,
  rma_code TEXT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (
    status IN (
      'REQUESTED',
      'AUTHORIZED',
      'RECEIVED',
      'INSPECTED_RESTOCKABLE',
      'INSPECTED_NON_RESTOCKABLE',
      'PARTIALLY_INSPECTED',
      'REJECTED'
    )
  ),
  inspection_notes TEXT NULL,
  inspected_by UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  restocked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_return_requests_id_vo UNIQUE (id, vendor_order_id),
  CONSTRAINT chk_return_requests_rma_code CHECK (
    status IN ('REQUESTED', 'REJECTED') OR rma_code IS NOT NULL
  ),
  -- Composite FK #9: return request and optional refund request share the same suborder & order
  CONSTRAINT fk_return_requests_vo_order
    FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_return_requests_refund_req_vo
    FOREIGN KEY (refund_request_id, vendor_order_id) REFERENCES refund_requests (id, vendor_order_id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_return_requests_updated_at
  BEFORE UPDATE ON return_requests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE return_request_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_request_id UUID NOT NULL,
  vendor_order_id UUID NOT NULL,
  order_item_id UUID NOT NULL,
  requested_quantity INTEGER NOT NULL CHECK (requested_quantity > 0),
  approved_quantity INTEGER NULL CHECK (approved_quantity IS NULL OR approved_quantity >= 0),
  inspection_result TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    inspection_result IN ('PENDING', 'RESTOCKABLE', 'NON_RESTOCKABLE')
  ),
  restocked_quantity INTEGER NOT NULL DEFAULT 0 CHECK (restocked_quantity >= 0),
  restocked_at TIMESTAMPTZ NULL,
  CONSTRAINT uq_return_request_items_req_item UNIQUE (return_request_id, order_item_id),
  CONSTRAINT chk_return_req_items_approved_qty CHECK (
    approved_quantity IS NULL OR approved_quantity <= requested_quantity
  ),
  CONSTRAINT chk_return_req_items_restocked_qty CHECK (
    restocked_quantity <= COALESCE(approved_quantity, requested_quantity)
  ),
  CONSTRAINT chk_return_req_items_restock_inspection CHECK (
    restocked_quantity = 0 OR (inspection_result = 'RESTOCKABLE' AND restocked_at IS NOT NULL)
  ),
  -- Composite FK #10: returned item belongs to the same suborder as the return request
  CONSTRAINT fk_return_req_items_req_vo
    FOREIGN KEY (return_request_id, vendor_order_id) REFERENCES return_requests (id, vendor_order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_return_req_items_item_vo
    FOREIGN KEY (order_item_id, vendor_order_id) REFERENCES order_items (id, vendor_order_id) ON DELETE RESTRICT
);

CREATE TABLE refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_request_id UUID NULL UNIQUE,
  order_id UUID NOT NULL,
  vendor_order_id UUID NULL,
  payment_id UUID NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'SUCCEEDED', 'FAILED')
  ),
  succeeded_provider_refund_id TEXT NULL UNIQUE,
  failure_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_refunds_id_payment_order UNIQUE (id, payment_id, order_id),
  -- Prevents PostgreSQL MATCH SIMPLE bypass when refund_request_id is set with NULL vendor_order_id
  CONSTRAINT chk_refunds_request_requires_vo CHECK (
    refund_request_id IS NULL OR vendor_order_id IS NOT NULL
  ),
  CONSTRAINT chk_refunds_succeeded_provider_id CHECK (
    (status = 'SUCCEEDED') = (succeeded_provider_refund_id IS NOT NULL)
  ),
  -- Composite FK #11: payment, suborder, and refund request belong to the same order/suborder
  CONSTRAINT fk_refunds_payment_order
    FOREIGN KEY (payment_id, order_id) REFERENCES payments (id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_refunds_vo_order
    FOREIGN KEY (vendor_order_id, order_id) REFERENCES vendor_orders (id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_refunds_req_vo
    FOREIGN KEY (refund_request_id, vendor_order_id) REFERENCES refund_requests (id, vendor_order_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_refunds_preship_cancel_vo
  ON refunds (vendor_order_id) WHERE refund_request_id IS NULL AND vendor_order_id IS NOT NULL;
CREATE UNIQUE INDEX uq_refunds_order_reconciliation
  ON refunds (order_id) WHERE vendor_order_id IS NULL AND refund_request_id IS NULL;

CREATE TRIGGER trg_refunds_updated_at
  BEFORE UPDATE ON refunds
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refund_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id UUID NOT NULL,
  payment_id UUID NOT NULL,
  order_id UUID NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_refund_id TEXT NULL UNIQUE,
  stripe_event_id TEXT NULL REFERENCES webhook_events (stripe_event_id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'PROCESSING', 'RETRY_PENDING', 'SUCCEEDED', 'FAILED', 'UNCERTAIN_RECONCILIATION')
  ),
  failure_type TEXT NULL CHECK (failure_type IS NULL OR failure_type IN ('TRANSIENT', 'PERMANENT', 'UNCERTAIN')),
  failure_code TEXT NULL,
  failure_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_refund_attempts_refund_num UNIQUE (refund_id, attempt_number),
  CONSTRAINT chk_refund_attempts_succeeded CHECK (
    status <> 'SUCCEEDED' OR (provider_refund_id IS NOT NULL AND failure_type IS NULL)
  ),
  CONSTRAINT chk_refund_attempts_failed CHECK (
    status <> 'FAILED' OR failure_type IN ('TRANSIENT', 'PERMANENT', 'UNCERTAIN')
  ),
  CONSTRAINT chk_refund_attempts_uncertain CHECK (
    status <> 'UNCERTAIN_RECONCILIATION' OR failure_type = 'UNCERTAIN'
  ),
  -- Composite FK #12: every external attempt belongs to exact refund, payment, and order
  CONSTRAINT fk_refund_attempts_refund_payment_order
    FOREIGN KEY (refund_id, payment_id, order_id) REFERENCES refunds (id, payment_id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_refund_attempts_payment_order
    FOREIGN KEY (payment_id, order_id) REFERENCES payments (id, order_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_refund_attempts_one_active
  ON refund_attempts (refund_id)
  WHERE status IN ('PENDING', 'PROCESSING', 'RETRY_PENDING', 'UNCERTAIN_RECONCILIATION');
CREATE UNIQUE INDEX uq_refund_attempts_one_succeeded
  ON refund_attempts (refund_id) WHERE status = 'SUCCEEDED';

CREATE TRIGGER trg_refund_attempts_updated_at
  BEFORE UPDATE ON refund_attempts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payment_reconciliation_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NULL,
  payment_id UUID NULL,
  refund_id UUID NULL,
  refund_attempt_id UUID NULL REFERENCES refund_attempts (id) ON DELETE RESTRICT,
  outbox_event_id UUID NULL REFERENCES outbox_events (id) ON DELETE SET NULL,
  webhook_event_id UUID NULL REFERENCES webhook_events (id) ON DELETE SET NULL,
  stripe_event_id TEXT NULL REFERENCES webhook_events (stripe_event_id) ON DELETE SET NULL,
  issue_type TEXT NOT NULL CHECK (
    issue_type IN (
      'STOCK_CONFLICT_AFTER_EXPIRY',
      'REFUND_UNCERTAIN_RECONCILIATION',
      'AMOUNT_MISMATCH',
      'UNEXPECTED_LATE_PAYMENT',
      'OUTBOX_RETRY_EXHAUSTED',
      'WEBHOOK_DEAD_LETTER'
    )
  ),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (
    status IN ('OPEN', 'AUTO_REFUNDED', 'RESOLVED_BY_ADMIN')
  ),
  resolution_outcome TEXT NULL CHECK (
    resolution_outcome IS NULL OR resolution_outcome IN (
      'REFUND_SUCCEEDED',
      'REFUND_NOT_CREATED',
      'INTENT_CONFIRMED',
      'INTENT_REPLACED',
      'MANUAL_RESOLVED'
    )
  ),
  evidence_json JSONB NULL,
  notes TEXT NULL,
  resolved_by UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ NULL,
  CONSTRAINT chk_reconciliation_order_payment_pair CHECK (
    (order_id IS NULL) = (payment_id IS NULL)
  ),
  CONSTRAINT chk_reconciliation_refund_requires_payment CHECK (
    refund_id IS NULL OR (order_id IS NOT NULL AND payment_id IS NOT NULL)
  ),
  CONSTRAINT chk_reconciliation_issue_requires_order CHECK (
    issue_type = 'WEBHOOK_DEAD_LETTER' OR (order_id IS NOT NULL AND payment_id IS NOT NULL)
  ),
  CONSTRAINT chk_reconciliation_resolution_state CHECK (
    (status = 'OPEN' AND resolved_at IS NULL) OR
    (status = 'AUTO_REFUNDED' AND resolved_at IS NOT NULL) OR
    (status = 'RESOLVED_BY_ADMIN' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL)
  ),
  -- Composite FK #13: reconciliation payment and optional refund belong to order_id
  CONSTRAINT fk_reconciliation_payment_order
    FOREIGN KEY (payment_id, order_id) REFERENCES payments (id, order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_reconciliation_refund_payment_order
    FOREIGN KEY (refund_id, payment_id, order_id) REFERENCES refunds (id, payment_id, order_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_reconciliation_open_attempt
  ON payment_reconciliation_records (refund_attempt_id)
  WHERE status = 'OPEN' AND refund_attempt_id IS NOT NULL;

CREATE TABLE vendor_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores (id) ON DELETE RESTRICT,
  vendor_order_id UUID NULL,
  entry_type TEXT NOT NULL CHECK (
    entry_type IN (
      'ORDER_SALE',
      'PLATFORM_COMMISSION',
      'SHIPPING_ALLOCATION',
      'COMMISSION_REVERSAL',
      'REFUND_REVERSAL',
      'CANCELLATION_REVERSAL',
      'ADMIN_ADJUSTMENT',
      'SIMULATED_SETTLEMENT'
    )
  ),
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  idempotency_key TEXT NOT NULL UNIQUE,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ledger_vo_required CHECK (
    entry_type IN ('ADMIN_ADJUSTMENT', 'SIMULATED_SETTLEMENT') OR vendor_order_id IS NOT NULL
  ),
  CONSTRAINT chk_ledger_entry_direction CHECK (
    (entry_type IN ('ORDER_SALE', 'SHIPPING_ALLOCATION', 'COMMISSION_REVERSAL') AND direction = 'CREDIT') OR
    (entry_type IN ('PLATFORM_COMMISSION', 'REFUND_REVERSAL', 'CANCELLATION_REVERSAL', 'SIMULATED_SETTLEMENT') AND direction = 'DEBIT') OR
    (entry_type = 'ADMIN_ADJUSTMENT')
  ),
  -- Composite FK #14: order-linked ledger entry uses the suborder's store_id
  CONSTRAINT fk_vendor_ledger_vo_store
    FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id) ON DELETE RESTRICT
);

CREATE INDEX idx_vendor_ledger_store_created
  ON vendor_ledger_entries (store_id, created_at DESC);

CREATE TRIGGER trg_vendor_ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON vendor_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();

CREATE TABLE vendor_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID NOT NULL REFERENCES stores (id) ON DELETE RESTRICT,
  vendor_order_id UUID NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status TEXT NOT NULL DEFAULT 'PENDING_DELIVERY' CHECK (
    status IN ('PENDING_DELIVERY', 'ELIGIBLE', 'REFUND_HOLD', 'SETTLED_SIMULATED', 'REVERSED')
  ),
  settled_by UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  settled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_vendor_settlements_settled_fields CHECK (
    (status = 'SETTLED_SIMULATED' AND settled_by IS NOT NULL AND settled_at IS NOT NULL) OR
    (status <> 'SETTLED_SIMULATED' AND settled_by IS NULL AND settled_at IS NULL)
  ),
  -- Composite FK #15: settlement's suborder belongs to store_id
  CONSTRAINT fk_vendor_settlements_vo_store
    FOREIGN KEY (vendor_order_id, store_id) REFERENCES vendor_orders (id, store_id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_vendor_settlements_updated_at
  BEFORE UPDATE ON vendor_settlements
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NULL REFERENCES users (id) ON DELETE SET NULL,
  actor_role TEXT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_state JSONB NULL,
  after_state JSONB NULL,
  ip_address INET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_entity ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX idx_audit_logs_actor ON audit_logs (actor_id, created_at DESC);

-- Conditionally enforce role-level append-only revocation when app_user role exists (DOC-05 §3.4 / §3.6)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON inventory_movements FROM app_user;
    REVOKE UPDATE, DELETE ON vendor_ledger_entries FROM app_user;
  END IF;
END
$$;

-- Down Migration

DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS vendor_settlements;
DROP TABLE IF EXISTS vendor_ledger_entries;
DROP TABLE IF EXISTS payment_reconciliation_records;
DROP TABLE IF EXISTS refund_attempts;
DROP TABLE IF EXISTS refunds;
DROP TABLE IF EXISTS return_request_items;
DROP TABLE IF EXISTS return_requests;
DROP TABLE IF EXISTS refund_request_items;
DROP TABLE IF EXISTS refund_requests;
DROP TABLE IF EXISTS outbox_events;
DROP TABLE IF EXISTS payment_attempts;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS webhook_events;
DROP TABLE IF EXISTS stock_reservations;
DROP TABLE IF EXISTS order_item_tax_components;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS vendor_orders;
DROP TABLE IF EXISTS checkout_idempotency_keys;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS cart_items;
DROP TABLE IF EXISTS carts;
DROP TABLE IF EXISTS inventory_movements;
DROP TABLE IF EXISTS inventory;
DROP TABLE IF EXISTS product_images;
DROP TABLE IF EXISTS product_variants;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS tax_profiles;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS stores;
DROP TABLE IF EXISTS vendor_applications;
DROP TABLE IF EXISTS addresses;
DROP TABLE IF EXISTS refresh_tokens;
DROP TABLE IF EXISTS user_roles;
DROP TABLE IF EXISTS users;

DROP FUNCTION IF EXISTS prevent_append_only_mutation();
DROP FUNCTION IF EXISTS set_updated_at();
