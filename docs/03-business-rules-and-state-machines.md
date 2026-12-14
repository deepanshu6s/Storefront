# Business Rules and State Machines: Storefront — Inventory Platform

**Document ID:** `DOC-03`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Refined Blueprint

---

## 1. Separated Domain State Machines

Payment, order, fulfillment, reservation, refund, and simulated settlement lifecycles are **strictly separated** so a failed card attempt does not permanently kill an order and one vendor's fulfillment never blocks another vendor's suborder.

### 1.1 Vendor Application Lifecycle (`vendor_applications.status`)

```mermaid
stateDiagram-v2
    [*] --> PENDING : Customer submits application
    PENDING --> APPROVED : Admin approves (creates ACTIVE store & grants VENDOR role)
    PENDING --> REJECTED : Admin rejects (reason required)
```

### 1.2 Store Lifecycle (`stores.status`)

```mermaid
stateDiagram-v2
    [*] --> ACTIVE : Created on application approval
    ACTIVE --> SUSPENDED : Admin suspends store
    SUSPENDED --> ACTIVE : Admin reactivates store
```

- **Rule:** Approving a vendor application **adds** `VENDOR` in `user_roles` while preserving `CUSTOMER`.
- **Rule:** Only `ACTIVE` stores appear in public catalog queries or accept checkouts. Suspending a store hides its listings and invalidates Redis catalog keys while preserving historical orders for fulfillment/refunds.

### 1.3 Parent Order Lifecycle (`orders.status`)

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT : Checkout tx commits order + reservations + outbox
    PENDING_PAYMENT --> PAID : Verified payment_intent.succeeded webhook
    PENDING_PAYMENT --> EXPIRED : 15m reservation TTL expires before payment
    PENDING_PAYMENT --> CANCELLED : Initialization failed / customer cancels unpaid order
    EXPIRED --> PAID : Late webhook & stock still available (re-acquired)
    EXPIRED --> RECONCILIATION_REQUIRED : Late webhook & stock unavailable (auto/admin refund)
    RECONCILIATION_REQUIRED --> REFUNDED : Reconciliation refund succeeds
    PAID --> PARTIALLY_REFUNDED : One or more vendor suborders refunded
    PAID --> REFUNDED : Full order refunded
    PARTIALLY_REFUNDED --> REFUNDED : Remaining suborders refunded
```

- **Rule:** Browser redirect to `/checkout/result` **never** transitions an order to `PAID`. Only a signature-verified Stripe webhook (`payment_intent.succeeded`) or explicit server-side Stripe reconciliation transitions `PENDING_PAYMENT` $\rightarrow$ `PAID`.
- **Confirmed-Refund-Only Rule:** Parent `orders.status` **never** transitions to `PARTIALLY_REFUNDED` or `REFUNDED` while `refunds.status` is `'PENDING'` or `'PROCESSING'`. It transitions to `REFUNDED` only when all `vendor_orders` have `status IN ('REFUNDED', 'CANCELLED')` **and** their associated `refunds.status = 'SUCCEEDED'` (or `RECONCILIATION_REQUIRED` refund succeeds), and to `PARTIALLY_REFUNDED` when at least one (but not all) suborder refund has `refunds.status = 'SUCCEEDED'`.

### 1.4 Vendor Suborder Fulfillment Lifecycle (`vendor_orders.status`)

```mermaid
stateDiagram-v2
    [*] --> AWAITING_PAYMENT : Created with parent order
    AWAITING_PAYMENT --> PAID : Parent order paid
    AWAITING_PAYMENT --> EXPIRED : Parent order expired (15m TTL)
    AWAITING_PAYMENT --> CANCELLED : Parent order cancelled before payment
    EXPIRED --> PAID : Late webhook & stock re-acquired
    EXPIRED --> CANCELLED : Late webhook stock conflict (refunded)
    PAID --> PROCESSING : Vendor acknowledges & packs
    PAID --> CANCELLATION_PENDING : Customer cancels before shipment (refund queued)
    PROCESSING --> SHIPPED : Vendor adds carrier + tracking
    PROCESSING --> CANCELLATION_PENDING : Customer cancels before shipment (refund queued)
    CANCELLATION_PENDING --> CANCELLED : Provider refund SUCCEEDED
    SHIPPED --> DELIVERED : Marked delivered
    SHIPPED --> REFUND_REQUESTED : Customer requests post-shipment refund
    DELIVERED --> REFUND_REQUESTED : Customer requests post-delivery refund
    REFUND_REQUESTED --> SHIPPED : Admin rejects refund (if delivered_at IS NULL)
    REFUND_REQUESTED --> DELIVERED : Admin rejects refund (if delivered_at IS NOT NULL)
    REFUND_REQUESTED --> REFUND_PENDING : Admin approves refund (provider refund queued)
    REFUND_PENDING --> REFUNDED : Provider refund SUCCEEDED
```

### 1.5 Payment Lifecycle (`payments.status` — Stripe PaymentIntent Mapping)

```mermaid
stateDiagram-v2
    [*] --> INITIALIZING : Created in checkout tx before outbox call
    INITIALIZING --> REQUIRES_PAYMENT_METHOD : Stripe PaymentIntent created
    INITIALIZING --> CANCELED : Outbox permanently failed / order expired
    REQUIRES_PAYMENT_METHOD --> REQUIRES_CONFIRMATION : Method attached
    REQUIRES_PAYMENT_METHOD --> REQUIRES_ACTION : 3DS / SCA required
    REQUIRES_PAYMENT_METHOD --> PROCESSING : Async confirmation started
    REQUIRES_PAYMENT_METHOD --> SUCCEEDED : Instant card capture succeeded
    REQUIRES_CONFIRMATION --> REQUIRES_ACTION : 3DS required
    REQUIRES_CONFIRMATION --> SUCCEEDED : Confirmed & captured
    REQUIRES_ACTION --> PROCESSING : Customer completed 3DS
    REQUIRES_ACTION --> REQUIRES_PAYMENT_METHOD : 3DS failed/abandoned (retryable)
    REQUIRES_ACTION --> SUCCEEDED : 3DS succeeded & captured
    PROCESSING --> SUCCEEDED : Settlement confirmed
    PROCESSING --> REQUIRES_PAYMENT_METHOD : Card declined / failed (retryable)
    REQUIRES_PAYMENT_METHOD --> CANCELED : Reservation expired or order cancelled
    REQUIRES_ACTION --> CANCELED : Reservation expired or order cancelled
```

- **Key Rule:** A failed card attempt returns Stripe's `PaymentIntent` to `requires_payment_method` (recorded in `payment_attempts` as `FAILED`). It does **not** terminally fail the order while the 15-minute reservation is active; the customer can retry with another card or request a replacement `PaymentIntent` if the prior intent was `canceled`.

### 1.6 Payment-Attempt Lifecycle (`payment_attempts.status`)

```mermaid
stateDiagram-v2
    [*] --> INITIATED : Client/server starts confirmation attempt
    INITIATED --> REQUIRES_ACTION : 3DS challenge presented
    INITIATED --> PROCESSING : Submitted to card network
    INITIATED --> FAILED : Immediate validation/card error
    REQUIRES_ACTION --> PROCESSING : Customer completes 3DS
    REQUIRES_ACTION --> FAILED : 3DS failed or abandoned
    PROCESSING --> SUCCEEDED : Webhook payment_intent.succeeded
    PROCESSING --> FAILED : Webhook payment_intent.payment_failed
```

### 1.7 Stock Reservation Lifecycle (`stock_reservations.status`)

```mermaid
stateDiagram-v2
    [*] --> ACTIVE : Created in checkout tx (expires_at = NOW() + 15m)
    ACTIVE --> COMMITTED : Payment succeeded (on_hand -= qty, reserved -= qty)
    ACTIVE --> RELEASED : Order cancelled / outbox compensation
    ACTIVE --> EXPIRED : 60s sweeper releases reserved -= qty after TTL
```

### 1.8 Return, Refund Request & Refund Execution Lifecycles

Post-shipment returns are strictly separated from refund requests and provider refund execution. **Submitting a refund request never automatically restores inventory**—returned physical goods must be received and inspected first.

```mermaid
stateDiagram-v2
    [*] --> REQUESTED : Customer requests post-shipment return
    REQUESTED --> AUTHORIZED : Admin/Vendor issues RMA
    REQUESTED --> REJECTED : Return ineligible
    AUTHORIZED --> RECEIVED : Physical item received
    RECEIVED --> INSPECTED_RESTOCKABLE : Passed inspection (restocks inventory once)
    RECEIVED --> INSPECTED_NON_RESTOCKABLE : Damaged/unsellable (no restock)
```

```mermaid
stateDiagram-v2
    [*] --> PENDING : Customer submits refund request
    PENDING --> APPROVED : Admin approves (creates refunds execution + outbox)
    PENDING --> REJECTED : Admin rejects (review_notes required)
    PENDING --> CANCELLED : Customer withdraws before review
```

```mermaid
stateDiagram-v2
    [*] --> PENDING : Created on pre-shipment cancel or refund approval
    PENDING --> PROCESSING : Outbox worker calls PaymentProvider.createRefund()
    PROCESSING --> SUCCEEDED : Refund confirmed (webhook charge.refunded / API)
    PROCESSING --> FAILED : Provider error (retryable by admin)
```

### 1.9 Vendor Payable / Settlement Lifecycle (`vendor_settlements.status` — *Simulated Portfolio Ledger*)

```mermaid
stateDiagram-v2
    [*] --> PENDING_DELIVERY : Vendor ledger credit recorded on PAID
    PENDING_DELIVERY --> ELIGIBLE : Suborder DELIVERED
    ELIGIBLE --> SETTLED_SIMULATED : Admin marks simulated demo settlement
    PENDING_DELIVERY --> REVERSED : Pre-delivery cancellation / refund
    ELIGIBLE --> REVERSED : Post-delivery refund approved
```

> **Portfolio Disclaimer:** `vendor_ledger_entries` and `vendor_settlements` represent **simulated internal payable records** for demonstration only. No real bank transfers or Stripe Connect payouts occur.

---

## 2. Concurrent Checkout, Durable Webhook Inbox, Lease-Based Outbox & Locking

**Transactions must remain short and never hold PostgreSQL locks during Stripe API calls.** Furthermore, `orders` is always inserted **before** `stock_reservations` so `stock_reservations.order_id -> orders.id` is satisfied immediately.

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer UI
    participant API as Checkout Service
    participant DB as PostgreSQL
    participant OB as Outbox Worker (Lease)
    participant PP as PaymentProvider (Stripe Test)
    participant WH as Webhook Inbox Endpoint
    participant WI as Webhook Inbox Worker

    C->>API: POST /api/v1/checkout (Idempotency-Key header, address_id)
    API->>API: Validate cart, active stores/variants, compute BigInt paise + demo tax + shipping
    API->>DB: BEGIN TRANSACTION
    API->>DB: Acquire checkout_idempotency_keys (customer_id, key, fingerprint)
    API->>DB: SELECT * FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE
    alt Insufficient available stock (on_hand - reserved < qty)
        DB-->>API: ROLLBACK (record FAILED idempotency) & return 409 Conflict
    else Stock available
        API->>DB: INSERT INTO orders, vendor_orders, order_items, order_item_tax_components
        API->>DB: UPDATE inventory SET reserved = reserved + qty & INSERT INTO stock_reservations
        API->>DB: INSERT INTO payments (status='INITIALIZING') & outbox_events ('CREATE_PAYMENT_INTENT')
        API->>DB: UPDATE checkout_idempotency_keys (status='COMPLETED', 202) & COMMIT
    end
    API-->>C: 202 Accepted { order_id, payment_id, status: 'INITIALIZING', expires_at }

    Note over OB,PP: Outside DB transaction!
    OB->>DB: Claim outbox_event (SKIP LOCKED, locked_by, lease_expires_at=NOW()+60s) & COMMIT
    OB->>PP: createPaymentIntent(amount_minor, 'inr', idempotencyKey, metadata={payment_id, order_id})
    PP-->>OB: PaymentIntent (id, status)
    OB->>DB: UPDATE payments SET provider_intent_id, status='REQUIRES_PAYMENT_METHOD' & outbox SUCCEEDED (fenced by locked_by)

    C->>API: GET /api/v1/orders/:orderId/payment-session (customer_id = req.user.id)
    API->>PP: retrievePaymentIntent(provider_intent_id) -> client_secret (never stored in DB)
    API-->>C: 200 OK { payment_status, client_secret, expires_at }

    Note over PP,WH: Durable Webhook Inbox (Decoupled from Domain Tx)
    PP->>WH: POST /api/v1/webhooks/stripe (raw body + Stripe-Signature)
    WH->>WH: Verify signature + livemode===false
    WH->>DB: INSERT INTO webhook_events (stripe_event_id, status='RECEIVED') ON CONFLICT DO NOTHING & COMMIT
    WH-->>PP: 200 OK

    WI->>DB: Claim webhook_events (SKIP LOCKED, locked_by, lease_expires_at) & COMMIT
    WI->>DB: BEGIN -> Lock orders -> payments -> vendor_orders -> order_items -> inventory -> stock_reservations
    WI->>DB: Deduct on_hand & reserved, insert SALE movement, COMMITTED reservation, PAID statuses, ledger credit, clear cart
    WI->>DB: UPDATE webhook_events SET processing_status='PROCESSED', processed_at=NOW() (fenced) & COMMIT
```

### 2.1 Checkout Payment Initialization Contract (`202 Accepted` vs `201`)
- **Default Asynchronous Contract (`202 Accepted`):** `POST /api/v1/checkout` commits the reservation + `INITIALIZING` payment + `CREATE_PAYMENT_INTENT` outbox event and returns `202 Accepted` (`{ order_id, payment_id, status: 'INITIALIZING', expires_at }`). *(Note: `201 Created` with `client_secret` may be returned only if an optional bounded fast-path wait succeeds and actually obtains `client_secret` from `PaymentProvider`.)*
- **Authorized Session Retrieval:** The browser polls `GET /api/v1/orders/:orderId/payment-session` (strictly requiring `CUSTOMER` role and `orders.customer_id === req.user.id`). Once `provider_intent_id` is persisted, the backend retrieves `client_secret` via `PaymentProvider.retrievePaymentIntent(provider_intent_id)`—**never** persisting raw `client_secret` in PostgreSQL and **never** logging `client_secret`, API keys, or webhook secrets.

### 2.2 Durable Webhook Inbox (`webhook_events`) & Event Ordering
- **10-Step Durable Process:** (1) Receive raw body before `express.json()`, (2) verify `Stripe-Signature`, (3) verify `livemode === false`, (4) `INSERT INTO webhook_events ... ON CONFLICT (stripe_event_id) DO NOTHING`, (5) `COMMIT`, (6) return `200 OK`, (7) async worker claims lease (`locked_by`, `lease_expires_at = NOW() + 60s`), (8) lock domain records in global lock order, (9) apply idempotent business changes, (10) mark `PROCESSED` (fenced by `locked_by`) in the same domain tx and `COMMIT`.
- **States:** `RECEIVED` $\rightarrow$ `PROCESSING` $\rightarrow$ `PROCESSED` | `RETRY_PENDING` (exponential backoff + jitter, `max_attempts = 8`) $\rightarrow$ `FAILED_PERMANENTLY` (opens `payment_reconciliation_records` `WEBHOOK_DEAD_LETTER`; Admin can inspect/replay via `/api/v1/admin/webhook-events/:id/replay`). Sensitive `payload_json` is restricted to Admin Ops and scrubbed after 30–90 days for `PROCESSED` rows while retaining `stripe_event_id` for deduplication.
- **Event Ordering (Why `event.created` Is Unsafe):** Stripe does not guarantee delivery order, and multiple events for one `PaymentIntent` share the same 1-second `event.created` timestamp. Ordering is enforced by: (1) `UNIQUE (stripe_event_id)` deduplication, (2) correlating by object identity (`pi_...` / `re_...`) under `FOR UPDATE` row locks, (3) monotonic state guards (`SUCCEEDED` never regresses), and (4) calling `PaymentProvider.retrievePaymentIntent()` on ambiguous state.
- **Refund Webhooks:** Handle `charge.refunded` (checking `charge.amount_refunded`, since `charge.refunded === true` only on full refunds) plus `refund.created`, `refund.updated` (`status === 'succeeded'`), and `refund.failed` matched by `provider_refund_id`.

### 2.3 Lease-Based Outbox Worker & Stripe 24-Hour Idempotency Retention
- **Crash Boundaries & Scenarios:**
  - **Scenario A (Crash before Stripe):** Lease (`locked_by`, `lease_expires_at = NOW() + 60s`) expires; another worker reclaims via `FOR UPDATE SKIP LOCKED` and dispatches.
  - **Scenario B (Crash after Stripe `PaymentIntent` created, before DB update):** Within Stripe's **24-hour** `Idempotency-Key` retention window, retry with `pi_create:{payment_id}` and identical parameters returns the original `PaymentIntent`. **Beyond 24 hours (or past 15m TTL):** Do **not** blindly create a new `PaymentIntent`; for `CREATE_PAYMENT_INTENT`, abort if order is `EXPIRED`/`CANCELLED`, or query Stripe via `payment_intents/search` (`metadata['payment_id']`)—if uncertain, open `payment_reconciliation_records` instead of creating a duplicate.
  - **Scenario C (Permanent `400`/`402` Stripe error):** Immediately mark `outbox_events.status = 'FAILED_PERMANENTLY'` (no infinite retry); cancel `INITIALIZING` payment/order or mark `refunds.status = 'FAILED'` + open `payment_reconciliation_records`.
  - **Scenario D (Transient `5xx`/timeout on `CREATE_REFUND`):** Transition `outbox_events` to `RETRY_PENDING` with exponential backoff + jitter (`max_attempts = 5`–`8`), reusing `idempotency_key`. On exhaustion, mark `FAILED_PERMANENTLY` + `refunds.status = 'FAILED'` + open `payment_reconciliation_records`.
  - **Scenario E (Manual Reconciliation):** `FAILED_PERMANENTLY` events never sit silently in `PROCESSING`; Admin inspects/reconciles via `payment_reconciliation_records` and transitions outbox to `RECONCILED`.

### 2.4 Global Transaction Locking Protocol & Deadlock Prevention

To prevent deadlock cycles, **every transaction mutating an existing order aggregate** must acquire row locks in this exact global hierarchy (ordering multi-row locks by primary key `ASC`):

```mermaid
flowchart LR
    L1["1. orders (id)"] --> L2["2. payments (id)"]
    L2 --> L3["3. vendor_orders (id ASC)"]
    L3 --> L4["4. order_items (id ASC)"]
    L4 --> L5["5. inventory (variant_id ASC)"]
    L5 --> L6["6. stock_reservations (variant_id ASC)"]
    L6 --> L7["7. refund_requests / refunds / return_requests (id ASC)"]
```

- **New-Order Checkout Exception:** A new checkout has no existing `orders` row to lock. It acquires `checkout_idempotency_keys (customer_id, idempotency_key)`, locks `inventory (variant_id ASC FOR UPDATE)`, inserts `orders` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` $\rightarrow$ `stock_reservations` $\rightarrow$ `payments` $\rightarrow$ `outbox_events`, and commits.
- **Authoritative Lock Order by Transaction Type:**
  1. **Checkout Creation (New Order):** `checkout_idempotency_keys` $\rightarrow$ `inventory (variant_id ASC FOR UPDATE)` $\rightarrow$ inserts.
  2. **Payment Success (`payment_intent.succeeded`):** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
  3. **Payment Failure (`payment_intent.payment_failed`):** `orders` $\rightarrow$ `payments` $\rightarrow$ `payment_attempts`.
  4. **Reservation Expiration (60s Sweeper):** Candidate `SELECT` without locks $\rightarrow$ `orders (SKIP LOCKED)` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
  5. **Late-Payment Reconciliation:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
  6. **Pre-Shipment Cancellation:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `refunds`.
  7. **Vendor Inventory Adjustment:** `inventory (variant_id)` `FOR UPDATE` (never touches order locks).
  8. **Vendor Fulfillment (`PROCESSING`/`SHIPPED`/`DELIVERED`):** `orders` $\rightarrow$ `vendor_orders (id)`.
  9. **Admin Refund Approval:** `orders` $\rightarrow$ `payments` (cumulative cap check) $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `refund_requests (id)` $\rightarrow$ `refunds`.
  10. **Refund Completion (`charge.refunded`/`refund.updated`):** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `refunds (id)`.
  11. **Return Inspection / Restock:** `orders` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `return_requests (id)` $\rightarrow$ `return_request_items (id ASC)`.
- **Outbox & Inbox Claiming:** Uses `FOR UPDATE SKIP LOCKED` on `outbox_events` / `webhook_events` **in a short separate claim transaction**—never combined with domain locks.
- **Bounded Idempotent Retries (`40P01` / `40001`):** Only cleanly rolled-back idempotent transactions retry on `40P01`/`40001`, capped at **3 attempts** (`25ms`, `75ms`, `175ms` jittered backoff).

---

## 3. Inventory, Pricing, Shipping & Demo Tax Rules

### 3.1 Inventory Invariants
- PostgreSQL `CHECK` constraints: `on_hand >= 0`, `reserved >= 0`, `reserved <= on_hand` (`available = on_hand - reserved`).
- `inventory_movements` is **append-only** (DB `REVOKE UPDATE, DELETE` + application guard) with `reason_code` in `('INITIAL', 'RESTOCK', 'SALE', 'DAMAGE', 'SHRINKAGE', 'CORRECTION', 'RETURN', 'CANCELLATION')`.
- Every stock mutation carries an idempotent `(reference_type, reference_id, variant_id, reason_code)` guard so webhook replays or repeated cancellations never double-adjust stock.

### 3.2 INR Monetary & Per-Vendor Shipping Policy (`OD-04`)
- All amounts are **INR paise** (`BIGINT`, `1 INR = 100 paise`).
- **Per-Vendor Shipping Calculation:** Each store configures `stores.flat_shipping_minor` (`BIGINT >= 0`, default `0`) and optional `stores.free_shipping_threshold_minor` (`BIGINT NULLABLE`). At checkout, each `vendor_orders.shipping_minor` snapshots its store's calculated shipping fee (`0` if vendor subtotal meets `free_shipping_threshold_minor`, else `flat_shipping_minor`), and `orders.shipping_minor` is the exact sum across vendor suborders.
- **Partial Cancellation / Refund Shipping Rule:** Cancelling or refunding one vendor suborder refunds only that suborder's shipping allocation without altering or refunding any other vendor's shipping. Parent `orders` totals reconcile via `vendor_orders` status aggregation.

### 3.3 Configurable Demo Tax Calculation Boundary (`OD-08`)
- **Portfolio Scope:** `tax_profiles` defines configurable **demonstration** GST-style classifications (e.g., `GST_DEMO_0`, `GST_DEMO_5`, `GST_DEMO_12`, `GST_DEMO_18`—explicitly labelled as demonstration data, **not** legally verified HSN/SAC rates).
- **Taxable Base & Shipping Tax Treatment:** Product-line taxable base is `taxable_amount_minor = BigInt(unit_price_minor) * BigInt(quantity)`. **In this demonstration model, per-vendor shipping (`shipping_minor`) is excluded from demo tax (0 demo tax on shipping)** so `vendor_orders.tax_minor = SUM(order_items.tax_amount_minor)`.
- **Intra-State vs. Inter-State Split:**
  - Compare `stores.state_code` (seller origin, 2-letter uppercase Indian state/UT code) with `shipping_address_snapshot.state_code` (delivery destination):
    - **Same `state_code`:** Split total demo rate into `CGST` + `SGST` in `order_item_tax_components` (`CGST + SGST === total_demo_tax`).
    - **Different `state_code`:** Apply full demo rate as `IGST` in `order_item_tax_components` (`IGST === total_demo_tax`).
- **Deterministic Integer Rounding (`BigInt`, Zero Floating-Point Math):**
  - Item tax: `tax_amount_minor = (taxable_amount_minor * BigInt(rate_bps) + 5000n) / 10000n` (half-up integer paise).
  - Intra-state split (when `tax_amount_minor` is odd, `SGST` absorbs the 1-paise remainder): `cgst_minor = tax_amount_minor / 2n` and `sgst_minor = tax_amount_minor - cgst_minor`, guaranteeing `cgst_minor + sgst_minor === tax_amount_minor`.
- **Partial Refund Tax Allocation:** When refunding `q_refund` units of an `order_item` (where `q_refund <= quantity - already_refunded_qty`), server computes `refund_subtotal = unit_price_minor * q_refund`. If `q_refund` exhausts the remaining item quantity, `allocated_tax = order_item.tax_amount_minor - already_refunded_tax_minor` (exact remainder); otherwise `allocated_tax = (order_item.tax_amount_minor * BigInt(q_refund) + BigInt(order_item.quantity) / 2n) / BigInt(order_item.quantity)` capped at remaining refundable tax.
- **Immutable Snapshots:** `order_items` stores `taxable_amount_minor`, `tax_classification_code`, `tax_rate_bps`, and `tax_amount_minor`; `order_item_tax_components` stores each component row. Editing `tax_profiles` later never alters historical orders.
- **Explicitly Excluded:** Statutory GST compliance, GSTIN validation, GSTR-1/3B filing, e-invoicing (IRN/QR), and Input Tax Credit (ITC) accounting.

---

## 4. Cancellation, Item-Level Returns, Refunds & Vendor Payable Subledger

1. **Pre-Shipment Cancellation:** Customer may cancel a `vendor_order` only while `PAID` or `PROCESSING`.
   - Atomically transitions `vendor_order` to `CANCELLATION_PENDING`, restores `on_hand += qty` once with `inventory_movements` (`CANCELLATION`), inserts `refunds` (`PENDING`, `idempotency_key = refund:cancel:{vendor_order_id}`) + `outbox_events` (`CREATE_REFUND`) for `vendor_order.total_minor` (subtotal + tax + shipping).
   - **Confirmed Refund Only:** Only when `charge.refunded` / `refund.updated (succeeded)` commits does `vendor_order` transition `CANCELLATION_PENDING` $\rightarrow$ `CANCELLED`, `vendor_ledger_entries` record `CANCELLATION_REVERSAL` + `COMMISSION_REVERSAL`, and parent `orders.status` transition to `PARTIALLY_REFUNDED` or `REFUNDED`.
2. **Post-Shipment Item-Level Return & Refund Request:** When `SHIPPED` or `DELIVERED`, customer submits a `refund_requests` record (`PENDING`) with item-level `refund_request_items` (`order_item_id`, `quantity`, `reason_code`), and—for physical goods—a `return_requests` record with `return_request_items` (`REQUESTED` $\rightarrow$ `AUTHORIZED` $\rightarrow$ `RECEIVED` $\rightarrow$ `RESTOCKABLE` | `NON_RESTOCKABLE`).
   - **Server-Authoritative Refund Math:** Clients never submit arbitrary refund amounts; the server computes `unit_refund_subtotal_minor`, `allocated_tax_minor`, optional `refund_shipping_minor` (only if all remaining unrefunded items of that suborder are refunded or vendor/admin authorizes), and `calculated_total_minor` from `order_items` snapshots.
   - **Physical Return Separation:** Inventory is restored **only** when `return_request_items` inspection marks `RESTOCKABLE` (`RETURN` movement for `approved_quantity`, idempotent per `(return_request_id, order_item_id)`). `NON_RESTOCKABLE` items never increment `on_hand`.
   - **Admin Approval & Cumulative Cap:** Admin approves `refund_requests` (requiring physical `return_requests.status` in `('RECEIVED', 'INSPECTED_RESTOCKABLE', 'INSPECTED_NON_RESTOCKABLE', 'PARTIALLY_INSPECTED')` unless admin records a lost-in-transit override) $\rightarrow$ locks `orders` $\rightarrow$ `payments` (`FOR UPDATE`), verifies `SUM(refunds.amount_minor WHERE status IN ('PENDING','PROCESSING','SUCCEEDED')) + new_amount <= payments.amount_minor`, transitions `vendor_order` to `REFUND_PENDING`, inserts `refunds` + `outbox_events` (`CREATE_REFUND`, `idempotency_key = refund:req:{refund_request_id}`), and executes `PaymentProvider.createRefund()` **outside** the DB transaction.
   - Admin rejects $\rightarrow$ `refund_requests.status = 'REJECTED'` (with `review_notes`) and `vendor_order` returns to `'DELIVERED'` (if `delivered_at IS NOT NULL`) or `'SHIPPED'` (if `delivered_at IS NULL`).
3. **Auditable Vendor Payable Subledger (Portfolio Model — Not a Double-Entry General Ledger):**
   - `vendor_ledger_entries` is an **append-only, auditable vendor payable subledger** (`REVOKE UPDATE, DELETE`) tracking what the platform owes each vendor (`idempotency_key UNIQUE` prevents duplicate source events). Every UI/API view prominently distinguishes **Net Vendor Payable — Demonstration Ledger** from real bank transfers.
   - **Mathematical Formula:**
     `Net Vendor Payable = SUM(CREDIT) - SUM(DEBIT)`
     - **On `PAID`:**
       - `CREDIT` `ORDER_SALE` = `vendor_orders.subtotal_minor + vendor_orders.tax_minor` *(in this demo model, collected item demo tax is passed into gross vendor sale proceeds; statutory tax remittance is out of scope)*.
       - `CREDIT` `SHIPPING_ALLOCATION` = `vendor_orders.shipping_minor`.
       - `DEBIT` `PLATFORM_COMMISSION` = `(vendor_orders.subtotal_minor * BigInt(commission_bps) + 5000n) / 10000n` *(configurable rate on product subtotal only, never hardcoded as a statutory/commercial rate)*.
     - **On Confirmed Cancellation / Refund (`refunds.status = 'SUCCEEDED'`):**
       - `DEBIT` `CANCELLATION_REVERSAL` or `REFUND_REVERSAL` = refunded gross amount (`refunds.amount_minor`).
       - `CREDIT` `COMMISSION_REVERSAL` = proportional commission reversed on refunded `subtotal_minor`, so a 100% refunded suborder nets to **exactly `0`** (`SUM(CREDIT) - SUM(DEBIT) = 0`).
     - **Simulated Settlement (7-Step Flow):** (1) Verify `vendor_settlements.status = 'ELIGIBLE'` (suborder `DELIVERED`, no open refund), (2) compute outstanding payable, (3) lock `vendor_settlements` & `vendor_orders`, (4) reject if already `SETTLED_SIMULATED` or `REVERSED`, (5) update `vendor_settlements` (`SETTLED_SIMULATED`, `settled_by`, `settled_at`), (6) insert `DEBIT` `SIMULATED_SETTLEMENT` into `vendor_ledger_entries`, (7) derived vendor balance decreases to reflect simulated settlement.
