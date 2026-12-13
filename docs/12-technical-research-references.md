# Technical Research & Official References: Storefront — Inventory Platform

**Document ID:** `DOC-12`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Completed for Phase 0

---

## 1. Research Summary & Architectural Decisions

All research was conducted against official documentation during Phase 0. No findings or versions were invented.

### 1.1 Node.js & Express.js + TypeScript
- **Findings:**
  - Node.js transitioned to an annual release cadence (LTS in October), with **Node.js 22 (`Jod`)**, **Node.js 24 (`Krypton`)**, and **Node.js 26 (`Lithium`)** as supported LTS lines.
  - **Express 5** requires Node.js 18+, natively forwards rejected promises from `async` route handlers to error middleware (eliminating `express-async-handler`), and cleans up legacy routing/APIs.
- **Decision:** Target **Node.js 22 LTS (or 24 LTS)** with **Express 5** (or Express 4 if specific middleware compatibility requires it—verify in Phase 1) and strict TypeScript (`"strict": true`, `"noImplicitAny": true`).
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

### 1.4 Stripe Payments, Webhooks & Stripe Connect
- **Findings:**
  - `stripe.webhooks.constructEvent(rawBody, sig, webhookSecret)` requires the **exact unparsed raw request body** (`express.raw({ type: 'application/json' })`). Global `express.json()` middleware must not parse the webhook route beforehand.
  - In **Stripe Connect**, **Destination Charges** only support **1 connected account per charge**—incompatible with multi-vendor carts. **Separate Charges and Transfers** collects 100% on the platform account and executes separate `Transfer` API calls to multiple vendors later, supporting multi-vendor carts and delayed fulfillment/escrow.
- **Decision:** Mount `/api/v1/webhooks/stripe` before `express.json()`, store `stripe_event_id` with a `UNIQUE` constraint for idempotency, and document Separate Charges & Transfers vs. Platform Ledger in `DOC-11` (`OD-03`).
- **References:**
  - Stripe Webhooks Signature Verification: `https://docs.stripe.com/webhooks/signature`
  - Stripe Connect Charges & Transfers: `https://docs.stripe.com/connect/charges` and `https://docs.stripe.com/connect/separate-charges-and-transfers`

### 1.5 Docker Production Builds
- **Findings:**
  - Multi-stage builds (`builder` $\rightarrow$ `deps` $\rightarrow$ `production`) strip TypeScript compilers and `devDependencies` from final images.
  - Running as `USER node` with `--chown=node:node` avoids root container execution; invoking `CMD ["node", "dist/server.js"]` directly preserves `SIGTERM` handling.
- **References:**
  - Docker Node.js Best Practices & Multi-Stage Builds: `https://docs.docker.com/build/building/multi-stage/`

### 1.6 AWS S3 Presigned URLs & Security
- **Findings:**
  - Presigned URLs inherit the signing IAM role's permissions; keep expirations short (5–15 minutes) and enforce `aws:SecureTransport = true` via bucket policy.
  - Presigned POST supports `content-length-range` and `Content-Type` prefix conditions directly in S3 policy.
- **References:**
  - AWS S3 Presigned URLs: `https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html`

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
