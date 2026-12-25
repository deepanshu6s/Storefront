# StoreFront — Project Engineering Instructions

**Repository:** `/home/deepanshu6s/Desktop/Antigravity Projects/StoreFront` (`master`, `origin/master`)
**Status:** Pre-Phase 1 Blueprint Closed (`DOC-00`–`DOC-15`, `2026-12-15`). Zero application code, migrations, or AWS resources exist yet.

These rules supplement global instructions in `~/.gemini/AGENTS.md` and keep the existing documentation in `docs/` as the **single source of truth**. Do not contradict or silently revise a documented decision; propose a formal doc update first and wait for owner approval.

---

## 1. Authoritative Documentation Map

Read the relevant document(s) before designing or editing a module:

- Scope, stack & philosophy: [00-project-charter.md](docs/00-project-charter.md), [01-product-requirements.md](docs/01-product-requirements.md)
- Roles, journeys & permissions: [02-user-journeys-and-permissions.md](docs/02-user-journeys-and-permissions.md)
- State machines, locking, outbox, tax & refunds: [03-business-rules-and-state-machines.md](docs/03-business-rules-and-state-machines.md)
- Modular monolith, caching & frontend architecture: [04-system-architecture.md](docs/04-system-architecture.md)
- PostgreSQL schema, composite FKs & 14 reconciliation queries: [05-database-design.md](docs/05-database-design.md)
- REST API envelopes, endpoints & raw-body order: [06-rest-api-design.md](docs/06-rest-api-design.md)
- Security controls & `TC-01`–`TC-53` test matrix: [07-security-and-testing-strategy.md](docs/07-security-and-testing-strategy.md)
- *Seashell Garnet Afternoon* design system, WCAG 2.2 AA & 10 screens: [08-ui-ux-design-system.md](docs/08-ui-ux-design-system.md)
- Dev environments, Docker, AWS & CI/CD: [09-devops-aws-cicd-architecture.md](docs/09-devops-aws-cicd-architecture.md)
- Phase roadmap & Redis benchmark protocol: [10-development-roadmap.md](docs/10-development-roadmap.md)
- Locked decisions (`OD-01`–`OD-08`) & risk register: [11-open-decisions-and-risk-register.md](docs/11-open-decisions-and-risk-register.md)
- Verified version matrix & official references: [12-technical-research-references.md](docs/12-technical-research-references.md)
- Architecture history & closure records: [13-phase-0.1-corrections-and-decisions.md](docs/13-phase-0.1-corrections-and-decisions.md), [14-phase-0.2-technical-integrity-review.md](docs/14-phase-0.2-technical-integrity-review.md), [15-phase-0.2.1-final-architecture-closure.md](docs/15-phase-0.2.1-final-architecture-closure.md)

---

## 2. Locked Stack & Architectural Boundaries (`OD-01`–`OD-08`)

- **Style:** Modular monolith backend (`Node.js 24 LTS` / `Express 5` / `TypeScript 5` strict) + separated React SPA (`React 19` / `Vite 8` / `TypeScript 5` / TanStack Query v5). No microservices, Kubernetes, Kafka, GraphQL, or Firebase.
- **Database (`OD-01`):** `PostgreSQL 18` via **`node-postgres` (`pg`) + `node-pg-migrate`** with 100% raw parameterized SQL (`$1, $2`). **ORMs (Prisma, Drizzle, TypeORM, Sequelize, Knex query builders) are strictly prohibited.**
- **Auth (`OD-02`):** In-memory short-lived JWT (~15m, strict `iss`/`aud`/pinned `alg`/`exp`/`nbf`) + rotating DB-backed SHA-256-hashed `refresh_tokens` cookie (~7d, `HttpOnly`, `Secure` in prod, `SameSite=Lax`, `family_id` reuse revocation, CSRF token + `Origin` check). Never use `localStorage`/`sessionStorage` for tokens; auth never depends on Redis.
- **Payments (`OD-03`):** **Stripe Test Mode only** (`PaymentIntent` + `Refund`) behind `PaymentProvider` (`StripePaymentAdapter` + `MockPaymentAdapter` with production fail-fast guard). No Stripe Connect, real payouts, live charges, or domestic India UPI/Netbanking assumptions.
- **Shipping (`OD-04`):** Per-vendor `flat_shipping_minor` (+ optional `free_shipping_threshold_minor`), summed into `orders.shipping_minor`. Partial refunds refund only that suborder's shipping.
- **Reservations (`OD-05`):** 15-minute TTL (`ACTIVE`), swept every 60s via `SKIP LOCKED`.
- **Storage (`OD-06`):** Private S3 (`Block Public Access = ON`), direct-to-S3 **Presigned POST** into `quarantine/{storeId}/{uuid}` (`1..5242880` bytes, MIME allowlist), server-side `HeadObject` + checksum + magic-byte check, promote via `CopyObject` to immutable `published/`, delete quarantine. **CloudFront OAC serves `published/*` only.**
- **Cache (`OD-07`):** Dockerized Redis `7.4` (`maxmemory 256mb`, `allkeys-lru`, cache-only). Public catalog reads only with TTL jitter + single-flight lock; graceful fallback to PostgreSQL; `/health/ready` reports `degraded` (not `503`) if Redis is down.
- **Locale & Currency (`OD-08`):** India, **INR only** (`₹`, `CHAR(3) = 'INR'`), `BIGINT` paise (`1 INR = 100 paise`). Demo GST profiles (`CGST`/`SGST`/`IGST`) are configurable portfolio demonstration snapshots—not statutory GST compliance, GSTIN validation, or e-invoicing.

---

## 3. Expected Phase 1 Repository Structure

Create these only once Phase 1 begins:

```text
StoreFront/
├── AGENTS.md
├── .agents/                    # Native Antigravity agents & skills
├── .github/workflows/ci.yml    # SHA-pinned Actions v6 CI (PG 18 + Redis 7.4)
├── client/                     # React 19 + Vite 8 + TS strict
│   └── src/{app,design-system,features}/
├── server/                     # Express 5 + Node 24 LTS + TS strict
│   ├── migrations/             # node-pg-migrate SQL/TS migrations
│   └── src/
│       ├── config/             # Env validation, PG pool, prod fail-fast guards
│       ├── db/                 # withTransaction(), typed BigInt query mappers
│       ├── middleware/         # Request ID, Helmet, CORS, rate limit, auth, Zod
│       ├── modules/            # auth, users, vendors, catalog, inventory, cart,
│       │                       # checkout, orders, payments, admin, cache, storage, jobs
│       ├── server.ts           # HTTP API entrypoint (raw webhook before express.json)
│       └── worker.ts           # Dedicated worker (outbox, webhook inbox, expiry, cleanup)
├── docker-compose.yml          # Dev stack (PG 18, Redis 7.4, optional stripe-cli)
├── docker-compose.test.yml     # Ephemeral CI integration test stack (tmpfs)
├── docker-compose.prod.yml     # Single-EC2 portfolio prod topology
└── docs/                       # Authoritative blueprints DOC-00..DOC-15
```

Use cross-platform npm scripts (`cross-env` / Node scripts; avoid POSIX-only inline env syntax) and `.gitattributes` `eol=lf` for `Dockerfile*`, `*.sh`, and `*.sql`.

---

## 4. Non-Negotiable Technical Invariants

### Database, Ownership & Inventory (`DOC-03`, `DOC-05`)
- **Composite Ownership FKs:** Enforce all 15 composite FKs from `DOC-05` §4 (incl. `stock_reservations` -> `order_items(id, variant_id, quantity)`).
- **Inventory & Ledgers:** `on_hand >= 0`, `reserved >= 0`, `reserved <= on_hand` (`available = on_hand - reserved`). Redis is never stock authority. `inventory_movements` (physical `on_hand` deltas only; sign `CHECK`) and `vendor_ledger_entries` are append-only (`REVOKE UPDATE, DELETE`) with idempotency keys.
- **Returns:** Never increment `on_hand` on refund request submission; restock only after `return_request_items` inspection marks `RESTOCKABLE`.
- **Global Lock Order:** Existing-order txs follow `DOC-03` §2.5: `orders -> payments -> vendor_orders (id ASC) -> order_items (id ASC) -> inventory (variant_id ASC) -> stock_reservations (variant_id ASC) -> child tables (id ASC)`. New-order checkout uses the 3-tx `checkout_idempotency_keys` protocol (`inventory`-first in Tx 2). Never hold DB locks during Stripe/S3 HTTP calls.
- **Orthogonal States:** Keep `vendor_orders.fulfillment_status` and `refund_status` separate. Late-payment stock conflicts keep `EXPIRED` permanently (never rewrite to `CANCELLED`). Pre-ship `CANCELLATION_PENDING` blocks vendor `PROCESSING`/`SHIPPED` (`409 CANCELLATION_PENDING`), and vice versa (`409 SUBORDER_ALREADY_SHIPPED`).

### Monetary, Payment, Webhook & Storage (`DOC-03`, `DOC-05`, `DOC-06`, `DOC-07`)
- **Monetary Precision:** `BIGINT` INR paise; cast SQL aggregates `COALESCE(SUM(...), 0)::BIGINT`; compute with JS `BigInt` (zero floats); serialize API `*_minor` as base-10 integer strings (`/^\d+$/`); format UI with `BigInt`-safe `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`.
- **Checkout & Secrets:** `POST /api/v1/checkout` requires customer-scoped `Idempotency-Key` and always returns `202 Accepted`. Never store or log `client_secret`, API keys, or webhook secrets; fetch `client_secret` via `/orders/:orderId/payment-session` only for the owning customer while active.
- **Outbox & India-Safe Recovery:** Workers use `FOR UPDATE SKIP LOCKED` with `lease_token` + `claim_version` fencing (0-row update -> `ROLLBACK`). **Never call Stripe `payment_intents/search`** (unavailable in India). Beyond 24h, unknown intents or ambiguous refunds (`GET /v1/refunds?payment_intent=...`; empty list != absence) stay in `RECONCILIATION_REQUIRED`/`UNCERTAIN_RECONCILIATION` (cap, qty, uniqueness, `REFUND_HOLD` reserved) until webhook or Admin resolution.
- **Webhooks:** Mount `POST /api/v1/webhooks/stripe` with `express.raw({ type: 'application/json' })` **before** `express.json()`. Verify signature and `livemode === false`; commit to `webhook_events` before `200 OK`. Redirects never mark orders `PAID`.
- **Refunds & Roles:** Never report `orders`/`vendor_orders`/`vendor_settlements`/UI as `Refunded`/`Completed`/`REVERSED` until `refunds.status = 'SUCCEEDED'`. Include `RECONCILIATION_REQUIRED` in cumulative refund/shipping/qty caps. Retain `CUSTOMER` when granting `VENDOR`; derive `store_id` from `stores.owner_user_id` (auth user), never client input.

---

## 5. Coding, Testing, Security & Git Standards

- **Implementation:** Complete, cohesive code—no stubs, fake metrics, or unrequested abstractions. Validate `params`/`query`/`body` with Zod; reject unknown mutation fields.
- **Verification:** Run `tsc --noEmit`, ESLint/Prettier, unit, integration, and relevant concurrency/security tests before claiming completion or committing. Map to `TC-01`–`TC-53` (`DOC-07`) **without claiming unexecuted tests passed**. Report exact commands and unverified items.
- **Docs & Git:** Sync affected `docs/` specs on behavior/schema/API changes. Stay on `master`; preserve unrelated changes and all 7 untracked Phase 0 ZIPs; focused commits only after validation; never commit secrets or force-push.

---

## 6. Resource & Execution Policy (~5.7 GiB RAM)

- One lead agent owns edits, integration, architecture, and Git. Run at most **two read-only specialists** concurrently: `db-integrity-reviewer` (`.agents/agents/db-integrity-reviewer.md`) and `security-payments-auditor` (`.agents/agents/security-payments-auditor.md`).
- Avoid routine Swarm execution, concurrent file edits by multiple agents, extra custom agents, MCP servers, hooks, or project plugins unless approved.
- On this Linux host (~5.7 GiB RAM), prefer lightweight native/Docker Engine workflows over heavy desktop VM stacks.

---

## 7. Approval Requirements

Require explicit owner approval before: paid AWS provisioning or budget changes; staging/prod deploys or live financial/Stripe ops; prod DB changes or destructive SQL (`DROP`, `TRUNCATE`, irreversible migrations); deleting repos/data/ZIP archives; exposing/reading/copying `.env` or secrets; changing system security, Git remotes, or branches.
