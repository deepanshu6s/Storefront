# User Journeys and Permissions: Storefront — Inventory Platform

**Document ID:** `DOC-02`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

---

## 1. User Journeys

### 1.1 Customer Journey: Discovery to Multi-Vendor Order & Refund
1. **Browse & Search:** Guest/Customer visits homepage, filters by category/price/vendor, or searches keywords (served via Redis cache-aside).
2. **Inspect Product:** Opens product detail page (`/products/:slug`), inspects vendor store badge, selects variant (e.g., Size M / Ocean Blue), sees currently listed availability estimate (`In Stock`, `Low Stock (3 left)`, or `Out of Stock`; confirmed availability is enforced atomically at checkout).
3. **Cart Management:** Adds Item A (Vendor 1) and Item B (Vendor 2) to cart. Cart UI groups items by vendor and shows subtotal.
4. **Checkout Initiation:** Customer selects/creates a saved shipping address and clicks **Proceed to Payment**.
   - Backend starts a short PostgreSQL transaction, locks target inventory rows in deterministic order (`ORDER BY variant_id ASC FOR UPDATE`), verifies `available >= qty`, creates parent `orders` + `vendor_orders` + `order_items` (with demo tax snapshots), increments `inventory.reserved`, inserts `stock_reservations` (15-min TTL) referencing `orders.id`, creates `payments` (`INITIALIZING`) + `outbox_events`, and commits.
   - Outside the DB transaction, the outbox worker (or async initializer) calls the `PaymentProvider` (`StripePaymentAdapter` in test mode) with a stable idempotency key to create a Stripe `PaymentIntent` and returns `client_secret`.
5. **Payment & Confirmation:** Customer completes Stripe Elements test-card payment. If a card attempt fails, the `PaymentIntent` remains in `requires_payment_method` and the customer can retry while the reservation is active. Browser shows a "Confirming payment..." state and polls/waits for server-verified order status (`PAID`), driven by the `payment_intent.succeeded` webhook.
6. **Order Tracking & Cancellation:** Customer views order history, sees Vendor 1 (`SHIPPED` with tracking) and Vendor 2 (`PROCESSING`), and optionally requests cancellation/refund on an unshipped suborder.

### 1.2 Vendor Journey: Onboarding to Fulfillment
1. **Application:** Registered `CUSTOMER` submits a vendor application (proposed store name, business details, origin state, description). Status: `PENDING`.
2. **Approval & Store Setup:** Admin approves application $\rightarrow$ `VENDOR` role is added in `user_roles` (**`CUSTOMER` role remains intact**) and `stores` record is created/activated (`ACTIVE`). Vendor uploads store logo/banner to S3 via presigned URL.
3. **Catalog & Inventory:** Vendor creates products, adds variants with unique SKUs and INR paise prices, uploads product images, and records initial stock (`RESTOCK` movement).
4. **Operations:** Vendor monitors low-stock dashboard, records manual adjustments (`DAMAGE`, `CORRECTION`) with notes, and views incoming `vendor_orders` (only their own items, resolved via authenticated `user_id` $\rightarrow$ `stores.owner_user_id`, never trusting a request-body `store_id`).
5. **Fulfillment:** Vendor transitions suborder `fulfillment_status`: `PAID` $\rightarrow$ `PROCESSING` $\rightarrow$ `SHIPPED` (with carrier/tracking) $\rightarrow$ `DELIVERED` (independent of `refund_status` so partial refunds never erase fulfillment history).

> **Multi-Role Principle:** Approving a vendor **adds** `VENDOR` to `user_roles` without removing `CUSTOMER`. A vendor continues to shop, manage addresses, place orders, and request cancellations/refunds as a customer while independently operating their single owned store.

### 1.3 Admin Journey: Governance & Moderation
1. **Vendor Review:** Admin opens Vendor Applications queue, inspects applicant details, and approves or rejects (logged in `audit_logs`).
2. **Catalog & Category Management:** Admin creates/updates categories and moderates flagged products (unpublishing violating listings).
3. **Order & Refund Oversight:** Admin monitors cross-vendor orders, inspects payment/webhook anomalies, and approves/rejects escalated refund requests (triggering Stripe `Refund` API).
4. **Audit Review:** Admin queries immutable `audit_logs` filtered by actor, action, target entity, and date range.

---

## 2. Permission Matrix

Legend: **Yes** = Allowed | **Own** = Allowed only for resources owned by the actor's user/store | **No** = Forbidden (`403 Forbidden`) | **Unauth** = `401 Unauthorized`

| Resource / Action | Guest | Customer | Vendor | Admin (Ops) | Super Admin |
|---|---|---|---|---|---|
| Browse active catalog / vendor storefronts | Yes | Yes | Yes | Yes | Yes |
| Manage own profile, sessions & saved addresses | Unauth | Own | Own | Own | Own |
| Log out current session (`POST /auth/logout`) | Cookie+CSRF* | Own | Own | Own | Own |
| Manage shopping cart & checkout | Unauth | Own | Own | No* | No* |
| View own orders & request cancellation/refund | Unauth | Own | Own | Yes (Read) | Yes |
| Submit vendor application | Unauth | Yes (Non-Vendor) | No** | No | No |
| Manage store profile & branding | Unauth | No | Own | Read | Yes (Suspend/Reactivate) |
| Create / edit / archive products & SKUs | Unauth | No | Own | Moderate | Moderate |
| View / adjust inventory & movements | Unauth | No | Own | Read | Read |
| View & fulfill vendor suborders | Unauth | No | Own | Read | Read |
| Approve / reject vendor applications | Unauth | No | No | Yes | Yes |
| Suspend / reactivate vendor stores | Unauth | No | No | No | Yes |
| Manage marketplace categories | Unauth | No | No | Yes | Yes |
| Issue Stripe refunds | Unauth | No | No | Yes (Approval) | Yes |
| Replay dead-letter webhook/outbox events | Unauth | No | No | Yes | Yes |
| Manage admin roles (`ADMIN_OPS` only) / tax profiles / simulated settlements | Unauth | No | No | No | Yes |
| Grant or revoke `SUPER_ADMIN` role via HTTP API | No | No | No | No | No** |
| Deactivate ordinary `CUSTOMER` / `VENDOR` accounts | Unauth | No | No | Yes | Yes |
| Deactivate `ADMIN_OPS` / `SUPER_ADMIN` or self | Unauth | No | No | No | Protected*** |
| View audit logs | Unauth | No | No | Yes | Yes |

*\*`POST /api/v1/auth/logout` works even when the 15m access JWT has expired, provided the caller presents a valid refresh cookie, matching `X-CSRF-Token`, and allowlisted `Origin`/`Referer` (`OD-12`).*

*\*\*Initial release enforces 1 owned store per vendor account (`stores.owner_user_id UNIQUE`). The application API **never** grants or revokes `SUPER_ADMIN`; provisioning/recovery uses a controlled out-of-band operator procedure (`OD-11`).*

*\*\*\*No admin may self-deactivate or self-demote via ordinary admin endpoints; the **last active `SUPER_ADMIN`** can never be deactivated or removed (`OD-11`).*

---

## 3. Admin Privilege Boundaries

Per brief requirement: *"Do not assume that every administrative operation should automatically be available to every admin user without considering permission boundaries."*

We define two administrative tiers (or scoped permission flags on `admin` users) per **`OD-11`**:
1. **Marketplace Moderator / Support Admin (`ADMIN_OPS`):** Can review vendor applications, moderate products, manage categories, view orders/payments, process standard refund reviews, and activate/deactivate **ordinary `CUSTOMER` and `VENDOR` accounts only**. Cannot deactivate itself, another `ADMIN_OPS`, or a `SUPER_ADMIN`; cannot grant or revoke administrative roles; cannot suspend/reactivate vendor stores; cannot alter platform fee/tax configuration.
2. **Super Admin (`SUPER_ADMIN`):** Full governance including granting/revoking **`ADMIN_OPS`** only, suspending/reactivating vendors, and modifying marketplace-wide settings. **Cannot** grant/revoke `SUPER_ADMIN` via the HTTP API, cannot self-deactivate or self-demote through ordinary admin endpoints, and cannot deactivate/remove the **last active `SUPER_ADMIN`**.

**Controlled `SUPER_ADMIN` Bootstrap & Recovery Procedure (`OD-11`, `R-13`):**
1. **No Public API:** No HTTP endpoint may grant or revoke `SUPER_ADMIN`.
2. **Restricted Execution:** Initial provisioning and emergency recovery execute out-of-band by an authorized operator via a controlled CLI/SQL procedure using **`MIGRATION_DATABASE_URL`** (`migrator` executing `SET ROLE storefront_owner`) — **never** `app_user` and never storing privileged credentials in source code.
3. **Uncontrolled-Account Guard:** The procedure asserts the expected current active `SUPER_ADMIN` count (e.g., `0` for initial bootstrap; explicit `--expected-count` / approval token for recovery) inside a transaction to prevent creating multiple uncontrolled `SUPER_ADMIN` accounts.
4. **Traceable Audit Attribution (M5 Prerequisite):** Phase 1 `audit_logs` currently has nullable `actor_id` (FK to `users`) and free-form `actor_role`, with no structured `actor_type`, `operator_identifier`, `authorized_by`, or `reason` columns. Before M5 implementation, extend `audit_logs` additively (see `DOC-05` §3.6) so every `OUT_OF_BAND_OPERATOR` event records **who authorized**, **who performed**, and **why**, within the same transaction.

All admin mutations execute inside PostgreSQL transactions and write an immutable record to `audit_logs` (`actor_id`, `actor_role`, `action`, `entity_type`, `entity_id`, `before_state`, `after_state`, `ip_address`, `created_at`). *(Admin accounts should not place orders as customers; separate customer accounts are used for purchasing.)*

---

## 4. Negative Authorization Scenarios (Mandatory Test Cases)

1. **Cross-Vendor Product Mutation:** Vendor A attempts `PATCH /api/v1/vendor/products/:vendorBProductId` $\rightarrow$ `403 Forbidden` (or `404` if existence is masked; policy: `403` for authenticated wrong-owner or `404`—must be consistent and never mutate).
2. **Cross-Vendor Order Leakage:** Vendor A requests `GET /api/v1/vendor/orders/:vendorBSuborderId` $\rightarrow$ `403 Forbidden`; list endpoint filters strictly by `store_id` derived from authenticated `req.user.id` (`stores.owner_user_id`), never from request body/query `store_id`.
3. **Cross-Vendor Inventory Adjustment:** Vendor A posts stock adjustment for Vendor B's `variant_id` $\rightarrow$ `403 Forbidden`.
4. **Customer Privilege Escalation:** Customer calls `POST /api/v1/admin/vendor-applications/:id/approve` or `POST /api/v1/vendor/products` $\rightarrow$ `403 Forbidden`.
5. **Public Admin Role Registration:** Unauthenticated caller includes `role: "SUPER_ADMIN"` or `roles: ["ADMIN_OPS"]` in `POST /api/v1/auth/register` $\rightarrow$ rejected (`400 Bad Request`) or ignored; registration strictly assigns `CUSTOMER` only.
6. **Unapproved/Suspended Vendor Access:** Vendor with `PENDING` or `SUSPENDED` store attempts to publish products or fulfill orders $\rightarrow$ `403 Forbidden`.
7. **Customer Cross-Account Order Access:** Customer A requests `GET /api/v1/orders/:customerBOrderId` $\rightarrow$ `403 Forbidden`.
8. **Unauthenticated Protected Access:** Guest calls any `/cart`, `/checkout`, `/orders`, `/vendor/*`, or `/admin/*` route $\rightarrow$ `401 Unauthorized`.
9. **`ADMIN_OPS` Targeting Admin or Self:** `ADMIN_OPS` calls `PATCH /api/v1/admin/users/:targetId/status` targeting itself, another `ADMIN_OPS`, or a `SUPER_ADMIN`, or calls `PATCH /api/v1/admin/users/:targetId/roles` $\rightarrow$ `403 Forbidden`.
10. **API `SUPER_ADMIN` Grant/Revoke Attempt:** Even a `SUPER_ADMIN` attempts to grant/revoke `SUPER_ADMIN` via `PATCH /api/v1/admin/users/:targetId/roles` $\rightarrow$ `400`/`403` rejected.
11. **Last Active `SUPER_ADMIN` & Self-Deactivation:** Attempt to deactivate the last active `SUPER_ADMIN` or self-deactivate via ordinary admin endpoints $\rightarrow$ `403`/`409` rejected with zero DB change.
