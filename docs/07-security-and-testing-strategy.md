# Security and Testing Strategy: Storefront — Inventory Platform

**Document ID:** `DOC-07`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Refined Blueprint

---

## 1. Security Architecture & Controls

| Threat / Area | Control |
|---|---|
| **Password Storage** | Argon2id (or bcrypt cost ≥ 12); never log or return hashes |
| **Session / Auth (`OD-02`)** | Short-lived JWT access token (~15m, **in-memory only**, `Authorization: Bearer`) + rotating DB-backed refresh token (~7d, SHA-256 hashed in `refresh_tokens`, `HttpOnly`, `Secure` in prod, `SameSite=Lax` cookie); never use `localStorage`/`sessionStorage`; no Redis auth dependency |
| **Token Reuse & CSRF** | Presenting a rotated/revoked refresh token immediately revokes the entire `family_id` and logs an audit event; cookie endpoints (`/auth/refresh`, `/auth/logout`, `/auth/logout-all`) require CSRF protection (readable `csrf_token` cookie `SameSite=Lax` + matching `X-CSRF-Token` header + `Origin`/`Referer` allowlist check); strict JWT `iss`, `aud`, pinned `alg`, `exp`, `nbf` validation |
| **Authorization & Vendor Isolation** | Multi-role `user_roles` RBAC middleware + repository-level `store_id` derived from authenticated `user_id` (`stores.owner_user_id`), **never** trusting request-body `store_id`; composite FKs enforce store ownership at PostgreSQL level |
| **SQL Injection** | 100% parameterized queries (`$1, $2`); zero string interpolation in SQL |
| **Input Validation** | Strict Zod schemas on `params`, `query`, `body`; reject unknown fields on mutations |
| **HTTP Hardening** | `helmet()` security headers, strict `CORS` allowlist, `express-rate-limit` (stricter on `/auth/*`, `/checkout`, `/vendor/uploads/presign`) |
| **Secrets & Log Redaction** | `.env` excluded from Git & Docker images; production secrets injected via AWS SSM Parameter Store / Secrets Manager; **never log** `client_secret`, Stripe API keys, webhook signing secrets, or payment authorization data |
| **Stripe Webhooks & Provider Guard** | `express.raw({ type: 'application/json' })` + `stripe.webhooks.constructEvent()`; verify `livemode === false` in test mode; reject invalid `Stripe-Signature` with `400`; fail fast on startup if `NODE_ENV=production` and `PAYMENT_PROVIDER=mock` |
| **File Uploads (S3 + CloudFront OAC)** | Private S3 bucket (`Block Public Access = ON`); direct-to-S3 **Presigned POST** (`@aws-sdk/s3-presigned-post`) into unguessable `quarantine/{storeId}/{uuid}` prefix with `content-length-range: 1..5242880` (5 MiB) and MIME allowlist (`image/jpeg`, `image/png`, `image/webp`); server-side `HeadObject` + checksum + `GetObject` (`Range: bytes=0-15`) **magic-byte signature verification** before promoting (`CopyObject`) to immutable `published/` prefix and deleting quarantine (never overwriting published keys); **CloudFront OAC serves `published/*` only** (unverified `quarantine/*` objects are never publicly accessible); scheduled cleanup purges abandoned quarantine objects |
| **Error Handling** | Safe error envelopes in production (no stack traces, SQL errors, or internal paths exposed to clients) |
| **Audit Logging** | Immutable `audit_logs` for all admin actions, vendor approvals/suspensions, moderations, and refunds |
| **Dependency Security** | `npm audit` / Dependabot / GitHub Actions vulnerability checks |

---

## 2. Testing Strategy

Testing is mandatory in every implementation phase. A phase is incomplete without passing automated tests for both happy paths and failure/edge cases. **A performance objective (such as ≥ 20% latency reduction) is not a verified result until an actual reproducible benchmark has been executed and recorded.**

### 2.1 Test Pyramid & Tooling
- **Unit Tests (Vitest / Jest):** Pure business logic, Zod validators, minor-unit money math, state machine transition guards, cache key builders.
- **Integration Tests (Vitest + Supertest + Testcontainers / Docker Postgres & Redis):** Full Express routes against real PostgreSQL and Redis instances.
- **Concurrency Tests:** Parallel `Promise.all` checkout requests targeting the final $N$ units of a SKU.
- **Payment & Webhook Tests:** Stripe CLI / signed test webhook payloads testing `payment_intent.succeeded`, `payment_intent.payment_failed`, duplicate event delivery, out-of-order delivery, and invalid signatures.
- **Performance Tests (`k6` / `autocannon`):** Reproducible baseline vs. Redis-cached catalog benchmarks:
  - **Dataset & Environment:** Seeded 1,000 products, 3,000 variants, 20 categories on identical Docker/host hardware (PostgreSQL 18 + Redis 7.4).
  - **Protocol:** 30s warm-up, 120s measurement window, 25 VUs, request mix: 60% `GET /api/v1/catalog/products`, 30% `GET /api/v1/catalog/products/:slug`, 10% `GET /api/v1/catalog/categories`, repeated 3x.
  - **Recorded Metrics:** Cache state, `avg`, `p50`, `p95`, `p99`, cache hit/miss ratio, PostgreSQL CPU/pool usage, and before/after comparison proving **≥ 20% average latency improvement** (no fabricated numbers).
- **End-to-End Tests (Playwright):** Full Customer, Vendor, and Admin browser journeys.

### 2.2 Mandatory Adversarial & Edge-Case Test Matrix

| Test Category | Specific Required Scenarios | Pass Criteria |
|---|---|---|
| **1. Inventory Transaction Rollback** | Simulate DB error mid-checkout after `inventory.reserved` increment | Full rollback; `0` orphaned `orders` or `stock_reservations`; `reserved` unchanged |
| **2. PaymentIntent Creation Timeout, Outbox Lease & 24h Retention** | Simulate Stripe timeout / lost response + worker crash after `PaymentIntent` created | Lease expires (`60s`), worker reclaims & recovers exact `provider_intent_id` within 24h; >24h or >15m TTL uses `payment_intents/search` (`metadata['payment_id']`) / reconciliation instead of blind duplicate creation; permanent `400`/`402` marks `FAILED_PERMANENTLY` |
| **3. Checkout Idempotency & Duplicate Prevention** | Concurrent `POST /checkout` with same `Idempotency-Key`, same key + different payload, and different customers with same key | `checkout_idempotency_keys` returns `202` replay for same payload, `422` for mismatched payload, `409` for in-progress; different customers isolated |
| **4. Outbox Worker Retries** | Force transient provider `500` twice, then `200` on attempt 3 (and refund `5xx` exhaustion) | `outbox_events.attempts` increments (`1 -> 2 -> 3`); status reaches `SUCCEEDED`; exhausted refund marks `FAILED_PERMANENTLY` + `payment_reconciliation_records` |
| **5. Durable Webhook Inbox & Out-of-Order Events** | Send identical `payment_intent.succeeded` 5x concurrently; send `payment_intent.payment_failed` after `succeeded`; simulate same-second `event.created` | `webhook_events` commits `RECEIVED` -> `200 OK`; async worker deduplicates via `stripe_event_id`, processes monotonically (`SUCCEEDED` never regresses) |
| **6. Webhook Inbox Crash & DB Failure Recovery** | Simulate worker crash/DB error during webhook domain tx, then lease expiry / retry | `webhook_events` retains `RETRY_PENDING` / `FAILED_PERMANENTLY` independently of HTTP `200`; retry succeeds cleanly without duplicate movements or ledger entries |
| **7. Payment Success Racing with Expiry** | Run 60s expiry worker concurrently with `payment_intent.succeeded` on same order | Global lock hierarchy prevents deadlocks; either committed cleanly (`PAID`) or flagged `RECONCILIATION_REQUIRED` + refund (`0` negative stock) |
| **8. Payment Cancellation Racing with Expiry** | Cancel unpaid order concurrently with 60s expiry worker | Exactly `1` stock release (`reserved` decremented once); `PaymentIntent` canceled once |
| **9. Vendor Ledger Duplicate-Event Prevention** | Replay `payment_intent.succeeded` or cancellation side effects | `vendor_ledger_entries.idempotency_key` (`UNIQUE`) prevents duplicate `CREDIT`/`DEBIT` rows |
| **10. Item-Level Partial Multi-Vendor Refund & Tax Allocation** | Order has 2 vendors (V1 + V2); cancel/refund 1 of 2 items in V1 (`refund_request_items`) | Server calculates item subtotal + proportional tax (last-unit remainder exact) without altering V2; `orders.status` updates only after `refunds.status = 'SUCCEEDED'` |
| **11. Refund Retries & Cumulative Cap** | Retry failed `PaymentProvider.createRefund()`; attempt refund exceeding `payments.amount_minor` | Retry uses `refund:{id}` idempotency key (no double refund); over-cap refund rejected (`400`/`409`) |
| **12. Concurrent Cancellation & Fulfillment** | Customer cancels suborder while vendor marks `SHIPPED` concurrently | `vendor_orders` `FOR UPDATE` serializes; one succeeds and the other returns `409 Conflict` |
| **13. Cross-Vendor DB Ownership Constraints** | Attempt inserting `order_items` or `inventory` with mismatched `store_id` | PostgreSQL composite FK rejects with `23503` constraint violation; API isolation tests return `403` |
| **14. Redis Failure & DB Fallback** | Stop Redis container; query `/api/v1/catalog/products` and `/health/ready` | Catalog returns `200 OK` from PostgreSQL; `/health/ready` reports `degraded` (not `503`) |
| **15. S3 Quarantine Upload Validation** | Request presign for `.exe`/`image/svg+xml`/>5 MiB, or upload spoofed JPEG magic bytes to `quarantine/` | S3 Presigned POST rejects >5 MiB; magic-byte/checksum check deletes `quarantine/` object (`400 Bad Request`); `published/` & `product_images` untouched |
| **16. AWS Staging Smoke Tests** | Run post-deploy smoke suite against authorized staging EC2/RDS/S3/CloudFront | `/health/live` & `/health/ready` `200`; S3 Presigned POST + CloudFront OAC `published/*` GET `200`; Stripe test-mode webhook `200` |
| **17. Composite FK Rejection** | Attempt direct SQL insert of mismatched `store_id`/`order_id`/`vendor_order_id` in `order_items`, `order_item_tax_components`, `stock_reservations`, `refunds`, `vendor_ledger_entries` | PostgreSQL `23503` foreign-key violation; `0` rows inserted |
| **18. Outbox Lease Expiry & Crash** | Worker claims `CREATE_PAYMENT_INTENT` (`locked_by`, `lease_expires_at`), crashes before Stripe call; wait >60s | Second worker reclaims expired lease via `SKIP LOCKED`; `PaymentIntent` created once |
| **19. Separate Duplicate Stripe Event Objects** | Deliver two distinct `evt_*` IDs for same `pi_*` (`payment_intent.succeeded`) | First marks `PAID`; second sees monotonic `PAID`/`SUCCEEDED` state and commits `0` duplicate movements/ledger rows |
| **20. Recovery Beyond 24h Stripe Retention** | Simulate `outbox_events` `CREATE_PAYMENT_INTENT` >15m TTL / >24h retention | Worker aborts expired order or queries `payment_intents/search` (`metadata['payment_id']`) / opens `payment_reconciliation_records` (no blind duplicate) |
| **21. Payment Initialization `202` & Unauthorized Session** | `POST /checkout` while outbox pending; User B calls `GET /orders/:orderAId/payment-session` | `POST /checkout` returns `202` without `client_secret`; User B gets `403 Forbidden`; User A polls and gets `client_secret` |
| **22. Payment Success After Stock Unavailable** | `order` `EXPIRED`, another buyer buys last unit, late `payment_intent.succeeded` arrives | Order transitions `EXPIRED -> RECONCILIATION_REQUIRED`, `payment_reconciliation_records` (`STOCK_CONFLICT_AFTER_EXPIRY`), auto-refund queued, `0` negative stock |
| **23. Multiple Partial Item Refunds & Tax Allocation** | Order has 2 items (qty 2 + qty 1); submit 2 sequential item-level `refund_request_items` | Server computes exact item subtotal + half-up tax (last-unit remainder exact); `orders.status` stays `PAID` until `refunds.status = 'SUCCEEDED'` |
| **24. Concurrent Refund Approvals** | Two admins approve same `refund_requests` concurrently | `orders` -> `payments` `FOR UPDATE` serializes; first succeeds, second gets `409 Conflict`; `1` `refunds` row |
| **25. Refund Provider Timeout After Success** | Stripe `createRefund` succeeds, worker crashes before DB update | Reclaimed worker retries with `refund:req:{id}` within 24h (or checks Stripe refunds on `pi_*` if >24h) without creating duplicate refund |
| **26. Return Receipt Without Restock & Duplicate Restock** | Mark `return_request_items` `RECEIVED`, inspect `NON_RESTOCKABLE` vs `RESTOCKABLE`, replay inspect | `NON_RESTOCKABLE` leaves `on_hand` unchanged; `RESTOCKABLE` creates `1` `RETURN` movement (idempotent on replay) |
| **27. Simulated Settlement Idempotency** | Admin triggers `POST /admin/settlements/simulate` twice concurrently for eligible suborder | `vendor_settlements` lock prevents duplicate; `1` `SETTLED_SIMULATED` + `1` `SIMULATED_SETTLEMENT` `DEBIT` |
| **28. Quarantine Isolation & URL Reuse / Replacement** | Fetch `quarantine/{storeId}/{uuid}` via CloudFront OAC; reuse old presigned POST or replace product image | CloudFront returns `403` on `quarantine/*`; `published/*` immutable keys never overwritten; old key unlinked |
| **29. Checkout vs Vendor Stock Adjustment** | Concurrent `POST /checkout` and `POST /vendor/inventory/:id/adjust` on same `variant_id` | Serialized on `inventory` `FOR UPDATE`; `on_hand >= reserved` invariant preserved |
| **30. Duplicate Expiry Workers** | Run 2 expiry worker instances simultaneously on 100 expired `ACTIVE` reservations | `orders` `FOR UPDATE SKIP LOCKED` partitions work; each reservation released exactly once (`0` double-release) |
| **Privilege Escalation & Auth Reuse** | Customer calls `/admin/*`; replay rotated refresh token; deactivate user | `403 Forbidden`; token reuse revokes `family_id` (`401`); deactivated user immediately blocked |
| **Concurrent Stock Reservation** | 20 concurrent checkouts for 1 unit each when `on_hand = 5, reserved = 0` | Exactly `5` succeed (`201`), `15` fail (`409`); `reserved = 5`, `on_hand = 5`, `0` negative values |
| **Post-Shipment Return Inspection** | Submit `refund_requests` without physical inspection; inspect as `NON_RESTOCKABLE` vs `RESTOCKABLE` | Inventory untouched until `INSPECTED_RESTOCKABLE`; `NON_RESTOCKABLE` never increments `on_hand` |
| **Payment State Inconsistency** | Navigate to `/checkout/result` without webhook | Order remains `PENDING_PAYMENT` on redirect alone |
