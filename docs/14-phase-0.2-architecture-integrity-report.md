# Phase 0.2 Architecture Integrity & Development Readiness Report: Storefront — Inventory Platform

**Document ID:** `DOC-14`  
**Phase:** Phase 0.2 — Final Architecture Integrity and Development Readiness  
**Baseline Commit:** `ade5b56` (`docs: refine Phase 0 architecture for India INR portfolio scope`)  
**Status:** Pre-Implementation Readiness Verified (`2026-12-14`)  
**Disclaimer:** All items below reflect **documentation and design-level verification** only. No application code, database migrations, automated tests, or AWS resources have been created or executed in Phase 0.2.

---

## 1. Executive Summary

An exhaustive, cross-document audit of `DOC-00` through `DOC-13` identified **seven root-cause architectural, schema, state-machine, and security contradictions** that would have caused implementation blockers or financial/concurrency bugs during Phases 1–6. Every contradiction was traced to its root cause, verified against official Stripe, AWS S3/CloudFront, Express 5, and Node.js documentation, and resolved consistently across all affected documents.

---

## 2. Root-Cause Findings & Cross-Document Resolutions

| ID | Root-Cause Issue Found in Phase 0.1 Docs | Impact if Left Unresolved | Resolution Applied | Affected Docs |
|---|---|---|---|---|
| **INT-01** | `outbox_events.event_type` in `DOC-05` only permitted `('CREATE_PAYMENT_INTENT', 'CANCEL_PAYMENT_INTENT')`, omitting `'CREATE_REFUND'` required by `DOC-03` for admin-approved refunds and reconciliation refunds. | Refund outbox insertions would fail `CHECK` constraints or bypass outbox reliability. | Added `'CREATE_REFUND'` to `outbox_events.event_type` and `'PAYMENT'`, `'REFUND'` to `aggregate_type`. | `DOC-05` |
| **INT-02** | `payments` in `DOC-05` specified an ambiguous `client_secret_encrypted_or_ephemeral` column, while `DOC-03` implied `201 Created` always returned `client_secret` synchronously despite async outbox dispatch (`DOC-06` `/payment-session`). | Ambiguous secret persistence and race conditions when outbox dispatch is async. | Removed `client_secret` storage from PostgreSQL; `client_secret` is returned on fast-path dispatch or retrieved via `PaymentProvider.retrievePaymentIntent()` in `GET /orders/:orderId/payment-session`. Clarified `POST /retry-payment` preconditions (`PENDING_PAYMENT`, active reservation, prior intent `CANCELED`). | `DOC-03`, `DOC-05`, `DOC-06` |
| **INT-03** | **State Machine Dead-Ends:** (a) `vendor_orders` transitioned `AWAITING_PAYMENT -> CANCELLED` on expiry, leaving no valid transition to `PAID` if a late webhook re-acquired stock; (b) `orders` had no outgoing transition from `RECONCILIATION_REQUIRED` after refund resolution; (c) rejecting a refund on a `SHIPPED` suborder unconditionally transitioned to `DELIVERED`; (d) `DOC-06` lacked RMA `authorize`/`receive` endpoints for `return_requests`. | Late-webhook recovery and post-shipment return workflows would violate state machine guards. | Added `EXPIRED` to `vendor_orders.status`; added `RECONCILIATION_REQUIRED -> REFUNDED` and parent status aggregation rule; added `delivered_at IS NULL` check for rejected refund restoration; added `/vendor/returns/:returnId/decision` and `/receive` endpoints and physical return gate on refund approval. | `DOC-03`, `DOC-05`, `DOC-06` |
| **INT-04** | **S3 & CloudFront OAC Contradictions:** (a) `DOC-11` (`R-05`) still referenced stale Phase 0 `"expired S3 URL"` and `"presigned GET TTL > Redis TTL"`; (b) `DOC-04` mentioned presigned GET; (c) Presigned PUT size enforcement (`5 MB`) and magic-byte verification flow lacked concrete S3 SigV4 `ContentLength` + `HeadObject`/`GetObject` mechanics; (d) `product_images` lacked a single-primary-image partial unique index. | Presigned PUTs without signed `ContentLength` allow oversized uploads; routing presigned URLs through CloudFront OAC breaks SigV4 signatures. | Removed all presigned GET references for public catalog; specified direct-to-S3 Presigned PUT with signed `ContentLength <= 5 MB` and `ContentType`, followed by `HeadObject` + `GetObject (Range: bytes=0-15)` magic-byte verification on `/images` and `PATCH /vendor/store` (with `DeleteObject` on failure); added `UNIQUE (product_id) WHERE is_primary = TRUE`. | `DOC-04`, `DOC-05`, `DOC-06`, `DOC-07`, `DOC-11`, `DOC-12` |
| **INT-05** | **Tax & Financial Integrity Gaps:** (a) `DOC-03` compared free-text `stores.state` instead of `state_code`; (b) odd-paise intra-state `CGST`/`SGST` 50/50 split lacked integer rounding rules; (c) `refunds.vendor_order_id` was non-nullable, blocking order-level `RECONCILIATION_REQUIRED` refunds; (d) `orders`, `vendor_orders`, `order_items`, and `inventory_movements` lacked arithmetic/non-zero `CHECK` constraints. | Free-text state mismatches, fractional paise bugs, and blocked reconciliation refunds. | Standardized on `state_code`; defined deterministic integer paise rounding (`cgst = floor(tax / 2)`, `sgst = tax - cgst`); made `refunds.vendor_order_id` nullable; added arithmetic `CHECK` constraints on `orders`, `vendor_orders`, `order_items`, and `delta <> 0` on `inventory_movements`; clarified `PLATFORM_COMMISSION` base (`subtotal_minor`). | `DOC-03`, `DOC-05`, `DOC-11` |
| **INT-06** | **CSRF Mechanism Ambiguity:** `DOC-07` required double-submit CSRF on `/auth/refresh`, `/auth/logout`, `/auth/logout-all` without specifying cookie/header names. | Frontend/backend CSRF implementation mismatch in Phase 2. | Specified readable `csrf_token` cookie (`SameSite=Lax`, `Secure` in prod) + `X-CSRF-Token` header + `Origin`/`Referer` allowlist validation. | `DOC-07` |
| **INT-07** | **Minor Documentation Hygiene:** Duplicate step number `5.` in `DOC-02` Section 4; `DOC-10` roadmap overview needed Phase 0.2 traceability. | Minor editorial inconsistency. | Fixed numbering in `DOC-02`; updated `DOC-10` and added `DOC-14`. | `DOC-02`, `DOC-10`, `DOC-14` |

---

## 3. Official Technical Verification Summary (`2026-12-14`)

- **Stripe PaymentIntents & `client_secret` (`docs.stripe.com`):** Confirmed `stripe.paymentIntents.retrieve(id)` returns `client_secret` server-side using `sk_...` without requiring an idempotency key (`GET`), while `createPaymentIntent` uses `Idempotency-Key` (`pi_create:{payment_id}`) for safe retries.
- **Express 5 & Raw-Body Webhooks (`expressjs.com`, `docs.stripe.com`):** Confirmed `express.raw({ type: 'application/json' })` must be mounted on `POST /api/v1/webhooks/stripe` before any global `express.json()` middleware so `req.body` remains an unparsed `Buffer` for `stripe.webhooks.constructEvent()`.
- **AWS S3 Presigned PUT & CloudFront OAC (`docs.aws.amazon.com`):** Confirmed S3 Presigned PUT enforces exact byte size only when `ContentLength` is included in SigV4 signed headers, and S3 presigned URLs must target S3 directly (not CloudFront OAC, which re-signs origin requests).
- **Node.js 22 LTS (`nodejs.org`):** Confirmed Node.js 22 (`Jod`) is in Maintenance LTS through **April 30, 2027**, aligning with `node:22-slim` Docker targets.

---

## 4. Development Readiness Gate

All 15 planning documents (`DOC-00`–`DOC-14`) are internally consistent across domain state machines, PostgreSQL schema/constraints, REST API contracts, security controls, UI/UX specs, and AWS/Docker deployment architecture. **The blueprint is ready for Phase 1 implementation.**
