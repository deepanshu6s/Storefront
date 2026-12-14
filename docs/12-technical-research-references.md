# Technical Research & Official References: Storefront — Inventory Platform

**Document ID:** `DOC-12`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Updated with Stripe India & GST Research (`2026-12-13`)

---

## 2. Supported Technology Version Matrix (Verified `2026-12-13`)

| Layer / Tool | Selected Version | Support Status & Notes | Official Reference |
|---|---|---|---|
| **Node.js** | **22 LTS (`Jod`)** | Maintenance LTS through April 2027; matches `node:22-slim` Docker base | `https://nodejs.org/en/about/previous-releases` |
| **React** | **19.x** | Current stable major; compatible with Vite + TypeScript 5 | `https://react.dev/versions` |
| **TypeScript** | **5.x** | Active major line; `"strict": true`, `"noImplicitAny": true` | `https://www.typescriptlang.org/docs/` |
| **Express** | **5.x** | Active stable release (requires Node 18+); native async error forwarding | `https://expressjs.com/en/guide/migrating-5.html` |
| **PostgreSQL** | **16.x** (or **17.x**) | Supported (PG 16 EOL Nov 2028; PG 17 EOL Nov 2029); `pg` + `node-pg-migrate` | `https://www.postgresql.org/support/versioning/` |
| **Redis** | **7.4** (or **7.2**) | Active security support (Redis 7.0 is EOL — do not use 7.0) | `https://redis.io/docs/latest/operate/oss_and_stack/management/security/` |
| **Docker** | **Docker Engine + Compose v2** | Multi-stage `node:22-slim` builds; Windows 10 Docker Desktop (WSL2) | `https://docs.docker.com/compose/` |
| **AWS Tooling** | **AWS SDK v3** (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) | Modular v3 SDK + CloudFront OAC + SSM/OIDC | `https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/` |
| **Stripe SDK** | **`stripe` (latest v17+ Node SDK)** | Requires Node 20+; test mode `PaymentIntent` & `Refund` behind `PaymentProvider` | `https://docs.stripe.com/sdks` |
| **GitHub Actions** | `actions/checkout@v4`, `actions/setup-node@v4`, `aws-actions/configure-aws-credentials@v4` | Official v4 actions with OIDC `id-token: write` | `https://docs.github.com/en/actions` |

---

## 1. Research Summary & Architectural Decisions

All research was conducted against official documentation during Phase 0. No findings or versions were invented.

### 1.1 Node.js & Express.js + TypeScript
- **Findings:**
  - Node.js transitioned to an annual release cadence (LTS in October), with **Node.js 22 (`Jod`)**, **Node.js 24 (`Krypton`)**, and **Node.js 26 (`Lithium`)** as supported LTS lines.
  - **Express 5** requires Node.js 18+, natively forwards rejected promises from `async` route handlers to error middleware (eliminating `express-async-handler`), and cleans up legacy routing/APIs.
- **Decision:** Target **Node.js 22 LTS** (`node:22-slim` in Docker) with **Express 5** and strict TypeScript (`"strict": true`, `"noImplicitAny": true`), paired with **`node-postgres` (`pg`) + `node-pg-migrate`** (`OD-01`).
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
  - **Stripe Idempotency Retention & Metadata Search:** Stripe API v1 retains `Idempotency-Key` entries for **at least 24 hours** (max 255 chars; requires identical parameters). Beyond 24h, keys are purged—recovery must check `payment_intents/search` via attached `metadata` (`payment_id`, `order_id`) or reconcile manually rather than blindly retrying creation.
  - **Stripe Refund Webhooks:** `charge.refunded` sets `refunded === true` only on full refunds (check `charge.amount_refunded` for partials); also subscribe to `refund.created`, `refund.updated`, and `refund.failed` for per-refund tracking.
  - **Stripe India Account & Marketplace Restrictions:**
    - New Stripe accounts in India are **invite-only**, focused on international expansion, with entity-specific KYC/compliance (Company, LLP, Sole Proprietorship; PAN, Aadhaar/Voter ID, IEC for physical goods exports, RBI purpose codes).
    - **Separate Charges and Transfers** and standalone transfers to connected accounts are **not supported** for India-based Stripe Connect accounts; cross-border payouts are restricted outside US, Canada, UK, EEA, and Switzerland.
    - Domestic Indian payment methods (**UPI, Netbanking, BNPL, EMIs**) are **not supported** on India-based Stripe accounts (cards supported; cross-border UPI applies only to non-India Stripe accounts).
- **Decision:** Mount `/api/v1/webhooks/stripe` before `express.json()`, store `stripe_event_id` with a `UNIQUE` constraint, implement `StripePaymentAdapter` (test mode `PaymentIntent` + `Refund`) behind a `PaymentProvider` boundary, use an outbox worker with stable idempotency keys, and exclude Stripe Connect / real payouts (`OD-03`).
- **References:**
  - Stripe Webhooks Signature Verification: `https://docs.stripe.com/webhooks/signature`
  - Stripe PaymentIntent Lifecycle: `https://docs.stripe.com/payments/paymentintents/lifecycle`
  - Stripe Idempotent Requests (24h Retention): `https://docs.stripe.com/api/idempotent_requests`
  - Stripe PaymentIntent Search & Metadata: `https://docs.stripe.com/api/payment_intents/search`
  - Stripe Refund Webhooks: `https://docs.stripe.com/api/refunds`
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
