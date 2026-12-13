# REST API Design: Storefront — Inventory Platform

**Document ID:** `DOC-06`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

---

## 1. API Conventions

- **Base Path:** `/api/v1`
- **Content-Type:** `application/json` (except `POST /api/v1/webhooks/stripe` which requires `application/json` **raw buffer** via `express.raw({ type: 'application/json' })`).
- **Validation:** Every request (`params`, `query`, `body`) is validated with Zod schemas before reaching controllers.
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
| `POST` | `/auth/logout` | Authenticated | Revoke session/refresh token |
| `POST` | `/auth/refresh` | Cookie/Token | Rotate access token |
| `GET` | `/me` | Authenticated | Get current user profile & role |
| `PATCH` | `/me` | Authenticated | Update profile name/password |
| `GET/POST/PATCH/DELETE` | `/me/addresses/:id?` | Customer | Manage saved delivery addresses |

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
| `GET` | `/cart` | Customer | Fetch cart grouped by vendor + server-computed totals |
| `POST` | `/cart/items` | Customer | Add variant & quantity to cart |
| `PATCH` | `/cart/items/:itemId` | Customer | Update item quantity |
| `DELETE` | `/cart/items/:itemId` | Customer | Remove item from cart |
| `POST` | `/checkout` | Customer | Atomic stock reservation + Order + Stripe PaymentIntent (`Idempotency-Key` required) |
| `GET` | `/orders` | Customer | List customer's orders |
| `GET` | `/orders/:orderId` | Customer (Own) | Full order + vendor suborders + payment status |
| `POST` | `/orders/:orderId/vendor-orders/:voId/cancel` | Customer (Own) | Cancel unshipped suborder |
| `POST` | `/orders/:orderId/vendor-orders/:voId/refund-request` | Customer (Own) | Request post-delivery refund |

### 2.4 Vendor Operations (`/api/v1/vendor`) — *Vendor Role + Store Ownership Enforced*
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/vendor/applications` | Customer | Submit vendor onboarding application |
| `GET` | `/vendor/applications/me` | Authenticated | Check own application status |
| `GET / PATCH` | `/vendor/store` | Vendor (Active) | View/update own store profile |
| `POST` | `/vendor/uploads/presign` | Vendor (Active) | Get S3 presigned upload URL (MIME & size validated) |
| `GET / POST` | `/vendor/products` | Vendor (Active) | List own products / create product |
| `PATCH / DELETE` | `/vendor/products/:productId` | Vendor (Own) | Edit or archive own product |
| `POST / PATCH` | `/vendor/products/:productId/variants/:variantId?` | Vendor (Own) | Manage variants & SKUs |
| `GET` | `/vendor/inventory` | Vendor (Active) | List inventory levels & low-stock flags |
| `POST` | `/vendor/inventory/:variantId/adjust` | Vendor (Own) | Record stock adjustment + movement reason |
| `GET` | `/vendor/inventory/:variantId/movements` | Vendor (Own) | View immutable movement history |
| `GET` | `/vendor/orders` | Vendor (Active) | List incoming `vendor_orders` for own store |
| `GET` | `/vendor/orders/:voId` | Vendor (Own) | View single `vendor_order` details |
| `PATCH` | `/vendor/orders/:voId/fulfillment` | Vendor (Own) | Transition `PAID -> PROCESSING -> SHIPPED -> DELIVERED` |
| `GET` | `/vendor/analytics` | Vendor (Active) | Store revenue, order counts, top SKUs |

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
| `GET` | `/admin/refunds` | Admin | List refund requests |
| `POST` | `/admin/refunds/:refundId/decision` | Admin | Approve (triggers Stripe refund) or reject refund |
| `GET` | `/admin/audit-logs` | Admin | Query immutable administrative audit trail |
| `PATCH` | `/admin/users/:userId/role` | Super Admin | Manage admin/user permissions |

### 2.6 Webhooks & Health
| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/webhooks/stripe` | Stripe Signature | Raw-body verified, idempotent payment & refund sync |
| `GET` | `/health/live` | Public | Process liveness check |
| `GET` | `/health/ready` | Public | PostgreSQL + Redis connectivity check |
