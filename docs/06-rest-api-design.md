# REST API Design: Storefront — Inventory Platform

**Document ID:** `DOC-06`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

---

## 1. API Conventions

- **Base Path:** `/api/v1` (strictly separated from frontend browser routes `/`, `/products/:slug`, `/categories/:slug`, `/stores/:slug`, `/cart`, `/checkout`, `/vendor/*`, `/admin/*` defined in `DOC-08`).
- **Content-Type & Raw-Body Middleware Order:** `application/json` for all routes except `POST /api/v1/webhooks/stripe`, which **must be mounted before `express.json()`** using `express.raw({ type: 'application/json' })` so `stripe.webhooks.constructEvent()` receives the exact unparsed request buffer.
- **Validation:** Every request (`params`, `query`, `body`) is validated with Zod schemas before reaching controllers.
- **Monetary Representation (`OD-08` & JS/JSON Precision):** All API request/response monetary fields (`*_minor`, `1 INR = 100 paise`) are serialized as **base-10 integer strings** (e.g., `"total_minor": "125000"`) with `"currency": "INR"`, avoiding JavaScript `Number` precision loss above `Number.MAX_SAFE_INTEGER`. Validate incoming monetary strings with Zod `z.string().regex(/^\d+$/)`. Never accept or return floating-point currency amounts.
- **OpenAPI:** An OpenAPI 3.1 specification will be generated/maintained alongside route definitions in Phase 2+.

### Standard Success & Paginated Response Envelope
```json
{
  "data": { ... },
  "meta": {
    "requestId": "req_01J...",
    "pagination": { "page": 1, "limit": 20, "total": 142, "totalPages": 8 }
  }
}
```

### Standard Error Envelope
```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Requested quantity exceeds available stock for variant.",
    "details": [{ "variantId": "...", "requested": 3, "available": 1 }],
    "requestId": "req_01J..."
  }
}
```

### Pagination, Filtering & Sorting
- **Pagination:** `?page=1&limit=20` (max `limit=100`).
- **Sorting:** `?sort=price_asc | price_desc | newest | relevance`.
- **Filtering:** `?category=electronics&minPrice=1000&maxPrice=50000&storeId=...&inStock=true&q=ceramic`.

### Idempotency
- `POST /api/v1/checkout` requires an `Idempotency-Key` header (UUIDv4; missing/invalid returns `400 INVALID_IDEMPOTENCY_KEY`), persisted in `checkout_idempotency_keys` scoped to `(customer_id, idempotency_key)` with a SHA-256 `request_fingerprint`:
  - Same customer + same key + same fingerprint (`COMPLETED`) $\rightarrow$ returns stored `202` order/session response.
  - Same customer + same key + different fingerprint $\rightarrow$ returns `422 IDEMPOTENCY_PAYLOAD_MISMATCH`.
  - Concurrent in-flight request with same key $\rightarrow$ returns `409 CHECKOUT_IN_PROGRESS` (`Retry-After: 1`).
  - Different customers using the same UUID never collide.
- `POST /api/v1/webhooks/stripe` is idempotent via `webhook_events.stripe_event_id`.

---

## 2. Endpoint Contract by Module & Role

### 2.1 Auth & Profile (`/api/v1/auth`, `/api/v1/me`)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | Public | Register customer account (`z.strictObject` rejects role/store fields; `CUSTOMER` only; NIST SP 800-63B-4 password policy per `OD-09`: NFC-normalized, min 15 Unicode code points, max 512 UTF-8 bytes, local blocklist, no composition rules, no silent truncation/trimming) |
| `POST` | `/auth/login` | Public | Authenticate (same NFC normalization + strict hash-param allowlist + dummy-hash verify on unknown email) & issue in-memory JWT + `HttpOnly` refresh cookie + CSRF cookie |
| `POST` | `/auth/logout` | Refresh Cookie + CSRF + `Origin` | **Works even when the 15m access JWT is expired (`OD-12`).** Revokes current `family_id` transactionally, clears auth & CSRF cookies with matching attributes; idempotent & non-leaking if cookie absent/expired/revoked |
| `POST` | `/auth/logout-all` | Authenticated + CSRF + `Origin` | Revoke all active sessions/refresh tokens for user & clear cookies |
| `POST` | `/auth/refresh` | Refresh Cookie + CSRF + `Origin` | Rotate refresh token & issue new access token; reuse commits full `family_id` revocation + `audit_logs` before `401` (SPA serializes via Web Locks / IndexedDB lease fallback using latest shared `HttpOnly` cookie, no broadcast tokens per `OD-12`) |
| `GET` | `/me` | Authenticated | Get current user profile & live `roles[]` |
| `PATCH` | `/me` | Authenticated | Update profile name/password (password change applies identical `OD-09` policy, requires `currentPassword`, & revokes active refresh families) |
| `GET` | `/me/sessions` | Authenticated | List active sessions for current user |
| `DELETE` | `/me/sessions/:sessionId` | Authenticated | Revoke a specific device session |
| `GET` | `/me/addresses` | Customer / Vendor | List saved Indian delivery addresses |
| `POST` | `/me/addresses` | Customer / Vendor | Create saved Indian delivery address |
| `PATCH` | `/me/addresses/:id` | Customer / Vendor | Update saved delivery address |
| `DELETE` | `/me/addresses/:id` | Customer / Vendor | Delete saved delivery address |

### 2.2 Public Catalog (`/api/v1/catalog`) — *Redis Cached*
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/catalog/categories` | Public | Hierarchical active categories |
| `GET` | `/catalog/products` | Public | Search, filter, sort, paginate active products |
| `GET` | `/catalog/products/:slug` | Public | Product details, variants, images, store info |
| `GET` | `/catalog/stores/:slug` | Public | Public vendor storefront & active products |

### 2.3 Cart & Checkout (`/api/v1/cart`, `/api/v1/checkout`, `/api/v1/orders`)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/cart` | Customer / Vendor | Fetch cart grouped by vendor + server-computed INR paise totals |
| `POST` | `/cart/items` | Customer / Vendor | Add variant & quantity to cart |
| `PATCH` | `/cart/items/:itemId` | Customer / Vendor | Update item quantity |
| `DELETE` | `/cart/items/:itemId` | Customer / Vendor | Remove item from cart |
| `POST` | `/checkout` | Customer (incl. Vendor-as-Customer) | Atomic stock reservation + Order + Tax Snapshot + Outbox (`Idempotency-Key` required); **always returns `202 Accepted`** `{ order_id, payment_id, order_status: 'PENDING_PAYMENT', payment_status: 'INITIALIZING', expires_at }` (including idempotent replay) |
| `GET` | `/orders` | Customer | List customer's own orders |
| `GET` | `/orders/:orderId` | Customer (`orders.customer_id === req.user.id`) | Full order + vendor suborders (`fulfillment_status` & `refund_status` separated, incl. `EXPIRED` + `REFUND_PENDING`/`REFUNDED`) + demo tax + payment/refund/attempt/reconciliation summary (never reports `RECONCILIATION_REQUIRED` or `FAILED` refunds as completed) |
| `GET` | `/orders/:orderId/payment-session` | Customer (`orders.customer_id === req.user.id`) | Poll/retrieve `payments.status` & `client_secret` via `PaymentProvider.retrievePaymentIntent()`; returns `409 PAYMENT_SESSION_EXPIRED` if order not `PENDING_PAYMENT`, `cancel_requested_at IS NOT NULL`, or reservation expired |
| `POST` | `/orders/:orderId/retry-payment` | Customer (`orders.customer_id === req.user.id`) | Create replacement PaymentIntent only when `orders.status='PENDING_PAYMENT'`, reservation is active, and prior intent is `CANCELED` |
| `POST` | `/orders/:orderId/cancel` | Customer (`orders.customer_id === req.user.id`) | Cancel unpaid order (`orders.status === 'PENDING_PAYMENT'` -> `CANCELLED`, releases `ACTIVE` reservations, enqueues `CANCEL_PAYMENT_INTENT`; `409` if already paid/expired) |
| `POST` | `/orders/:orderId/vendor-orders/:voId/cancel` | Customer (`orders.customer_id === req.user.id`) | Pre-shipment cancel (`reason?`): locks `orders -> payments -> vendor_orders FOR UPDATE`, requires `fulfillment_status IN ('PAID', 'PROCESSING') AND refund_status = 'NONE'`; returns `409 SUBORDER_ALREADY_SHIPPED` if shipped first, `409 CANCELLATION_ALREADY_PENDING` if already `CANCELLATION_PENDING`, `409 SUBORDER_EXPIRED`/`SUBORDER_ALREADY_CANCELLED` otherwise; sets `refund_status = 'CANCELLATION_PENDING'`, `vendor_settlements = 'REFUND_HOLD'`, restores `on_hand` once, enqueues `refunds` + outbox |
| `POST` | `/orders/:orderId/vendor-orders/:voId/refund-request` | Customer (`orders.customer_id === req.user.id`) | Request item-level post-shipment refund (`reason`, `items: [{ order_item_id, quantity, reason_code }]`, `refund_shipping_minor?`, `requires_return?`); requires `fulfillment_status IN ('SHIPPED','DELIVERED')`; returns `409 ACTIVE_REFUND_REQUEST_EXISTS` if `PENDING`/`APPROVED`/`PROCESSING`/`RECONCILIATION_REQUIRED` request exists, or `409 REFUND_QUANTITY_EXCEEDED` / `REFUND_SHIPPING_EXCEEDED` |
| `POST` | `/orders/:orderId/refund-requests/:requestId/cancel` | Customer (`orders.customer_id === req.user.id`) | Withdraw own `PENDING` refund request (`-> CANCELLED`, reverts `refund_status` & `REFUND_HOLD`; `409 REFUND_REQUEST_NOT_PENDING` if already reviewed) |
| `GET` | `/orders/:orderId/returns` | Customer (`orders.customer_id === req.user.id`) | List customer's RMAs and item-level return statuses for an order |

### 2.4 Vendor Operations (`/api/v1/vendor`) — *Vendor Role + Store Ownership Enforced*
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/vendor/applications` | Customer (Non-Vendor) | Submit vendor onboarding application (blocked if user already holds `VENDOR` role or store) |
| `GET` | `/vendor/applications/me` | Authenticated | Check own application status |
| `GET` | `/vendor/store` | Vendor (Active) | View own store profile |
| `PATCH` | `/vendor/store` | Vendor (Active) | Update own store profile (verifies quarantine `logo_s3_key`/`banner_s3_key` via `HeadObject` + checksum + magic bytes, promotes via `CopyObject` to `published/`, deletes `quarantine/` object) |
| `POST` | `/vendor/uploads/presign` | Vendor (Active) | Get direct-to-S3 **Presigned POST** policy into `quarantine/{storeId}/{uuid}` (`content-length-range: 1..5242880`, MIME allowlist) |
| `GET` | `/vendor/products` | Vendor (Active) | List own products |
| `POST` | `/vendor/products` | Vendor (Active) | Create new product (`DRAFT`/`ACTIVE`) |
| `PATCH` | `/vendor/products/:productId` | Vendor (Active + Own) | Edit own product |
| `DELETE` | `/vendor/products/:productId` | Vendor (Active + Own) | Archive own product |
| `POST` | `/vendor/products/:productId/images` | Vendor (Active + Own) | Verify `quarantine/` object (`HeadObject` <= 5 MiB, checksum, magic bytes), promote via `CopyObject` to immutable `published/`, delete quarantine, attach `product_images` |
| `PATCH` | `/vendor/products/:productId/images/:imageId` | Vendor (Active + Own) | Reorder or set primary product image |
| `DELETE` | `/vendor/products/:productId/images/:imageId` | Vendor (Active + Own) | Delete product image |
| `POST` | `/vendor/products/:productId/variants` | Vendor (Active + Own) | Create variant, SKU, INR paise price & tax profile |
| `PATCH` | `/vendor/products/:productId/variants/:variantId` | Vendor (Active + Own) | Update variant, SKU, INR paise price & tax profile |
| `GET` | `/vendor/inventory` | Vendor (Active) | List inventory levels & low-stock flags |
| `POST` | `/vendor/inventory/:variantId/adjust` | Vendor (Own) | Record stock adjustment + movement reason |
| `GET` | `/vendor/inventory/:variantId/movements` | Vendor (Own) | View immutable movement history |
| `GET` | `/vendor/orders` | Vendor (Active) | List incoming `vendor_orders` for own store (filterable by `fulfillment_status` & `refund_status`) |
| `GET` | `/vendor/orders/:voId` | Vendor (Own) | View single `vendor_order` details (`fulfillment_status`, `refund_status`, items, tax snapshot) |
| `PATCH` | `/vendor/orders/:voId/fulfillment` | Vendor (Own) | Transition `fulfillment_status` (`PAID -> PROCESSING -> SHIPPED [carrier, tracking_number] -> DELIVERED`). Locks `orders -> vendor_orders FOR UPDATE` and strictly requires `refund_status = 'NONE'` for `PROCESSING`/`SHIPPED`: returns `409 CANCELLATION_PENDING` if cancellation won the race (or if pre-ship refund failed/reconciling), `409 SUBORDER_ALREADY_CANCELLED` if `CANCELLED`, `409 SUBORDER_EXPIRED` if `EXPIRED`, `409 INVALID_FULFILLMENT_TRANSITION` otherwise |
| `GET` | `/vendor/analytics` | Vendor (Active) | Store revenue, order counts, top SKUs |
| `GET` | `/vendor/ledger` | Vendor (Active) | View own `vendor_ledger_entries`, net payable, & simulated settlement history |
| `GET` | `/vendor/returns` | Vendor (Active) | List RMAs and item-level return statuses for own store |
| `POST` | `/vendor/returns/:returnId/decision` | Vendor (Own) | Authorize (`AUTHORIZED`, generates/issues `rma_code`) or reject (`REJECTED`) a `REQUESTED` return |
| `POST` | `/vendor/returns/:returnId/receive` | Vendor (Own) | Mark an `AUTHORIZED` return as physically `RECEIVED` |
| `POST` | `/vendor/returns/:returnId/inspect` | Vendor (Own) | Record physical return inspection (`INSPECTED_RESTOCKABLE` / `INSPECTED_NON_RESTOCKABLE`) |

### 2.5 Admin Governance (`/api/v1/admin`) — *Admin Role + Audit Logged*
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/admin/analytics` | `ADMIN_OPS` / `SUPER_ADMIN` | Marketplace-wide GMV, orders, vendor metrics |
| `GET` | `/admin/vendor-applications` | `ADMIN_OPS` / `SUPER_ADMIN` | List pending/reviewed vendor applications |
| `POST` | `/admin/vendor-applications/:id/approve` | `ADMIN_OPS` / `SUPER_ADMIN` | Approve application, activate `ACTIVE` store, add `VENDOR` (**preserving `CUSTOMER`**), write `audit_logs` |
| `POST` | `/admin/vendor-applications/:id/reject` | `ADMIN_OPS` / `SUPER_ADMIN` | Reject application with mandatory `review_notes`, write `audit_logs` |
| `GET` | `/admin/vendors/:storeId/status` | Admin Ops / Super | Inspect vendor store status |
| `PATCH` | `/admin/vendors/:storeId/status` | Super Admin | Suspend or reactivate vendor store |
| `GET` | `/admin/categories` | Admin Ops / Super | List marketplace categories (incl. inactive) |
| `POST` | `/admin/categories` | Admin Ops / Super | Create marketplace category |
| `PATCH` | `/admin/categories/:id` | Admin Ops / Super | Update, reorder, or deactivate category |
| `GET` | `/admin/products/:productId/moderate` | Admin Ops / Super | Inspect product moderation status |
| `PATCH` | `/admin/products/:productId/moderate` | Admin Ops / Super | Moderate/unpublish policy-violating product |
| `GET` | `/admin/orders` | Admin Ops / Super | Marketplace-wide order, `fulfillment_status`, `refund_status` (incl. `EXPIRED`, `CANCELLATION_PENDING`) & payment monitoring |
| `GET` | `/admin/reconciliation` | Admin Ops / Super | List `payment_reconciliation_records` (filterable by `status`, `issue_type`; includes `order_id`, `payment_id`, `refund_id`, `refund_attempt_id`, `outbox_event_id`, `stripe_event_id`, `resolution_outcome`) |
| `POST` | `/admin/reconciliation/:id/resolve` | Admin Ops / Super | Resolve `OPEN` reconciliation record under Lock Order #13 (`409 RECONCILIATION_ALREADY_RESOLVED` if not `OPEN`). For uncertain refunds (`REFUND_UNCERTAIN_RECONCILIATION`): mode **`REFUND_SUCCEEDED`** requires `provider_refund_id` (`re_...`, `409 DUPLICATE_PROVIDER_REFUND_ID` on collision) + `evidence_notes` and completes refund/aggregates/ledger (`EXPIRED` preserved); mode **`REFUND_NOT_CREATED`** requires `evidence_notes`, moves `refund_attempts -> FAILED`, `refunds -> FAILED`, `refund_requests -> FAILED`, and only then unlocks post-shipment retry/release |
| `GET` | `/admin/outbox-events` | Admin Ops / Super | List `outbox_events` (filterable by `status=FAILED_PERMANENTLY`) |
| `POST` | `/admin/outbox-events/:id/replay` | Admin Ops / Super | Replay non-refund `FAILED_PERMANENTLY` outbox event (`409` if not `FAILED_PERMANENTLY`, `CREATE_REFUND`, or linked to `OPEN` reconciliation—use `/admin/reconciliation/:id/resolve` + `/admin/refunds/:refundId/retry`; audit-logged) |
| `GET` | `/admin/webhook-events` | Admin Ops / Super | List `webhook_events` (filterable by `processing_status=FAILED_PERMANENTLY`) |
| `POST` | `/admin/webhook-events/:id/replay` | Admin Ops / Super | Replay `FAILED_PERMANENTLY` webhook inbox event (`409 INVALID_WEBHOOK_STATE` if not `FAILED_PERMANENTLY`; `409 PAYLOAD_SCRUBBED` if `payload_scrubbed_at IS NOT NULL`—resolve via Stripe API retrieval + `/reconciliation/:id/resolve`; audit-logged) |
| `GET` | `/admin/refund-requests` | Admin Ops / Super | List refund requests (`refund_requests` + `refunds` + `refund_attempts` + `payment_reconciliation_records`) |
| `POST` | `/admin/refund-requests/:id/decision` | Admin Ops / Super | Approve (`decision: 'APPROVE'`, requires physical return `RECEIVED`/inspected or `lost_in_transit_override` + `override_reason`; locks `orders -> payments -> vendor_orders -> order_items`, checks cumulative cap + `RECONCILIATION_REQUIRED` reserves, creates `refunds` + `refund_attempts #1` + `CREATE_REFUND` outbox) or reject (`decision: 'REJECT'`, `review_notes` required) |
| `POST` | `/admin/refunds/:refundId/retry` | Admin Ops / Super | Returns `202 Accepted` `{ refund_id, refund_attempt_id, attempt_number, status: 'PENDING' }`. Retries `FAILED` logical refund **only** when zero `OPEN` reconciliation / `UNCERTAIN_RECONCILIATION` / `RECONCILIATION_REQUIRED` exists (`409 UNRESOLVED_RECONCILIATION_EXISTS` / `409 REFUND_NOT_RETRYABLE`); locks full aggregate, blocks `409 ACTIVE_REFUND_REQUEST_EXISTS` if newer request exists, re-verifies `Remaining Refundable Qty` + shipping + suborder total + cumulative `payments.amount_minor` cap, restores `REFUND_PENDING` (or keeps `CANCELLATION_PENDING`/`EXPIRED + REFUND_PENDING`) + `REFUND_HOLD`, and inserts `refund_attempts #N+1` + new `CREATE_REFUND` outbox |
| `GET` | `/admin/ledger` | Admin Ops / Super | Marketplace-wide `vendor_ledger_entries` & simulated settlement controls |
| `POST` | `/admin/settlements/simulate` | Super Admin | Mark eligible vendor payable as `SETTLED_SIMULATED` (portfolio demo only) |
| `GET` | `/admin/tax-profiles` | Super Admin | List configurable demo GST tax profiles |
| `POST` | `/admin/tax-profiles` | Super Admin | Create configurable demo GST tax profile |
| `PATCH` | `/admin/tax-profiles/:id` | Super Admin | Update/deactivate configurable demo GST tax profile |
| `GET` | `/admin/users` | `ADMIN_OPS` / `SUPER_ADMIN` | List marketplace users, roles, and active status (never exposes `password_hash`) |
| `PATCH` | `/admin/users/:userId/status` | `ADMIN_OPS` / `SUPER_ADMIN` (`OD-11`) | Activate/deactivate ordinary `CUSTOMER`/`VENDOR` accounts (revokes all refresh tokens, writes `audit_logs`). **`ADMIN_OPS` cannot deactivate self, another `ADMIN_OPS`, or `SUPER_ADMIN`;** `SUPER_ADMIN` accounts are protected, no self-deactivation, and the **last active `SUPER_ADMIN`** cannot be deactivated |
| `GET` | `/admin/audit-logs` | `ADMIN_OPS` / `SUPER_ADMIN` | Query immutable administrative audit trail |
| `PATCH` | `/admin/users/:userId/roles` | `SUPER_ADMIN` only (`OD-11`) | Grant/revoke **`ADMIN_OPS`** role only (`user_roles`, writes `audit_logs`). **HTTP API never grants or revokes `SUPER_ADMIN`** (out-of-band operator bootstrap/recovery only) |

### 2.6 Webhooks & Health
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/webhooks/stripe` | Stripe Signature | Raw-body verified (`400` on invalid `Stripe-Signature` or unexpected `livemode`), idempotent payment (`payment_intent.succeeded`/`payment_failed`/`canceled`) & refund (`charge.refunded`, `refund.created`/`updated`/`failed` matched by `provider_refund_id` or `metadata.refund_attempt_id`, auto-closing `UNCERTAIN_RECONCILIATION` / `OPEN` reconciliation on confirmed success) sync (`200 OK` after inbox commit) |
| `GET` | `/health/live` | Public | Process liveness check (`200 OK`) |
| `GET` | `/health/ready` | Public | Critical PostgreSQL readiness (`503` if down); Redis reported as optional (`degraded` if down) |
