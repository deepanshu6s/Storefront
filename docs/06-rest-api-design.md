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
| `POST` | `/auth/register` | Public | Register customer account |
| `POST` | `/auth/login` | Public | Authenticate & issue session/tokens |
| `POST` | `/auth/logout` | Authenticated + CSRF | Revoke current refresh token family |
| `POST` | `/auth/logout-all` | Authenticated + CSRF | Revoke all active sessions/refresh tokens for user |
| `POST` | `/auth/refresh` | Refresh Cookie + CSRF | Rotate refresh token & issue new access token |
| `GET` | `/me` | Authenticated | Get current user profile & `roles[]` |
| `PATCH` | `/me` | Authenticated | Update profile name/password |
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
| `POST` | `/checkout` | Customer (incl. Vendor-as-Customer) | Atomic stock reservation + Order + Tax Snapshot + Outbox (`Idempotency-Key` required); **always returns `202 Accepted`** `{ order_id, payment_id, status: 'INITIALIZING', expires_at }` (including idempotent replay) |
| `GET` | `/orders` | Customer | List customer's own orders |
| `GET` | `/orders/:orderId` | Customer (`orders.customer_id === req.user.id`) | Full order + vendor suborders (`fulfillment_status` & `refund_status` separated, incl. `EXPIRED` + `REFUND_PENDING`) + demo tax + payment/refund status |
| `GET` | `/orders/:orderId/payment-session` | Customer (`orders.customer_id === req.user.id`) | Poll/retrieve `payments.status` & `client_secret` via `PaymentProvider.retrievePaymentIntent()`; returns `409 PAYMENT_SESSION_EXPIRED` if order not `PENDING_PAYMENT`, `cancel_requested_at IS NOT NULL`, or reservation expired |
| `POST` | `/orders/:orderId/retry-payment` | Customer (`orders.customer_id === req.user.id`) | Create replacement PaymentIntent only when `orders.status='PENDING_PAYMENT'`, reservation is active, and prior intent is `CANCELED` |
| `POST` | `/orders/:orderId/vendor-orders/:voId/cancel` | Customer (`orders.customer_id === req.user.id`) | Cancel unshipped suborder (`CANCELLATION_PENDING` + refund outbox) |
| `POST` | `/orders/:orderId/vendor-orders/:voId/refund-request` | Customer (`orders.customer_id === req.user.id`) | Request item-level post-shipment/delivery refund (`items: [{ order_item_id, quantity, reason_code }]`, plus `return_requests` if physical return) |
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
| `PATCH` | `/vendor/orders/:voId/fulfillment` | Vendor (Own) | Transition `fulfillment_status` (`PAID -> PROCESSING -> SHIPPED -> DELIVERED`) |
| `GET` | `/vendor/analytics` | Vendor (Active) | Store revenue, order counts, top SKUs |
| `GET` | `/vendor/ledger` | Vendor (Active) | View own `vendor_ledger_entries`, net payable, & simulated settlement history |
| `GET` | `/vendor/returns` | Vendor (Active) | List RMAs and item-level return statuses for own store |
| `POST` | `/vendor/returns/:returnId/decision` | Vendor (Own) | Authorize (`AUTHORIZED`, issues RMA) or reject (`REJECTED`) a `REQUESTED` return |
| `POST` | `/vendor/returns/:returnId/receive` | Vendor (Own) | Mark an `AUTHORIZED` return as physically `RECEIVED` |
| `POST` | `/vendor/returns/:returnId/inspect` | Vendor (Own) | Record physical return inspection (`INSPECTED_RESTOCKABLE` / `INSPECTED_NON_RESTOCKABLE`) |

### 2.5 Admin Governance (`/api/v1/admin`) — *Admin Role + Audit Logged*
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/admin/analytics` | Admin | Marketplace-wide GMV, orders, vendor metrics |
| `GET` | `/admin/vendor-applications` | Admin | List pending/reviewed vendor applications |
| `POST` | `/admin/vendor-applications/:id/approve` | Admin | Approve application & activate store |
| `POST` | `/admin/vendor-applications/:id/reject` | Admin | Reject application with reason |
| `GET` | `/admin/vendors/:storeId/status` | Admin Ops / Super | Inspect vendor store status |
| `PATCH` | `/admin/vendors/:storeId/status` | Super Admin | Suspend or reactivate vendor store |
| `GET` | `/admin/categories` | Admin Ops / Super | List marketplace categories (incl. inactive) |
| `POST` | `/admin/categories` | Admin Ops / Super | Create marketplace category |
| `PATCH` | `/admin/categories/:id` | Admin Ops / Super | Update, reorder, or deactivate category |
| `GET` | `/admin/products/:productId/moderate` | Admin Ops / Super | Inspect product moderation status |
| `PATCH` | `/admin/products/:productId/moderate` | Admin Ops / Super | Moderate/unpublish policy-violating product |
| `GET` | `/admin/orders` | Admin Ops / Super | Marketplace-wide order, `fulfillment_status`, `refund_status` & payment monitoring |
| `GET` | `/admin/reconciliation` | Admin Ops / Super | List `payment_reconciliation_records` (e.g., late-webhook stock conflicts, expired 24h unknown IDs) |
| `POST` | `/admin/reconciliation/:id/resolve` | Admin Ops / Super | Resolve reconciliation anomaly (after controlled provider investigation) |
| `GET` | `/admin/outbox-events` | Admin Ops / Super | List `outbox_events` (filterable by `status=FAILED_PERMANENTLY`) |
| `POST` | `/admin/outbox-events/:id/replay` | Admin Ops / Super | Replay `FAILED_PERMANENTLY` outbox event (`409` if not `FAILED_PERMANENTLY`; audit-logged) |
| `GET` | `/admin/webhook-events` | Admin Ops / Super | List `webhook_events` (filterable by `processing_status=FAILED_PERMANENTLY`) |
| `POST` | `/admin/webhook-events/:id/replay` | Admin Ops / Super | Replay `FAILED_PERMANENTLY` webhook inbox event (`409 INVALID_WEBHOOK_STATE` if not `FAILED_PERMANENTLY`; `409 PAYLOAD_SCRUBBED` if `payload_scrubbed_at IS NOT NULL`—resolve via Stripe API retrieval + `/reconciliation/:id/resolve`; audit-logged) |
| `GET` | `/admin/refund-requests` | Admin Ops / Super | List refund requests (`refund_requests` + `refunds` + `refund_attempts`) |
| `POST` | `/admin/refund-requests/:id/decision` | Admin Ops / Super | Approve (creates `refunds` + `refund_attempts #1` + `CREATE_REFUND` outbox) or reject (`review_notes` required) |
| `POST` | `/admin/refunds/:refundId/retry` | Admin Ops / Super | Admin-authorized retry of `FAILED` logical refund after reconciliation; locks `payments` (cumulative cap), inserts `refund_attempts #N+1` + new `CREATE_REFUND` outbox |
| `GET` | `/admin/ledger` | Admin Ops / Super | Marketplace-wide `vendor_ledger_entries` & simulated settlement controls |
| `POST` | `/admin/settlements/simulate` | Super Admin | Mark eligible vendor payable as `SETTLED_SIMULATED` (portfolio demo only) |
| `GET` | `/admin/tax-profiles` | Super Admin | List configurable demo GST tax profiles |
| `POST` | `/admin/tax-profiles` | Super Admin | Create configurable demo GST tax profile |
| `PATCH` | `/admin/tax-profiles/:id` | Super Admin | Update/deactivate configurable demo GST tax profile |
| `GET` | `/admin/users` | Admin | List marketplace users, roles, and active status |
| `PATCH` | `/admin/users/:userId/status` | Admin | Activate or deactivate user account (revokes all refresh tokens) |
| `GET` | `/admin/audit-logs` | Admin | Query immutable administrative audit trail |
| `PATCH` | `/admin/users/:userId/roles` | Super Admin | Grant/revoke `ADMIN_OPS` role (`user_roles`) |

### 2.6 Webhooks & Health
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/v1/webhooks/stripe` | Stripe Signature | Raw-body verified, idempotent payment & refund sync |
| `GET` | `/health/live` | Public | Process liveness check (`200 OK`) |
| `GET` | `/health/ready` | Public | Critical PostgreSQL readiness (`503` if down); Redis reported as optional (`degraded` if down) |
