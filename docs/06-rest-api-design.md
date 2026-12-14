# REST API Design: Storefront — Inventory Platform

**Document ID:** `DOC-06`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Refined Blueprint

---

## 1. API Conventions

- **Base Path:** `/api/v1` (strictly separated from frontend browser routes `/`, `/products/:slug`, `/categories/:slug`, `/stores/:slug`, `/cart`, `/checkout`, `/vendor/*`, `/admin/*` defined in `DOC-08`).
- **Content-Type & Raw-Body Middleware Order:** `application/json` for all routes except `POST /api/v1/webhooks/stripe`, which **must be mounted before `express.json()`** using `express.raw({ type: 'application/json' })` so `stripe.webhooks.constructEvent()` receives the exact unparsed request buffer.
- **Validation:** Every request (`params`, `query`, `body`) is validated with Zod schemas before reaching controllers.
- **Monetary Representation (`OD-08`):** All API request/response monetary fields use integer **INR paise** (`*_minor` fields, `1 INR = 100 paise`) with `"currency": "INR"`. Never accept or return floating-point currency amounts.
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
- `POST /api/v1/checkout` requires an `Idempotency-Key` header (UUID) stored on `orders.idempotency_key` to prevent duplicate orders/reservations on network retries.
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
| `GET / DELETE` | `/me/sessions/:sessionId?` | Authenticated | List active sessions / revoke specific device session |
| `GET/POST/PATCH/DELETE` | `/me/addresses/:id?` | Customer / Vendor | Manage saved delivery addresses |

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
| `POST` | `/checkout` | Customer / Vendor | Atomic stock reservation + Order + Tax Snapshot + Outbox (`Idempotency-Key` required) |
| `GET` | `/orders` | Customer / Vendor | List customer's own orders |
| `GET` | `/orders/:orderId` | Customer / Vendor (Own) | Full order + vendor suborders + demo tax breakdown + payment status |
| `GET` | `/orders/:orderId/payment-session` | Customer / Vendor (Own) | Poll/retrieve `client_secret` (via `PaymentProvider.retrievePaymentIntent()`) & `payments.status` from outbox initialization |
| `POST` | `/orders/:orderId/retry-payment` | Customer / Vendor (Own) | Create replacement PaymentIntent only when `orders.status='PENDING_PAYMENT'`, reservation is active, and prior intent is `CANCELED` |
| `POST` | `/orders/:orderId/vendor-orders/:voId/cancel` | Customer / Vendor (Own) | Cancel unshipped suborder & trigger refund |
| `POST` | `/orders/:orderId/vendor-orders/:voId/refund-request` | Customer / Vendor (Own) | Request post-shipment/delivery refund (and `return_requests` if physical return) |

### 2.4 Vendor Operations (`/api/v1/vendor`) — *Vendor Role + Store Ownership Enforced*
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/vendor/applications` | Customer | Submit vendor onboarding application |
| `GET` | `/vendor/applications/me` | Authenticated | Check own application status |
| `GET / PATCH` | `/vendor/store` | Vendor (Active) | View/update own store profile (verifies `logo_s3_key`/`banner_s3_key` via `HeadObject` + magic bytes) |
| `POST` | `/vendor/uploads/presign` | Vendor (Active) | Get direct-to-S3 presigned PUT URL (requires `mimeType` & `fileSizeBytes <= 5 MB`; signed `ContentLength` + `ContentType`) |
| `GET / POST` | `/vendor/products` | Vendor (Active) | List own products / create product |
| `PATCH / DELETE` | `/vendor/products/:productId` | Vendor (Own) | Edit or archive own product |
| `POST` | `/vendor/products/:productId/images` | Vendor (Own) | Verify uploaded S3 key (`stores/{storeId}/`, `HeadObject` <= 5 MB, magic bytes; deletes S3 object on failure) & attach `product_images` |
| `PATCH / DELETE` | `/vendor/products/:productId/images/:imageId` | Vendor (Own) | Reorder / set primary / delete product image |
| `POST / PATCH` | `/vendor/products/:productId/variants/:variantId?` | Vendor (Own) | Manage variants, SKUs, INR paise prices & tax profile |
| `GET` | `/vendor/inventory` | Vendor (Active) | List inventory levels & low-stock flags |
| `POST` | `/vendor/inventory/:variantId/adjust` | Vendor (Own) | Record stock adjustment + movement reason |
| `GET` | `/vendor/inventory/:variantId/movements` | Vendor (Own) | View immutable movement history |
| `GET` | `/vendor/orders` | Vendor (Active) | List incoming `vendor_orders` for own store |
| `GET` | `/vendor/orders/:voId` | Vendor (Own) | View single `vendor_order` details |
| `PATCH` | `/vendor/orders/:voId/fulfillment` | Vendor (Own) | Transition `PAID -> PROCESSING -> SHIPPED -> DELIVERED` |
| `GET` | `/vendor/analytics` | Vendor (Active) | Store revenue, order counts, top SKUs |
| `GET` | `/vendor/ledger` | Vendor (Active) | View own `vendor_ledger_entries`, net payable, & simulated settlement history |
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
| `GET / PATCH` | `/admin/vendors/:storeId/status` | Admin | Suspend or reactivate vendor store |
| `GET / POST / PATCH` | `/admin/categories/:id?` | Admin | Manage marketplace categories |
| `GET / PATCH` | `/admin/products/:productId/moderate` | Admin | Moderate/unpublish policy-violating products |
| `GET` | `/admin/orders` | Admin | Marketplace-wide order & payment monitoring |
| `GET` | `/admin/reconciliation` | Admin | List `payment_reconciliation_records` (e.g., late-webhook stock conflicts) |
| `POST` | `/admin/reconciliation/:id/resolve` | Admin | Resolve reconciliation anomaly (e.g., trigger/record refund) |
| `GET` | `/admin/refund-requests` | Admin | List refund requests |
| `POST` | `/admin/refund-requests/:id/decision` | Admin | Approve (triggers `PaymentProvider.createRefund`) or reject (`review_notes` required) |
| `GET` | `/admin/ledger` | Admin | Marketplace-wide `vendor_ledger_entries` & simulated settlement controls |
| `POST` | `/admin/settlements/simulate` | Admin | Mark eligible vendor payable as `SETTLED_SIMULATED` (portfolio demo only) |
| `GET / POST / PATCH` | `/admin/tax-profiles/:id?` | Admin | Manage configurable demo GST tax profiles |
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
