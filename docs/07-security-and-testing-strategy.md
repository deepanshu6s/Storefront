# Security and Testing Strategy: Storefront — Inventory Platform

**Document ID:** `DOC-07`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

---

## 1. Security Architecture & Controls

| Threat / Area | Control |
|---|---|
| **Password Storage** | Argon2id (or bcrypt cost ≥ 12); never log or return hashes |
| **Session / Auth** | Short-lived JWT access token + HttpOnly, Secure, SameSite=Lax/Strict refresh cookie (or Redis-backed session cookie); CSRF protection if cookie-authenticated |
| **Authorization & Vendor Isolation** | Express RBAC middleware + repository-level `WHERE store_id = $storeId` scoping; never trust client-supplied `store_id` or `user_id` |
| **SQL Injection** | 100% parameterized queries (`$1, $2`); zero string interpolation in SQL |
| **Input Validation** | Strict Zod schemas on `params`, `query`, `body`; reject unknown fields on mutations |
| **HTTP Hardening** | `helmet()` security headers, strict `CORS` allowlist, `express-rate-limit` (stricter on `/auth/*`, `/checkout`, `/vendor/uploads/presign`) |
| **Secrets Management** | `.env` excluded from Git & Docker images; production secrets injected via AWS SSM Parameter Store / Secrets Manager |
| **Stripe Webhooks** | `express.raw({ type: 'application/json' })` + `stripe.webhooks.constructEvent()`; reject missing/invalid `Stripe-Signature` with `400` |
| **File Uploads (S3)** | Private S3 bucket; presigned POST/PUT with strict `Content-Type` allowlist (`image/jpeg`, `image/png`, `image/webp`) and max file size (e.g., 5 MB); server-side magic-byte/key verification before persisting `product_images` |
| **Error Handling** | Safe error envelopes in production (no stack traces, SQL errors, or internal paths exposed to clients) |
| **Audit Logging** | Immutable `audit_logs` for all admin actions, vendor approvals/suspensions, moderations, and refunds |
| **Dependency Security** | `npm audit` / Dependabot / GitHub Actions vulnerability checks |

---

## 2. Testing Strategy

Testing is mandatory in every implementation phase. A phase is incomplete without passing automated tests for both happy paths and failure/edge cases.

### 2.1 Test Pyramid & Tooling
- **Unit Tests (Vitest / Jest):** Pure business logic, Zod validators, minor-unit money math, state machine transition guards, cache key builders.
- **Integration Tests (Vitest + Supertest + Testcontainers / Docker Postgres & Redis):** Full Express routes against real PostgreSQL and Redis instances.
- **Concurrency Tests:** Parallel `Promise.all` checkout requests targeting the final $N$ units of a SKU.
- **Payment & Webhook Tests:** Stripe CLI / signed test webhook payloads testing `payment_intent.succeeded`, `payment_intent.payment_failed`, duplicate event delivery, out-of-order delivery, and invalid signatures.
- **Performance Tests (k6 / autocannon):** Reproducible baseline vs. Redis-cached catalog benchmarks (`avg`, `p50`, `p95`, `p99`).
- **End-to-End Tests (Playwright):** Full Customer, Vendor, and Admin browser journeys.

### 2.2 Mandatory Adversarial & Edge-Case Test Matrix

| Test Category | Specific Required Scenarios | Pass Criteria |
|---|---|---|
| **Cross-Vendor Isolation** | Vendor A reads/updates/archives Vendor B's product, adjusts Vendor B's inventory, or views/fulfills Vendor B's suborder | `403 Forbidden`; zero DB state change |
| **Privilege Escalation** | Customer calls `/admin/*` or `/vendor/products`; `ADMIN_OPS` calls `SUPER_ADMIN` route; `PENDING` vendor creates product | `403 Forbidden` |
| **Concurrent Stock Reservation** | 20 concurrent checkout requests for 1 unit each when `on_hand = 5, reserved = 0` | Exactly 5 succeed (`201`), 15 fail (`409 Conflict`), `reserved = 5`, `on_hand = 5`, zero negative values |
| **Negative Inventory Prevention** | Vendor attempts manual adjustment reducing `on_hand` below `reserved`; concurrent checkout + adjustment | Rejected by service guard & PostgreSQL `CHECK (reserved <= on_hand)` |
| **Duplicate Stripe Webhooks** | Send identical `payment_intent.succeeded` event 5 times concurrently & sequentially | `webhook_events.stripe_event_id` unique constraint ensures `on_hand` is deducted **once** and order transitions **once** |
| **Payment State Inconsistency** | Browser navigates to `/checkout/success` without webhook; `payment_intent.succeeded` arrives after reservation expired | Order remains `PENDING_PAYMENT` on redirect alone; late webhook without available stock triggers reconciliation/refund rather than negative stock |
| **Cache Invalidation** | Vendor updates product price or archives product; admin suspends vendor | Subsequent `GET /catalog/products` immediately reflects change (no stale price/listing) |
| **Failed DB Transactions** | Simulated DB error mid-checkout or mid-webhook | Full rollback; no orphaned `orders` or leaked `stock_reservations` |
| **Malicious File Uploads** | Request presigned URL for `.exe`, `text/html`, `image/svg+xml` (XSS risk), or >5 MB payload | Rejected (`400 Bad Request`) before presigned URL issuance; S3 policy enforces content-length-range |
