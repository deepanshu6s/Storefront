# Development Roadmap: Storefront — Inventory Platform

**Document ID:** `DOC-10`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

---

## Roadmap Overview

Each phase is a self-contained engineering milestone with explicit prerequisites, deliverables, automated tests, and verification gates. **No phase may be skipped or declared complete with failing tests or placeholder logic.**

| Phase | Title | Core Focus |
|---|---|---|
| **Phase 0 / 0.1 / 0.2 / 0.2.1** | Project Discovery, Refinement & Closure | 16 planning documents (`DOC-00`–`DOC-15`), Stripe India & AWS S3/OAC verification, locked decisions (`OD-01`–`OD-08`), Phase 0.2.1 closure *(Current)* |
| **Phase 1** | Foundation, Monorepo, Docker, CI & DB Schema | Windows 10/PS setup, TS strict, Docker Compose (PG + Redis), `pg` + `node-pg-migrate`, GitHub Actions `ci.yml`, health checks |
| **Phase 2** | Auth, RBAC, Users, Vendor Onboarding & AWS Prep | Registration, JWT + rotating DB refresh tokens, `user_roles`, vendor apps + audit logs, **AWS staging/IAM/SG prep (no paid provisioning)** |
| **Phase 3** | S3 + CloudFront OAC, Catalog, Tax Profiles & Inventory | S3 presigned POST (`quarantine/` $\rightarrow$ `published/`) + magic-byte verify, CloudFront OAC delivery, demo `tax_profiles`, composite FKs, `inventory_movements` |
| **Phase 4** | Public Storefront, Cart, Redis & Latency Benchmark | Customer storefront (`en-IN` INR), cart, Redis cache-aside + fallback + **reproducible ≥ 20% latency benchmark** |
| **Phase 5** | Concurrent Checkout, Outbox, Stripe & Reservations | Global lock-order protocol, `orders` $\rightarrow$ `stock_reservations`, outbox `PaymentIntent` worker, raw-body webhooks, 60s expiry worker |
| **Phase 6** | Fulfillment, Returns, Refunds & Vendor Ledger | Suborder fulfillment, pre-ship cancel vs. physical return inspection, cumulative-capped refunds, simulated `vendor_ledger_entries`, consoles |
| **Phase 7** | E2E Testing, Hardening, AWS Staging/Prod & CD | Playwright E2E, WCAG 2.2 AA audit, GitHub Actions OIDC `deploy.yml`, authorized AWS EC2/RDS/S3/CloudFront deployment & rollback runbook |

---

## Detailed Phase Breakdown

### Phase 1: Foundation, Monorepo, Docker, CI & Core DB Schema
- **Prerequisites:** Phase 0.2.1 closed blueprint approved (`OD-01`–`OD-08` locked, `DOC-15` closure gate passed).
- **Tasks:** Initialize `client/` (React 19 + Vite 8 + TS) and `server/` (Express 5 + Node 24 LTS + TS strict), Windows 10 PowerShell cross-platform npm scripts (`cross-env`), `pg` + `node-pg-migrate` (`OD-01`) with `withTransaction` helper and typed `BigInt` query mappers, ESLint/Prettier, Dockerfiles (`node:24-slim`) + `docker-compose.yml` / `docker-compose.test.yml` (PostgreSQL 18, Redis 7.4), GitHub Actions `ci.yml` (`actions/checkout@v6`, `actions/setup-node@v6`, SHA-pinned), initial schema migrations (`DOC-05` including `user_roles`, `checkout_idempotency_keys`, composite ownership FKs, INR `BIGINT` paise constraints, and append-only `inventory_movements`), `/health/live` & `/health/ready` (Redis optional/degraded), design system CSS tokens + `BigInt`-safe `en-IN` INR formatter (`DOC-08`).
- **Tests:** Healthcheck integration tests (including Redis-down degraded `/health/ready`), DB constraint tests (`on_hand >= 0`, `reserved <= on_hand`, composite ownership FKs).
- **Acceptance Criteria:** Local dev services start cleanly under **Option A** (native PostgreSQL 18 + local/WSL2 Redis on `5.89 GB` Windows 10) or **Option B/C** (`docker compose` on Fedora / ≥ 8 GB host); `node-pg-migrate` applies & rolls back cleanly; GitHub Actions `ci.yml` passes on Linux (`ubuntu-latest`) including `docker-compose.test.yml` integration suite and `node:24-slim` build. *(Docker Desktop on the owner's 5.89 GB Windows 10 Home host is explicitly NOT a Phase 1 gate.)*

### Phase 2: Auth, RBAC, Users, Vendor Onboarding & AWS Staging Prep *(Implemented — Pending Live PG/Docker/CI Verification)*
- **Prerequisites:** Phase 1 complete (`0a66bc0` baseline) and Phase 2 decision lock approved (`OD-09`–`OD-13`).
- **7-Milestone Implementation Contract:**
  1. **M1 — Decision Lock, Docs & Dependency Plan:** Locked `OD-09`–`OD-13`; install Phase 2 packages (`jose`, `cookie-parser` + `@types/cookie-parser`, `express-rate-limit`, `react-router-dom`) when implementation starts.
  2. **M2 — Additive DB Migration, Preflight & Role/Config Hardening:** Execute mandatory read-only preflight queries (`DOC-05` §3.6; never silently rewrite data), implement 3-identity PostgreSQL role separation (`storefront_owner` `NOLOGIN`, `migrator` via `MIGRATION_DATABASE_URL`, `app_user` via `DATABASE_URL` across local Compose, integration tests, CI, staging & prod), add one additive `node-pg-migrate` migration (`OD-10`: `audit_logs` append-only trigger + `SELECT`/`INSERT`-only grants denying `UPDATE`/`DELETE`/`TRUNCATE`/`TRIGGER`, `audit_logs` bootstrap attribution columns as M5 prerequisite, `refresh_tokens` rotation/family/composite FK guards, `addresses.is_default`, `vendor_applications` review checks + single-`APPROVED`, `stores` `LOWER(slug)`; safe non-destructive `down`), plus `JWT_*`/`COOKIE_SECURE`/`TRUST_PROXY` env guards, `CORS_ORIGINS` normalization, and expanded Pino `REDACT_PATHS`.
  3. **M3 — Auth, Tokens, CSRF, Rate Limiting & Middleware:** `node:crypto` async `scrypt` (`OD-09`, `N=16384, r=8, p=5`, 64B key, ≥16B salt, `maxmem=32 MiB`, `timingSafeEqual`, versioned encoding, strict hash parser + parameter allowlist pre-`scrypt`, safe upgrade-on-login), **NIST SP 800-63B-4** password policy (NFC normalization on register/login/change, min 15 Unicode code points, max 512 UTF-8 bytes, Unicode/spaces allowed, no composition rules, no silent truncation/trimming, local versioned blocklist), JWT (memory) + rotating DB-backed `refresh_tokens` (`family_id` reuse detection committed before `401`), `POST /auth/logout` with expired access JWT (`OD-12`), fail-closed CSRF + `Origin`/`Referer`, in-memory rate limiting (no Redis dependency), live DB `is_active`/`user_roles` auth middleware.
  4. **M4 — User Profile, Sessions, Addresses & Vendor Onboarding:** `/me`, password re-auth + session revocation, `/me/sessions`, Indian address book CRUD (state/code/6-digit PIN), `POST /vendor/applications`, `GET /vendor/applications/me`.
  5. **M5 — Admin Governance, Permissions & Audit Trail:** 9 Phase 2 admin endpoints with `OD-11` boundaries (`ADMIN_OPS` ordinary accounts only; `SUPER_ADMIN` grants/revokes `ADMIN_OPS` only; API never grants/revokes `SUPER_ADMIN`; last active `SUPER_ADMIN` & self-protection; `CUSTOMER` retained on approval; transactional `audit_logs`), plus controlled out-of-band `SUPER_ADMIN` bootstrap/recovery CLI using structured `audit_logs` attribution (`R-13`).
  6. **M6 — Frontend Auth, Profile, Vendor App & Admin UI:** React Router, in-memory `AuthContext` (zero tokens in `localStorage`/`sessionStorage`/`IndexedDB`), intra-tab single-flight + **Web Locks API** cross-tab mutex with **IndexedDB transactional lock/lease fallback** (`BroadcastChannel` notifications only, never carrying bearer tokens; serialized refresh against latest `HttpOnly` cookie per `OD-12`), `ProtectedRoute`, Auth/Profile/Sessions/Addresses/Vendor-Apply/Admin pages.
  7. **M7 — Full Tests, Non-Provisioning AWS Prep & Phase Gate:** All Phase 2 tests (below), non-provisioning AWS JSON/YAML/MD design artifacts (`OD-13`, no Terraform/no AWS resources), and full `storefront-phase-gate` validation.
- **Explicit Out-of-Scope Boundaries:** Keep Phase 3 catalog/inventory/S3, Phase 4 storefront/cart/Redis benchmark, Phase 5 checkout/outbox/Stripe/reservations, and Phase 6 fulfillment/returns/refunds/ledger out of Phase 2.
- **Tests:** NIST 15-code-point/NFC/512B/blocklist tests, strict stored-hash parsing & untrusted-param rejection pre-`scrypt`, `scrypt` concurrent memory/overload benchmark (required before prod release), normal refresh rotation, rotated-token reuse, concurrent double-refresh race, family-wide revocation commit-before-`401`, Web Locks AND IndexedDB lock/lease fallback multi-tab refresh coordination, expired-JWT logout + CSRF/`Origin` fail-closed tests, deactivated user with unexpired JWT, negative RBAC & `OD-11` admin escalation tests, `audit_logs` `42501` immutability tests **connected as actual `app_user`** (`UPDATE`, `DELETE`, `TRUNCATE`, `CREATE TRIGGER`, `ALTER TABLE`, `SET ROLE`).
- **Acceptance Criteria:** Approved vendor retains `CUSTOMER` and gains `VENDOR` + `ACTIVE` store; `audit_logs` records all admin actions and blocks mutations; unauthorized/escalated access returns `401`/`403`; zero AWS resources provisioned.

### Phase 3: S3 + CloudFront OAC, Catalog, Demo Tax Profiles & Inventory Ledger
- **Prerequisites:** Phase 2 complete (`OD-06` locked to Private S3 + CloudFront OAC).
- **Tasks:** S3 presigned POST endpoint (`@aws-sdk/s3-presigned-post` into `quarantine/`, `1..5 MiB`) + MIME/magic-byte/checksum verification + `CopyObject` promotion to immutable `published/`, CloudFront OAC `published/*`-only URL delivery config, hierarchical categories, configurable demo `tax_profiles`, vendor product/variant/SKU CRUD (composite store ownership), inventory adjustment service (`FOR UPDATE` + `inventory_movements`), low-stock queries, Vendor Product & Inventory Console UI.
- **Tests:** Cross-vendor isolation tests, negative stock guard tests, malicious/spoofed magic-byte upload rejection tests.
- **Acceptance Criteria:** Vendors manage only their own products/inventory; every stock change writes an immutable `inventory_movements` row.

### Phase 4: Public Storefront, Cart, Redis Graceful Fallback & Latency Benchmark
- **Prerequisites:** Phase 3 complete (`OD-07` locked to Dockerized Redis).
- **Tasks:** Public catalog search/filter/sort API, Customer Storefront UI (Homepage, Category, Search, Product Detail, Vendor Store, Cart Drawer/Page with `en-IN` INR formatting), **baseline PostgreSQL latency benchmark**, Redis cache-aside + stampede lock + invalidation + PostgreSQL graceful fallback, **post-cache latency benchmark**.
- **Reproducible Benchmark Specification:** Run `k6`/`autocannon` against identical seeded dataset (1,000 products, 3,000 variants, 20 categories) on identical Docker/host hardware with fixed request mix (60% `GET /api/v1/catalog/products`, 30% `GET /api/v1/catalog/products/:slug`, 10% `GET /api/v1/catalog/categories`), 25 VUs, 30s warm-up, 120s measurement window, repeated 3x; record cache state, `avg`, `p50`, `p95`, `p99`, cache hit/miss ratio, and PostgreSQL CPU/pool metrics before and after Redis (no fabricated metrics).
- **Tests:** Cache hit/miss & invalidation tests, Redis-down fallback test, UI cart tests, reproducible benchmark proving **≥ 20% average latency improvement**.
- **Acceptance Criteria:** Multi-vendor cart groups items by store; Redis achieves ≥ 20% measured latency reduction; app stays functional when Redis is stopped.

### Phase 5: Concurrent Checkout, Global Lock Order, Outbox & Stripe Test Mode
- **Prerequisites:** Phase 4 complete (`OD-03`, `OD-04`, `OD-05` locked).
- **Tasks:** 3-tx durable checkout (`checkout_idempotency_keys`, **exclusive `202 Accepted`** async response + `/orders/:orderId/payment-session` polling) following global lock hierarchy (`orders` $\rightarrow$ `payments` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` $\rightarrow$ `inventory ORDER BY variant_id ASC` $\rightarrow$ `stock_reservations`) + demo tax snapshots (`CGST`/`SGST`/`IGST`) + per-vendor shipping, `PaymentProvider` boundary (`StripePaymentAdapter` test mode + `MockPaymentAdapter` with prod fail-fast guard), fenced lease-based outbox `PaymentIntent` worker + `cancel_requested_at` create-vs-cancel race compensation + India-safe 24h recovery (no `payment_intents/search`), raw-body `/api/v1/webhooks/stripe` durable inbox (`RECEIVED`..`FAILED_PERMANENTLY`), 60s reservation expiry worker + `EXPIRED -> COMMITTED` late recovery & `(EXPIRED, REFUND_PENDING)` stock-conflict reconciliation, Checkout & Payment Result UI.
- **Tests:** **20-thread concurrency test on last 5 units**, concurrent expiry-vs-webhook deadlock test, duplicate/out-of-order webhook replay test, lost-response outbox recovery test, late-webhook reconciliation test.
- **Acceptance Criteria:** Zero overselling, zero deadlocks, zero negative stock; duplicate webhooks are idempotent no-ops; redirect alone never marks order `PAID`.

### Phase 6: Fulfillment, Returns, Refunds & Simulated Vendor Ledger
- **Prerequisites:** Phase 5 complete.
- **Tasks:** Vendor suborder `fulfillment_status` (`PROCESSING` $\rightarrow$ `SHIPPED` $\rightarrow$ `DELIVERED`) independent of `refund_status`, customer pre-shipment cancellation vs. post-shipment `return_requests` / `return_request_items` (RMA + physical inspection `RESTOCKABLE`/`NON_RESTOCKABLE`) & item-level `refund_requests` / `refund_request_items`, admin refund approval + cumulative cap guard + `refunds` / `refund_attempts` retry architecture (`refund:{refund_id}:attempt:{N}`), simulated `vendor_ledger_entries` subledger & `vendor_settlements` (`REFUND_HOLD` + confirmed-only `REVERSED`), reconciliation queue UI, Vendor & Admin analytics consoles.
- **Tests:** State machine invalid-transition tests, return-without-inspection non-restock test, cumulative refund cap test, partial multi-vendor refund/shipping tests, cross-vendor order/ledger isolation tests.
- **Acceptance Criteria:** Vendors fulfill/view ledger only for their own store; refunds never exceed captured payment; non-restockable returns never increment `on_hand`.

### Phase 7: E2E Testing, Hardening, Authorized AWS Staging/Prod & CD
- **Prerequisites:** Phase 6 complete; **explicit Project Owner authorization** for any billable AWS provisioning.
- **Tasks:** Playwright E2E suite (Customer, Vendor, Admin journeys), WCAG 2.2 AA contrast/keyboard audit, production Dockerfiles + Nginx TLS config, GitHub Actions `deploy.yml` (OIDC + SSM), authorized AWS RDS/S3/CloudFront OAC/EC2 deployment, real DB/S3/Stripe test-mode verification, and documented rollback/recovery runbook.
- **Tests:** Full CI pipeline green, E2E suite green, production health & smoke tests.
- **Acceptance Criteria:** Reproducible CI/CD deployment to AWS; all Phase 0.1–6 requirements verified end-to-end.
