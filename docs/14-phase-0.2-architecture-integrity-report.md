# Phase 0.2 Architecture Integrity & Development Readiness Report: Storefront — Inventory Platform

**Document ID:** `DOC-14`  
**Phase:** Phase 0.2 — Final Architecture Integrity and Development Readiness  
**Baseline Commit:** `ade5b56` (`docs: refine Phase 0 architecture for India INR portfolio scope`)  
**Status:** Pre-Implementation Readiness Verified (`2026-12-14`)  
**Disclaimer:** All items below reflect **documentation and design-level verification** only. No application code, database migrations, automated tests, or AWS resources have been created or executed in Phase 0.2.

---

## 1. Executive Summary

Phase 0.2 executed a full cross-document architecture, database, payment, DevOps, and UI/UX audit using four independent specialist workstreams (**Specialist A: PostgreSQL & DB Integrity**, **Specialist B: Payments, Webhooks & Financial Workflows**, **Specialist C: DevOps, AWS & Runtime Compatibility**, **Specialist D: Product, API & UI/UX Consistency**) consolidated by the Lead Architecture Integrator across all 12 critical workstreams (`A`–`L`). Every identified blocker was traced to its root cause, verified against official documentation, and resolved consistently across `DOC-01`–`DOC-12`.

---

## 2. Workstream-by-Workstream Root-Cause Resolutions (`A`–`L`)

| Workstream | Root-Cause Findings | Resolution Applied | Affected Docs |
|---|---|---|---|
| **A. Complete DB Relational Integrity** | Missing composite FKs on `order_item_tax_components`, `refund_requests`, `return_requests`, `refunds` (including `MATCH SIMPLE` bypass), `payment_reconciliation_records`, `vendor_ledger_entries`, `vendor_settlements`, and `stock_reservations`; `UNIQUE (store_id, slug)` collided with `/products/:slug`; `orders.idempotency_key` lacked customer scope & fingerprint; `outbox_events` lacked `CREATE_REFUND`; `payment_attempts` lacked `attempt_number` uniqueness & single-success guard; `pg` `BIGINT`/`SUM()::BIGINT` & JSON string boundaries unstated. | Added full 14-row **Composite FK Matrix**, `stock_reservations` -> `order_items (id, variant_id, quantity)`, global `UNIQUE (LOWER(slug))`, `checkout_idempotency_keys` table, `CREATE_REFUND`, `payment_attempts` finality index, `BigInt` + JSON string rules, row-level `CHECK`s, and 6 **cross-row reconciliation queries**. | `DOC-05`, `DOC-06`, `DOC-08` |
| **B. Durable Webhook Inbox** | Synchronous domain processing in `POST /webhooks/stripe` risked timeouts and lost `FAILED` state on rollback; `event.created` ordering was unsafe. | Designed **10-step durable webhook inbox** (`RECEIVED -> PROCESSING -> PROCESSED | RETRY_PENDING -> FAILED_PERMANENTLY`) with lease expiry (`60s`), `max_attempts = 8`, admin replay endpoints, payload scrubbing, object-identity + monotonic state ordering, and `charge.refunded`/`refund.created`/`updated`/`failed` handling. | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07` |
| **C. Reliable Outbox Workers** | `outbox_events` lacked `locked_by`, `lease_expires_at`, and terminal/reconciliation separation, risking stuck `PROCESSING` rows on crash. | Added lease columns (`locked_by`, `lease_expires_at`, `max_attempts`, `last_attempt_at`), `FAILED_PERMANENTLY` / `RECONCILED` states, and documented crash/recovery Scenarios A–E. | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07` |
| **D. Stripe Idempotency Retention** | Assumed `Idempotency-Key` prevented duplicates indefinitely, ignoring Stripe's **24-hour** purge window. | Documented 24h retention, 15m TTL abort guard for `CREATE_PAYMENT_INTENT`, `metadata['payment_id']` + `payment_intents/search` recovery, and `payment_reconciliation_records` fallback instead of blind duplicate creation. | `DOC-03`, `DOC-07`, `DOC-11`, `DOC-12` |
| **E. Checkout Payment Initialization Contract** | Contradiction between async outbox and synchronous `201` with `client_secret`; ambiguous `payments` secret column. | Standardized **`202 Accepted`** async contract (with `201` only if fast-path completes), `GET /orders/:orderId/payment-session` scoped strictly to `orders.customer_id === req.user.id`, on-demand `PaymentProvider.retrievePaymentIntent()` (no DB persistence, strict log redaction), and all checkout UI edge states. | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-08` |
| **F. Partial Refunds & Returns** | Refunds were only suborder-scoped; `orders.status` transitioned to `PARTIALLY_REFUNDED`/`REFUNDED` before provider refund confirmation. | Added `refund_request_items` & `return_request_items`, server-authoritative refund calculation, `CANCELLATION_PENDING` / `REFUND_PENDING` suborder states, and **confirmed-refund-only** parent `orders.status` transitions (`refunds.status = 'SUCCEEDED'`). | `DOC-01`, `DOC-03`, `DOC-05`, `DOC-06`, `DOC-08` |
| **G. Global Transaction Locking Protocol** | `DOC-03`/`DOC-05` mixed `orders -> payments -> ...` with `payments -> orders -> inventory`, risking deadlocks. | Unified all 11 transaction types under one root-first lock order (`orders -> payments -> vendor_orders -> order_items -> inventory -> stock_reservations -> refund/return`), explicitly separated the new-checkout `inventory`-first exception and `SKIP LOCKED` worker claiming, and documented all 10 concurrency scenarios. | `DOC-03`, `DOC-05` |
| **H. Vendor Payable Subledger** | Unclear commission reversal math and double-entry terminology. | Defined explicitly as an **auditable vendor payable subledger** (`Net Payable = SUM(CREDIT) - SUM(DEBIT)`), including `COMMISSION_REVERSAL` so full refunds net to `0`, 7-step simulated settlement, and prominent UI demonstration disclaimer. | `DOC-01`, `DOC-03`, `DOC-05`, `DOC-08` |
| **I. S3 Upload Security & CloudFront OAC** | Presigned PUT lacked hard range enforcement; stale `presigned GET` risk in `R-05`; no isolation between unverified uploads and CloudFront. | Adopted **Presigned POST** (`@aws-sdk/s3-presigned-post`) into `quarantine/{storeId}/{uuid}` (`content-length-range: 1..5242880`), `HeadObject` + checksum + magic-byte verification, promotion via `CopyObject` to immutable `published/`, `DeleteObject` on quarantine, and **CloudFront OAC `published/*`-only** bucket policy + S3 CORS. | `DOC-04`, `DOC-06`, `DOC-07`, `DOC-09`, `DOC-11`, `DOC-12` |
| **J. Tax & Financial Rounding** | Free-text `stores.state` comparison; undefined odd-paise `CGST`/`SGST` split and shipping tax treatment. | Standardized on `state_code`, explicitly excluded shipping from demo tax, defined `BigInt` half-up rounding (`CGST = floor(tax/2)`, `SGST = tax - CGST`), and exact last-unit remainder tax allocation for partial refunds. | `DOC-03`, `DOC-05`, `DOC-11` |
| **K. REST API, Routing & Availability** | `DOC-04` used `/store/*` vs `DOC-08` `/`; `FR-CUST-04` claimed `"real-time"` stock; `ADMIN_OPS` vs `SUPER_ADMIN` mismatch. | Aligned `DOC-04` customer routes to `DOC-08`, replaced `"real-time"` with **currently listed availability estimate** vs **confirmed availability at checkout**, aligned `ADMIN_OPS`/`SUPER_ADMIN` matrix, and added `/vendor/returns` & `/admin/{outbox,webhook}-events/:id/replay`. | `DOC-01`, `DOC-02`, `DOC-04`, `DOC-06` |
| **L. UI/UX Final Consistency** | `#09A1A1` failed 1.4.11 contrast on `#F2F0EC`; `"Curated Indian Craft & Goods"` narrowed product scope; missing mobile `scroll-padding-bottom` and async states. | Preserved *Seashell Garnet Afternoon* + `Fraunces`/`Inter`/`JetBrains Mono`; restricted `#09A1A1` from `--bg-subtle`; darkened `--status-warning` to `#854D0E`; broadened hero copy; added `4:5`/`1:1` matting, `scroll-padding-bottom`, skip link, `>= 24x24px` targets, and full async/error/empty states. | `DOC-08` |
| **DevOps & Runtime (Specialist C)** | `node:22-slim` lacks `curl` for `HEALTHCHECK`; missing RDS `global-bundle.pem` SSL config, `pg.Pool` sizing, dedicated `worker` container, Redis `--save ""`, and EC2 IAM `GetObject`/`DeleteObject`. | Updated `DOC-09` with native Node `fetch` `HEALTHCHECK`, `.gitattributes` LF, `cross-env`, `stripe/stripe-cli` profile, Certbot TLS, RDS SSL CA + pool caps (`15` API / `5` worker), dedicated `worker` container, Redis `mem_limit > maxmemory`, `t4g.small` sizing, and OIDC/SSM/Budgets controls. | `DOC-09` |

---

## 3. Official Verification Summary (`2026-12-14`)

- **Stripe (`docs.stripe.com`):** Verified 24-hour `Idempotency-Key` retention, `payment_intents/search` metadata correlation, `PaymentIntent.retrieve()` server-side `client_secret` access, `charge.refunded` vs `refund.created`/`updated`/`failed` events, `express.raw()` webhook signature verification, and Stripe India restrictions.
- **AWS (`docs.aws.amazon.com`):** Verified `@aws-sdk/s3-presigned-post` `content-length-range` + `Content-Type` conditions, S3 CORS for browser POST, and CloudFront OAC `published/*` prefix isolation.
- **Runtime (`nodejs.org`, `expressjs.com`):** Verified Node.js 22 LTS (`Jod`, Maintenance LTS through April 30, 2027) and Express 5 `express.raw()` behavior.

---

## 4. Development Readiness Gate

All 15 planning documents (`DOC-00`–`DOC-14`) are internally consistent across PostgreSQL schema/constraints, locking protocol, payment/webhook/outbox reliability, S3/CloudFront security, REST API contracts, DevOps/AWS runtime, and UI/UX accessibility. **The blueprint is ready for Phase 1 implementation.**
