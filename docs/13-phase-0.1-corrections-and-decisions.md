# Phase 0.1 Corrections and Decisions Record: Storefront — Inventory Platform

**Document ID:** `DOC-13`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Baseline Commit:** `6625f45` (`docs: complete Phase 0 discovery and architecture blueprint`)  
**Status:** Phase 0.1 Review Record (`2026-12-13`)

---

## 1. Original Phase 0 Findings
Independent review of the Phase 0 blueprint (`DOC-00`–`DOC-12`) identified:
- Unresolved currency/tax scope (`USD` vs `INR`, `cents` wording, no GST demonstration boundary).
- Stripe Connect `Separate Charges and Transfers` assumed without verifying Stripe India marketplace restrictions.
- Single `users.role` column causing approved vendors to lose `CUSTOMER` shopping permissions.
- Invalid checkout insertion order (`stock_reservations` referencing `orders` before `orders` existed).
- Missing composite foreign keys for store-level ownership across `products`, `product_variants`, `inventory`, and `order_items`.
- Potential deadlock cycle between the 60s expiry worker (`stock_reservations` $\rightarrow$ `inventory`) and payment webhooks (`inventory` $\rightarrow$ `stock_reservations`).
- Single `payments` / `orders` status conflation, synchronous Stripe calls without outbox recovery, and refund requests restoring stock without physical inspection.
- Undefined `OD-01`–`OD-08` decisions, missing Windows 10 PowerShell dev instructions, and late-loaded AWS/CI/CD roadmap.

---

## 2. Corrections Made
- **Role & Ownership:** Replaced `users.role` with `user_roles` (`CUSTOMER` retained on `VENDOR` approval) and added composite store-ownership FKs.
- **Checkout & Locking:** Reordered checkout (`orders` $\rightarrow$ `vendor_orders` $\rightarrow$ `order_items` $\rightarrow$ `stock_reservations` $\rightarrow$ `payments` + `outbox_events`) and unified all transactions under a single global lock hierarchy.
- **Payments, Returns & Ledger:** Separated 8 state machines, introduced `PaymentProvider` (`StripePaymentAdapter` + `MockPaymentAdapter`), outbox `PaymentIntent` dispatch, `payment_attempts`, `payment_reconciliation_records`, `return_requests` (inspection before restock), cumulative-capped `refunds`, and append-only `vendor_ledger_entries`.
- **Infrastructure & UI:** Added Redis graceful fallback (`/health/ready` `degraded`), Private S3 + CloudFront OAC, Windows 10 PowerShell workflow, progressive AWS roadmap, 16 measurable test scenarios, and 10 detailed UI screen specs + 5 wireframes.

---

## 3. Decisions Approved by Project Owner
| ID | Decision | Approved Choice |
|---|---|---|
| `OD-01` | Database Access | `node-postgres` (`pg`) + `node-pg-migrate`, raw parameterized SQL (`$1, $2`), no ORMs |
| `OD-02` | Authentication | In-memory JWT (~15m) + rotating SHA-256-hashed PostgreSQL `refresh_tokens` (~7d `HttpOnly`/`Secure`/`SameSite=Lax` cookie, `family_id` reuse detection, CSRF protection, no Redis dependency) |
| `OD-03` | Payment Architecture | Stripe Test Mode only (`PaymentIntent` + `Refund`) behind `PaymentProvider`; no Stripe Connect / real bank payouts; simulated vendor ledger |
| `OD-04` | Shipping Policy | Per-vendor `flat_shipping_minor` (+ optional free-shipping threshold), summed to parent `orders.shipping_minor`; partial cancellations refund only that suborder's shipping |
| `OD-05` | Reservation TTL | 15-minute provisional TTL, 60-second expiry worker, no automatic extension |
| `OD-06` | S3 Image Architecture | Private S3 bucket (`Block Public Access = ON`) + Presigned PUT uploads (5 MB, MIME + magic-byte check) + CloudFront OAC public delivery |
| `OD-07` | Redis Hosting | Dockerized Redis 7.4 on single EC2 (`maxmemory`, `allkeys-lru`), cache-only, PostgreSQL fallback |
| `OD-08` | Country, Currency & Tax | India, `INR` only (`₹`, `BIGINT` paise), configurable demo GST profiles (`CGST`/`SGST`/`IGST`) with immutable order/item snapshots |

---

## 4. Reasons for Each Architectural Decision
- **`pg` + `node-pg-migrate`:** Direct SQL control for `ORDER BY variant_id ASC FOR UPDATE`, `SKIP LOCKED`, composite FKs, and partial unique indexes without ORM abstraction overhead.
- **Memory JWT + DB Refresh Rotation:** Eliminates `localStorage` XSS token theft and Redis auth coupling while supporting device revocation and reuse detection.
- **Outbox + Global Lock Order:** Prevents holding DB transactions open during Stripe HTTP calls, recovers from lost responses via stable idempotency keys, and prevents expiry-vs-webhook deadlocks.
- **Separate Returns & Refunds:** Prevents uninspected returns from inflating `inventory.on_hand` and enforces cumulative refund caps.

---

## 5. Stripe India Constraints
Official Stripe documentation (retrieved `2026-12-13`, `DOC-12`) confirms:
1. New Stripe accounts in India are **invite-only** (focused on international expansion).
2. Entity/export compliance varies (Company, LLP, Sole Proprietorship; PAN, Aadhaar/Voter ID, IEC for physical exports).
3. **Separate Charges and Transfers** and standalone transfers are **not supported** for India Connect accounts; cross-border payouts are restricted outside US/CA/UK/EEA/CH.
4. Domestic **UPI, Netbanking, BNPL, and EMIs** are **not supported** on India-based Stripe accounts (test cards only).

---

## 6. Payment & Inventory Architecture Changes
- Checkout commits `orders`, `vendor_orders`, `order_items`, `stock_reservations`, `payments` (`INITIALIZING`), and `outbox_events` (`CREATE_PAYMENT_INTENT`) in one short transaction.
- Outbox worker dispatches `PaymentProvider.createPaymentIntent()` **outside** any DB transaction using `idempotency_key = pi_create:{payment_id}`.
- Failed card attempts return `PaymentIntent` to `requires_payment_method` (logged in `payment_attempts`) without killing the order while the 15m reservation is active.
- Late `payment_intent.succeeded` webhooks after expiry re-acquire stock if available, or log `payment_reconciliation_records` (`STOCK_CONFLICT_AFTER_EXPIRY`) and trigger refund without negative inventory.

---

## 7. Database Corrections
- `users` + `user_roles` (multi-role), `refresh_tokens` (`family_id`), `stores` (1 per vendor, `state_code`, shipping config), `addresses` (`state_code`, 6-digit PIN, `IN`).
- Composite FKs on `products(id, store_id)` $\rightarrow$ `product_variants(product_id, store_id)` $\rightarrow$ `inventory(variant_id, store_id)` $\rightarrow$ `inventory_movements`, and `vendor_orders(id, store_id)` + `product_variants(id, store_id)` $\rightarrow$ `order_items`.
- Added `tax_profiles`, `order_item_tax_components`, `payment_attempts`, `outbox_events`, `return_requests`, `refund_requests`, `payment_reconciliation_records`, `vendor_ledger_entries`, and `vendor_settlements`.
- Enforced `REVOKE UPDATE, DELETE` on `inventory_movements` and `vendor_ledger_entries`.

---

## 8. Tax & INR Model
- All monetary columns are `BIGINT` **paise** (`1 INR = 100 paise`) with `currency CHAR(3) DEFAULT 'INR' CHECK (currency = 'INR')`; UI formats via `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.
- `tax_profiles` models clearly-labelled **demonstration** rates; intra-state (`CGST` + `SGST`) vs. inter-state (`IGST`) splits are snapshotted per `order_item` and `order_item_tax_components`. Statutory GST filing, GSTIN validation, and e-invoicing are explicitly excluded.

---

## 9. AWS & CI/CD Sequence
- **Phase 1:** Windows 10 PowerShell + Docker Compose (PG 16, Redis 7.4) + GitHub Actions `ci.yml`.
- **Phase 2 (Early Dev):** AWS staging architecture, IAM OIDC, Security Groups, and Secrets prep (**no paid provisioning**).
- **Phases 3–7:** Progressive staging/production rollout (S3 + CloudFront OAC, RDS, EC2 + Dockerized Redis, OIDC `deploy.yml` via SSM) only after explicit Project Owner authorization. Single-EC2 is documented as cost-controlled, not HA.

---

## 10. Security & Testing Improvements
- Added `MockPaymentAdapter` production fail-fast guard, S3 magic-byte verification, strict JWT `iss`/`aud`/`alg`/`exp` validation, and CSRF protection on refresh/logout cookies.
- Expanded `DOC-07` with **16 measurable test scenarios** (rollback, timeout recovery, duplicate prevention, outbox retries, duplicate/out-of-order webhooks, webhook DB failure, expiry races, ledger idempotency, partial refunds, concurrent cancel/fulfill, composite FKs, Redis fallback, S3 validation, staging smoke tests) and reproducible benchmark rules in `DOC-10`.

---

## 11. Remaining Assumptions
- Initial release targets single-currency `INR` checkout and 1 owned store per vendor account.
- Stripe test-mode credentials will be supplied via `.env` / AWS SSM when testing `StripePaymentAdapter` (otherwise `MockPaymentAdapter` runs in local/CI tests).
- Platform commission rate for `vendor_ledger_entries` is configurable via platform settings (default illustrative rate to be finalized in Phase 6).

---

## 12. Remaining Decisions Requiring Future Input
- **Owner Authorization for Paid AWS Provisioning:** Required before creating RDS, EC2, S3, or CloudFront resources in staging/Phase 7.
- **Stripe Test Account Access:** Confirm whether an existing Stripe test-mode key pair is available or if Phase 5 local verification will initially rely on `MockPaymentAdapter` + Stripe CLI fixtures.

---

## 13. Document Change Traceability
| Document | Key Changes Applied in Phase 0.1 |
|---|---|
| [00-project-charter.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/00-project-charter.md) | India/INR scope, `pg` + `node-pg-migrate`, `PaymentProvider` boundary, CloudFront OAC, exclusions |
| [01-product-requirements.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/01-product-requirements.md) | `NFR-02` INR paise, Indian address/state fields, vendor ledger, out-of-scope clarifications |
| [02-user-journeys-and-permissions.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/02-user-journeys-and-permissions.md) | Multi-role `CUSTOMER`+`VENDOR` permissions, `store_id` from auth, application approval path |
| [03-business-rules-and-state-machines.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/03-business-rules-and-state-machines.md) | 8 state machines, global lock hierarchy, outbox checkout, returns vs refunds, demo tax & shipping |
| [04-system-architecture.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/04-system-architecture.md) | `pg` repository/transaction layer, `PaymentProvider`, CloudFront OAC, Redis graceful fallback |
| [05-database-design.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/05-database-design.md) | `user_roles`, composite ownership FKs, INR paise, tax snapshots, `outbox_events`, `return_requests`, `vendor_ledger_entries` |
| [06-rest-api-design.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/06-rest-api-design.md) | Browser vs `/api/v1` routing, raw-body webhook order, session/retry/return/ledger/reconciliation endpoints |
| [07-security-and-testing-strategy.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/07-security-and-testing-strategy.md) | `OD-02` JWT/CSRF/reuse controls, magic-byte S3 check, 16 measurable test scenarios |
| [08-ui-ux-design-system.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/08-ui-ux-design-system.md) | Fraunces+Inter+JetBrains Mono, WCAG 2.2 AA contrast audit, `en-IN` INR, 10 screen specs, 5 wireframes |
| [09-devops-aws-cicd-architecture.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/09-devops-aws-cicd-architecture.md) | Windows 10 PowerShell dev env, Redis 7.4, CloudFront OAC, progressive AWS + cost protection |
| [10-development-roadmap.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/10-development-roadmap.md) | Progressive AWS/CI/CD phases, Windows 10 setup, reproducible latency benchmark methodology |
| [11-open-decisions-and-risk-register.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/11-open-decisions-and-risk-register.md) | `OD-01`–`OD-08` locked, Stripe India constraints, updated Risk Register (`R-01`–`R-09`) |
| [12-technical-research-references.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/12-technical-research-references.md) | Supported version matrix (`2026-12-13`), official Stripe India & Indian GST references |
| [13-phase-0.1-corrections-and-decisions.md](file:///C:/Users/deepa/OneDrive/Desktop/F!%20Project/StoreFront/docs/13-phase-0.1-corrections-and-decisions.md) | Phase 0.1 review & decision traceability record |
