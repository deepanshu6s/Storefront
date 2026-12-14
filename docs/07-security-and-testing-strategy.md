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
| **Secrets Management** | `.env` excluded from Git & Docker images; production secrets injected via AWS SSM Parameter Store / Secrets Manager |
| **Stripe Webhooks & Provider Guard** | `express.raw({ type: 'application/json' })` + `stripe.webhooks.constructEvent()`; verify `livemode === false` in test mode; reject invalid `Stripe-Signature` with `400`; fail fast on startup if `NODE_ENV=production` and `PAYMENT_PROVIDER=mock` |
| **File Uploads (S3 + CloudFront OAC)** | Private S3 bucket (`Block Public Access = ON`); direct-to-S3 presigned PUT (never routed through CloudFront) with signed `ContentType` (`image/jpeg`, `image/png`, `image/webp`) and signed `ContentLength` (max 5 MB); server-side `HeadObject` + `GetObject` (`Range: bytes=0-15`) **magic-byte signature verification** before persisting `product_images` or `stores` branding keys (deletes S3 object on failure); public reads served via CloudFront OAC |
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
- **Performance Tests (k6 / autocannon):** Reproducible baseline vs. Redis-cached catalog benchmarks (`avg`, `p50`, `p95`, `p99`).
- **End-to-End Tests (Playwright):** Full Customer, Vendor, and Admin browser journeys.

### 2.2 Mandatory Adversarial & Edge-Case Test Matrix

| Test Category | Specific Required Scenarios | Pass Criteria |
|---|---|---|
| **1. Inventory Transaction Rollback** | Simulate DB error mid-checkout after `inventory.reserved` increment | Full rollback; `0` orphaned `orders` or `stock_reservations`; `reserved` unchanged |
| **2. PaymentIntent Creation Timeout Recovery** | Simulate Stripe API timeout / lost response after `PaymentIntent` created | Outbox worker retries with same `pi_create:{payment_id}` idempotency key; recovers exact `provider_intent_id` |
| **3. PaymentIntent Duplicate-Creation Prevention** | Trigger concurrent outbox dispatch / checkout retries with same `Idempotency-Key` | Exactly `1` `orders` row, `1` `payments` row, and `1` Stripe `PaymentIntent` created |
| **4. Outbox Worker Retries** | Force transient provider `500` twice, then `200` on attempt 3 | `outbox_events.attempts` increments (`1 -> 2 -> 3`); status reaches `SUCCEEDED` with exponential backoff |
| **5. Duplicate & Out-of-Order Webhooks** | Send identical `payment_intent.succeeded` 5x concurrently; send `payment_intent.payment_failed` after `succeeded` | `webhook_events.stripe_event_id` ensures `on_hand` deducted **once**; `SUCCEEDED` never regresses |
| **6. Webhook DB Failure Recovery** | Simulate DB connection error during webhook processing, then redeliver event | `webhook_events` records `FAILED`, `retry_count`, and `last_error`; redelivery succeeds cleanly without duplicate side effects |
| **7. Payment Success Racing with Expiry** | Run 60s expiry worker concurrently with `payment_intent.succeeded` on same order | Global lock hierarchy prevents deadlocks; either committed cleanly (`PAID`) or flagged `RECONCILIATION_REQUIRED` + refund (`0` negative stock) |
| **8. Payment Cancellation Racing with Expiry** | Cancel unpaid order concurrently with 60s expiry worker | Exactly `1` stock release (`reserved` decremented once); `PaymentIntent` canceled once |
| **9. Vendor Ledger Duplicate-Event Prevention** | Replay `payment_intent.succeeded` or cancellation side effects | `vendor_ledger_entries.idempotency_key` (`UNIQUE`) prevents duplicate `CREDIT`/`DEBIT` rows |
| **10. Partial Multi-Vendor Refund** | Order has 2 vendors (V1 + V2); cancel/refund V1 only | V1 `total_minor` (incl. V1 shipping & tax) refunded; V2 shipping/subtotal untouched; parent order `PARTIALLY_REFUNDED` |
| **11. Refund Retries & Cumulative Cap** | Retry failed `PaymentProvider.createRefund()`; attempt refund exceeding `payments.amount_minor` | Retry uses `refund:{id}` idempotency key (no double refund); over-cap refund rejected (`400`/`409`) |
| **12. Concurrent Cancellation & Fulfillment** | Customer cancels suborder while vendor marks `SHIPPED` concurrently | `vendor_orders` `FOR UPDATE` serializes; one succeeds and the other returns `409 Conflict` |
| **13. Cross-Vendor DB Ownership Constraints** | Attempt inserting `order_items` or `inventory` with mismatched `store_id` | PostgreSQL composite FK rejects with `23503` constraint violation; API isolation tests return `403` |
| **14. Redis Failure & DB Fallback** | Stop Redis container; query `/api/v1/catalog/products` and `/health/ready` | Catalog returns `200 OK` from PostgreSQL; `/health/ready` reports `degraded` (not `503`) |
| **15. S3 Upload Validation** | Request presign for `.exe`/`image/svg+xml`/>5 MB, or upload spoofed JPEG magic bytes | Rejected (`400 Bad Request`) before presign or during magic-byte verification; `product_images` not persisted |
| **16. AWS Staging Smoke Tests** | Run post-deploy smoke suite against authorized staging EC2/RDS/S3/CloudFront | `/health/live` & `/health/ready` `200`; S3 PUT + CloudFront OAC GET `200`; Stripe test-mode webhook `200` |
| **Privilege Escalation & Auth Reuse** | Customer calls `/admin/*`; replay rotated refresh token; deactivate user | `403 Forbidden`; token reuse revokes `family_id` (`401`); deactivated user immediately blocked |
| **Concurrent Stock Reservation** | 20 concurrent checkouts for 1 unit each when `on_hand = 5, reserved = 0` | Exactly `5` succeed (`201`), `15` fail (`409`); `reserved = 5`, `on_hand = 5`, `0` negative values |
| **Post-Shipment Return Inspection** | Submit `refund_requests` without physical inspection; inspect as `NON_RESTOCKABLE` vs `RESTOCKABLE` | Inventory untouched until `INSPECTED_RESTOCKABLE`; `NON_RESTOCKABLE` never increments `on_hand` |
| **Payment State Inconsistency** | Navigate to `/checkout/result` without webhook | Order remains `PENDING_PAYMENT` on redirect alone |
