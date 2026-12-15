# Phase 0.2 Technical Integrity & Development Readiness Review: Storefront — Inventory Platform

**Document ID:** `DOC-14`  
**Phase:** Phase 0.2 — Final Architecture Integrity and Development Readiness  
**Status:** Pre-Implementation Readiness Verified (`2026-12-14`)  
**Disclaimer:** All findings and corrections below are **documentation and design-level** only. No application source files, migrations, packages, Dockerfiles, tests, or AWS resources were created or executed in Phase 0.2.

---

## 1. Review Scope
Complete cross-document technical integrity, relational schema, payment/webhook/outbox reliability, S3/CloudFront security, DevOps/AWS/Windows runtime compatibility, and API/UI/UX consistency audit across `DOC-00` through `DOC-13`, executed via 4 independent specialist workstreams (**A: PostgreSQL Integrity**, **B: Payments & Webhooks**, **C: DevOps & AWS**, **D: Product, API & UX**) and consolidated across Workstreams **A–O**.

## 2. Original Phase 0.1 Checkpoint
- **Baseline Commit:** `ade5b56` (`docs: refine Phase 0 architecture for India INR portfolio scope`) on `master` (`origin`).
- **Locked Decisions Preserved:** `OD-01` (`pg` + `node-pg-migrate`), `OD-02` (memory JWT + rotating DB refresh cookies), `OD-03` (Stripe Test Mode behind `PaymentProvider`), `OD-04` (per-vendor shipping), `OD-05` (15m reservation TTL / 60s sweeper), `OD-06` (Private S3 + CloudFront OAC, upgraded to Presigned POST quarantine/promote), `OD-07` (Dockerized Redis 7.4 cache-only), `OD-08` (India, INR paise `BIGINT`, demo GST snapshots).

## 3. Findings by Specialist Workstream
- **Specialist A (PostgreSQL Integrity):** Identified missing composite FKs across 7 child tables (`order_item_tax_components`, `refund_requests`, `return_requests`, `refunds`, `payment_reconciliation_records`, `vendor_ledger_entries`, `vendor_settlements`, `stock_reservations`), `MATCH SIMPLE` bypass on `refunds`, `UNIQUE (store_id, slug)` vs `/products/:slug` collision, missing customer-scoped `checkout_idempotency_keys`, missing `CREATE_REFUND` in `outbox_events`, `pg` `SUM()::BIGINT` casting, and missing cross-row reconciliation queries.
- **Specialist B (Payments & Webhooks):** Identified synchronous webhook processing risk, missing durable inbox states/lease columns, unsafe `event.created` ordering, missing 24-hour Stripe `Idempotency-Key` retention recovery, `charge.refunded` partial-refund nuance (`refund.created`/`updated`/`failed`), and missing `COMMISSION_REVERSAL` in `vendor_ledger_entries`.
- **Specialist C (DevOps & AWS):** Identified `node:22-slim` lacking `curl` for `HEALTHCHECK`, missing RDS `global-bundle.pem` SSL config, unstated `pg.Pool` caps, missing dedicated `worker` container, missing Redis `--save "" --appendonly no` and `mem_limit > maxmemory`, missing S3 CORS and EC2 IAM `GetObject`/`DeleteObject`, and missing OIDC trust policy / NAT Gateway cost guard.
- **Specialist D (Product, API & UX):** Identified `#09A1A1` contrast failure on `--bg-subtle` (`#F2F0EC`), `DOC-04` `/store/*` vs `DOC-08` `/` route drift, `FR-CUST-04` `"real-time"` stock claim, `ADMIN_OPS` vs `SUPER_ADMIN` permission mismatch, narrow `"Curated Indian Craft & Goods"` copy, and missing mobile `scroll-padding-bottom` / async checkout & refund-pending UI states.

## 4. Critical Problems Discovered
1. **Relational Ownership & Reservation Gaps:** Valid IDs from different orders/suborders/stores could be mixed in child tables; `stock_reservations` was not FK-bound to `order_items(id, variant_id, quantity)`.
2. **Webhook & Outbox Crash Vulnerability:** Synchronous webhook processing lost `FAILED` state on rollback; `outbox_events` lacked `locked_by` / `lease_expires_at` and `CREATE_REFUND`; Stripe's 24h idempotency purge was unhandled.
3. **Inconsistent Locking & Premature Refund Status:** `payments -> orders -> inventory` contradicted `orders -> payments -> ...`; `orders.status` transitioned to `PARTIALLY_REFUNDED`/`REFUNDED` before `refunds.status = 'SUCCEEDED'`.
4. **S3 Upload Size & Public Exposure Risk:** Presigned PUT lacked hard range enforcement; `R-05` still referenced expired presigned GETs; no quarantine/published prefix isolation existed.
5. **Windows 10 Host & Version Alignment:** Host has `5.89 GB` usable RAM (below Docker Desktop's 8 GB minimum), Windows 10 reached EOS on Oct 14, 2025, repo sits inside OneDrive, and `DOC-12` still targeted Node 22 / PG 16 instead of Node 24 LTS / PG 18.7.

## 5. Root Causes
- Rapid Phase 0.1 patching added new tables (`outbox_events`, `return_requests`, `vendor_ledger_entries`) without propagating composite FKs, lease columns, or state-machine synchronization across `DOC-03`, `DOC-05`, `DOC-06`, and `DOC-09`.

## 6. Corrections Made
Coordinated updates applied across `DOC-00` through `DOC-13` (summarized in Sections 7–23 below).

## 7. Revised ERD
Updated in [05-database-design.md](05-database-design.md) (§2) to include `CHECKOUT_IDEMPOTENCY_KEYS`, `ORDER_ITEMS ||--|| STOCK_RESERVATIONS`, `REFUND_REQUEST_ITEMS`, and `RETURN_REQUEST_ITEMS`.

## 8. Constraint Matrix
Full **Composite Foreign-Key Matrix** (expanded to 15 rows in Phase 0.2.1) + arithmetic `CHECK` constraints (`orders`, `vendor_orders`, `order_items`, `inventory_movements`, `refunds` `MATCH SIMPLE` guard) + cross-row reconciliation queries (expanded to 14 invariants in Phase 0.2.1) documented in [05-database-design.md](05-database-design.md) (§3–§5).

## 9. Definitive Locking Protocol
Documented in [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) (§2.5):
- **Existing-Order Mutations:** `orders (id)` $\rightarrow$ `payments (id)` $\rightarrow$ `vendor_orders (id ASC)` $\rightarrow$ `order_items (id ASC)` $\rightarrow$ `inventory (variant_id ASC)` $\rightarrow$ `stock_reservations (variant_id ASC)` $\rightarrow$ `refund/return (id ASC)`.
- **New-Order Checkout Exception:** Acquires `checkout_idempotency_keys`, locks `inventory (variant_id ASC FOR UPDATE)`, then inserts parent-to-child rows.
- **Worker Claiming:** Separate short `FOR UPDATE SKIP LOCKED` claim transaction on `outbox_events` / `webhook_events`.

## 10. Webhook Inbox Architecture
10-step durable inbox in [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) (§2.2) & [05-database-design.md](05-database-design.md) (§3.6): `RECEIVED` $\rightarrow$ `PROCESSING` (60s lease) $\rightarrow$ `PROCESSED` | `RETRY_PENDING` (backoff+jitter, `max_attempts = 8`) $\rightarrow$ `FAILED_PERMANENTLY` (admin replay + reconciliation). Uses object identity + monotonic state guards rather than `event.created`.

## 11. Outbox Recovery Architecture
Lease-based outbox in [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) (§2.3) & [05-database-design.md](05-database-design.md) (§3.6): `PENDING` $\rightarrow$ `PROCESSING` (`locked_by`, `lease_expires_at`) $\rightarrow$ `SUCCEEDED` | `RETRY_PENDING` | `FAILED_PERMANENTLY` | `RECONCILED`, covering crash-before-Stripe, crash-after-Stripe, permanent `400`/`402`, transient `5xx`, and manual reconciliation.

## 12. Stripe Idempotency Recovery Rules
Within 24h: retry with identical `pi_create:{payment_id}` / `refund:{refund_id}:attempt:{N}` and deterministic payload. Beyond 24h: see Phase 0.2.1 India-safe recovery in [15-phase-0.2.1-final-architecture-closure.md](15-phase-0.2.1-final-architecture-closure.md) (no `payment_intents/search`).

## 13. Refund and Return Data Model
Added `refund_request_items` and `return_request_items` in [05-database-design.md](05-database-design.md) (§3.6) & [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) (§4) with server-authoritative item subtotal + half-up tax allocation (last-unit remainder exact), cumulative cap guard, and physical inspection (`RESTOCKABLE`/`NON_RESTOCKABLE`) required before restock.

## 14. Revised Payment / Order / Fulfillment States
Added `CANCELLATION_PENDING` and `REFUND_PENDING` and `EXPIRED` on `vendor_orders`, `RECONCILIATION_REQUIRED -> REFUNDED` on `orders`, and enforced that `orders.status` transitions to `PARTIALLY_REFUNDED` / `REFUNDED` **only** when `refunds.status = 'SUCCEEDED'`.

## 15. Vendor Payable Ledger Semantics
Defined in [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) (§4.3) as an **auditable vendor payable subledger** (not a double-entry general ledger): `Net Payable = SUM(CREDIT) - SUM(DEBIT)`, with `COMMISSION_REVERSAL` ensuring 100% refunds net to `0`, and a 7-step simulated settlement workflow.

## 16. S3 Upload Security Architecture
Direct-to-S3 **Presigned POST** (`@aws-sdk/s3-presigned-post`) into `quarantine/{storeId}/{uuid}` (`content-length-range: 1..5242880`, MIME allowlist) $\rightarrow$ `HeadObject` + checksum + `Range: bytes=0-15` magic-byte verification $\rightarrow$ `CopyObject` to immutable `published/` + `DeleteObject` quarantine $\rightarrow$ **CloudFront OAC `published/*` only** + S3 CORS ([06-rest-api-design.md](06-rest-api-design.md), [07-security-and-testing-strategy.md](07-security-and-testing-strategy.md), [09-devops-aws-cicd-architecture.md](09-devops-aws-cicd-architecture.md)).

## 17. Windows Development Environment Findings (Observed `2026-12-14`)
- **Host:** Dell Inspiron 3505, **Windows 10 Home Single Language (`2009`, Build `19045.7943`, 64-bit)** — standard servicing ended **October 14, 2025**.
- **Resources & Tools:** **`5.89 GB` usable RAM** (below Docker Desktop's **8 GB** minimum), 8 logical processors, `HypervisorPresent: True`, WSL `3.0.5.0`, Docker `29.7.2` / Compose `v5.3.1` (daemon **not running**), Node.js `v24.21.0`, npm `11.19.0`, Git `2.55.0.windows.2`.
- **OneDrive Warning:** Repo is currently inside OneDrive (`Desktop\F! Project\StoreFront`); recommend owner-approved relocation to `C:\dev\StoreFront` before Phase 1. Documented low-RAM native PG 18 / Redis fallback vs Docker Compose in CI/prod ([09-devops-aws-cicd-architecture.md](09-devops-aws-cicd-architecture.md) §1).

## 18. Technology Compatibility Decisions
- **Node.js 24 LTS (`Krypton`, EOL Apr 2028)** (`node:24-slim`), **PostgreSQL 18 (`18.7` RDS)**, **Redis `7.4` Extended (`7.4.x`, EOL Dec 2029; Valkey for ElastiCache scale-up)**, React 19, TypeScript 5, Vite 6, Express 5, `pg` 8.x + `node-pg-migrate`, Stripe Node SDK v17+, AWS SDK v3, TanStack Query v5, Vitest/Supertest/Playwright ([12-technical-research-references.md](12-technical-research-references.md)).
- **Stripe ADR:** Retained `PaymentIntents` + Payment Element over `Checkout Sessions` due to 15m atomic stock reservations, multi-vendor order splitting, custom Indian demo GST snapshots, and async outbox retries.

## 19. API and UI Consistency Corrections
- Standardized `202 Accepted` checkout response, `GET /orders/:orderId/payment-session` (`CUSTOMER` + `orders.customer_id === req.user.id`), JSON decimal integer strings for `*_minor`, `BigInt`-safe `en-IN` formatting, `ADMIN_OPS` vs `SUPER_ADMIN` boundaries, `/admin/{outbox,webhook}-events/:id/replay`, `/vendor/returns`, `DOC-04` customer routes matching `DOC-08`, `"currently listed availability estimate"` terminology, `#09A1A1` / `#854D0E` contrast fixes, broadened hero copy, and async/error/empty UI states.

## 20. Testing Requirements
Expanded [07-security-and-testing-strategy.md](07-security-and-testing-strategy.md) (§2.2) to numbered mandatory adversarial & edge-case scenarios (expanded to `TC-01`–`TC-53` in Phase 0.2.1 closure & final pre-implementation consistency correction) plus full reproducible `k6`/`autocannon` benchmark protocol (≥ 20% latency reduction gate).

## 21. Remaining Risks & 22. Remaining Owner Decisions
- **Owner Decisions Required Before Phase 1 / Phase 7:**
  1. Approve relocating local repository outside OneDrive (e.g., `C:\dev\StoreFront`) and choose low-RAM local DB/Redis workflow vs 8+ GB / Linux host.
  2. Authorize paid AWS provisioning prior to staging/Phase 7.
  3. Confirm Stripe test-mode account keys (vs `MockPaymentAdapter` in local/CI).
  4. Confirm illustrative `PLATFORM_COMMISSION` bps rate for Phase 6.

## 23. Closure Matrix (Phase 0.2 Acceptance Audit)

| Finding | Source Document | Correction | Verification Evidence (Planned Phase Gate) | Status |
|---|---|---|---|---|
| Composite FKs & `MATCH SIMPLE` gaps | `DOC-05` | Composite FK Matrix (15 rows in Phase 0.2.1) + `stock_reservations`->`order_items` + `refunds` check | Phase 1/5 `TC-03` (`23503` constraint rejection) | **Design correction complete; awaiting implementation verification** |
| Product slug collision | `DOC-05`, `DOC-06`, `DOC-08` | Global `UNIQUE (LOWER(slug))` + auto-suffix | Phase 3/4 catalog uniqueness & routing tests | **Design correction complete; awaiting implementation verification** |
| Checkout idempotency scope & conflict | `DOC-05`, `DOC-06` | `checkout_idempotency_keys` `(customer_id, key)` + `request_fingerprint` | Phase 5 `TC-09`, `TC-10`, `TC-11` | **Design correction complete; awaiting implementation verification** |
| Synchronous webhook & missing inbox states | `DOC-03`, `DOC-05` | 10-step durable inbox (`RECEIVED`..`FAILED_PERMANENTLY`) + lease | Phase 5 `TC-17`, `TC-18`, `TC-19` | **Design correction complete; awaiting implementation verification** |
| Outbox crash & 24h Stripe retention | `DOC-03`, `DOC-05`, `DOC-12` | Lease columns + `CREATE_REFUND` + India-safe recovery (updated in `DOC-15`) | Phase 5 `TC-14`, `TC-15`, `TC-16`, `TC-33` | **Design correction complete; awaiting implementation verification** |
| Async `202` checkout & `client_secret` safety | `DOC-03`, `DOC-05`, `DOC-06` | `202 Accepted`, `retrievePaymentIntent()` on `/payment-session`, no DB storage/logs | Phase 5 `TC-08`, `TC-12` (`403` unauthorized, `202` poll) | **Design correction complete; awaiting implementation verification** |
| Item-level partial refunds & premature status | `DOC-03`, `DOC-05`, `DOC-06` | `refund_request_items`, `return_request_items`, separated `fulfillment_status`/`refund_status` | Phase 6 `TC-27`–`TC-32` | **Design correction complete; awaiting implementation verification** |
| Inconsistent global lock order | `DOC-03`, `DOC-05` | Unified 13-tx lock hierarchy + new-checkout exception | Phase 5/6 `TC-20`–`TC-26` | **Design correction complete; awaiting implementation verification** |
| Ledger reversal & settlement math | `DOC-03`, `DOC-05`, `DOC-08` | Auditable subledger + `COMMISSION_REVERSAL` + `REFUND_HOLD` + 7-step settlement | Phase 6 `TC-35`, `TC-39` + reconciliation queries #6, #14 | **Design correction complete; awaiting implementation verification** |
| S3 upload size & quarantine exposure | `DOC-04`, `DOC-06`, `DOC-07`, `DOC-09`, `DOC-11` | Presigned POST `1..5 MiB`, `quarantine/`->`published/`, OAC `published/*`-only | Phase 3 `TC-04`, `TC-05` (CloudFront `403` on quarantine) | **Design correction complete; awaiting implementation verification** |
| `BIGINT` precision & demo tax rounding | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-08` | `pg` `SUM()::BIGINT`, JS `BigInt`, JSON string `*_minor`, `state_code`, `CGST+SGST=tax` | Phase 1/5/6 unit + reconciliation queries #1–#5 | **Design correction complete; awaiting implementation verification** |
| Windows 10 / RAM / OneDrive / Versions | `DOC-00`, `DOC-09`, `DOC-10`, `DOC-12` | Host preflight recorded, Node 24 LTS + PG 18.7 + Redis 7.4, Vite 8.4, Actions v6 | Owner decision pending + Phase 1 `TC-07` | **Owner decision pending** |

## 24. Document Traceability Matrix & Official References
- Updated: `DOC-00`, `DOC-01`, `DOC-02`, `DOC-03`, `DOC-04`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-08`, `DOC-09`, `DOC-10`, `DOC-11`, `DOC-12`, and created `DOC-14` (`14-phase-0.2-technical-integrity-review.md`).
- Official references verified `2026-12-14` in [12-technical-research-references.md](12-technical-research-references.md).
