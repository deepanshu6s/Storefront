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
- **Parent Status Aggregation Rule:** Parent `orders.status` transitions to `REFUNDED` when every `vendor_orders` row is either `REFUNDED` or post-payment `CANCELLED` (with succeeded refund), and `PARTIALLY_REFUNDED` when at least one (but not all) is `REFUNDED` or post-payment `CANCELLED`.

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
    PAID --> CANCELLED : Cancelled before shipment (triggers refund)
    PROCESSING --> SHIPPED : Vendor adds carrier + tracking
    PROCESSING --> CANCELLED : Cancelled before shipment (triggers refund)
    SHIPPED --> DELIVERED : Marked delivered
    SHIPPED --> REFUND_REQUESTED : Customer requests post-shipment refund
    DELIVERED --> REFUND_REQUESTED : Customer requests post-delivery refund
    REFUND_REQUESTED --> SHIPPED : Admin rejects refund (if delivered_at IS NULL)
    REFUND_REQUESTED --> DELIVERED : Admin rejects refund (if delivered_at IS NOT NULL)
    REFUND_REQUESTED --> REFUNDED : Admin approves & refund execution succeeds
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

## 2. Concurrent Inventory Reservation & Outbox Checkout Workflow

**Transactions must remain short and never hold PostgreSQL locks during Stripe API calls.** Furthermore, `orders` is always inserted **before** `stock_reservations` so `stock_reservations.order_id -> orders.id` is satisfied immediately without deferrable foreign keys.

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer UI
    participant API as Checkout Service
    participant DB as PostgreSQL
    participant OB as Outbox Worker
    participant PP as PaymentProvider (Stripe Test)
    participant WH as Stripe Webhook Handler

    C->>API: POST /api/v1/checkout (Idempotency-Key header, address_id)
    API->>API: Validate cart, active stores/variants, compute INR paise + demo tax + shipping
    API->>DB: BEGIN TRANSACTION
    Note over DB: Deterministic lock order prevents deadlocks
    API->>DB: SELECT * FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE
    alt Insufficient available stock (on_hand - reserved < qty)
        DB-->>API: ROLLBACK & return 409 Conflict
    else Stock available
        API->>DB: INSERT INTO orders (status='PENDING_PAYMENT', ...)
        API->>DB: INSERT INTO vendor_orders (...)
        API->>DB: INSERT INTO order_items + order_item_tax_components (...)
        API->>DB: UPDATE inventory SET reserved = reserved + qty
        API->>DB: INSERT INTO stock_reservations (order_id, variant_id, status='ACTIVE', expires_at=NOW()+15m)
        API->>DB: INSERT INTO payments (order_id, status='INITIALIZING')
        API->>DB: INSERT INTO outbox_events (type='CREATE_PAYMENT_INTENT', idempotency_key='pi_create:'||payment_id)
        API->>DB: COMMIT TRANSACTION
    end

    Note over API,PP: Outside DB transaction!
    API->>OB: Trigger immediate outbox dispatch (best-effort fast path)
    OB->>DB: Claim outbox_event (FOR UPDATE SKIP LOCKED)
    OB->>PP: createPaymentIntent(amount_minor, 'inr', idempotencyKey)
    PP-->>OB: PaymentIntent (id, client_secret, status)
    OB->>DB: UPDATE payments SET provider_intent_id, status='REQUIRES_PAYMENT_METHOD' & mark outbox SUCCEEDED
    API-->>C: 201 Created { order_id, payment_id, status, client_secret|null, expires_at } (poll /payment-session if null)

    Note over PP,WH: Asynchronously via Stripe Webhook...
    PP->>WH: POST /api/v1/webhooks/stripe (raw body + Stripe-Signature)
    WH->>WH: Verify signature + livemode===false (test mode)
    WH->>DB: BEGIN TRANSACTION
    WH->>DB: INSERT INTO webhook_events (stripe_event_id) ON CONFLICT DO NOTHING
    alt Already processed
        DB-->>WH: COMMIT & return 200 OK (idempotent no-op)
    else New event (payment_intent.succeeded)
        WH->>DB: Lock payments, orders, inventory (ORDER BY variant_id ASC FOR UPDATE)
        WH->>DB: Check reservation/stock & monotonic state guard
        WH->>DB: UPDATE inventory SET on_hand = on_hand - qty, reserved = reserved - qty
        WH->>DB: INSERT inventory_movements (reason='SALE', delta=-qty)
        WH->>DB: UPDATE stock_reservations SET status='COMMITTED'
        WH->>DB: UPDATE payments, orders, vendor_orders SET status='PAID'
        WH->>DB: INSERT vendor_ledger_entries (simulated credit) & clear cart_items
        WH->>DB: COMMIT TRANSACTION
        WH-->>PP: 200 OK
    end
```

### Global Lock-Order Protocol & Deadlock Prevention

To prevent deadlock cycles (such as an expiry worker locking `stock_reservations` before `inventory` while a webhook locks `inventory` before `stock_reservations`), **every transaction path** (checkout, payment webhook, reservation expiry, stock adjustment, cancellation, and refund processing) **must acquire row locks in this exact global hierarchy**:

```mermaid
flowchart LR
    L1["1. orders (order_id)"] --> L2["2. payments (payment_id)"]
    L2 --> L3["3. vendor_orders (id ASC)"]
    L3 --> L4["4. inventory (variant_id ASC)"]
    L4 --> L5["5. stock_reservations (variant_id ASC)"]
```

- **Expiry Worker Two-Step Pattern:** The 60-second expiry worker first selects candidate expired IDs **without locking** (`SELECT id, order_id, variant_id FROM stock_reservations WHERE status = 'ACTIVE' AND expires_at < NOW() ORDER BY expires_at ASC LIMIT 50`). It then starts a transaction and locks in the global order: `orders` (`FOR UPDATE SKIP LOCKED` on batch) $\rightarrow$ `inventory` (`ORDER BY variant_id ASC FOR UPDATE`) $\rightarrow$ `stock_reservations` (`ORDER BY variant_id ASC FOR UPDATE`), re-verifying `status = 'ACTIVE' AND expires_at < NOW()` before releasing `reserved` and enqueuing `CANCEL_PAYMENT_INTENT`.
- **Bounded Idempotent Retries (`40P01` / `40001`):** Only transactions that have cleanly rolled back and are idempotent may retry on PostgreSQL `40P01` (`deadlock_detected`) or `40001` (`serialization_failure`), capped at **3 attempts** with jittered exponential backoff (`25ms`, `75ms`, `175ms`).

### Outbox Recovery, Expiration & Edge Cases
1. **Lost Stripe Response / Worker Crash:** If `PaymentProvider.createPaymentIntent()` succeeds on Stripe's side but the network drops or the worker crashes before saving `provider_intent_id`, the outbox retry uses the **exact same `idempotency_key` (`pi_create:{payment_id}`)**. Stripe returns the original `PaymentIntent` instead of creating a duplicate.
2. **Cart Clearing Timing:** `cart_items` for the customer are cleared **only when `payment_intent.succeeded` commits** (not at checkout initiation), so an abandoned or expired checkout preserves the customer's cart.
3. **Reservation Policy (`OD-05`):** Provisional TTL is **15 minutes** (no automatic extension). The expiry worker runs every **60 seconds**, is safe under duplicate worker execution via `FOR UPDATE SKIP LOCKED` on candidate orders, and cancels any open `PaymentIntent` via outbox.
4. **Late Webhook After Expiration:** If `payment_intent.succeeded` arrives after `EXPIRED`:
   - Lock in global order (`orders` $\rightarrow$ `payments` $\rightarrow$ `inventory ORDER BY variant_id ASC` $\rightarrow$ `stock_reservations`).
   - If `available >= qty` still holds, re-acquire and commit stock (`EXPIRED` $\rightarrow$ `PAID`).
   - If stock is insufficient, **never** allow negative inventory and **never** mark `vendor_orders` ready for fulfillment: insert a `payment_reconciliation_records` row (`STOCK_CONFLICT_AFTER_EXPIRY`), transition order to `RECONCILIATION_REQUIRED`, and initiate a controlled refund workflow.
5. **Out-of-Order & Concurrent Webhooks:** `webhook_events.stripe_event_id` (`UNIQUE`) prevents duplicate processing; row-level `FOR UPDATE` on `payments`/`orders` + monotonic state checks ensure an older `payment_intent.payment_failed` never overwrites an already `SUCCEEDED` payment. Where state is ambiguous, retrieve the authoritative `PaymentIntent` via `PaymentProvider.retrievePaymentIntent()`. Failed webhook DB transactions record `retry_count` and `last_error` in `webhook_events` without losing processing history.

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
- **Intra-State vs. Inter-State Split:**
  - Compare `stores.state_code` (seller origin, 2-letter uppercase Indian state/UT code) with `shipping_address_snapshot.state_code` (delivery destination):
    - **Same `state_code`:** Split total demo rate equally into `CGST` (50%) + `SGST` (50%) in `order_item_tax_components`.
    - **Different `state_code`:** Apply full demo rate as `IGST` (100%) in `order_item_tax_components`.
- **Deterministic Integer Rounding (Zero Floating-Point Math):**
  - Item tax: `tax_amount_minor = Math.floor((taxable_amount_minor * rate_bps + 5000) / 10000)` (half-up integer paise).
  - Intra-state split: `cgst_minor = Math.floor(tax_amount_minor / 2)` and `sgst_minor = tax_amount_minor - cgst_minor` so `cgst_minor + sgst_minor === tax_amount_minor` always holds in integer paise.
- **Immutable Snapshots:** `order_items` stores `taxable_amount_minor`, `tax_classification_code`, `tax_rate_bps`, and `tax_amount_minor`; `order_item_tax_components` stores each component row. Editing `tax_profiles` later never alters historical orders.
- **Explicitly Excluded:** Statutory GST compliance, GSTIN validation, GSTR-1/3B filing, e-invoicing (IRN/QR), and Input Tax Credit (ITC) accounting.

---

## 4. Cancellation, Return, Refund & Vendor Ledger Rules

1. **Pre-Shipment Cancellation:** Customer may cancel a `vendor_order` only while `PAID` or `PROCESSING`.
   - Atomically cancels `vendor_order`, restores `on_hand += qty` once with `inventory_movements` (`CANCELLATION`), records a `CANCELLATION_REVERSAL` in `vendor_ledger_entries`, recalculates parent `orders.status` (`PARTIALLY_REFUNDED` or `REFUNDED`), and enqueues `refunds` (`idempotency_key = refund:cancel:{vendor_order_id}`) for `vendor_order.total_minor` (subtotal + tax + shipping).
2. **Post-Shipment Return & Refund Request:** When `SHIPPED` or `DELIVERED`, customer submits a `refund_requests` record (`PENDING`) and, for physical goods, a `return_requests` record (`REQUESTED` $\rightarrow$ `AUTHORIZED` $\rightarrow$ `RECEIVED` $\rightarrow$ `INSPECTED_RESTOCKABLE` | `INSPECTED_NON_RESTOCKABLE`).
   - Inventory is restored **only** when inspection marks `INSPECTED_RESTOCKABLE` (`RETURN` movement, idempotent per `return_request_id`).
   - Admin approves `refund_requests` (for physical returns, requires `return_requests.status` in `('RECEIVED', 'INSPECTED_RESTOCKABLE', 'INSPECTED_NON_RESTOCKABLE')` unless admin records a lost-in-transit override) $\rightarrow$ locks `payments` row, verifies cumulative `SUM(refunds.amount_minor WHERE status IN ('PENDING','PROCESSING','SUCCEEDED')) + new_amount <= payment.amount_minor`, inserts `refunds` + `outbox_events` (`CREATE_REFUND`, `idempotency_key = refund:req:{refund_request_id}`), and executes `PaymentProvider.createRefund()` **outside** the DB transaction.
   - Admin rejects $\rightarrow$ `refund_requests.status = 'REJECTED'` (with `review_notes`) and `vendor_order` returns to `'DELIVERED'` (if `delivered_at IS NOT NULL`) or `'SHIPPED'` (if `delivered_at IS NULL`).
3. **Vendor Payable Ledger (Portfolio Model):**
   - `vendor_ledger_entries` records immutable, idempotent `CREDIT` / `DEBIT` entries across `ORDER_SALE`, `PLATFORM_COMMISSION` (configurable bps rate applied to `vendor_orders.subtotal_minor`), `SHIPPING_ALLOCATION` (`vendor_orders.shipping_minor`), `REFUND_REVERSAL`, `CANCELLATION_REVERSAL`, `ADMIN_ADJUSTMENT`, and `SIMULATED_SETTLEMENT`.
   - Every UI/API view explicitly labels net payable vs. simulated settlement—no real bank transfers occur.
