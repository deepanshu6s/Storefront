# Technical Research & Official References: Storefront — Inventory Platform

**Document ID:** `DOC-12`  
**Phase:** Phase 0.2.1 — Technology & Compatibility Closure  
**Status:** Verified (`2026-12-15`)

---

## 2. Supported Technology Version Matrix (Verified `2026-12-15`)

| Layer / Tool | Selected Version | Support Status & Notes | Official Reference |
|---|---|---|---|
| **Node.js** | **24 LTS (`Krypton`)** | Maintenance LTS through **April 30, 2028**; matches `node:24-slim` and host `v24.21.0` | `https://nodejs.org/en/about/previous-releases` |
| **React** | **19.3.x (`19.3.1`)** | Current stable 19.x patch; compatible with Vite 8 + TypeScript 5 + TanStack Query v5 | `https://react.dev/versions` |
| **TypeScript** | **5.9.x (`5.9.3`)** | Current 5.x stable line; `"strict": true`, `"noImplicitAny": true` | `https://www.typescriptlang.org/docs/` |
| **Vite** | **8.4.x (`8.4.3`)** | Current supported Vite 8 release (Rolldown bundler; Vite 6 is EOL for regular maintenance) | `https://vite.dev/` |
| **Express** | **5.3.x (`5.3.0`)** | Active 5.x stable release (requires Node 18+); native async error forwarding | `https://expressjs.com/en/guide/migrating-5.html` |
| **PostgreSQL** | **18 (`18.7` RDS)** | Supported major on Amazon RDS (`18.1`–`18.7`, Standard Support until Feb 2031; PG 19 is Preview-only on RDS) | `https://www.postgresql.org/docs/release/18.7/` |
| **PG Driver / Migrations** | **`pg` `8.23.x` + `node-pg-migrate` `9.0.x`** | Raw parameterized SQL (`OD-01`), `INT8` as string / `BigInt`, Node 24 & PG 18 compatible | `https://node-postgres.com/` |
| **Redis** | **7.4 (`7.4.12` Extended)** | Extended release EOL **Dec 1, 2029**; pinned `redis:7.4-alpine` for Dockerized EC2 (`OD-07`). Note: AWS ElastiCache capped Redis OSS at 7.1 and uses **Valkey** (`7.2`/`8.x`) for managed scale-up | `https://redis.io/docs/latest/operate/oss_and_stack/management/security/` |
| **Docker** | **Docker Engine + Compose v2/v5** | Multi-stage `node:24-slim` builds in Linux CI & EC2 prod; note Windows 10 Docker Desktop requires ≥ 8 GB RAM | `https://docs.docker.com/desktop/setup/install/windows-install/` |
| **AWS Tooling** | **`@aws-sdk/client-s3` `3.1190.x` + `@aws-sdk/s3-presigned-post` `3.1189.x`** | Modular v3 SDK + CloudFront OAC + SSM/OIDC | `https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/` |
| **Stripe SDK** | **`stripe` `23.x` (`23.3.0`)** | `engines.node >= 20`, Node 24 LTS compatible; test mode `PaymentIntent` & `Refund` behind `PaymentProvider` | `https://docs.stripe.com/sdks` |
| **Frontend State / Testing** | **TanStack Query v5**, **Vitest**, **Supertest**, **Playwright** | Type-safe query caching, unit/integration/concurrency tests, E2E | `https://tanstack.com/query/latest` |
| **GitHub Actions** | **`actions/checkout@v6`**, **`actions/setup-node@v6`**, **`aws-actions/configure-aws-credentials@v6`** | Current v6 major releases (Node 24 runner support); pinned to full 40-char commit SHAs in workflows with OIDC `id-token: write` | `https://docs.github.com/en/actions` |
| **Password Hashing** | **Node.js 24 built-in `node:crypto` async `scrypt`** (`OD-09`) | `N=16384, r=8, p=5`, 64-byte key, ≥16-byte salt, `maxmem=32 MiB`; zero npm deps / zero native toolchain in `node:24-slim` | `https://nodejs.org/docs/latest-v24.x/api/crypto.html` |

---

## 1. Research Summary & Architectural Decisions

All research was conducted against official documentation during Phase 0. No findings or versions were invented.

### 1.1 Node.js & Express.js + TypeScript
- **Findings:**
  - Node.js transitioned to an annual release cadence (LTS in October), with **Node.js 22 (`Jod`)**, **Node.js 24 (`Krypton`)**, and **Node.js 26 (`Lithium`)** as supported LTS lines.
  - **Express 5** requires Node.js 18+, natively forwards rejected promises from `async` route handlers to error middleware (eliminating `express-async-handler`), and cleans up legacy routing/APIs.
- **Decision:** Target **Node.js 24 LTS (`Krypton`)** (`node:24-slim` in Docker) with **Express 5** and strict TypeScript (`"strict": true`, `"noImplicitAny": true`), paired with **`node-postgres` (`pg`) + `node-pg-migrate`** (`OD-01`).
- **References:**
  - Node.js Release Schedule: `https://nodejs.org/en/about/previous-releases`
  - Express.js Official Docs & Migration Guide: `https://expressjs.com/en/guide/migrating-5.html`

### 1.2 PostgreSQL Transactions & Explicit Row-Level Locking
- **Findings:**
  - `SELECT ... FOR UPDATE` locks selected rows until `COMMIT`/`ROLLBACK`, blocking concurrent `UPDATE`, `DELETE`, and conflicting `FOR UPDATE` / `FOR NO KEY UPDATE` / `FOR SHARE` statements.
  - `SKIP LOCKED` skips currently locked rows (ideal for background workers sweeping expired reservations without blocking).
  - PostgreSQL detects deadlocks automatically after `deadlock_timeout` and aborts one transaction; consistent lock ordering prevents deadlocks.
- **Decision:** Use `BEGIN` $\rightarrow$ `SELECT ... FROM inventory WHERE variant_id = ANY($1) ORDER BY variant_id ASC FOR UPDATE` $\rightarrow$ conditional update $\rightarrow$ `COMMIT`, keeping transactions strictly free of external HTTP calls (Stripe/S3).
- **References:**
  - PostgreSQL Explicit Locking (Chapter 13.3): `https://www.postgresql.org/docs/current/explicit-locking.html`
  - PostgreSQL `SELECT` Locking Clause: `https://www.postgresql.org/docs/current/sql-select.html`

### 1.3 Redis Cache-Aside & Stampede Prevention
- **Findings:**
  - Cache-aside reads Redis first, falls back to PostgreSQL on miss, writes back with bounded TTL, and explicitly `DEL`s keys on write/mutation.
  - High-traffic key expiration causes cache stampedes (thundering herd). Mitigation: **Single-flight mutex lock** (`SET lock_key 1 NX PX ...`) or probabilistic early expiration, plus TTL jitter.
- **Decision:** Implement Redis cache-aside exclusively for public catalog reads with TTL jitter and single-flight mutex on hot list/detail keys; never cache inventory authority.
- **References:**
  - Redis Cache-Aside Official Guide: `https://redis.io/docs/latest/develop/use-cases/cache-aside/`

### 1.4 Stripe Payments, Webhooks & India Marketplace Constraints
- **Findings (Retrieved `2026-12-13` from Official Stripe Docs & Support):**
  - `stripe.webhooks.constructEvent(rawBody, sig, webhookSecret)` requires the **exact unparsed raw request body** (`express.raw({ type: 'application/json' })`). Global `express.json()` middleware must not parse the webhook route beforehand.
  - **Stripe PaymentIntent Statuses:** `requires_payment_method` (initial or after a failed payment attempt—intent remains reusable), `requires_confirmation`, `requires_action` (e.g., 3DS authentication), `processing`, `requires_capture`, `succeeded`, and `canceled`.
  - **Stripe Idempotency Retention & India Search Restriction:** Stripe API v1 retains `Idempotency-Key` entries for **at least 24 hours** (max 255 chars; requires identical parameters). **Crucial India Limitation:** Official Stripe documentation for `GET /v1/payment_intents/search` explicitly states **"Search functionality is not available to merchants in India"** (and search indexing is eventually consistent). Therefore, Storefront **never** calls `payment_intents/search`. Beyond 24h, recovery uses `retrievePaymentIntent()` (known ID), `RECONCILIATION_REQUIRED` + manual Stripe Dashboard investigation (unknown ID, with `GET /v1/payment_intents` bounded `created` list as supplementary diagnostic evidence only), and `GET /v1/refunds?payment_intent=...` (`refunds/list`) for refunds.
  - **Stripe Refund Webhooks:** `charge.refunded` sets `refunded === true` only on full refunds (check `charge.amount_refunded` for partials); also subscribe to `refund.created`, `refund.updated`, and `refund.failed` for per-refund tracking.
  - **Stripe India Account & Marketplace Restrictions:**
    - New Stripe accounts in India are **invite-only**, focused on international expansion, with entity-specific KYC/compliance (Company, LLP, Sole Proprietorship; PAN, Aadhaar/Voter ID, IEC for physical goods exports, RBI purpose codes).
    - **Separate Charges and Transfers** and standalone transfers to connected accounts are **not supported** for India-based Stripe Connect accounts; cross-border payouts are restricted outside US, Canada, UK, EEA, and Switzerland.
    - Domestic Indian payment methods (**UPI, Netbanking, BNPL, EMIs**) are **not supported** on India-based Stripe accounts (cards supported; cross-border UPI applies only to non-India Stripe accounts).
- **Stripe ADR (`PaymentIntent` vs. `Checkout Session` with Payment Element):**
  - Stripe recommends `Checkout Sessions` (`ui_mode: 'elements'`) for standard integrations needing built-in Stripe Tax, coupons, and adaptive pricing, while recommending `PaymentIntents` + Payment Element when the application **owns its checkout flow and state engine end-to-end**.
  - **Decision (Retain `PaymentIntents` + Payment Element behind `PaymentProvider`):** Storefront requires multi-vendor cart decomposition (`orders` $\rightarrow$ `vendor_orders`), **15-minute** atomic PostgreSQL stock reservations (`OD-05`), per-vendor shipping (`OD-04`), custom Indian demo `CGST`/`SGST`/`IGST` snapshots (`OD-08`), async outbox creation, and retryable failed card attempts within the active reservation window. Switching to `Checkout Sessions` would cede reservation/line-item/tax control to Stripe's 24h session model.
- **References:**
  - Stripe Webhooks Signature Verification: `https://docs.stripe.com/webhooks/signature`
  - Stripe PaymentIntent Lifecycle: `https://docs.stripe.com/payments/paymentintents/lifecycle`
  - Stripe Idempotent Requests (24h Retention): `https://docs.stripe.com/api/idempotent_requests`
  - Stripe PaymentIntent Search (India Restriction): `https://docs.stripe.com/api/payment_intents/search`
  - Stripe PaymentIntent List: `https://docs.stripe.com/api/payment_intents/list`
  - Stripe Refund List & Webhooks: `https://docs.stripe.com/api/refunds/list` & `https://docs.stripe.com/api/refunds`
  - Stripe India Support for Marketplaces: `https://support.stripe.com/questions/stripe-india-support-for-marketplaces`
  - Details Needed to Create an Account with Stripe in India: `https://support.stripe.com/questions/details-needed-to-create-an-account-with-stripe-in-india`
  - Supported Payment Methods, Currencies, and Businesses for Stripe Accounts in India: `https://support.stripe.com/questions/supported-payment-methods-currencies-and-businesses-for-stripe-accounts-in-india`
  - Stripe Global India: `https://stripe.com/in/global`

### 1.5 Docker Production Builds
- **Findings:**
  - Multi-stage builds (`builder` $\rightarrow$ `deps` $\rightarrow$ `production`) strip TypeScript compilers and `devDependencies` from final images.
  - Running as `USER node` with `--chown=node:node` avoids root container execution; invoking `CMD ["node", "dist/server.js"]` directly preserves `SIGTERM` handling.
- **References:**
  - Docker Node.js Best Practices & Multi-Stage Builds: `https://docs.docker.com/build/building/multi-stage/`

### 1.6 AWS S3 Presigned POST (`content-length-range`) & CloudFront OAC
- **Findings (Verified via AWS S3 & CloudFront Documentation):**
  - Presigned authorizations inherit the signing IAM role's permissions; keep expirations short (5–15 minutes) and enforce `aws:SecureTransport = true` via bucket policy.
  - **`@aws-sdk/s3-presigned-post` (`createPresignedPost`):** Natively enforces `["content-length-range", 1, 5242880]` and `Content-Type` conditions directly on S3 (`Fields` + `Conditions`), preventing oversized uploads even from modified clients. Presigned uploads must target S3 directly—never routed through CloudFront OAC.
  - **CloudFront OAC Prefix Isolation:** Grant `s3:GetObject` exclusively to the CloudFront distribution ARN on `published/*` only, keeping `quarantine/*` strictly private until magic-byte/checksum promotion.
- **References:**
  - AWS S3 Presigned POST / SDK v3: `https://docs.aws.amazon.com/AmazonS3/latest/API/RESTObjectPOST.html`
  - AWS CloudFront OAC: `https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html`

### 1.7 GitHub Actions OIDC with AWS
- **Findings:**
  - Using `permissions: id-token: write` with `aws-actions/configure-aws-credentials@v4` and an AWS IAM OIDC provider (`token.actions.githubusercontent.com`) eliminates long-lived AWS keys in GitHub Secrets.
- **References:**
  - GitHub Actions OIDC in AWS: `https://docs.github.com/en/actions/security-for-github-actions/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services`

### 1.8 Web Accessibility (WCAG 2.2 AA)
- **Findings:**
  - **1.4.11 Non-Text Contrast:** UI components, borders, and focus state indicators require ≥ 3:1 contrast.
  - **2.4.7 Focus Visible:** Keyboard focus must remain clearly visible.
  - **2.4.11 Focus Not Obscured (Minimum, new in 2.2):** Sticky headers/footers/banners must not completely hide the focused element.
- **References:**
  - W3C WCAG 2.2 Specification: `https://www.w3.org/TR/WCAG22/`

### 1.9 Indian GST Structural Model (Portfolio Demonstration Reference)
- **Findings (Retrieved `2026-12-13` from GST Council / CBIC / IGST Act, 2017 principles):**
  - Under India's GST framework, supply classification depends on **Location of Supplier** vs. **Place of Supply** (for goods with movement, where delivery terminates):
    - **Intra-State Supply (Section 8, IGST Act):** Same State/UT $\rightarrow$ **CGST** + **SGST** (split equally, e.g., 18% = 9% CGST + 9% SGST).
    - **Inter-State Supply (Section 7, IGST Act):** Different States/UTs $\rightarrow$ **IGST** (full rate).
- **Decision:** Model configurable **demonstration** tax profiles (`tax_profiles`) and immutable `order_item_tax_components` snapshots (`CGST`, `SGST`, `IGST`) based on seller state vs. delivery state (`OD-08`), explicitly disclaiming statutory GST compliance, legally verified HSN/SAC rates, or e-invoicing.
- **References:**
  - GST Council Portal: `https://gstcouncil.gov.in/`
  - Central Board of Indirect Taxes and Customs (CBIC): `https://www.cbic.gov.in/`

### 1.10 Password Hashing (`node:crypto` Async `scrypt`) & Browser Lock Coordination (`OD-09`, `OD-12`)
- **Password Storage Research (`NIST SP 800-63B-4` + `OWASP` + `Node.js 24`):**
  - Because Phase 2 does **not** implement MFA, **NIST SP 800-63B-4** requires single-factor memorized secrets (passwords) to be at least **15 Unicode code points** (counted after Unicode **NFC** normalization, accepting spaces and Unicode, without arbitrary composition rules, and checked against a local blocklist of common/compromised passwords — never sent externally).
  - OWASP recommends Argon2id as primary choice and lists **`scrypt`** as an approved memory-hard alternative with equivalent-tier trade-offs (`N=2^17, r=8, p=1` ~128 MiB down to **`N=2^14 (16384), r=8, p=5`** ~16 MiB baseline).
  - Node.js 24 built-in `node:crypto.scrypt()` executes asynchronously on the libuv threadpool (default `UV_THREADPOOL_SIZE = 4`), requires zero external packages or native C/C++ build toolchains in `node:24-slim` (unlike native `argon2`/`bcrypt`), and avoids `bcryptjs`'s silent 72-byte UTF-8 truncation and pure-JS main-thread overhead.
  - **Explicit Memory Guard (verified on Node `v24.20.0`):** `N=16384, r=8, p=5, keylen=64` succeeds with explicit `maxmem = 32 * 1024 * 1024` (32 MiB; ~211 ms single hash on the ~5.7 GiB dev host) and throws `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` at `maxmem = 16 MiB` due to OpenSSL working-memory overhead above `128 * N * r`.
  - **Honest Trade-Off:** This lower-memory `scrypt` profile is **not** claimed stronger than Argon2id; strict hash-parameter allowlisting + realistic concurrency/memory benchmarking are required before production release (`OD-09`, `R-10`).
- **Cross-Tab Coordination Research (`Web Locks API` + `IndexedDB` Fallback):**
  - Standard browser Web Locks (`navigator.locks.request`) serialize asynchronous refresh calls across tabs of the same origin without storing tokens in `localStorage`/`sessionStorage`/`IndexedDB`. **`BroadcastChannel` alone is NOT a mutual-exclusion lock**; when Web Locks is unavailable, use an **IndexedDB transactional lock/lease** (coordination metadata only, zero tokens) and reserve `BroadcastChannel` for wake/invalidation notifications only (`OD-12`).
- **PostgreSQL 18 Privileges & Column-Scoped `SET NULL` (Verified):**
  - PostgreSQL 18 `CREATE TABLE` supports `ON DELETE SET NULL (column_name [, ...])` for composite foreign keys where only the listed nullable column(s) are set to `NULL` (`ON UPDATE` does not support column lists).
  - PostgreSQL 18 `GRANT`/`REVOKE` treats `TRUNCATE` and `TRIGGER` as distinct privileges separate from `UPDATE`/`DELETE`; `BEFORE UPDATE OR DELETE` row triggers do **not** fire on `TRUNCATE`.
- **References:**
  - NIST SP 800-63B-4 (Digital Identity Guidelines — Memorized Secrets): `https://pages.nist.gov/800-63-4/sp800-63b.html`
  - OWASP Password Storage Cheat Sheet: `https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html`
  - Node.js v24 Crypto API (`crypto.scrypt`, `crypto.timingSafeEqual`): `https://nodejs.org/docs/latest-v24.x/api/crypto.html`
  - PostgreSQL 18 `CREATE TABLE` (`ON DELETE SET NULL (col)`): `https://www.postgresql.org/docs/18/sql-createtable.html`
  - PostgreSQL 18 `GRANT` (`TRUNCATE`, `TRIGGER`): `https://www.postgresql.org/docs/18/sql-grant.html`
  - MDN Web Locks API: `https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API`
  - MDN IndexedDB API: `https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API`
