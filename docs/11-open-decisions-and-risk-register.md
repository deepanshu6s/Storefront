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
  - **CSRF Protection:** Cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`, `/auth/logout-all`) enforce double-submit CSRF token / `Origin` validation. See **`OD-12`** for logout with expired access JWT and cross-tab Web Locks refresh coordination.
  - **Strict JWT Validation:** Verify `iss`, `aud`, pinned `alg`, `exp`, and `nbf`.
  - **No Redis Dependency:** Authentication never depends on Redis availability.
  - **Password Hashing:** Governed by **`OD-09`** (`node:crypto` asynchronous `scrypt`).
  - **Deactivation / Revocation:** Setting `users.is_active = false` revokes all active refresh tokens immediately; `GET /me/sessions` and `DELETE /me/sessions/:id` allow device/session revocation. Authenticated requests re-check `users.is_active` and `user_roles` in PostgreSQL.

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

### `OD-09` — Password Hashing (`node:crypto` Async `scrypt`) *(LOCKED — Phase 2 Decision Lock)*
- **Decision:** Use **Node.js 24 built-in `node:crypto` asynchronous `scrypt`** (never `scryptSync`). *(Supersedes earlier ambiguous `Argon2id`/`bcrypt`/`bcryptjs` wording in `DOC-04`, `DOC-07`, `DOC-09`, and `DOC-10`; prior wording is preserved in history rather than silently erased.)*
- **Approved Initial Profile:**
  - `N = 16384` (`2^14`), `r = 8`, `p = 5`, derived key length **`64` bytes**, random salt **`>= 16` bytes** per password (`crypto.randomBytes(16)`), explicit **`maxmem = 33554432` (`32 MiB`)**.
  - **Empirical Note (Node `v24.20.0`):** `N=16384, r=8, p=5` succeeds with `maxmem = 32 MiB` (~211 ms single-call on the ~5.7 GiB dev host) and fails with `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` at `maxmem = 16 MiB` because OpenSSL's internal scrypt working memory exceeds 16 MiB.
  - Constant-time verification via **`crypto.timingSafeEqual`** (after checking equal buffer lengths); dummy hash verification for unknown-email login attempts.
  - **Versioned Encoding:** Store an unambiguous, self-describing format (e.g., `$scrypt$v=1$N=16384,r=8,p=5$<salt_b64url>$<key_b64url>`) so verification recognizes older parameter versions and supports transparent upgrade-on-login later.
  - **No Silent Truncation & Password Policy (NIST SP 800-63B-4 Amendment — Phase 2 Security Design Review):** StoreFront Phase 2 does **not** implement MFA. Accordingly, single-factor memorized-secret policy replaces the earlier 8-character draft:
    - **Minimum:** **15 Unicode code points**, counted consistently **after** Unicode NFC normalization (`[...normalized].length`, not UTF-16 `.length`).
    - **Maximum:** **512 UTF-8 bytes** (`Buffer.byteLength(normalized, 'utf8') <= 512`), rejected with `400` (never silently truncated or trimmed).
    - **Unicode NFC Normalization:** Apply `String.prototype.normalize('NFC')` identically on **registration, login, and password change** before length counting, blocklist lookup, hashing, and verification.
    - **Allowed Characters:** Accept spaces and Unicode characters; **no arbitrary composition requirements** (no forced uppercase/digit/symbol rules).
    - **Blocklist:** Reject common and compromised passwords via a **locally bundled, versioned blocklist** — never send raw passwords to external checking services.
  - **Stored-Hash Parsing & DoS Safeguards:**
    1. Strict parsing of stored hash encodings (reject malformed segments, invalid base64url, wrong key/salt lengths).
    2. Explicit **allowlist** of recognized version IDs and parameter profiles.
    3. Reject malformed or unsupported parameters **before** invoking `scrypt`.
    4. Prevent untrusted stored parameters from driving excessive CPU or memory consumption.
    5. Rate-limit authentication attempts (`/auth/login`, `/auth/register`, `/auth/refresh`).
    6. Test concurrent hashing, RSS memory consumption, and overload behavior.
    7. Support safe parameter upgrade to the current profile after successful authentication.
- **Security Trade-Off & Benchmark Gate:** Per the OWASP Password Storage Cheat Sheet, `scrypt` (`N=2^14, r=8, p=5`) is a **lower-memory OWASP-listed configuration** (~16 MiB working set) — it is **not** claimed stronger than Argon2id. It is chosen because it is memory-hard, built into Node.js 24 LTS, requires zero npm dependencies or native build toolchains in `node:24-slim`, and avoids `bcryptjs`'s silent 72-byte truncation and pure-JS event-loop blocking. **Mandatory gate before production release:** benchmark latency, RSS memory, and libuv threadpool contention (`UV_THREADPOOL_SIZE`, default `4`) under realistic concurrent `/auth/login` and `/auth/register` load.

### `OD-10` — Phase 2 Additive Database Hardening & 3-Identity Role Separation *(LOCKED — Phase 2 Decision Lock & Security Design Review)*
- **Decision:** Approve the design of a single additive Phase 2 `node-pg-migrate` hardening migration covering (after verifying actual Phase 1 schema):
  1. Append-only `audit_logs` trigger (`prevent_append_only_mutation()`) + least-privilege `app_user` grants (`SELECT`, `INSERT` only; `UPDATE`, `DELETE`, **`TRUNCATE`**, **`TRIGGER`**, ownership, and DDL **denied**).
  2. `refresh_tokens` rotation, non-self-replacement, expiry, single-active-per-family (`WHERE revoked_at IS NULL`), and composite ownership `(replaced_by_token_id, user_id, family_id)` (`ON DELETE SET NULL (replaced_by_token_id)` — verified valid for PostgreSQL 18 `ON DELETE`).
  3. One default address per user (`UNIQUE (user_id) WHERE is_default = TRUE`).
  4. `vendor_applications` review-field consistency `CHECK` (requiring `reviewed_by`/`reviewed_at` on decisions and non-empty `review_notes` on `REJECTED`) + single-`APPROVED` partial unique index (`WHERE status = 'APPROVED'`).
  5. Case-insensitive `stores.slug` uniqueness (`UNIQUE (LOWER(slug))`).
- **3-Identity Role Architecture & Credential Separation *(Required Across Local Compose, Integration Tests, CI, Staging & Prod)*:**
  - In Phase 1, `server/scripts/migrate.mjs` and `server/src/config/env.ts` both read `DATABASE_URL`, and `compose.yaml` (`storefront`) / `docker-compose.test.yml` (`storefront_test`) use a single superuser+owner role with no `app_user`. Phase 2 separates **three distinct identities**:
    1. **`storefront_owner`** (`NOLOGIN`): owns the schema, tables, sequences, and helper functions (`prevent_append_only_mutation`, `set_updated_at`).
    2. **`migrator`** (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`): authorized migration role (member of `storefront_owner`; executes migrations under `SET ROLE storefront_owner` via **`MIGRATION_DATABASE_URL`** — never injected into API/worker runtime).
    3. **`app_user`** (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`): application runtime identity connected via **`DATABASE_URL`**. Zero table ownership, zero membership in `storefront_owner` or `migrator`, cannot `SET ROLE` to either, cannot alter schema or triggers.
  - **Threat-Model Boundary:** `app_user` restrictions protect against runtime SQL/app compromise; **compromise of `storefront_owner`, `migrator`, or PostgreSQL superuser remains outside database-role protection**. Note that `BEFORE UPDATE OR DELETE` row triggers do **not** stop `TRUNCATE`; denying `TRUNCATE` privileges to `app_user` is mandatory (with an optional `BEFORE TRUNCATE` statement trigger as defense-in-depth).
- **Mandatory Read-Only Preflight & Safe `down` Migration Rule:** Before adding constraints/unique indexes, run read-only preflight queries checking existing data (default addresses, duplicate `APPROVED` apps, `LOWER(slug)` collisions, inconsistent review fields, invalid `refresh_tokens` replacement links, `CHECK` violations). Never silently delete, normalize, or rewrite business data. Rolling back (`down`) drops only newly added triggers, constraints, and indexes — never tables, audit history, or business data. *(Design locked here; SQL migration is NOT created or executed until Phase 2 implementation.)*

### `OD-11` — Admin Permission Boundaries & `SUPER_ADMIN` Provisioning *(LOCKED — Phase 2 Decision Lock & Security Design Review)*
- **Decision:** Resolve generic `Admin` wording in `DOC-06` and align `DOC-02`/`DOC-03`/`DOC-07`:
  - `CUSTOMER` and `VENDOR` are ordinary account roles.
  - `ADMIN_OPS` may activate/deactivate ordinary `CUSTOMER`/`VENDOR` accounts only. `ADMIN_OPS` **cannot** deactivate itself, another `ADMIN_OPS` account, or a `SUPER_ADMIN` account, and cannot grant or revoke administrative roles.
  - Only `SUPER_ADMIN` may grant or revoke the **`ADMIN_OPS`** role.
  - **The application HTTP API must never grant or revoke `SUPER_ADMIN`.** `SUPER_ADMIN` provisioning/recovery occurs strictly via a controlled, out-of-band operator procedure executed under the privileged `migrator` (`SET ROLE storefront_owner`) role — **never** `app_user`, credentials never stored in source code — with explicit expected-count guard to prevent uncontrolled multiple `SUPER_ADMIN` accounts.
  - **M5 Audit Attribution Prerequisite:** Current Phase 1 `audit_logs` has nullable `actor_id` (FK to `users`) and free-form `actor_role`, with **no** structured `actor_type`, `operator_identifier`, `authorized_by`, or `reason` columns. Before implementing M5 bootstrap/recovery, add additive attribution columns (or enforce structured `CHECK` constraints guaranteeing who authorized and performed any `OUT_OF_BAND_OPERATOR` event).
  - The **last active `SUPER_ADMIN`** cannot be deactivated or removed.
  - `SUPER_ADMIN` accounts are protected from ordinary user-status mutations; self-deactivation and self-demotion through ordinary admin endpoints are forbidden.
  - All admin mutations execute inside PostgreSQL transactions and append immutable `audit_logs` rows (`before_state`, `after_state`, `actor_id`, `actor_role`, `ip_address`).

### `OD-12` — Expired-JWT Logout & Cross-Tab Refresh Coordination *(LOCKED — Phase 2 Decision Lock & Security Design Review)*
- **Decision:**
  - **`POST /api/v1/auth/logout` with expired access JWT:** Accepts a valid refresh cookie + valid `X-CSRF-Token` double-submit header + allowlisted `Origin`/`Referer` **without** requiring a live access JWT. It revokes the matching `family_id` transactionally, clears auth and CSRF cookies with matching attributes, behaves idempotently when the cookie is absent/expired/already revoked, and never exposes session details to unauthenticated callers. CSRF and `Origin`/`Referer` checks remain strictly fail-closed.
  - **Refresh Concurrency & Multi-Tab Coordination:** Server-side reuse detection stays strict (presenting a previously rotated/revoked token revokes the entire `family_id`, commits the revocation + `audit_logs` row **before** returning `401`). To prevent legitimate multi-tab races from causing false lockouts:
    - **Primary:** Intra-tab single-flight refresh + **Web Locks API (`navigator.locks.request`)** cross-tab mutex.
    - **Fallback (when Web Locks is unavailable):** **IndexedDB transactional lock/lease** (short `readwrite` transaction storing coordination metadata `{ lockId, ownerTabId, leaseExpiresAt }` only — **never** tokens) with stale-lease recovery and bounded waiting. **`BroadcastChannel` alone is NOT a mutual-exclusion lock** and is used solely for coordination notifications (never carrying bearer tokens).
    - **No Shared Bearer Storage:** Tabs serialize their `POST /auth/refresh` calls against the latest shared `HttpOnly` cookie and hold each returned access JWT **strictly in their own memory**. Access and refresh tokens are **never** stored in `localStorage`, `sessionStorage`, or `IndexedDB`.

### `OD-13` — Phase 2 Non-Provisioning AWS Staging Preparation Boundary *(LOCKED — Phase 2 Decision Lock)*
- **Decision:** Phase 2 AWS preparation consists strictly of **non-provisioning repository design artifacts** (no Terraform in Phase 2, no AWS CLI calls, no accounts/resources/secrets/paid infra): JSON/YAML IAM OIDC trust & EC2 instance-profile policies, Security Group specifications, RDS TLS (`global-bundle.pem`) & pool config guidance, S3/CloudFront OAC policy templates (for Phase 3+), SSM parameter-name manifest (**names only, zero secret values**), `docker-compose.prod.yml` & edge Nginx design drafts, and AWS Budgets cost-alert + explicit approval checklists.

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
| **R-10** | `scrypt` CPU/memory contention under concurrent login bursts (`UV_THREADPOOL_SIZE` default `4`) | Medium | Medium | Explicit `maxmem = 32 MiB`, async `crypto.scrypt` only, strict hash-format/parameter allowlist before invoking `scrypt`, strict `/auth/*` rate limiting, `512`-byte UTF-8 input cap, mandatory concurrency/memory benchmark before prod release (`OD-09`) |
| **R-11** | False refresh-token reuse lockouts from legitimate simultaneous multi-tab refreshes | Medium | Medium | Keep strict server-side `family_id` reuse detection (`OD-02`) while adding intra-tab single-flight + Web Locks API cross-tab mutex (fallback: IndexedDB transactional lock/lease + `BroadcastChannel` notifications only; zero token storage) (`OD-12`) |
| **R-12** | Table-owner/superuser privilege bypasses `REVOKE UPDATE, DELETE` / `TRUNCATE` on `audit_logs`, `inventory_movements`, `vendor_ledger_entries` | Medium | High | 3-identity role separation (`storefront_owner` `NOLOGIN`, `migrator` via `MIGRATION_DATABASE_URL`, `app_user` via `DATABASE_URL` with `NOINHERIT`, no ownership/DDL/`TRUNCATE`/`TRIGGER` privileges) across local, test, CI, staging, prod (`OD-10`); owner/superuser compromise remains outside `app_user` boundary |
| **R-13** | Incomplete attribution on out-of-band `SUPER_ADMIN` bootstrap/recovery events | Low | High | Add M5 prerequisite `audit_logs` attribution columns (`actor_type`, `operator_identifier`, `authorized_by`, `reason`) + explicit expected-count guard in bootstrap CLI (`OD-11`) |
