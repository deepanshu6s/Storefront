# Open Decisions and Risk Register: Storefront — Inventory Platform

**Document ID:** `DOC-11`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Requires Stakeholder Input Before Phase 1 / Phase 5

---

## 1. Classification Legend

- **Confirmed:** Mandated by the Master Project Brief.
- **Assumption:** Working baseline until explicitly changed by the Project Owner.
- **Recommendation:** Proposed technical choice with trade-offs documented below.
- **Decision Required:** Must be approved by the Project Owner before the dependent phase begins.

---

## 2. Open Architectural & Business Decisions

### `OD-01` — Database Access Technology *(Required before Phase 1)*
- **Options:**
  1. **Raw `pg` (`node-postgres`) + SQL migration tool (`node-pg-migrate` or `dbmate`)**
  2. **Drizzle ORM** (type-safe SQL builder + explicit transaction/locking support)
  3. **Prisma ORM**
- **Trade-offs:** Prisma abstracts SQL heavily and historically requires raw queries (`$queryRaw`) for `SELECT ... FOR UPDATE ... ORDER BY` and `SKIP LOCKED`. `pg` + typed query helpers or **Drizzle ORM** give first-class control over explicit `FOR UPDATE` locking, partial indexes, and `CHECK` constraints without hiding SQL.
- **Recommendation:** **`pg` (`node-postgres`) + `node-pg-migrate` (or Drizzle ORM)** for explicit SQL control over row-level locks and zero ORM impedance mismatch.

### `OD-02` — Authentication & Session Strategy *(Required before Phase 1/2)*
- **Options:**
  1. **Short-lived JWT Access Token (15m, memory/header) + HttpOnly `SameSite=Lax` Refresh Token Cookie (7d, rotated & hashed in PostgreSQL)**
  2. **Stateful Server Sessions stored in Redis (`express-session` + `connect-redis`) with HttpOnly cookie**
- **Trade-offs:** Redis sessions allow instant global revocation and simpler CSRF/cookie handling, but couple every authenticated request to Redis availability. JWT + DB-backed refresh cookie keeps access verification stateless while allowing refresh revocation; requires CSRF protection (double-submit token or strict `SameSite` + custom header) if cookies carry auth.
- **Recommendation:** **Short-lived JWT Access Token + HttpOnly Refresh Token Cookie** (with refresh rotation in PostgreSQL).

### `OD-03` — Vendor Payout Model & Stripe Connect *(Required before Phase 5)*
- **Context:** Ordinary Stripe `PaymentIntent` collection deposits 100% of funds into the platform's Stripe account; it does **not** automatically pay independent vendors.
- **Options:**
  1. **Stripe Connect — Separate Charges and Transfers:** Customer pays platform once for multi-vendor cart (`PaymentIntent`); platform later executes `stripe.transfers.create()` per vendor suborder (minus platform commission) once fulfilled/settled.
  2. **Stripe Connect — Destination Charges:** Cannot split a single payment across multiple vendors (restricted to 1 connected account per charge), so unsuitable for unified multi-vendor checkout.
  3. **Platform-Held Ledger (Deferred / Manual Payouts):** Collect on platform Stripe account, record per-vendor payable ledger (`vendor_payouts`), and settle externally/later.
- **Eligibility & Country Considerations:** Stripe Connect Express/Custom onboarding availability, KYC verification, and cross-border transfer rules depend on the **platform's Stripe account country** (e.g., US/EU/UK support Separate Charges & Transfers broadly; India/some regions have regulatory restrictions on marketplace fund splitting).
- **Recommendation:** In **test mode**, implement **Platform Collection + Vendor Payable Ledger**, and optionally enable **Stripe Connect Separate Charges & Transfers** if the target Stripe account country supports Connect Express. Confirm target Stripe country before Phase 5.

### `OD-04` — Multi-Vendor Payment & Refund Shipping Policy *(Required before Phase 5)*
- **Question:** When a customer cancels 1 of 3 vendor suborders before shipment, how is shipping refunded?
- **Recommendation:** Calculate shipping **per vendor suborder** (`vendor_orders.shipping_minor`) and sum into `orders.shipping_minor`. Cancelling a vendor suborder refunds that suborder's `total_minor` cleanly.

### `OD-05` — Inventory Reservation Expiration TTL *(Required before Phase 5)*
- **Options:** 10 minutes vs. 15 minutes vs. 30 minutes.
- **Trade-offs:** Too short (e.g., 5m) risks expiring while a slow user completes 3DS authentication; too long (30m) holds scarce inventory hostage from other buyers.
- **Recommendation:** **15 minutes** (`expires_at = NOW() + INTERVAL '15 minutes'`), swept every 60 seconds.

### `OD-06` — Product Image Access Strategy (Private S3 Bucket) *(Required before Phase 3)*
- **Confirmed:** S3 bucket must remain **private by default** (Block Public Access ON).
- **Options:**
  1. **Amazon CloudFront + Origin Access Control (OAC)** in front of the private S3 bucket for public catalog images (fast CDN caching, clean URLs, bucket stays private).
  2. **Backend-generated Short-Lived Presigned GET URLs** (no CloudFront needed, zero extra AWS service, but URLs expire and cannot be browser-cached long-term).
- **Recommendation:** **Presigned GET URLs** for initial EC2/RDS/S3 deployment to minimize AWS surface area, with **CloudFront + OAC** as the documented production upgrade.

### `OD-07` — Redis Hosting on AWS *(Required before Phase 7)*
- **Options:** Dockerized Redis on the EC2 host vs. AWS ElastiCache.
- **Recommendation:** **Dockerized Redis on EC2** for initial deployment (zero extra monthly cost, localhost latency), migrating to ElastiCache only when scaling to multiple EC2 instances.

### `OD-08` — Marketplace Currency & Tax Scope *(Required before Phase 1/5)*
- **Assumption:** Single marketplace currency (`USD` or `INR`, stored as ISO-4217 `CHAR(3)` + `BIGINT` minor units) for initial release; tax calculation excluded or flat-rate placeholder unless specified. **Decision Required:** Confirm base currency (`USD` vs `INR`).

---

## 3. Risk Register

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| **R-01** | Deadlocks during multi-item concurrent checkout | Medium | High | Sort `variant_id ASC` before `SELECT ... FOR UPDATE`; keep tx short; retry transient `40P01` deadlock errors |
| **R-02** | Late Stripe webhook arrives after 15m reservation expired | Low | High | Re-check `available >= qty`; if unavailable, flag order & issue automatic/admin-reviewed refund; never allow negative stock |
| **R-03** | Redis cache serves stale price or suspended vendor | Medium | Medium | Explicit cache invalidation on product/vendor/category mutations + short TTL (60–300s) + server-side price recomputation at checkout |
| **R-04** | Malicious file upload (SVG XSS, spoofed MIME) | Medium | High | Allowlist `image/jpeg`, `image/png`, `image/webp` only; enforce 5 MB limit in presigned policy; private S3 bucket |
| **R-05** | Unintended AWS costs during development | Low | Medium | Use local Docker for Phases 1–6; require explicit owner approval before provisioning RDS/EC2/ElastiCache in Phase 7 |
