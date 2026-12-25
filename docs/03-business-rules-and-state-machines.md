# Business Rules and State Machines: Storefront — Inventory Platform

**Document ID:** `DOC-03`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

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
- **Rule:** Application review transitions require `reviewed_by` and `reviewed_at`; `REJECTED` additionally requires non-empty `review_notes`. At most one `PENDING` and at most one `APPROVED` application may exist per `user_id` (`OD-10`). `stores.slug` is normalized lowercase with case-insensitive uniqueness.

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
- **Confirmed-Refund-Only Rule:** Parent `orders.status` **never** transitions to `PARTIALLY_REFUNDED` or `REFUNDED` while `refunds.status` is `'PENDING'`, `'PROCESSING'`, `'RECONCILIATION_REQUIRED'`, or `'FAILED'`. It transitions to `REFUNDED` only when all `vendor_orders` have `refund_status = 'REFUNDED'` **and** their associated `refunds.status = 'SUCCEEDED'` (or `RECONCILIATION_REQUIRED` full refund succeeds), and to `PARTIALLY_REFUNDED` when at least one (but not all) suborder has `refund_status IN ('PARTIALLY_REFUNDED', 'REFUNDED')` with `refunds.status = 'SUCCEEDED'`.

### 1.4 Vendor Suborder Lifecycles (`vendor_orders.fulfillment_status` & `vendor_orders.refund_status`)

Fulfillment and financial refund states are stored in **two orthogonal columns** so a partial refund on a `DELIVERED` suborder never erases historical fulfillment state.

```mermaid
stateDiagram-v2
    [*] --> AWAITING_PAYMENT : Created with parent order
    AWAITING_PAYMENT --> PAID : Parent order paid
    AWAITING_PAYMENT --> EXPIRED : Parent order expired (15m TTL)
    AWAITING_PAYMENT --> CANCELLED : Parent order cancelled before payment
    EXPIRED --> PAID : Late webhook & all-or-nothing stock re-acquired
    PAID --> PROCESSING : Vendor acknowledges & packs (requires refund_status = NONE)
    PAID --> CANCELLED : Pre-shipment cancel refund SUCCEEDED
    PROCESSING --> SHIPPED : Vendor adds carrier + tracking (requires refund_status = NONE)
    PROCESSING --> CANCELLED : Pre-shipment cancel refund SUCCEEDED
    SHIPPED --> DELIVERED : Marked delivered
```

- **Expired Preservation Rule:** On a late-payment stock conflict (`STOCK_CONFLICT_AFTER_EXPIRY`), `vendor_orders.fulfillment_status` **remains `EXPIRED`** permanently—even after the full order-level refund succeeds (`refund_status = 'REFUNDED'`, `orders.status = 'REFUNDED'`). Historical expiration is never rewritten to `CANCELLED`.
- **Pre-Shipment Cancellation Shipment Guard:** Once a customer cancellation transaction acquires row locks and sets `vendor_orders.refund_status = 'CANCELLATION_PENDING'`, vendor transitions `PAID -> PROCESSING` and `PROCESSING -> SHIPPED` are strictly blocked (`409 CANCELLATION_PENDING`), even if the refund attempt later enters `RECONCILIATION_REQUIRED` or `FAILED`.

```mermaid
stateDiagram-v2
    [*] --> NONE : Initial state on creation
    NONE --> CANCELLATION_PENDING : Pre-shipment cancel initiated (locks & restocks once)
    CANCELLATION_PENDING --> REFUNDED : Provider refund SUCCEEDED (fulfillment -> CANCELLED)
    NONE --> REFUND_REQUESTED : Customer submits item-level refund request
    NONE --> REFUND_PENDING : Late-payment stock conflict on EXPIRED order
    REFUND_REQUESTED --> NONE : Admin rejects or customer withdraws (no prior succeeded refund)
    REFUND_REQUESTED --> PARTIALLY_REFUNDED : Admin rejects or customer withdraws (prior partial refund succeeded)
    REFUND_REQUESTED --> REFUND_PENDING : Admin approves (refund queued)
    PARTIALLY_REFUNDED --> REFUND_REQUESTED : Customer submits next partial refund request
    REFUND_PENDING --> PARTIALLY_REFUNDED : Partial refund SUCCEEDED
    REFUND_PENDING --> REFUNDED : Full or final remaining refund SUCCEEDED
    REFUND_PENDING --> NONE : Post-ship refund failed/closed (non-EXPIRED, no prior succeeded refund)
    REFUND_PENDING --> PARTIALLY_REFUNDED : Post-ship refund failed/closed (prior partial refund succeeded)
```

- **Reconciliation & Pre-Ship/Expired Hold Invariant:** While a refund outcome is `'RECONCILIATION_REQUIRED'` (or `refund_attempts.status = 'UNCERTAIN_RECONCILIATION'`), `vendor_orders.refund_status` **must remain** `'CANCELLATION_PENDING'` or `'REFUND_PENDING'` (and never reverts to `'NONE'`). Similarly, `EXPIRED` suborders with `STOCK_CONFLICT_AFTER_EXPIRY` and pre-shipment cancellations (which already restored `on_hand`) **never** revert `refund_status` to `'NONE'` on `'FAILED'`—they remain `'REFUND_PENDING'` / `'CANCELLATION_PENDING'` until Admin resolves reconciliation and retries to `'REFUNDED'`.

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
    CANCELED --> SUCCEEDED : Late payment_intent.succeeded webhook arrived after expiry/cancel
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
    ACTIVE --> RELEASED : Order cancelled / outbox compensation (reserved -= qty)
    ACTIVE --> EXPIRED : 60s sweeper releases reserved -= qty after TTL
    EXPIRED --> COMMITTED : Late webhook all-or-nothing recovery (on_hand -= qty only)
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
    [*] --> PENDING : Customer submits item-level refund request
    PENDING --> APPROVED : Admin approves (creates refunds + refund_attempts #1 + outbox)
    PENDING --> REJECTED : Admin rejects (review_notes required)
    PENDING --> CANCELLED : Customer withdraws before review
    APPROVED --> PROCESSING : Outbox worker dispatches refund_attempt
    PROCESSING --> COMPLETED : Confirmed refund_attempt & refunds SUCCEEDED
    APPROVED --> RECONCILIATION_REQUIRED : Dispatch/timeout uncertain outcome (reserved)
    PROCESSING --> RECONCILIATION_REQUIRED : Uncertain provider outcome (reserved)
    RECONCILIATION_REQUIRED --> COMPLETED : Investigation or webhook confirms Stripe succeeded
    RECONCILIATION_REQUIRED --> FAILED : Investigation confirms no refund created (evidence recorded)
    APPROVED --> FAILED : Confirmed permanent rejection (400/402)
    PROCESSING --> FAILED : Confirmed permanent rejection or non-created exhaustion
    FAILED --> APPROVED : Admin-authorized retry after cap & qty re-check (refund_attempt #N+1)
```

```mermaid
stateDiagram-v2
    [*] --> PENDING : Logical refunds row created (with refund_attempts #1)
    PENDING --> PROCESSING : Outbox worker dispatches refund_attempts row
    PROCESSING --> SUCCEEDED : Confirmed via webhook or refunds/list sync
    PROCESSING --> RECONCILIATION_REQUIRED : Uncertain provider outcome (cap & qty remain reserved)
    RECONCILIATION_REQUIRED --> SUCCEEDED : Webhook or investigation confirms Stripe succeeded
    RECONCILIATION_REQUIRED --> FAILED : Investigation confirms no refund created (evidence recorded)
    PROCESSING --> FAILED : Confirmed permanent rejection or confirmed non-created exhaustion
    FAILED --> PENDING : Admin retry creates refund_attempts #N+1 (after cap & qty re-check)
```

```mermaid
stateDiagram-v2
    [*] --> PENDING : refund_attempts #N created (idempotency_key = refund:{refund_id}:attempt:{N})
    PENDING --> PROCESSING : Outbox worker calls PaymentProvider.createRefund()
    PROCESSING --> RETRY_PENDING : Confirmed transient error within 24h (same Idempotency-Key)
    RETRY_PENDING --> PROCESSING : Outbox retries identical refund_attempts #N
    PROCESSING --> SUCCEEDED : Stripe Refund confirmed (provider_refund_id persisted)
    PROCESSING --> FAILED : Confirmed permanent rejection or non-created exhaustion
    PROCESSING --> UNCERTAIN_RECONCILIATION : Uncertain outcome (>24h or ambiguous timeout)
    UNCERTAIN_RECONCILIATION --> SUCCEEDED : Webhook or investigation confirms Stripe succeeded (provider_refund_id)
    UNCERTAIN_RECONCILIATION --> FAILED : Investigation proves no refund occurred (evidence recorded)
```

- **5-Situation Refund Execution & Recovery Policy:**
  1. **Confirmed Permanent Provider Rejection (`400`/`402`, or Stripe `refund.failed` / `status IN ('failed','canceled')`):** Marks `refund_attempts` (`FAILED`, `failure_type = 'PERMANENT'`), `outbox_events` (`FAILED_PERMANENTLY`), `refunds` (`FAILED`), and `refund_requests` (`FAILED`, if post-shipment). For post-shipment requests only, reverts `vendor_orders.refund_status` (`NONE`/`PARTIALLY_REFUNDED`) and `vendor_settlements` (`REFUND_HOLD -> ELIGIBLE`/`PENDING_DELIVERY`). Pre-shipment cancellations and `EXPIRED` stock conflicts keep `CANCELLATION_PENDING` / `REFUND_PENDING` and `REFUND_HOLD`.
  2. **Confirmed Transient Failure With Safe Retry (within 24h):** Explicit `5xx`/transient network error within Stripe's 24h `Idempotency-Key` window marks `refund_attempts` (`RETRY_PENDING`) and `outbox_events` (`RETRY_PENDING`, exponential backoff + jitter), retrying the **same** `refund_attempts` row with the identical `refund:{refund_id}:attempt:{N}` `Idempotency-Key` and identical parameters. If an explicit `5xx` error exhausts `max_attempts` within 24h without a lost-response ambiguity, it marks `FAILED (TRANSIENT)` / `OUTBOX_RETRY_EXHAUSTED`; any timeout or lost response is verified via Situation 3 before ever closing as `FAILED`.
  3. **Uncertain Provider Outcome (Timeout / Lost Response >24h or Ambiguous Retry Exhaustion):** When `payments.provider_intent_id` is known, worker calls `GET /v1/refunds?payment_intent={provider_intent_id}` (never using `payment_intents/search`, which is unavailable in India) and inspects matching `metadata.refund_attempt_id` / `metadata.refund_id` + amount/currency:
     - Match with `status = 'succeeded'` $\rightarrow$ **Situation 4**.
     - Match with `status IN ('failed', 'canceled')` $\rightarrow$ **Situation 1**.
     - Match with `status IN ('pending', 'requires_action')` $\rightarrow$ persist `provider_refund_id` and place in reconciliation hold awaiting `refund.updated` webhook.
     - Empty list, no match, or failed API check (**empty list is NEVER proof of absence**): marks `refund_attempts` (`UNCERTAIN_RECONCILIATION`, `failure_type = 'UNCERTAIN'`), `outbox_events` (`FAILED_PERMANENTLY`), **`refunds` (`RECONCILIATION_REQUIRED`)**, and **`refund_requests` (`RECONCILIATION_REQUIRED`)**, and inserts `payment_reconciliation_records` (`OPEN`, `issue_type = 'REFUND_UNCERTAIN_RECONCILIATION'`). While uncertain: logical `amount_minor` remains counted in the cumulative payment cap, item quantities remain reserved, `refund_requests` active uniqueness blocks a second request, `refund_attempts` uniqueness blocks any new external attempt, `vendor_orders.refund_status` stays `'REFUND_PENDING'`/`'CANCELLATION_PENDING'`, `vendor_settlements` stays `'REFUND_HOLD'`, Customer UI never displays `"Refunded"`/`"Completed"`, and zero automatic retries occur.
  4. **Confirmed Provider Refund Success (Sync `succeeded`, Webhook `refund.updated` / `charge.refunded`, or `refunds/list` Match):** Marks `refund_attempts` (`SUCCEEDED` with `provider_refund_id`), `refunds` (`SUCCEEDED` with `succeeded_provider_refund_id`), `refund_requests` (`COMPLETED`), closes any `OPEN` reconciliation record (`AUTO_REFUNDED`), updates `vendor_orders.refund_status` (`PARTIALLY_REFUNDED`/`REFUNDED`) and `fulfillment_status` (`CANCELLED` if pre-ship cancel; **`EXPIRED` preserved** if expired; `SHIPPED`/`DELIVERED` preserved if post-ship), updates `orders.status`, posts idempotent `vendor_ledger_entries` reversals exactly once, and updates `vendor_settlements` (`REVERSED` on full suborder refund; `ELIGIBLE`/`PENDING_DELIVERY` on partial).
  5. **Uncertain Outcome Resolved by Manual / Provider Investigation (`POST /admin/reconciliation/:id/resolve` under Global Lock #13):**
     - **5a — Stripe Confirms Refund Succeeded:** Admin supplies actual `provider_refund_id` (`re_...`) + mandatory `evidence_notes`. System records evidence, sets `payment_reconciliation_records` (`RESOLVED_BY_ADMIN`, `REFUND_SUCCEEDED`), transitions `refund_attempts` (`UNCERTAIN_RECONCILIATION -> SUCCEEDED`), `refunds` (`RECONCILIATION_REQUIRED -> SUCCEEDED`), `refund_requests` (`RECONCILIATION_REQUIRED -> COMPLETED`), `outbox_events` (`FAILED_PERMANENTLY -> RECONCILED`), updates order/vendor aggregates (preserving `EXPIRED` fulfillment on expired orders), posts ledger reversals exactly once, and updates `vendor_settlements`.
     - **5b — Investigation Conclusively Establishes No Refund Occurred:** Admin records mandatory investigation `evidence_notes` / diagnostic evidence. System resolves `payment_reconciliation_records` (`RESOLVED_BY_ADMIN`, `REFUND_NOT_CREATED`), sets `outbox_events` (`RECONCILED`), transitions `refund_attempts` (`UNCERTAIN_RECONCILIATION -> FAILED`, preserving attempt history and `failure_type = 'UNCERTAIN'`), `refunds` (`RECONCILIATION_REQUIRED -> FAILED`), and `refund_requests` (`RECONCILIATION_REQUIRED -> FAILED`). **Only now** are reserved amounts and post-shipment quantities/holds released (keeping `CANCELLATION_PENDING` + `REFUND_HOLD` for pre-ship cancels and `EXPIRED` + `REFUND_PENDING` for stock conflicts), enabling either a fresh customer request or an admin-authorized retry via `POST /admin/refunds/:refundId/retry` (which locks the full aggregate, verifies no `OPEN` reconciliation or conflicting active request exists, re-verifies `Remaining Refundable Qty` + suborder total + cumulative `payments.amount_minor` cap, restores `REFUND_PENDING` + `REFUND_HOLD`, transitions `refund_requests` `FAILED -> APPROVED` & `refunds` `FAILED -> PENDING`, and creates `refund_attempts #N+1` + new `CREATE_REFUND` outbox).

### 1.9 Vendor Payable / Settlement Lifecycle (`vendor_settlements.status` — *Simulated Portfolio Ledger*)

```mermaid
stateDiagram-v2
    [*] --> PENDING_DELIVERY : Vendor ledger credit recorded on PAID
    PENDING_DELIVERY --> ELIGIBLE : Suborder DELIVERED (refund_status IN (NONE, PARTIALLY_REFUNDED), no open refund)
    PENDING_DELIVERY --> REFUND_HOLD : Pre-delivery cancellation initiated
    ELIGIBLE --> REFUND_HOLD : Post-delivery refund requested / pending / reconciliation
    ELIGIBLE --> SETTLED_SIMULATED : Admin marks simulated demo settlement (only when ELIGIBLE)
    REFUND_HOLD --> REVERSED : Confirmed FULL refund SUCCEEDED (prior to settlement)
    REFUND_HOLD --> ELIGIBLE : Partial refund SUCCEEDED or post-delivery refund rejected/closed (DELIVERED)
    REFUND_HOLD --> PENDING_DELIVERY : Post-shipment non-cancel refund closed before delivery (never on CANCELLATION_PENDING)
```

> **Portfolio Disclaimer:** `vendor_ledger_entries` and `vendor_settlements` represent **simulated internal payable records** for demonstration only. No real bank transfers or Stripe Connect payouts occur.

### 1.10 Identity, Refresh-Token Concurrency, Address & Admin Governance Rules (`OD-09`–`OD-12`)

- **Password Policy & Hashing (`OD-09`, NIST SP 800-63B-4 — no MFA in Phase 2):**
  - Apply **Unicode NFC normalization (`normalize('NFC')`)** identically on registration, login, and password change **before** length counting, blocklist check, hashing, and verification.
  - Minimum **15 Unicode code points** (counted post-NFC via code points, not UTF-16 `.length`); maximum **512 UTF-8 bytes** (explicit `400` rejection — **never** silently truncate or trim).
  - Accept spaces and Unicode; **no arbitrary composition requirements**. Reject common/compromised passwords via a **locally available, versioned blocklist** (never call external APIs with raw passwords).
  - Hash with `node:crypto` async `scrypt` (`N=16384, r=8, p=5`, 64-byte key, ≥16-byte random salt, explicit `maxmem = 32 MiB`, `timingSafeEqual`, versioned encoding `$scrypt$v=1$...`). Strictly parse stored encodings and enforce an allowlist of recognized versions/parameter profiles **before** invoking `scrypt` (rejecting untrusted params that could exhaust CPU/RAM). Support safe parameter upgrades after successful login. Password changes via `PATCH /me` require `currentPassword` verification and revoke active refresh families.
- **Refresh-Token Rotation & Strict Reuse Detection (`OD-02`, `OD-10`, `OD-12`):**
  1. Lock presented row: `SELECT ... FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`.
  2. If `revoked_at IS NOT NULL` (**reuse detected**): revoke entire `family_id` (`SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`), append `audit_logs` security event, **commit the transaction** (do NOT throw before commit), clear cookies, and return `401`.
  3. If expired or `users.is_active = FALSE`: revoke row/family, commit, clear cookies, and return `401`.
  4. Normal rotation order (satisfies `uq_refresh_tokens_one_active_per_family` and `chk_refresh_tokens_rotated_revoked` without deferrable constraints): (a) `UPDATE old SET revoked_at = NOW() WHERE id = $oldId AND revoked_at IS NULL`; (b) `INSERT new` (same `user_id`, `family_id`, `revoked_at = NULL`); (c) `UPDATE old SET replaced_by_token_id = $newId WHERE id = $oldId`; (d) commit.
  5. **Browser Multi-Tab Coordination Sequence (`OD-12`):** (a) Tab acquires intra-tab single-flight guard; (b) acquires cross-tab lock via **Web Locks API (`navigator.locks.request`)** — or fallback **IndexedDB transactional lock/lease** (`{ lockId, ownerTabId, leaseExpiresAt }` with stale-lease recovery and bounded wait; **`BroadcastChannel` alone is NOT a lock**); (c) calls `POST /auth/refresh` using the latest shared **`HttpOnly` cookie**; (d) browser updates the shared `HttpOnly` cookie; (e) tab stores the returned access JWT **in its own memory only** (never in `localStorage`/`sessionStorage`/`IndexedDB`, never broadcast across tabs); (f) posts a metadata-only wake notification on `BroadcastChannel`; (g) releases lock. Waiting tabs then serialize their own refresh call against the updated `HttpOnly` cookie (never presenting the stale old cookie). Server-side reuse detection is never weakened.
- **Expired-Access-JWT Logout (`OD-12`):** `POST /api/v1/auth/logout` accepts a valid refresh cookie + valid `X-CSRF-Token` + allowlisted `Origin`/`Referer` even when the 15m access JWT is expired. It revokes the matching `family_id` transactionally, clears auth and CSRF cookies with matching attributes, behaves idempotently when the cookie is absent/expired/revoked, and reveals no session details to unauthenticated callers.
- **Address Book Default Invariant (`OD-10`):** At most one address per `user_id` may have `is_default = TRUE` (`uq_addresses_default_per_user`). Setting a new default clears the prior default inside the same transaction.
- **Admin Governance & `SUPER_ADMIN` Protection (`OD-11`):**
  - `ADMIN_OPS` manages ordinary `CUSTOMER`/`VENDOR` account status only; forbidden from deactivating self, another `ADMIN_OPS`, or `SUPER_ADMIN`, and forbidden from granting/revoking admin roles.
  - Only `SUPER_ADMIN` grants/revokes `ADMIN_OPS`. The HTTP API **never** grants or revokes `SUPER_ADMIN` (out-of-band operator bootstrap/recovery only, audit-logged).
  - The **last active `SUPER_ADMIN`** cannot be deactivated or removed. Self-deactivation and self-demotion via ordinary admin endpoints are forbidden. All admin mutations run transactionally and write immutable `audit_logs` records.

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
    Note over API,DB: Tx 1: Short Independent Idempotency Claim
    API->>DB: BEGIN -> INSERT/claim checkout_idempotency_keys (IN_PROGRESS, lease_token) -> COMMIT
    Note over API,DB: Tx 2: Checkout Domain Transaction
    API->>DB: BEGIN TRANSACTION
    API->>DB: SELECT * FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE
    alt Insufficient available stock (on_hand - reserved < qty)
        DB-->>API: ROLLBACK Tx 2
        API->>DB: Tx 3: BEGIN -> UPDATE checkout_idempotency_keys SET status='FAILED', 409 -> COMMIT
        API-->>C: 409 Conflict (INSUFFICIENT_STOCK)
    else Stock available
        API->>DB: INSERT INTO orders, vendor_orders, order_items, order_item_tax_components
        API->>DB: UPDATE inventory SET reserved = reserved + qty & INSERT INTO stock_reservations
        API->>DB: INSERT INTO payments (status='INITIALIZING') & outbox_events ('CREATE_PAYMENT_INTENT')
        API->>DB: UPDATE checkout_idempotency_keys (status='COMPLETED', 202, fenced by lease_token) & COMMIT
        API-->>C: 202 Accepted { order_id, payment_id, status: 'INITIALIZING', expires_at }
    end

    Note over OB,PP: Outside DB transaction!
    OB->>DB: Claim outbox_event (SKIP LOCKED, locked_by, lease_token, claim_version+1, lease_expires_at) & COMMIT
    OB->>PP: createPaymentIntent(amount_minor, 'inr', idempotencyKey, metadata={payment_id, order_id})
    PP-->>OB: PaymentIntent (id, status)
    OB->>DB: UPDATE payments + outbox_events SUCCEEDED (fenced by lease_token & claim_version; 0 rows -> ROLLBACK)

    C->>API: GET /api/v1/orders/:orderId/payment-session (customer_id = req.user.id)
    API->>PP: retrievePaymentIntent(provider_intent_id) -> client_secret (never stored in DB)
    API-->>C: 200 OK { payment_status, client_secret, expires_at }

    Note over PP,WH: Durable Webhook Inbox (Decoupled from Domain Tx)
    PP->>WH: POST /api/v1/webhooks/stripe (raw body + Stripe-Signature)
    WH->>WH: Verify signature + livemode===false
    WH->>DB: INSERT INTO webhook_events (stripe_event_id, status='RECEIVED') ON CONFLICT DO NOTHING & COMMIT
    WH-->>PP: 200 OK

    WI->>DB: Claim webhook_events (SKIP LOCKED, locked_by, lease_token, claim_version+1, lease_expires_at) & COMMIT
    WI->>DB: BEGIN -> Lock orders -> payments -> vendor_orders -> order_items -> inventory -> stock_reservations
    WI->>DB: Deduct on_hand & reserved, insert SALE movement, COMMITTED reservation, PAID statuses, ledger credit, clear cart
    WI->>DB: UPDATE webhook_events SET processing_status='PROCESSED', processed_at=NOW() (fenced; 0 rows -> ROLLBACK) & COMMIT
```

### 2.1 Checkout Payment Initialization Contract (`202 Accepted` Only)
- **Single Asynchronous Contract (`202 Accepted`):** `POST /api/v1/checkout` **always** commits the reservation + `INITIALIZING` payment + `CREATE_PAYMENT_INTENT` outbox event and returns **`202 Accepted`** (`{ order_id, payment_id, status: 'INITIALIZING', expires_at }`), including on idempotent replay of a completed checkout (`checkout_idempotency_keys.response_status_code = 202`). There is no synchronous `201` fast path.
- **Authorized Session Retrieval & Expiration Guard:** The browser polls `GET /api/v1/orders/:orderId/payment-session` (strictly requiring `CUSTOMER` role and `orders.customer_id === req.user.id`). Backend verifies `orders.status === 'PENDING_PAYMENT'`, `payments.status !== 'CANCELED'`, `payments.cancel_requested_at IS NULL`, and `stock_reservations.expires_at > NOW()` before retrieving `client_secret` via `PaymentProvider.retrievePaymentIntent(provider_intent_id)` (returning `409 PAYMENT_SESSION_EXPIRED` if expired/canceled). Raw `client_secret` is **never** persisted in PostgreSQL and **never** logged.

### 2.2 Durable Webhook Inbox (`webhook_events`) & Event Ordering
- **10-Step Durable Process:** (1) Receive raw body before `express.json()`, (2) verify `Stripe-Signature`, (3) verify `livemode === false`, (4) `INSERT INTO webhook_events ... ON CONFLICT (stripe_event_id) DO NOTHING`, (5) `COMMIT`, (6) return `200 OK`, (7) async worker claims lease (`locked_by`, `lease_token`, `claim_version + 1`, `lease_expires_at = NOW() + 60s`), (8) lock domain records in global lock order, (9) apply idempotent business changes, (10) mark `PROCESSED` (`WHERE id = $1 AND processing_status = 'PROCESSING' AND lease_token = $2 AND claim_version = $3 AND lease_expires_at > NOW()`) in the same domain tx; **if 0 rows updated, `ROLLBACK` immediately** so a stale worker never commits split-brain state.
- **States:** `RECEIVED` $\rightarrow$ `PROCESSING` $\rightarrow$ `PROCESSED` | `RETRY_PENDING` (exponential backoff + jitter, `max_attempts = 8`) $\rightarrow$ `FAILED_PERMANENTLY` (opens `payment_reconciliation_records` `WEBHOOK_DEAD_LETTER`; Admin can inspect/replay via `/api/v1/admin/webhook-events/:id/replay`). Sensitive `payload_json` is restricted to Admin Ops and scrubbed (`payload_scrubbed_at`) after 30–90 days **only for `PROCESSED` rows** (unresolved `FAILED_PERMANENTLY` rows are never scrubbed; replaying a scrubbed row returns `409 PAYLOAD_SCRUBBED`).
- **Event Ordering (Why `event.created` Is Unsafe):** Stripe does not guarantee delivery order, and multiple events for one `PaymentIntent` share the same 1-second `event.created` timestamp. Ordering is enforced by: (1) `UNIQUE (stripe_event_id)` deduplication, (2) correlating by object identity (`pi_...` / `re_...`) under `FOR UPDATE` row locks, (3) monotonic state guards (`SUCCEEDED` never regresses), and (4) calling `PaymentProvider.retrievePaymentIntent()` on ambiguous state.
- **Refund Webhooks:** Handle `charge.refunded` (checking `charge.amount_refunded` and `charge.refunds.data[]`, since `charge.refunded === true` only on full refunds) plus `refund.created`, `refund.updated` (`status === 'succeeded'`), and `refund.failed` matched by `provider_refund_id` with fallback to `metadata.refund_attempt_id` (verifying `payment_id`, amount, and currency). A late `refund.updated (succeeded)` / `charge.refunded` matching an `UNCERTAIN_RECONCILIATION` / `RECONCILIATION_REQUIRED` attempt transitions it to `SUCCEEDED`, completes the refund/request, posts ledger reversals idempotently once, and closes any `OPEN` `payment_reconciliation_records` row (`AUTO_REFUNDED`).

### 2.3 Fenced Lease-Based Outbox Worker & India-Safe Stripe Recovery
Because **Stripe `payment_intents/search` is NOT available to merchants in India** (and is eventually consistent), Storefront never uses `payment_intents/search`. External calls are strictly at-least-once (never claimed "exactly-once"), relying on Stripe idempotency, fenced DB commits, and controlled reconciliation:
- **Fencing & Lease Renewal:** Every claim generates a fresh `lease_token UUID` and increments `claim_version`. Long-running workers renew via `WHERE id = $1 AND lease_token = $2 AND claim_version = $3`; if renewal or final completion affects `0` rows, the worker aborts and rolls back.
- **3-Situation PaymentIntent Recovery:**
  - **Situation A (Within 24h):** Retry with identical `Idempotency-Key` (`pi_create:{payment_id}`) and identical parameters; verify recovered `provider_intent_id`.
  - **Situation B (Beyond 24h with known `provider_intent_id`):** Call `PaymentProvider.retrievePaymentIntent(provider_intent_id)` directly (`GET /v1/payment_intents/:id`).
  - **Situation C (Beyond 24h with unknown `provider_intent_id`):** **Never** call `payment_intents/search` and **never** blindly create a duplicate `PaymentIntent`. Transition to `RECONCILIATION_REQUIRED` / `FAILED_PERMANENTLY`, preserve internal `payment_id`, timestamp, and intended `metadata`, and require controlled provider-side investigation (using `GET /v1/payment_intents` bounded `created` listing only as supplementary diagnostic evidence—not guaranteed absence proof—plus manual Stripe Dashboard check) before allowing any replacement operation.
- **Refund Recovery (`GET /v1/refunds?payment_intent=...`):** Within 24h, retry the same `refund_attempts` row with identical `refund:{refund_id}:attempt:{attempt_number}`. Beyond 24h (or on ambiguous retry exhaustion) with unknown `provider_refund_id`, call `GET /v1/refunds?payment_intent={provider_intent_id}` **only when `payments.provider_intent_id` is known** (never using `payment_intents/search`), matching `metadata.refund_attempt_id` / `metadata.refund_id` (plus amount/currency); **never interpret an empty listing as proof of absence**. If unresolved or Stripe returns `pending`/`requires_action`, mark `refund_attempts` = `UNCERTAIN_RECONCILIATION`, `refunds` = `RECONCILIATION_REQUIRED`, `refund_requests` = `RECONCILIATION_REQUIRED` (if linked), and open `payment_reconciliation_records` (`OPEN`, `REFUND_UNCERTAIN_RECONCILIATION`).
- **Crash Scenarios (A–F):** (A) Crash before Stripe $\rightarrow$ lease expires, reclaimed after `60s`; (B) Crash after Stripe $\rightarrow$ recovered via Situation A/B/C or Refund List; (C) Lease expires $\rightarrow$ reclaimed with incremented `claim_version`; (D) Original worker returns late $\rightarrow$ 0-row fenced update triggers `ROLLBACK`; (E) Lease expires mid-webhook domain tx $\rightarrow$ 0-row fenced update triggers `ROLLBACK`; (F) Worker stopped mid-refund $\rightarrow$ lease expires, reclaimed safely without duplicate refund. Permanent `400`/`402` errors immediately mark `FAILED_PERMANENTLY`.
- **PaymentIntent Creation vs. Cancellation Race Coordination:**
  ```mermaid
  sequenceDiagram
      autonumber
      participant WA as Outbox Worker A (CREATE)
      participant DB as PostgreSQL
      participant PP as Stripe API
      participant EXP as Expiry / Cancel Tx
      participant WB as Outbox Worker B (CANCEL)

      WA->>DB: Claim CREATE_PAYMENT_INTENT (lease_token, claim_version=1) & COMMIT
      WA->>DB: Pre-dispatch check (orders=PENDING_PAYMENT, cancel_requested_at IS NULL)
      WA->>PP: createPaymentIntent(pi_create:{payment_id}) [in flight]
      Note over EXP,DB: Concurrently, 15m TTL expires or customer cancels unpaid order!
      EXP->>DB: BEGIN -> Lock orders -> payments FOR UPDATE
      EXP->>DB: SET orders=EXPIRED, payments=CANCELED, cancel_requested_at=NOW(), release reserved
      EXP->>DB: INSERT outbox CANCEL_PAYMENT_INTENT (pi_cancel:{payment_id}) -> COMMIT
      WB->>DB: Claim CANCEL_PAYMENT_INTENT -> sees provider_intent_id IS NULL -> sets RETRY_PENDING (+5s)
      PP-->>WA: Returns PaymentIntent (pi_123)
      WA->>DB: BEGIN -> Lock orders -> payments FOR UPDATE + check outbox fence
      Note over DB: Sees cancel_requested_at IS NOT NULL / orders=EXPIRED!
      WA->>DB: Save provider_intent_id='pi_123' (keep payments=CANCELED), mark CREATE SUCCEEDED
      WA->>DB: Re-arm CANCEL_PAYMENT_INTENT (WHERE status IN ('PENDING','RETRY_PENDING')) -> COMMIT
      WB->>DB: Claim CANCEL_PAYMENT_INTENT -> sees provider_intent_id='pi_123'
      WB->>PP: cancelPaymentIntent('pi_123', idempotencyKey='pi_cancel:'||payment_id)
      WB->>DB: Mark CANCEL_PAYMENT_INTENT SUCCEEDED (fenced) -> COMMIT
  ```
  - **Guarantees:** (1) Pre-dispatch skips Stripe if `cancel_requested_at IS NOT NULL`; (2) `CANCEL_PAYMENT_INTENT` never marks `SUCCEEDED` while `provider_intent_id IS NULL` and `CREATE_PAYMENT_INTENT` is active (`RETRY_PENDING`); (3) Worker A's post-Stripe commit locks `orders -> payments FOR UPDATE`, sees `cancel_requested_at IS NOT NULL` / `EXPIRED`, saves `provider_intent_id` without re-opening `payments.status`, and atomically arms `CANCEL_PAYMENT_INTENT`; (4) stale workers failing the `lease_token` / `claim_version` fence roll back without overwriting cancellation state; (5) `/payment-session` refuses to serve `client_secret` on expired/canceled orders.

### 2.4 Late-Payment Expired Reservation Recovery (`EXPIRED -> COMMITTED`)
When `payment_intent.succeeded` arrives for an `EXPIRED` order (`stock_reservations.status = 'EXPIRED'`, where `reserved` was already released by the 60s sweeper):
1. Lock in global order: `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
2. Verify `inventory.on_hand - inventory.reserved >= sr.quantity` for **every** item in the multi-vendor order (strictly all-or-nothing; never partially fulfill).
3. **If ALL items have stock:** Transition `stock_reservations` `EXPIRED` $\rightarrow$ `COMMITTED` in place (preserving `UNIQUE (order_item_id)`), decrement **only `inventory.on_hand -= qty`** (never `reserved`), insert `SALE` movement, set `orders.status = 'PAID'`, `vendor_orders.fulfillment_status = 'PAID'`, `payments.status = 'SUCCEEDED'`, record ledger credits, and `COMMIT`.
4. **If ANY item lacks stock:** Leave `inventory` and `stock_reservations` (`EXPIRED`) untouched; record `payments.status = 'SUCCEEDED'` (and `payment_attempts = 'SUCCEEDED'`), set `orders.status = 'RECONCILIATION_REQUIRED'`, `vendor_orders.fulfillment_status = 'EXPIRED'` and `vendor_orders.refund_status = 'REFUND_PENDING'`, insert `payment_reconciliation_records` (`STOCK_CONFLICT_AFTER_EXPIRY`), enqueue order-level `refunds` + `refund_attempts #1` + `CREATE_REFUND` outbox, and `COMMIT`. Once the refund succeeds (`refunds.status = 'SUCCEEDED'`), `vendor_orders.refund_status` transitions to `'REFUNDED'` (**preserving `fulfillment_status = 'EXPIRED'`**—never `CANCELLED`), `orders.status` transitions to `'REFUNDED'`, and `payment_reconciliation_records.status` updates to `'AUTO_REFUNDED'`.

### 2.5 Authoritative Global Transaction Locking Protocol (13 Transaction Types)

Every transaction mutating an existing order aggregate acquires row locks in this exact root-first hierarchy (multi-row locks ordered by primary key `ASC`; skipped tables never reverse order):

```mermaid
flowchart LR
    L1["1. orders (id)"] --> L2["2. payments (id)"]
    L2 --> L3["3. vendor_orders (id ASC)"]
    L3 --> L4["4. order_items (id ASC)"]
    L4 --> L5["5. inventory (variant_id ASC)"]
    L5 --> L6["6. stock_reservations (variant_id ASC)"]
    L6 --> L7["7. refund_requests / refunds / refund_attempts / return_requests / vendor_settlements / reconciliation (id ASC)"]
```

- **New-Order Checkout Exception:** No existing `orders` row exists. **Tx 1** claims `checkout_idempotency_keys`; **Tx 2** locks `inventory (variant_id ASC FOR UPDATE)` then inserts parent-to-child rows; **Tx 3** records `FAILED` idempotency on Tx 2 rollback.
- **Outbox & Inbox Claiming:** Separate short `FOR UPDATE SKIP LOCKED` claim transactions with `lease_token` + `claim_version`.
- **All 13 Transaction Types:**
  1. **Checkout Creation (New Order):** `checkout_idempotency_keys` (Tx 1) $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ inserts (Tx 2).
  2. **Vendor Stock Adjustment:** `inventory (variant_id) FOR UPDATE`.
  3. **Payment Success:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
  4. **Payment Failure:** `orders` $\rightarrow$ `payments` $\rightarrow$ `payment_attempts`.
  5. **Reservation Expiration (60s Sweeper):** Candidate `SELECT` (no lock), then **one `orders` aggregate per transaction**: `orders (SKIP LOCKED)` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
  6. **Late-Payment Recovery:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)`.
  7. **Pre-Shipment Cancellation:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `refunds` $\rightarrow$ `refund_attempts` $\rightarrow$ `vendor_settlements` (requires `fulfillment_status IN ('PAID', 'PROCESSING') AND refund_status = 'NONE'`; returns `409 SUBORDER_ALREADY_SHIPPED` if vendor shipped first).
  8. **Vendor Fulfillment:** `orders` $\rightarrow$ `vendor_orders (id)` ($\rightarrow$ `vendor_settlements` on `DELIVERED`); `PAID -> PROCESSING` and `PROCESSING -> SHIPPED` strictly check **`refund_status = 'NONE'`** inside the transaction (returning `409 CANCELLATION_PENDING` if cancellation acquired locks first, or `409 SUBORDER_ALREADY_CANCELLED` / `409 SUBORDER_EXPIRED`).
  9. **Admin Refund Approval / Retry:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `refund_requests (id)` $\rightarrow$ `refunds` $\rightarrow$ `refund_attempts` $\rightarrow$ `vendor_settlements`.
  10. **Refund Confirmation:** `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `refund_requests (id ASC)` $\rightarrow$ `refunds (id)` $\rightarrow$ `refund_attempts (id)` $\rightarrow$ `vendor_settlements (vendor_order_id ASC)`.
  11. **Return Inspection & Restock:** `orders` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `return_requests (id)` $\rightarrow$ `return_request_items (id ASC)`.
  12. **Simulated Settlement:** `orders (id)` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `vendor_settlements (vendor_order_id)`.
  13. **Reconciliation Resolution:** `orders (id)` $\rightarrow$ `payments (id)` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `refund_requests (id ASC)` $\rightarrow$ `refunds (id ASC)` $\rightarrow$ `refund_attempts (id ASC)` $\rightarrow$ `vendor_settlements (vendor_order_id ASC)` $\rightarrow$ `payment_reconciliation_records (id)`.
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
- **Partial Refund Tax Allocation:** When refunding `q_refund` units of an `order_item` (where `q_refund <= quantity - already_reserved_or_refunded_qty` counting `'PENDING'`, `'APPROVED'`, `'PROCESSING'`, `'RECONCILIATION_REQUIRED'`, `'COMPLETED'`), server computes `refund_subtotal = unit_price_minor * q_refund`. If `q_refund` exhausts the remaining item quantity, `allocated_tax = order_item.tax_amount_minor - already_reserved_or_refunded_tax_minor` (exact remainder); otherwise `allocated_tax = (order_item.tax_amount_minor * BigInt(q_refund) + BigInt(order_item.quantity) / 2n) / BigInt(order_item.quantity)` capped at remaining refundable tax.
- **Immutable Snapshots:** `order_items` stores `taxable_amount_minor`, `tax_classification_code`, `tax_rate_bps`, and `tax_amount_minor`; `order_item_tax_components` stores each component row. Editing `tax_profiles` later never alters historical orders.
- **Explicitly Excluded:** Statutory GST compliance, GSTIN validation, GSTR-1/3B filing, e-invoicing (IRN/QR), and Input Tax Credit (ITC) accounting.

---

## 4. Cancellation, Item-Level Returns, Refunds & Vendor Payable Subledger

1. **Pre-Shipment Cancellation & Vendor Shipment Concurrency Guard:**
   - **Customer Cancellation Transaction (#7):** Locks `orders (id)` $\rightarrow$ `payments (id)` $\rightarrow$ `vendor_orders (id)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `refunds` $\rightarrow$ `refund_attempts` $\rightarrow$ `vendor_settlements` `FOR UPDATE`. Valid **only** when `fulfillment_status IN ('PAID', 'PROCESSING') AND refund_status = 'NONE'`. If `fulfillment_status IN ('SHIPPED', 'DELIVERED')` (Shipment won the race), fails with **`409 SUBORDER_ALREADY_SHIPPED`** with **zero** inventory restoration and **zero** refund/outbox creation. If `refund_status = 'CANCELLATION_PENDING'`, fails with **`409 CANCELLATION_ALREADY_PENDING`**.
   - **Atomic Cancellation Commit:** Leaves `fulfillment_status` as `'PAID'` or `'PROCESSING'`, sets `vendor_orders.refund_status = 'CANCELLATION_PENDING'` and `vendor_settlements.status = 'REFUND_HOLD'`, restores `inventory.on_hand += qty` **exactly once** with `inventory_movements` (`CANCELLATION`, idempotent via `UNIQUE (reference_type, reference_id, variant_id, reason_code)`), and inserts `refunds` (`PENDING`, `refund_request_id = NULL`, `vendor_order_id`), `refund_attempts #1` (`PENDING`, `idempotency_key = 'refund:' || refund_id || ':attempt:1'`), and `outbox_events` (`CREATE_REFUND`, `idempotency_key = 'outbox:refund:' || refund_attempt_id`) for `vendor_order.total_minor` (subtotal + tax + shipping).
   - **Vendor Fulfillment Transaction (#8):** Locks `orders (id)` $\rightarrow$ `vendor_orders (id)` `FOR UPDATE` and verifies the live database state inside the transaction: `PAID -> PROCESSING` and `PROCESSING -> SHIPPED` **strictly require `refund_status = 'NONE'`**. If cancellation acquired the locks first and set `refund_status = 'CANCELLATION_PENDING'`, vendor shipment/processing immediately returns **`409 Conflict` (`CANCELLATION_PENDING`)** without modifying `fulfillment_status`, `carrier`, or `tracking_number`. Thus, a race can **never** both restore inventory and ship the product.
   - **Failed / Uncertain Pre-Shipment Refund Handling:** Because `inventory.on_hand` was already restored at cancellation initiation, `vendor_orders.refund_status` **stays `'CANCELLATION_PENDING'`** (never reverting to `'NONE'`) and `vendor_settlements.status` **stays `'REFUND_HOLD'`** if the provider refund enters `'RECONCILIATION_REQUIRED'` or `'FAILED'`. Vendor shipment and duplicate cancellation remain blocked until Admin resolves any open reconciliation and retries via `POST /admin/refunds/:refundId/retry`.
   - **Confirmed Refund Only:** Only when `charge.refunded` / `refund.updated (succeeded)` (or Admin `REFUND_SUCCEEDED` reconciliation) commits does `vendor_order.fulfillment_status` transition to `CANCELLED`, `vendor_order.refund_status` transition to `REFUNDED`, `vendor_settlements.status` transition `REFUND_HOLD -> REVERSED`, `vendor_ledger_entries` record `CANCELLATION_REVERSAL` + `COMMISSION_REVERSAL`, and parent `orders.status` transition to `PARTIALLY_REFUNDED` or `REFUNDED`.
2. **Post-Shipment Item-Level Return & Refund Request:** When `fulfillment_status IN ('SHIPPED', 'DELIVERED')`, customer submits a `refund_requests` record (`PENDING`, serialized by active-only `UNIQUE (vendor_order_id) WHERE status IN ('PENDING','APPROVED','PROCESSING','RECONCILIATION_REQUIRED')`) with item-level `refund_request_items` (`order_item_id`, `quantity`, `reason_code`), and—for physical goods—a `return_requests` record with `return_request_items` (`REQUESTED` $\rightarrow$ `AUTHORIZED` $\rightarrow$ `RECEIVED` $\rightarrow$ `RESTOCKABLE` | `NON_RESTOCKABLE`).
   - **Remaining Quantity & Shipping Enforcement:** Under `orders -> vendor_orders -> order_items FOR UPDATE`, server enforces `1 <= q_new <= Remaining Refundable Qty` (`Purchased - Reserved ('PENDING','APPROVED','PROCESSING','RECONCILIATION_REQUIRED') - Completed ('COMPLETED')`), `Remaining Returnable Qty`, and cumulative `SUM(refund_shipping_minor) FILTER (WHERE status IN ('PENDING','APPROVED','PROCESSING','RECONCILIATION_REQUIRED','COMPLETED')) + new_shipping <= vendor_orders.shipping_minor` across multiple sequential requests.
   - **Server-Authoritative Refund Math:** Clients never submit arbitrary refund amounts; the server computes `unit_refund_subtotal_minor`, `allocated_tax_minor`, optional `refund_shipping_minor`, and `calculated_total_minor` from `order_items` snapshots.
   - **Physical Return Separation:** Inventory is restored **only** when `return_request_items` inspection marks `RESTOCKABLE` (`RETURN` movement for `approved_quantity`, idempotent per `(return_request_id, order_item_id)`). `NON_RESTOCKABLE` items never increment `on_hand`.
   - **Admin Approval, Retry & Cumulative Cap:** Admin approves `refund_requests` (requiring physical `return_requests.status` in `('RECEIVED', 'INSPECTED_RESTOCKABLE', 'INSPECTED_NON_RESTOCKABLE', 'PARTIALLY_INSPECTED')` unless admin records a lost-in-transit override) $\rightarrow$ locks `orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` (`FOR UPDATE`), verifies `SUM(refunds.amount_minor WHERE status IN ('PENDING','PROCESSING','RECONCILIATION_REQUIRED','SUCCEEDED')) + new_amount <= payments.amount_minor` and suborder cap `<= vendor_orders.total_minor`, sets `vendor_order.refund_status = 'REFUND_PENDING'` and `vendor_settlements.status = 'REFUND_HOLD'` (if not already `SETTLED_SIMULATED`), inserts `refunds` + `refund_attempts #1` + `outbox_events` (`CREATE_REFUND`), and executes `PaymentProvider.createRefund()` **outside** the DB transaction. On `refunds.status = 'SUCCEEDED'`, `refund_requests.status` $\rightarrow$ `'COMPLETED'`, `vendor_order.refund_status` $\rightarrow$ `'PARTIALLY_REFUNDED'` (if `SUM(SUCCEEDED) < vendor_orders.total_minor`, e.g., shipping unrefunded) or `'REFUNDED'` (if `SUM(SUCCEEDED) = vendor_orders.total_minor`, while `fulfillment_status` remains `'DELIVERED'`/`'SHIPPED'`), and `vendor_settlements` transitions `REFUND_HOLD -> REVERSED` (if full suborder refund `REFUNDED`) or `REFUND_HOLD -> ELIGIBLE` (if partial refund). Admin retry (`POST /admin/refunds/:refundId/retry`) from `FAILED` is blocked (`409`) if `RECONCILIATION_REQUIRED` / `OPEN` reconciliation exists or another active request exists on `vendor_order_id`, re-verifies `Remaining Refundable Qty`, shipping cap, suborder total, and cumulative payment cap, restores `REFUND_PENDING`/`CANCELLATION_PENDING` + `REFUND_HOLD`, and creates `refund_attempts #N+1`.
   - Admin rejects $\rightarrow$ `refund_requests.status = 'REJECTED'` (with `review_notes`), or customer withdraws `PENDING` request $\rightarrow$ `CANCELLED`; `vendor_order.refund_status` reverts to `'PARTIALLY_REFUNDED'` (if prior succeeded refunds exist) or `'NONE'`, and `vendor_settlements` returns `REFUND_HOLD -> ELIGIBLE` (if `DELIVERED`) or `PENDING_DELIVERY`.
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
       - `CREDIT` `COMMISSION_REVERSAL` = proportional commission reversed on refunded `subtotal_minor` (using the original `PLATFORM_COMMISSION` entry; when a refund exhausts the remaining refundable item quantities on the suborder, reverses the exact remaining unreversed commission `original_commission - already_reversed_commission` so there is zero 1-paise rounding drift and a 100% refunded suborder nets to **exactly `0`**). If a refund occurs *after* `SETTLED_SIMULATED`, the reversal entries still append, creating an auditable negative clawback balance.
     - **Simulated Settlement (7-Step Flow):** (1) Verify `vendor_settlements.status = 'ELIGIBLE'` (suborder `DELIVERED`, no open refund), (2) compute outstanding payable, (3) lock `orders` $\rightarrow$ `vendor_orders` $\rightarrow$ `vendor_settlements`, (4) reject if already `SETTLED_SIMULATED` or `REVERSED`, (5) update `vendor_settlements` (`SETTLED_SIMULATED`, `settled_by`, `settled_at`), (6) insert `DEBIT` `SIMULATED_SETTLEMENT` into `vendor_ledger_entries`, (7) derived vendor balance decreases to reflect simulated settlement.
