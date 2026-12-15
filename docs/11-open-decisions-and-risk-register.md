# Open Decisions and Risk Register: Storefront — Inventory Platform

**Document ID:** `DOC-11`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** All Pre-Implementation Decisions Locked & Closed (`2026-12-15`)

---

## 1. Classification Legend

- **Confirmed / Locked:** Explicitly approved by the Project Owner in Phase 0 / Phase 0.1. Implementation must adhere strictly to these decisions.
- **Portfolio Scope Boundary:** Explicit boundary separating demonstration features from real commercial/statutory systems.

---

## 2. Resolved Architectural & Business Decisions

### `OD-01` — Database Access Technology *(LOCKED)*
- **Decision:** **`node-postgres` (`pg`) + `node-pg-migrate`** using raw parameterized SQL (`$1, $2`).
- **Rejected Alternatives:** Drizzle ORM and Prisma ORM. No ORM may be introduced.
- **Rationale:** Concurrent inventory reservation, deterministic multi-row locking (`ORDER BY variant_id ASC FOR UPDATE`), `SKIP LOCKED` outbox/expiry sweeps, composite foreign keys, partial unique indexes, and explicit `CHECK` constraints require direct, transparent SQL control without ORM abstraction mismatch.
- **Architecture Pattern:** Clean `Repository` (parameterized SQL + typed query result mapping) $\rightarrow$ `Service` (business logic & transaction boundaries via `withTransaction`) $\rightarrow$ `Controller`.

### `OD-02` — Authentication & Session Strategy *(LOCKED)*
- **Decision:** **Short-lived JWT Access Token (~15m) + Rotating Database-Backed Refresh Token Cookie (~7d)**.
- **Configuration Rules:**
  - Access token stored **in application memory only** and sent via `Authorization: Bearer <token>`. Never stored in `localStorage` or `sessionStorage`.
  - Refresh token stored in an `HttpOnly`, `Secure` (in production), `SameSite=Lax` cookie, hashed (SHA-256) in PostgreSQL `refresh_tokens` with session `family_id`.
  - **Refresh Rotation & Reuse Detection:** Every successful `POST /api/v1/auth/refresh` rotates the refresh token and invalidates its predecessor; presenting a previously rotated/revoked token triggers immediate revocation of the entire token `family_id` and writes a security audit event.
  - **CSRF Protection:** Cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`, `/auth/logout-all`) enforce double-submit CSRF token / `Origin` validation.
  - **Strict JWT Validation:** Verify `iss`, `aud`, pinned `alg`, `exp`, and `nbf`.
  - **No Redis Dependency:** Authentication never depends on Redis availability.
  - **Deactivation / Revocation:** Setting `users.is_active = false` revokes all active refresh tokens immediately; `GET /me/sessions` and `DELETE /me/sessions/:id` allow device/session revocation.

### `OD-03` — Payment Provider, Stripe India Constraints & Vendor Ledger *(LOCKED)*
- **Official Stripe India Research (Verified `2026-12-13` via `support.stripe.com` & `docs.stripe.com`):**
  1. New Stripe accounts in India are **invite-only** (focused on international expansion).
  2. Business structure and KYC/export compliance vary by entity type (Company, LLP, Sole Proprietorship; individuals excluded from exports; IEC/RBI purpose codes required for physical exports).
  3. **Separate Charges and Transfers** and standalone transfers to connected accounts are **not supported** for Stripe Connect accounts in India; cross-border payouts are restricted outside US/CA/UK/EEA/Switzerland.
  4. Domestic Indian local payment methods (**UPI, Netbanking, BNPL, EMIs**) are **not supported** on India-based Stripe accounts (cards only; cross-border UPI applies only to non-India Stripe accounts).
- **Approved Architecture:**
  - **Stripe Test Mode Only:** Genuine `PaymentIntent` & `Refund` integration in test mode (test cards) behind a clean **`PaymentProvider` interface**:
    - `StripePaymentAdapter`: real Stripe SDK test-mode adapter.
    - `MockPaymentAdapter`: lightweight adapter strictly for automated tests and explicitly labelled local demos when Stripe test credentials are unavailable. **Never** silently replaces Stripe when `NODE_ENV=production`.
  - **Out of Scope:** Stripe Connect, real vendor bank payouts, live commercial charges, and raw card/CVV storage.
  - **Simulated Vendor Payable Ledger:** `vendor_ledger_entries` and `vendor_settlements` track platform-held payables for portfolio demonstration only, explicitly labelled as **simulated** (never represented as real bank transfers).

### `OD-04` — Multi-Vendor Refund & Shipping Policy *(LOCKED)*
- **Decision:** Shipping is configured and calculated **per vendor suborder** (`stores.flat_shipping_minor` $\rightarrow$ `vendor_orders.shipping_minor`) and summed into `orders.shipping_minor`.
- **Refund Rule:** Cancelling or refunding a vendor suborder before shipment refunds that suborder's `total_minor` (subtotal + tax + shipping) cleanly without prorating across other vendors. Post-delivery partial/item refunds calculate exact refundable minor units.

### `OD-05` — Inventory Reservation Expiration TTL *(LOCKED)*
- **Decision:** **15 minutes** (`expires_at = NOW() + INTERVAL '15 minutes'`), swept every **60 seconds** by the reservation expiry worker using `FOR UPDATE SKIP LOCKED`.

### `OD-06` — Product Image Access Strategy (Private S3 + CloudFront OAC) *(LOCKED)*
- **Decision:** Private S3 bucket (`Block Public Access = ON`) for storage, **backend-generated short-lived direct-to-S3 Presigned POST policies** (`@aws-sdk/s3-presigned-post`) into `quarantine/{storeId}/{uuid}` (`content-length-range: 1..5242880` for 5 MiB cap + MIME allowlist, followed by server-side `HeadObject`, checksum, and `Range: bytes=0-15` magic-byte verification, promotion via `CopyObject` to immutable `published/`, and quarantine deletion), and **Amazon CloudFront with Origin Access Control (OAC)** serving `published/*` only (never routing presigned uploads through CloudFront OAC and never exposing `quarantine/*`).
- **Cost & Provisioning Note:** CloudFront + S3 staging/production incurs minor AWS usage costs (no paid resources provisioned in Phase 0.1). Local dev/CI uses mock/local S3-compatible or presigned test stubs until staging is authorized.

### `OD-07` — Redis Hosting on AWS *(LOCKED)*
- **Decision:** **Dockerized Redis on EC2** (`maxmemory`, `allkeys-lru` eviction, restart policy `unless-stopped`, cache-only data) for initial single-EC2 portfolio deployment; migrate to AWS ElastiCache when scaling beyond a single EC2 host.
- **Operational Reality:** Redis shares CPU/RAM on the EC2 host (not zero-cost), and a single EC2 instance is **not** a highly available or fault-tolerant production architecture. Redis unavailability degrades gracefully to PostgreSQL.

### `OD-08` — Marketplace Country, Currency & Configurable Tax Boundary *(LOCKED)*
- **Decision:** **India**, **INR only (`₹`, `CHAR(3) = 'INR'`)**, single-currency checkout.
  - All monetary values stored in **integer paise** (`1 INR = 100 paise`) as PostgreSQL `BIGINT`.
  - Zero JavaScript floating-point financial math; customer-facing formatting via `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.
- **Configurable Demo Tax Boundary:**
  - `tax_profiles` models configurable **demonstration** GST-style classifications (e.g., `GST_DEMO_0`, `GST_DEMO_5`, `GST_DEMO_12`, `GST_DEMO_18`—clearly labelled as **portfolio demonstration data**, not legally authoritative HSN/SAC rates).
  - Seller state code (`stores.state_code`) vs. delivery address state code (`shipping_address_snapshot.state_code`) determines demo component split:
    - Same `state_code` $\rightarrow$ Intra-state (`CGST` + `SGST`, deterministic integer split: `cgst = floor(tax / 2)`, `sgst = tax - cgst`).
    - Different `state_code` $\rightarrow$ Inter-state (`IGST`, full rate).
  - `order_items` and `order_item_tax_components` persist immutable tax snapshots (`taxable_amount_minor`, `tax_classification_code`, `component_type`, `rate_bps`, `tax_amount_minor`, `seller_state_code`, `delivery_state_code`) so historical orders never change when `tax_profiles` are edited.
  - **Explicitly Excluded:** Legally verified GST rate schedules, GSTIN verification, GSTR filing, e-invoicing/IRN, ITC set-off, and statutory tax accounting.

---

## 3. Risk Register

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| **R-01** | Deadlocks during multi-item concurrent checkout | Medium | High | Sort `variant_id ASC` before `SELECT ... FOR UPDATE`; keep tx short; retry transient `40P01` deadlock errors |
| **R-02** | Stripe API response lost or key expires (>24h) after `PaymentIntent` / `Refund` creation | Medium | High | Fenced lease-based outbox (`lease_token`, `claim_version`) + `Idempotency-Key` within 24h. **Beyond 24h (India-safe, no `payment_intents/search`):** known `provider_intent_id` uses `retrievePaymentIntent()`; unknown `provider_intent_id` enters `RECONCILIATION_REQUIRED` + manual Stripe Dashboard check; uncertain refunds query `GET /v1/refunds?payment_intent=...` (empty list $\neq$ absence) and stay reserved in `RECONCILIATION_REQUIRED` (`UNCERTAIN_RECONCILIATION`) until admin resolution |
| **R-03** | Late Stripe webhook arrives after 15m reservation expired | Low | High | Lock inventory; if `available >= qty`, re-acquire & commit; if unavailable, record `payment_reconciliation_records` (`STOCK_CONFLICT_AFTER_EXPIRY`) and trigger automatic/admin-reviewed refund |
| **R-04** | Out-of-order or concurrent duplicate Stripe webhooks | Medium | High | Unique `webhook_events.stripe_event_id`, row-level `FOR UPDATE` on `payments`/`orders`, monotonic state guards, `livemode === false` check in test mode |
| **R-05** | Redis cache serves stale price, suspended vendor, or deleted image reference | Medium | Medium | Explicit cache invalidation on mutations, short TTL (60–300s) with jitter, server-side checkout price recomputation; public images served via CloudFront OAC (no expiring presigned GET URLs) |
| **R-06** | Malicious file upload (SVG XSS, spoofed MIME, >5 MiB) | Medium | High | Presigned POST `content-length-range: 1..5242880` + `quarantine/` prefix + magic-byte/checksum check before promoting to `published/`; CloudFront OAC serves `published/*` only |
| **R-07** | Refresh token theft / replay | Low | High | `HttpOnly`/`Secure`/`SameSite=Lax` cookie, SHA-256 hashed in DB, rotation on every refresh, full `family_id` revocation on reuse detection |
| **R-08** | Stripe India account invite-only constraint blocks live test keys | Medium | Medium | `PaymentProvider` interface allows `MockPaymentAdapter` in CI/local demos while keeping `StripePaymentAdapter` ready for test keys; production config fails fast if mock is active |
| **R-09** | Unintended AWS costs during development | Low | Medium | Use local Docker for Phases 1–6; require explicit owner approval before provisioning RDS/EC2 in Phase 7 |
