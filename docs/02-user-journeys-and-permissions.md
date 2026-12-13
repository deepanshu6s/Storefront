# User Journeys and Permissions: Storefront — Inventory Platform

**Document ID:** `DOC-02`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

---

## 1. User Journeys

### 1.1 Customer Journey: Discovery to Multi-Vendor Order & Refund
1. **Browse & Search:** Guest/Customer visits homepage, filters by category/price/vendor, or searches keywords (served via Redis cache-aside).
2. **Inspect Product:** Opens product detail page, inspects vendor store badge, selects variant (e.g., Size M / Ocean Blue), sees live availability (`In Stock`, `Low Stock (3 left)`, or `Out of Stock`).
3. **Cart Management:** Adds Item A (Vendor 1) and Item B (Vendor 2) to cart. Cart UI groups items by vendor and shows subtotal.
4. **Checkout Initiation:** Customer selects/creates a saved shipping address and clicks **Proceed to Payment**.
   - Backend starts a short PostgreSQL transaction, locks target inventory rows in deterministic order (`ORDER BY variant_id ASC`), verifies `available >= qty`, creates `stock_reservations` (with TTL), creates `order` + `vendor_orders`, and commits.
   - Outside the DB transaction, backend creates a Stripe `PaymentIntent` for the server-computed total and returns `client_secret`.
5. **Payment & Confirmation:** Customer completes Stripe Elements payment. Browser shows a "Confirming payment..." state and polls/waits for server-verified order status (`PAID`), which is driven by the `payment_intent.succeeded` webhook.
6. **Order Tracking & Cancellation:** Customer views order history, sees Vendor 1 (`SHIPPED` with tracking) and Vendor 2 (`PROCESSING`), and optionally requests cancellation/refund on an unshipped suborder.

### 1.2 Vendor Journey: Onboarding to Fulfillment
1. **Application:** Registered user submits a vendor application (proposed store name, business details, description). Status: `PENDING`.
2. **Approval & Store Setup:** Admin approves application $\rightarrow$ user gains `VENDOR` role and `stores` record becomes `ACTIVE`. Vendor uploads store logo/banner to S3 via presigned URL.
3. **Catalog & Inventory:** Vendor creates products, adds variants with unique SKUs, uploads product images, and records initial stock (`RESTOCK` movement).
4. **Operations:** Vendor monitors low-stock dashboard, records manual adjustments (`DAMAGE`, `CORRECTION`) with notes, and views incoming `vendor_orders` (only their own items).
5. **Fulfillment:** Vendor transitions suborder `PAID` $\rightarrow$ `PROCESSING` $\rightarrow$ `SHIPPED` (with carrier/tracking) $\rightarrow$ `DELIVERED`.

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
| Manage own profile & saved addresses | Unauth | Own | Own | Own | Own |
| Manage shopping cart & checkout | Unauth | Own | Own | No* | No* |
| View orders & request cancellation | Unauth | Own | No | Yes (Read) | Yes |
| Submit vendor application | Unauth | Yes | No | No | No |
| Manage store profile & branding | Unauth | No | Own | Read | Yes (Suspend) |
| Create / edit / archive products & SKUs | Unauth | No | Own | Moderate | Moderate |
| View / adjust inventory & movements | Unauth | No | Own | Read | Read |
| View & fulfill vendor suborders | Unauth | No | Own | Read | Read |
| Approve / reject / suspend vendors | Unauth | No | No | Yes | Yes |
| Manage marketplace categories | Unauth | No | No | Yes | Yes |
| Issue Stripe refunds | Unauth | No | No | Yes (Approval) | Yes |
| Manage admin roles / system settings | Unauth | No | No | No | Yes |
| View audit logs | Unauth | No | No | Yes | Yes |

*\*Admins should not place orders using privileged admin accounts; separate customer accounts are used for purchasing.*

---

## 3. Admin Privilege Boundaries

Per brief requirement: *"Do not assume that every administrative operation should automatically be available to every admin user without considering permission boundaries."*

We define two administrative tiers (or scoped permission flags on `admin` users):
1. **Marketplace Moderator / Support Admin (`ADMIN_OPS`):** Can review vendor applications, moderate products, manage categories, view orders/payments, and process standard refund reviews. Cannot create/demote other admins or alter platform fee configuration.
2. **Super Admin (`SUPER_ADMIN`):** Full governance including granting/revoking `ADMIN_OPS` permissions, suspending high-volume vendors, and modifying marketplace-wide settings.

All admin mutations write an immutable record to `audit_logs` (`actor_id`, `action`, `entity_type`, `entity_id`, `before_state`, `after_state`, `ip_address`, `created_at`).

---

## 4. Negative Authorization Scenarios (Mandatory Test Cases)

1. **Cross-Vendor Product Mutation:** Vendor A attempts `PATCH /api/v1/vendor/products/:vendorBProductId` $\rightarrow$ `403 Forbidden` (or `404` if existence is masked; policy: `403` for authenticated wrong-owner or `404`—must be consistent and never mutate).
2. **Cross-Vendor Order Leakage:** Vendor A requests `GET /api/v1/vendor/orders/:vendorBSuborderId` $\rightarrow$ `403 Forbidden`; list endpoint filters strictly by `store_id = req.user.storeId`.
3. **Cross-Vendor Inventory Adjustment:** Vendor A posts stock adjustment for Vendor B's `variant_id` $\rightarrow$ `403 Forbidden`.
4. **Customer Privilege Escalation:** Customer calls `POST /api/v1/admin/vendors/:id/approve` or `POST /api/v1/vendor/products` $\rightarrow$ `403 Forbidden`.
5. **Unapproved/Suspended Vendor Access:** Vendor with `PENDING` or `SUSPENDED` store attempts to publish products or fulfill orders $\rightarrow$ `403 Forbidden`.
6. **Customer Cross-Account Order Access:** Customer A requests `GET /api/v1/orders/:customerBOrderId` $\rightarrow$ `403 Forbidden`.
7. **Unauthenticated Protected Access:** Guest calls any `/cart`, `/checkout`, `/orders`, `/vendor/*`, or `/admin/*` route $\rightarrow$ `401 Unauthorized`.
