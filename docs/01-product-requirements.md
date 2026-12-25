# Product Requirements Document (PRD): Storefront — Inventory Platform

**Document ID:** `DOC-01`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

---

## 1. Product Purpose

Storefront is a multi-vendor e-commerce marketplace and inventory operations platform. It solves two core problems simultaneously:
1. **Unified Customer Commerce:** Customers discover products across independent vendors, combine items from multiple stores into a single cart, pay once via Stripe, and track per-vendor fulfillment from one coherent order view.
2. **Concurrent-Safe Vendor Inventory & Operations:** Vendors independently manage their store branding, catalog, variants, SKUs, stock levels, adjustments, and suborder fulfillment—backed by ACID inventory reservations that prevent overselling under concurrent load.

---

## 2. User Types

| Role | Description | Primary Interface |
|---|---|---|
| **Guest** | Unauthenticated visitor browsing catalog, categories, search, and vendor storefronts | Public Storefront |
| **Customer** | Registered buyer managing cart, addresses, multi-vendor INR checkout, orders, and cancellation/refund requests | Customer Storefront & Account |
| **Vendor** | Approved independent merchant (retaining Customer capabilities) operating a single store, catalog, inventory, and suborder fulfillment | Vendor Operations Console |
| **Admin** | Platform operator governing vendor applications, user/vendor status, categories, moderation, refunds, and audit logs | Admin Governance Console |

*(Note: Sub-roles or scoped admin permissions are addressed in [02-user-journeys-and-permissions.md](02-user-journeys-and-permissions.md) and [11-open-decisions-and-risk-register.md](11-open-decisions-and-risk-register.md).)*

---

## 3. Functional Requirements

### 3.1 Customer Functionality (`FR-CUST`)
- **FR-CUST-01:** Register, log in, log out (including when the short-lived access JWT has expired, using valid refresh cookie + CSRF + `Origin` per `OD-12`), and manage profile details (name, email, single-factor password policy per NIST SP 800-63B-4 & `OD-09`: min 15 Unicode code points post-NFC, max 512 UTF-8 bytes, local blocklist, no composition rules, no silent truncation/trimming, `node:crypto` async `scrypt`).
- **FR-CUST-02:** Browse marketplace homepage, curated collections, categories, and individual vendor store pages.
- **FR-CUST-03:** Search products by keyword; filter by category, price range, vendor, availability; sort by relevance, price, newest.
- **FR-CUST-04:** View product detail page showing vendor attribution, variants (e.g., size/color/option), SKU, INR pricing, currently listed stock availability estimate (with confirmed availability enforced atomically at checkout), and CloudFront OAC / S3-hosted images.
- **FR-CUST-05:** Manage persistent shopping cart: add items (across multiple vendors), update quantities, remove items, view per-vendor grouping and totals.
- **FR-CUST-06:** Manage saved Indian delivery addresses (create, edit, delete, set default; state, state code, 6-digit PIN code, `IN`).
- **FR-CUST-07:** Execute multi-vendor INR checkout: validate stock, reserve inventory atomically, capture item/order demo tax snapshots, create parent order + vendor suborders, and pay via Stripe Test Mode (or retry failed card attempts within reservation window).
- **FR-CUST-08:** View order confirmation (driven by verified webhook/server payment state, not blind redirect trust), order history, and detailed order breakdown including per-vendor fulfillment status and tax breakdown.
- **FR-CUST-09:** Request order/suborder cancellation (pre-shipment) or item-level post-delivery return/refund request (`refund_request_items`, `return_request_items`) according to defined eligibility rules.

### 3.2 Vendor Functionality (`FR-VEND`)
- **FR-VEND-01:** Submit a vendor onboarding application (store name, description, business contact, origin state/code for demo tax context).
- **FR-VEND-02:** Once approved, manage store profile, slug, description, origin state/code, per-vendor flat shipping & optional free-shipping threshold (paise), and branding assets (logo/banner via S3).
- **FR-VEND-03:** Create, edit, and archive products; assign categories; upload/reorder/delete product images (verified via S3 presigned keys).
- **FR-VEND-04:** Define product variants with vendor-unique SKUs, pricing (INR paise), demo tax classification, and per-variant inventory records.
- **FR-VEND-05:** View inventory levels (`on_hand`, `reserved`, `available`), configure low-stock thresholds, and view low-stock alerts.
- **FR-VEND-06:** Record explicit inventory adjustments (restock, damage, shrinkage, correction) with reason codes and immutable movement history.
- **FR-VEND-07:** View incoming vendor suborders (strictly isolated to own store), confirm/pack/ship items, enter tracking details, and update fulfillment statuses.
- **FR-VEND-08:** View vendor analytics dashboard and own auditable `vendor_ledger_entries` payable subledger (gross sales, commission, shipping allocation, refund/cancellation reversals, net vendor payable, simulated settlement history—explicitly distinguished from real bank transfers).

### 3.3 Admin Functionality (`FR-ADMIN`)
- **FR-ADMIN-01:** View marketplace-wide KPIs (GMV, active vendors, orders, payment health, low-stock anomalies).
- **FR-ADMIN-02:** Review pending vendor applications; approve or reject with recorded reason.
- **FR-ADMIN-03:** Suspend or reactivate existing vendors (`SUPER_ADMIN` only); manage ordinary `CUSTOMER`/`VENDOR` account statuses (`ADMIN_OPS` cannot deactivate self, peers, or `SUPER_ADMIN` per `OD-11`).
- **FR-ADMIN-04:** Create, edit, reorder, and deactivate hierarchical product categories.
- **FR-ADMIN-05:** View marketplace-wide products and moderate (flag/unpublish) policy-violating listings.
- **FR-ADMIN-06:** Monitor inventory movement logs and anomalous stock adjustments across vendors.
- **FR-ADMIN-07:** View cross-vendor parent orders, suborders, and Stripe payment/webhook states.
- **FR-ADMIN-08:** Review and approve/reject customer refund/dispute requests; trigger Stripe refunds.
- **FR-ADMIN-09:** Inspect immutable audit logs for all privileged administrative actions.

---

## 4. Non-Functional Requirements (`NFR`)

- **NFR-01 (Concurrency & Integrity):** Under simultaneous checkout attempts for the last $N$ units, total confirmed purchases must never exceed $N$ and `on_hand` / `available` must never become negative.
- **NFR-02 (Monetary Accuracy):** All monetary values stored as PostgreSQL `BIGINT` integer minor units (**INR paise**, `1 INR = 100 paise`) with `currency CHAR(3) = 'INR'`; zero floating-point arithmetic; customer-facing formatting via `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.
- **NFR-03 (Performance):** Catalog API endpoints cached in Redis must achieve **≥ 20% reduction** in average response time compared to a measured, reproducible PostgreSQL-only baseline.
- **NFR-04 (Security):** Backend-enforced RBAC + resource ownership checks; raw-body Stripe webhook verification; parameterized SQL; rate limiting; private S3 bucket; zero secrets in Git/images.
- **NFR-05 (Accessibility):** Customer storefront and operations consoles target **WCAG 2.2 AA** compliance (contrast, keyboard navigation, focus-not-obscured, semantic landmarks).
- **NFR-06 (Observability):** Structured JSON logging with correlation/request IDs; health check endpoints (`/health/live`, `/health/ready`).

---

## 5. Key Business Rules Summary

1. **Multi-Vendor Order Decomposition:** One Checkout $\rightarrow$ 1 `orders` (parent) + $K$ `vendor_orders` (one per distinct vendor in the cart) + $M$ `order_items`.
2. **Stock Accounting Invariant:** `available = on_hand - reserved`. Checkout reserves stock (`reserved += qty`); payment confirmation deducts `on_hand -= qty` and releases `reserved -= qty`; expiration/failure releases `reserved -= qty`.
3. **Server-Authoritative Pricing:** Cart/checkout totals are always recomputed server-side from current PostgreSQL product/variant prices.
4. **Vendor Isolation:** A vendor may only read/mutate their own `stores`, `products`, `product_variants`, `inventory`, and `vendor_orders`.
5. **Unapproved/Suspended Vendors:** Products belonging to non-active vendors are hidden from public catalog queries and blocked from checkout.

*(Full state machines and edge cases are detailed in [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md).)*

---

## 6. Out-of-Scope Features (Initial Release)

- Real-time WebSocket chat between customers and vendors.
- Multi-currency FX conversion or non-INR checkout (**INR-only**).
- Real vendor bank transfers, Stripe Connect payouts, or live commercial payment processing (portfolio test mode + simulated vendor payable ledger only).
- Statutory GST compliance, legally verified HSN/SAC rates, GSTR tax filing, or e-invoicing/IRN generation (configurable demo tax profiles only).
- Domestic Indian payment methods not supported on Stripe India accounts (e.g., domestic UPI/Netbanking assumptions).
- Vendor employee/team management (strictly 1 owned store per vendor account).
- Automated third-party shipping carrier rate calculation APIs (per-vendor flat shipping in paise).
- Native mobile apps (iOS/Android) and subscription/recurring billing.

---

## 7. Requirements Traceability Matrix

| Brief Requirement | PRD ID | System Module(s) | Planned Verification Evidence |
|---|---|---|---|
| Multi-vendor roles (Admin/Vendor/Customer) | FR-CUST, FR-VEND, FR-ADMIN | Auth, RBAC, Vendor, Admin | RBAC & cross-vendor isolation integration/security tests |
| PostgreSQL transactions & row-level locking | NFR-01 | Inventory, Checkout | Concurrency test suite (simultaneous last-unit checkouts) |
| Structured Node/Express REST API | FR-*, NFR-04 | All backend modules | Supertest API integration suite + OpenAPI spec |
| Stripe payment & idempotent webhooks | FR-CUST-07, FR-CUST-08 | Payments, Webhooks, Refunds | Stripe CLI / mock webhook signature, replay & failure tests |
| Redis catalog caching (≥20% improvement) | NFR-03 | Catalog, Redis Cache | Before/after k6/autocannon benchmark report (avg, p95, p99) |
| Docker dev/test/prod containers | — | DevOps | `docker compose` build & healthcheck verification |
| AWS EC2, RDS, S3 deployment | — | DevOps, Storage | Presigned S3 integration tests + AWS deployment runbook |
| GitHub Actions CI/CD | — | CI/CD | Green GitHub Actions workflow runs on `master` |
| *Seashell Garnet Afternoon* UI + WCAG 2.2 AA | NFR-05 | Frontend Design System | Contrast audit, keyboard nav checks, Playwright E2E |
