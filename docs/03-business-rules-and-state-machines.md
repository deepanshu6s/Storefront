# Business Rules and State Machines: Storefront — Inventory Platform

**Document ID:** `DOC-03`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

---

## 1. Core State Machines

### 1.1 Vendor Application & Store Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING : Customer submits application
    PENDING --> APPROVED : Admin approves (creates ACTIVE store)
    PENDING --> REJECTED : Admin rejects (reason required)
    APPROVED --> SUSPENDED : Admin suspends store
    SUSPENDED --> APPROVED : Admin reactivates store
```

- **Rule:** Only `APPROVED` (and store `ACTIVE`) vendors can have products visible in the public catalog or accept checkouts.
- **Rule:** Suspending a vendor hides their active listings from catalog search/browse and invalidates relevant Redis catalog keys, while preserving historical orders for fulfillment/refunds.

---

### 1.2 Parent Order & Payment State Machine

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT : Checkout reserves stock & creates order
    PENDING_PAYMENT --> PAID : Stripe webhook payment_intent.succeeded
    PENDING_PAYMENT --> PAYMENT_FAILED : Stripe webhook payment_intent.payment_failed
    PENDING_PAYMENT --> EXPIRED : Reservation TTL expires before payment
    PAYMENT_FAILED --> PENDING_PAYMENT : Customer retries payment (if reservation valid)
    PAID --> PARTIALLY_REFUNDED : Partial refund processed
    PAID --> REFUNDED : Full refund processed
```

- **Rule:** Browser redirect to `/checkout/success` **never** transitions an order to `PAID`. Only a signature-verified Stripe webhook (`payment_intent.succeeded`) or explicit server-side Stripe reconciliation job transitions `PENDING_PAYMENT` $\rightarrow$ `PAID`.

---

### 1.3 Vendor Suborder Fulfillment State Machine

```mermaid
stateDiagram-v2
    [*] --> AWAITING_PAYMENT : Created with parent order
    AWAITING_PAYMENT --> PAID : Parent order paid
    AWAITING_PAYMENT --> CANCELLED : Parent expired / failed
    PAID --> PROCESSING : Vendor acknowledges & packs
    PAID --> CANCELLED : Cancelled before shipment (triggers refund)
    PROCESSING --> SHIPPED : Vendor adds carrier + tracking
    PROCESSING --> CANCELLED : Cancelled before shipment (triggers refund)
    SHIPPED --> DELIVERED : Marked delivered
    DELIVERED --> REFUND_REQUESTED : Customer requests post-delivery refund
    REFUND_REQUESTED --> REFUNDED : Admin approves & Stripe refund succeeds
```

---

## 2. Concurrent Inventory Reservation & Checkout Workflow

This is the most critical concurrency path in Storefront. **Transactions must be kept short and never held open during Stripe API calls.**

```mermaid
sequenceDiagram
    autonumber
    participant C as Customer UI
    participant API as Express Checkout Service
    participant DB as PostgreSQL
    participant S as Stripe API
    participant WH as Stripe Webhook Handler

    C->>API: POST /checkout (cart_id, address_id, idempotency_key)
    API->>DB: BEGIN TRANSACTION
    Note over DB: Sort variant_ids ASC to prevent deadlocks
    API->>DB: SELECT * FROM inventory WHERE variant_id IN (...) ORDER BY variant_id ASC FOR UPDATE
    alt Insufficient available stock (on_hand - reserved < qty)
        DB-->>API: Rollback & return 409 Conflict (Insufficient Stock)
    else Stock available
        API->>DB: UPDATE inventory SET reserved = reserved + qty
        API->>DB: INSERT stock_reservations (status=ACTIVE, expires_at=NOW()+15m)
        API->>DB: INSERT orders, vendor_orders, order_items (status=PENDING_PAYMENT)
        API->>DB: COMMIT TRANSACTION
    end
    Note over API,S: Outside DB transaction!
    API->>S: paymentIntents.create(amount, currency, metadata={order_id})
    S-->>API: PaymentIntent (id, client_secret)
    API->>DB: UPDATE payments SET stripe_payment_intent_id = ...
    API-->>C: 201 Created { order_id, client_secret, expires_at }

    Note over S,WH: Later, asynchronously...
    S->>WH: POST /webhooks/stripe (raw body + Stripe-Signature)
    WH->>WH: Verify signature via stripe.webhooks.constructEvent
    WH->>DB: BEGIN TRANSACTION
    WH->>DB: INSERT INTO webhook_events (stripe_event_id) ON CONFLICT DO NOTHING
    alt Already processed
        DB-->>WH: COMMIT & return 200 OK (idempotent no-op)
    else New event (payment_intent.succeeded)
        WH->>DB: Lock inventory rows (ORDER BY variant_id ASC FOR UPDATE)
        WH->>DB: UPDATE inventory SET on_hand = on_hand - qty, reserved = reserved - qty
        WH->>DB: INSERT inventory_movements (type='SALE', delta=-qty)
        WH->>DB: UPDATE stock_reservations SET status='COMMITTED'
        WH->>DB: UPDATE orders & vendor_orders SET status='PAID'
        WH->>DB: COMMIT TRANSACTION
        WH-->>S: 200 OK
    end
```

### Deadlock Prevention & Edge Cases
1. **Deterministic Lock Ordering:** Whenever locking multiple `inventory` rows in one transaction, always sort `variant_id` ascending (`ORDER BY variant_id ASC`) so Transaction A and Transaction B cannot acquire locks in opposite orders.
2. **Stripe API Failure After Reservation:** If `stripe.paymentIntents.create()` throws an error after the reservation transaction committed, the checkout service immediately runs a compensating transaction to release the `stock_reservations` (`RELEASED`), decrement `inventory.reserved`, and mark the order `PAYMENT_FAILED` / `CANCELLED`.
3. **Reservation Expiration:** A scheduled background worker (running every 60 seconds) queries `stock_reservations WHERE status = 'ACTIVE' AND expires_at < NOW()`, locks the corresponding `inventory` rows in sorted order, decrements `reserved`, marks reservations `EXPIRED`, and marks unpaid orders `EXPIRED`.
4. **Late Webhook After Expiration:** If a `payment_intent.succeeded` arrives *after* the reservation already expired:
   - Check if `available >= qty` still holds; if yes, re-acquire and commit stock.
   - If stock is no longer available, record the anomaly, flag the order for admin reconciliation, and initiate an automatic/admin-reviewed Stripe refund rather than allowing negative inventory.

---

## 3. Inventory Adjustment & Movement Rules

- **Invariants enforced by PostgreSQL `CHECK` constraints:**
  - `on_hand >= 0`
  - `reserved >= 0`
  - `reserved <= on_hand` (ensuring `available = on_hand - reserved >= 0`)
- **Immutable Audit Trail:** Every change to `on_hand` (initial stock, restock, sale, damage, shrinkage, return, manual correction) inserts an append-only row into `inventory_movements` (`variant_id`, `delta`, `reason_code`, `reference_type`, `reference_id`, `actor_id`, `created_at`).
- **Manual Vendor Decrement Guard:** A vendor cannot manually reduce `on_hand` below `reserved` (would violate `reserved <= on_hand`).

---

## 4. Cancellation & Refund Rules

1. **Pre-Shipment Cancellation:** Customer may cancel a `vendor_order` only while its status is `PAID` or `PROCESSING` (not yet `SHIPPED`).
   - Releases/restores stock (`on_hand += qty`, `inventory_movements` `RETURN`/`CANCELLATION`) and triggers a partial/full Stripe refund for that suborder's minor-unit amount.
2. **Post-Shipment Refund Request:** Once `SHIPPED` or `DELIVERED`, customer submits a `refund_requests` record with reason. Admin reviews and approves/rejects. Approval triggers Stripe `refunds.create()` and records the refund in `refunds`.
3. **Idempotent Refunds:** All refund creations pass an idempotency key to Stripe (`refund:${refund_request_id}`) to prevent double-refunding on retry.

---

## 5. Unresolved Business Decisions (Tracked in `DOC-11`)

- Vendor payout model: Stripe Connect (Separate Charges & Transfers) vs. platform-held ledger payouts.
- Reservation TTL duration (15 minutes vs. 10 minutes).
- Single marketplace currency (e.g., `USD` or `INR`) for initial launch.
- Refund shipping fee policy on partial multi-vendor cancellations.
