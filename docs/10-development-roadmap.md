# Development Roadmap: Storefront — Inventory Platform

**Document ID:** `DOC-10`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

---

## Roadmap Overview

Each phase is a self-contained engineering milestone with explicit prerequisites, deliverables, automated tests, and verification gates. **No phase may be skipped or declared complete with failing tests or placeholder logic.**

| Phase | Title | Core Focus |
|---|---|---|
| **Phase 0** | Project Discovery & Blueprint | 13 planning documents, research, open decisions *(Current)* |
| **Phase 1** | Foundation, Monorepo, Docker & Core DB Schema | Workspace setup, TS strict config, Docker Compose (PG + Redis), migrations, health checks |
| **Phase 2** | Auth, RBAC, Users & Vendor Onboarding | Registration, login, JWT/cookies, addresses, vendor applications, admin approval + audit logs |
| **Phase 3** | S3 Storage, Catalog, Variants & Inventory Ledger | S3 presigned uploads, categories, products, variants/SKUs, inventory + movements + low-stock |
| **Phase 4** | Public Storefront, Cart & Redis Caching | Customer storefront UI, search/filter/sort, cart, Redis cache-aside + **20% latency benchmark** |
| **Phase 5** | Concurrent Checkout, Reservations & Stripe | `SELECT FOR UPDATE` reservations, multi-vendor orders, Stripe PaymentIntents, idempotent webhooks, expiry job |
| **Phase 6** | Fulfillment, Cancellations, Refunds & Consoles | Vendor fulfillment console, customer cancellations/refunds, Admin governance & analytics dashboards |
| **Phase 7** | E2E Testing, Hardening, AWS & CI/CD | Playwright E2E, security audit, GitHub Actions CI/CD (OIDC), AWS EC2/RDS/S3 deployment |

---

## Detailed Phase Breakdown

### Phase 1: Foundation, Monorepo, Docker & Core DB Schema
- **Prerequisites:** Phase 0 approved; Open Decisions (`OD-01`, `OD-02`) resolved.
- **Tasks:** Initialize `client/` (React + Vite + TS) and `server/` (Express + TS strict), ESLint/Prettier, Dockerfiles + `docker-compose.yml` (PostgreSQL 16, Redis 7), database migration runner, initial schema migrations (`DOC-05`), `/health/live` & `/health/ready`, design system CSS tokens (`DOC-08`).
- **Tests:** Healthcheck integration tests, DB constraint tests (`on_hand >= 0`, `reserved <= on_hand`).
- **Acceptance Criteria:** `docker compose up` starts all services cleanly; migrations apply & rollback cleanly; `tsc --noEmit` and lint pass.

### Phase 2: Auth, RBAC, Users & Vendor Onboarding
- **Prerequisites:** Phase 1 complete.
- **Tasks:** Password hashing, auth endpoints + middleware, RBAC (`CUSTOMER`, `VENDOR`, `ADMIN_OPS`, `SUPER_ADMIN`), address book CRUD, vendor application submission, admin approval/rejection/suspension + `audit_logs`, Auth & Admin Application UI.
- **Tests:** Auth unit/integration tests, negative RBAC & privilege escalation tests.
- **Acceptance Criteria:** Approved vendor transitions to `ACTIVE` store; `audit_logs` records all admin actions; unauthorized access returns `401`/`403`.

### Phase 3: S3 Storage, Catalog, Variants & Inventory Ledger
- **Prerequisites:** Phase 2 complete.
- **Tasks:** S3 presigned upload endpoint + MIME/size validation, hierarchical categories, vendor product/variant/SKU CRUD, inventory adjustment service (`FOR UPDATE` + `inventory_movements`), low-stock queries, Vendor Product & Inventory Console UI.
- **Tests:** Cross-vendor isolation tests, negative stock guard tests, malicious file upload rejection tests.
- **Acceptance Criteria:** Vendors manage only their own products/inventory; every stock change writes an immutable `inventory_movements` row.

### Phase 4: Public Storefront, Cart & Redis Caching
- **Prerequisites:** Phase 3 complete.
- **Tasks:** Public catalog search/filter/sort API, Customer Storefront UI (Homepage, Category, Search, Product Detail, Vendor Store, Cart Drawer/Page), **baseline PostgreSQL latency benchmark**, Redis cache-aside + stampede lock + invalidation hooks, **post-cache latency benchmark**.
- **Tests:** Cache hit/miss & invalidation integration tests, UI cart tests, reproducible benchmark report proving **≥ 20% average latency improvement**.
- **Acceptance Criteria:** Multi-vendor cart groups items by store; Redis achieves ≥ 20% measured latency reduction; product updates invalidate cache immediately.

### Phase 5: Concurrent Checkout, Reservations & Stripe Payments
- **Prerequisites:** Phase 4 complete; Open Decisions (`OD-03`, `OD-04`, `OD-05`) resolved.
- **Tasks:** Checkout service (`ORDER BY variant_id ASC FOR UPDATE`, `stock_reservations`, `orders` + `vendor_orders` + `order_items`), Stripe PaymentIntent creation outside DB tx, raw-body `/webhooks/stripe` with `webhook_events` idempotency, reservation expiry background worker, Checkout & Payment Result UI.
- **Tests:** **20-thread concurrency test on last 5 units**, duplicate webhook replay test, failed payment/Stripe error compensation test, expired reservation release test.
- **Acceptance Criteria:** Zero overselling and zero negative stock under concurrency; duplicate webhooks are idempotent no-ops; redirect alone never marks order `PAID`.

### Phase 6: Fulfillment, Cancellations, Refunds & Analytics Consoles
- **Prerequisites:** Phase 5 complete.
- **Tasks:** Vendor suborder fulfillment transitions (`PROCESSING` $\rightarrow$ `SHIPPED` $\rightarrow$ `DELIVERED`), customer pre-shipment cancellation & post-delivery refund requests, admin refund approval + Stripe `refunds.create`, Vendor & Admin analytics endpoints and dashboard UIs.
- **Tests:** State machine invalid-transition tests, partial multi-vendor refund tests, cross-vendor order isolation tests.
- **Acceptance Criteria:** Vendors fulfill only their own suborders; refunds restore/record state accurately without double-refunding.

### Phase 7: E2E Testing, Security Hardening, AWS & CI/CD
- **Prerequisites:** Phase 6 complete; explicit user approval for any AWS provisioning.
- **Tasks:** Playwright E2E suite (Customer, Vendor, Admin journeys), WCAG 2.2 AA accessibility audit, production Dockerfiles + Nginx TLS config, GitHub Actions `ci.yml` + `deploy.yml` (OIDC), AWS RDS/S3/EC2 deployment & runbook.
- **Tests:** Full CI pipeline green, E2E suite green, production health & smoke tests.
- **Acceptance Criteria:** Reproducible CI/CD deployment to AWS; all Phase 0–6 requirements verified end-to-end.
