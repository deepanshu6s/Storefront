# Phase 0.2.1 Final Architecture Closure & Development Readiness: Storefront — Inventory Platform

**Document ID:** `DOC-15`  
**Phase:** Phase 0.2.1 — Final Architecture Closure and Development Readiness  
**Baseline Commit:** `378c2af` (remediating `9ea8205`)  
**Status:** Design Closure Complete (incl. Final Review Remediation) — Awaiting Owner Review for Phase 1 Entry (`2026-12-15`)  
**Disclaimer:** This document records **documentation and design-level closure only**. No application source files, migrations, packages, Dockerfiles, or AWS resources were created or executed in Phase 0.2.1.

---

## 1. Scope and Baseline
Bounded closure milestone resolving remaining architectural defects found in the Phase 0.2 review (`9ea8205` on `master`, `origin`), executed via four independent specialist audits (**Agent A: Database & PostgreSQL**, **Agent B: Payments & Stripe India**, **Agent C: Environment, Docker, AWS & CI/CD**, **Agent D: Product, API & UI/UX**) and synchronized across `DOC-00`–`DOC-14`.

## 2. Specialist Agent Findings Summary
- **Agent A (PostgreSQL):** Designed `refund_requests` `COMPLETED`/`FAILED` lifecycle + active-only unique index, `Remaining Refundable/Returnable Quantity` formulas, separated `vendor_orders.fulfillment_status` & `refund_status`, `EXPIRED -> COMMITTED` late recovery, `lease_token` + `claim_version` fencing, 3-transaction durable checkout idempotency, 13-tx global lock hierarchy, `inventory_movements.delta` `on_hand` sign rules, and 12 cross-row reconciliation queries.
- **Agent B (Payments & Stripe India):** Verified `payment_intents/search` is **unavailable to merchants in India** (`docs.stripe.com`), designed the India-safe 3-situation recovery + `GET /v1/refunds?payment_intent=...` model, added `payload_scrubbed_at` + `409 PAYLOAD_SCRUBBED` replay guard, and verified `stripe` `23.3.0` (`engines.node >= 20`).
- **Agent C (Environment, Docker, AWS & CI):** Documented Options A/B/C for the `5.89 GB` Windows 10 Home host, removed local Docker Desktop as a Phase 1 gate in `DOC-10`, updated Vite `6.x` $\rightarrow$ `8.4.3`, GitHub Actions `v4` $\rightarrow$ `v6` (SHA-pinned), and fixed `DOC-09`/`DOC-10` Presigned PUT leftovers.
- **Agent D (Product, API & UX):** Split 11 combined multi-method rows in `DOC-06` into 27 individual endpoints, aligned `fulfillment_status`/`refund_status` across Customer/Vendor/Admin UIs, updated `DOC-07` `201` $\rightarrow$ `202` and deduplicated `TC-01`–`TC-36`, and updated `Phase 0.1` headers across `DOC-01`–`DOC-11`.

## 3. Stripe India Search Correction
Official Stripe documentation (`https://docs.stripe.com/api/payment_intents/search`) explicitly states: **"Search functionality is not available to merchants in India"** and warns that search indexing is eventually consistent. All `payment_intents/search` dependencies have been removed from `DOC-03`, `DOC-07`, `DOC-11`, `DOC-12`, and `DOC-14`.

## 4. Revised Payment Recovery
- **Situation A (Within 24h):** Retry with identical `Idempotency-Key` (`pi_create:{payment_id}` / `refund:{refund_id}:attempt:{N}`) and identical parameters.
- **Situation B (Beyond 24h, known `provider_intent_id`):** Retrieve directly via `PaymentProvider.retrievePaymentIntent()`.
- **Situation C (Beyond 24h, unknown `provider_intent_id`):** Transition to `RECONCILIATION_REQUIRED` / `FAILED_PERMANENTLY`, preserve internal `payment_id`, timestamp, and intended `metadata`, prevent blind duplicate creation, and require controlled provider investigation (`GET /v1/payment_intents` bounded `created` list as supplementary diagnostic evidence only + manual Stripe Dashboard check).
- **Refunds:** Within 24h retry with same key; beyond 24h query `GET /v1/refunds?payment_intent={provider_intent_id}` matching `metadata.refund_id` before any manual retry.

## 5. Refund-Request Lifecycle
`refund_requests.status` in [05-database-design.md](05-database-design.md) & [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) now tracks `PENDING` $\rightarrow$ `APPROVED` $\rightarrow$ `PROCESSING` $\rightarrow$ `COMPLETED` | `FAILED` (plus `REJECTED`, `CANCELLED`). Active-only uniqueness `UNIQUE (vendor_order_id) WHERE status IN ('PENDING', 'APPROVED', 'PROCESSING')` allows sequential partial refunds after `COMPLETED`.

## 6. Partial Refund and Return Quantity Integrity
Under `orders -> vendor_orders -> order_items FOR UPDATE`, server enforces `Remaining Refundable Qty = Purchased - Reserved ('PENDING','APPROVED','PROCESSING') - Completed ('COMPLETED')` and `Remaining Returnable Qty` across `refund_request_items` and `return_request_items` (enforced by cross-row reconciliation queries #9–#11).

## 7. Separate Fulfillment and Refund State Model
`vendor_orders` in [05-database-design.md](05-database-design.md) & [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) now separates `fulfillment_status` (`AWAITING_PAYMENT`, `EXPIRED`, `CANCELLED`, `PAID`, `PROCESSING`, `SHIPPED`, `DELIVERED`) from `refund_status` (`NONE`, `CANCELLATION_PENDING`, `REFUND_REQUESTED`, `REFUND_PENDING`, `PARTIALLY_REFUNDED`, `REFUNDED`). Parent `orders.status` transitions to `PARTIALLY_REFUNDED`/`REFUNDED` only when `refunds.status = 'SUCCEEDED'`.

## 8. Late-Payment Reservation Recovery
When `payment_intent.succeeded` arrives for an `EXPIRED` order (`DOC-03` §2.4): lock `orders -> payments -> vendor_orders -> order_items -> inventory -> stock_reservations`, verify all items have `on_hand - reserved >= qty` (all-or-nothing), transition `stock_reservations` `EXPIRED -> COMMITTED` in place (preserving `UNIQUE (order_item_id)`), decrement **only `on_hand`** (never `reserved`), and write `SALE` movement. If any item lacks stock, transition to `RECONCILIATION_REQUIRED` and enqueue order-level refund.

## 9. Worker Fencing and Lease Design
`outbox_events` and `webhook_events` include `lease_token UUID` and `claim_version INTEGER`. Claims increment `claim_version` and issue a new `lease_token`; completions and renewals check `WHERE id = $1 AND lease_token = $2 AND claim_version = $3 AND lease_expires_at > NOW()`. A 0-row fenced update forces an immediate `ROLLBACK`. Delivery is at-least-once with idempotent/reconciled side effects.

## 10. Checkout Idempotency Correction
Replaced the contradictory rollback-with-insert flow with a **3-transaction model** in `checkout_idempotency_keys` (Tx 1: short `IN_PROGRESS` claim with `lease_token`; Tx 2: domain tx + fenced `COMPLETED`; Tx 3: short `FAILED` update after Tx 2 rollback), removed redundant `orders.idempotency_key`, and added `UNIQUE (id, customer_id)` on `orders` + composite FK `(order_id, customer_id)`.

## 11. Final Transaction Locking Hierarchy
All **13 transaction types** in [03-business-rules-and-state-machines.md](03-business-rules-and-state-machines.md) (§2.5) follow root-first order (`orders -> payments -> vendor_orders -> order_items -> inventory -> stock_reservations -> refund/return/settlement/reconciliation`), including `Simulated settlement` (`orders -> vendor_orders -> vendor_settlements`), with the new-checkout `inventory`-first exception and separate `SKIP LOCKED` worker claims.

## 12. Windows Development Strategy
On the owner's `5.89 GB` Windows 10 Home host (Build `19045.7943`, Windows 10 EOS Oct 14, 2025), **Docker Desktop is NOT a Phase 1 acceptance gate** ([09-devops-aws-cicd-architecture.md](09-devops-aws-cicd-architecture.md), [10-development-roadmap.md](10-development-roadmap.md)). Supported paths: **Option A** (Windows-native Node `v24.21.0` + PG 18 + local/WSL2 Redis), **Option B** (existing Fedora dual-boot native Docker), or **Option C** (≥ 8 GB host). Safe `robocopy` relocation from OneDrive to `C:\dev\StoreFront` is documented for owner execution.

## 13. Docker and GitHub CI Strategy
GitHub Actions `ci.yml` on `ubuntu-latest` executes `docker compose -f docker-compose.test.yml` (ephemeral PostgreSQL 18 + Redis 7.4) and `node:24-slim` multi-stage Docker build verification, ensuring full container parity independent of local Windows RAM limits.

## 14. Technology Version Matrix
Verified `2026-12-15` in [12-technical-research-references.md](12-technical-research-references.md): Node.js `24 LTS` (`Krypton`), React `19.3.1`, TypeScript `5.9.3`, **Vite `8.4.3`** (replacing EOL Vite 6), Express `5.3.0`, `pg` `8.23.1`, `node-pg-migrate` `9.0.1`, **`stripe` `23.3.0`**, `@aws-sdk/client-s3` `3.1190.0`, `@aws-sdk/s3-presigned-post` `3.1189.0`, PostgreSQL `18.7` (RDS), Redis `7.4.12` (Valkey on ElastiCache scale-up), and **GitHub Actions `v6`** (`actions/checkout@v6`, `actions/setup-node@v6`, `aws-actions/configure-aws-credentials@v6`, SHA-pinned).

## 15. API and Roadmap Corrections
Split 11 combined rows in [06-rest-api-design.md](06-rest-api-design.md) into 27 individual endpoints, added `409 PAYLOAD_SCRUBBED` on webhook replay, exposed separated `fulfillment_status` & `refund_status`, aligned `DOC-04`/`DOC-09`/`DOC-10` to Presigned POST (`quarantine/` $\rightarrow$ `published/`), and unified `202 Accepted` across `DOC-03`, `DOC-06`, `DOC-07`, `DOC-08`, and `DOC-10`.

## 16. Final Test Matrix Count and IDs
Unified [07-security-and-testing-strategy.md](07-security-and-testing-strategy.md) (§2.2) into **40 deduplicated, numbered scenarios (`TC-01`–`TC-40`)** with 6-part specifications (initial state/action, HTTP/worker outcome, DB state & absent side effects, pass criteria). All tests remain planned for Phases 1–7.

## 17. Remaining Risks & 18. Owner Decisions
- **Owner Decisions Pending:** (1) Relocate local repo from OneDrive to `C:\dev\StoreFront` and select Option A/B/C for local DB/Redis; (2) Authorize paid AWS provisioning before staging/Phase 7; (3) Supply Stripe test keys (or use `MockPaymentAdapter` locally) and confirm illustrative `PLATFORM_COMMISSION` bps rate in Phase 6.
- **Deferred Risks:** Single-EC2 non-HA topology (`OD-07`), Stripe India invite-only/domestic-method limits (`OD-03`), and Windows 10 Home ESU/OS lifecycle.

## 19. Document Traceability & Closure Matrix

| Finding ID | Root Cause | Documents Changed | Correction | Verification Method | Status |
|---|---|---|---|---|---|
| **CF-01** | `payment_intents/search` unavailable in India | `DOC-03`, `DOC-07`, `DOC-11`, `DOC-12`, `DOC-14` | Removed Search API; added 3-situation recovery + `refunds/list` | `TC-16`, `TC-33` (Phase 5/6) | **Design correction complete; awaiting implementation verification** |
| **CF-02** | `refund_requests` index blocked 2nd partial refund | `DOC-03`, `DOC-05`, `DOC-07` | Added `PROCESSING`/`COMPLETED`/`FAILED` + active-only index + item qty formulas | `TC-28`, `TC-29`, `TC-30` (Phase 6) | **Design correction complete; awaiting implementation verification** |
| **CF-03** | Combined `vendor_orders.status` erased fulfillment | `DOC-02`, `DOC-03`, `DOC-05`, `DOC-06`, `DOC-08` | Separated `fulfillment_status` & `refund_status` across DB/API/UI | `TC-27` (Phase 6) | **Design correction complete; awaiting implementation verification** |
| **CF-04** | `EXPIRED` reservation recovery lacked atomic spec | `DOC-03`, `DOC-05`, `DOC-07` | Defined `EXPIRED -> COMMITTED` all-or-nothing recovery (`on_hand` only) | `TC-21`, `TC-22` (Phase 5) | **Design correction complete; awaiting implementation verification** |
| **CF-05** | Workers lacked `lease_token` / `claim_version` fencing | `DOC-03`, `DOC-05`, `DOC-07` | Added `lease_token`, `claim_version`, 0-row rollback enforcement | `TC-14`, `TC-17` (Phase 5) | **Design correction complete; awaiting implementation verification** |
| **CF-06** | `ROLLBACK` erased `FAILED` checkout idempotency | `DOC-03`, `DOC-05`, `DOC-07` | 3-tx idempotency flow + composite `(order_id, customer_id)` FK | `TC-09`, `TC-10`, `TC-11` (Phase 5) | **Design correction complete; awaiting implementation verification** |
| **CF-07** | Lock protocol & ledger/movement gaps | `DOC-03`, `DOC-05`, `DOC-07` | 13-tx root-first lock order, `on_hand` sign rules, 14 SQL checks | `TC-20`–`TC-26`, `TC-35`, `TC-39` (Phase 5/6) | **Design correction complete; awaiting implementation verification** |
| **CF-08** | Windows 10 5.89 GB RAM / Vite 6 / Actions v4 / PUT drift | `DOC-00`–`DOC-12`, `DOC-14` | Options A/B/C separated commands, OneDrive guide, Vite `8.4.3`, `stripe` `23.3.0`, Actions `v6`, Presigned POST, exclusive `202` | Owner decision + `TC-07`, `TC-08` (Phase 1 CI) | **Design correction complete; owner decision pending on host** |
| **CF-09** | `(EXPIRED, REFUND_PENDING)` rejected by `vendor_orders` `CHECK` | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07` | Refined `CHECK` allowing `(EXPIRED, NONE/REFUND_PENDING/REFUNDED)` while blocking invalid pairs | `TC-22`, `TC-37` (Phase 1/5) | **Design correction complete; awaiting implementation verification** |
| **CF-10** | `FAILED -> APPROVED` refund retry blocked by `UNIQUE (refund_request_id)` | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-10` | Added `refund_attempts` history entity + per-attempt idempotency keys + 5-case retry policy | `TC-33`, `TC-38` (Phase 6) | **Design correction complete; awaiting implementation verification** |
| **CF-11** | `vendor_settlements` prematurely `REVERSED` on refund approval | `DOC-03`, `DOC-05`, `DOC-07`, `DOC-10` | Added `REFUND_HOLD`; `REVERSED` only after confirmed full `SUCCEEDED` refund; partial/failed returns to `ELIGIBLE` | `TC-35`, `TC-39` (Phase 6) | **Design correction complete; awaiting implementation verification** |
| **CF-12** | `CREATE_PAYMENT_INTENT` vs `CANCEL_PAYMENT_INTENT` race on `NULL` ID | `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-10` | Added `payments.cancel_requested_at`, post-Stripe lock check + re-arm `CANCEL`, `/payment-session` expiration guard | `TC-12`, `TC-40` (Phase 5) | **Design correction complete; awaiting implementation verification** |

## 20. Phase 1 Readiness Acceptance Criteria
All 10 Phase 1 Entry Gate criteria are satisfied at the architecture/documentation level. Implementation begins only after the owner reviews this closure and approves local repository relocation (`C:\dev\StoreFront`) and local DB/Redis option (Option A primary vs B/C).

## 21. Final Phase 0.2.1 Review Remediation Record
Resolved the six post-`378c2af` independent review findings across `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-09`, `DOC-10`, `DOC-14`, and `DOC-15`:
1. **`vendor_orders` `(EXPIRED, REFUND_PENDING)` constraint contradiction** (`CF-09`).
2. **`refund_attempts` multi-attempt refund retry architecture** (`CF-10`).
3. **`vendor_settlements` `REFUND_HOLD` & confirmed-only reversal** (`CF-11`).
4. **`CREATE_PAYMENT_INTENT` vs `CANCEL_PAYMENT_INTENT` race coordination** (`CF-12`).
5. **Exclusive `202 Accepted` checkout API contract** (removed optional `201` fast path across `DOC-03`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-10`, `DOC-14`, `DOC-15`).
6. **Separated Windows/Linux host command blocks in `DOC-09`** (Option A Windows-native primary, Option B Fedora Docker, Option C ≥ 8 GB machine).
