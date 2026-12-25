# System Architecture: Storefront — Inventory Platform

**Document ID:** `DOC-04`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

---

## 1. Architectural Style: Modular Monolith

Storefront is structured as a **modular monolith** backend (Node.js + Express + TypeScript) paired with a separated **SPA frontend** (React + TypeScript).

### Why Modular Monolith?
- **ACID Transactions Across Domains:** Multi-vendor checkout requires atomic transactions spanning `inventory`, `stock_reservations`, `orders`, `vendor_orders`, and `carts` in a single PostgreSQL instance. Microservices would force distributed sagas and eventual consistency where strict ACID locking is required.
- **Operational Simplicity:** Single deployable backend container on EC2, single RDS PostgreSQL database, single Redis instance—zero network-hop serialization overhead between modules.
- **Clear Boundaries:** Domain modules communicate through well-defined service interfaces rather than reaching directly into another module's database tables.

---

## 2. High-Level System Context Diagram

```mermaid
flowchart LR
    subgraph Clients["Browser Clients"]
        C["Customer Storefront (React TS)"]
        V["Vendor Console (React TS)"]
        A["Admin Console (React TS)"]
    end

    subgraph AWS["AWS Cloud"]
        EC2["EC2 Instance (Nginx + Docker Compose)"]
        RDS[("RDS PostgreSQL (Private Subnet)")]
        REDIS[("Redis Cache")]
        S3[("Amazon S3 (Private Bucket)")]
        CF["Amazon CloudFront (OAC)"]
    end

    STRIPE["Stripe API & Webhooks"]

    C -->|HTTPS| EC2
    V -->|HTTPS| EC2
    A -->|HTTPS| EC2
    C -->|Catalog Images| CF
    CF -->|OAC Private Read (published/* only)| S3
    V -->|Presigned POST Upload (quarantine/)| S3
    EC2 -->|Parameterized SQL / ACID Tx| RDS
    EC2 -->|Cache-Aside / Locks| REDIS
    EC2 -->|PaymentIntents / Refunds| STRIPE
    STRIPE -->|Signed Webhook POST| EC2
```

---

## 3. Backend Module Architecture

The Express.js application (`server/src/modules/`) is organized into cohesive domain modules, each containing `routes`, `controller`, `service`, `repository`, and `validator` layers:

```mermaid
flowchart TD
    REQ["HTTP Request"] --> MW["Global Middleware (Helmet, CORS, Rate Limit, Request ID, Auth)"]
    MW --> VAL["Zod Schema Validator"]
    VAL --> CTRL["Controller (HTTP Mapping)"]
    CTRL --> SVC["Application Service (Business Logic & Tx Boundaries)"]
    SVC --> REPO["Repository (Parameterized PostgreSQL Queries)"]
    SVC --> CACHE["Redis Cache Service"]
    SVC --> EXT["External Adapters (Stripe SDK, S3 SDK)"]
```

### Data Access & Transaction Layer (`OD-01`: `pg` + `node-pg-migrate`)
- **Zero ORMs:** All SQL is authored as explicit parameterized queries (`$1, $2`) via `node-postgres` (`pg` `Pool`), with schema evolution managed by `node-pg-migrate`.
- **Transaction Helper (`withTransaction`):** Acquires a `PoolClient`, executes `BEGIN`, runs the service callback, issues `COMMIT` on success or `ROLLBACK` on error, and always calls `client.release()`. Supports deterministic retry on PostgreSQL deadlock (`40P01`) where safe. *(Note: Auth reuse-detection revocations must return a discriminated result and **commit** before sending `401` — throwing inside `withTransaction` would roll back the family revocation and audit entry.)*
- **Database Role & Credential Separation (`OD-10`, `R-12`):** Across **local Compose, integration tests, CI, staging, and production**, separate three identities:
  1. **`storefront_owner`** (`NOLOGIN`): owns schema, tables, sequences, and trigger functions.
  2. **`migrator`** (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`): executes `node-pg-migrate` via **`MIGRATION_DATABASE_URL`** (`SET ROLE storefront_owner`). Never passed to API/worker containers.
  3. **`app_user`** (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`): application runtime role via **`DATABASE_URL`**. Zero table ownership, zero membership in `storefront_owner`/`migrator`, cannot `SET ROLE`, denied `UPDATE`/`DELETE`/`TRUNCATE`/`TRIGGER` on `audit_logs` (and `UPDATE`/`DELETE`/`TRUNCATE` on `inventory_movements`/`vendor_ledger_entries`).
- **Typed Query Results:** Repositories accept `Pool | PoolClient` (so methods compose seamlessly inside or outside transactions), map `QueryResultRow` records into strict TypeScript domain DTOs, and never leak raw `pg` rows to controllers.

### Payment Provider Boundary (`OD-03`)
- **`PaymentProvider` Interface:** Decouples checkout, outbox, and refund services from Stripe SDK types (`createPaymentIntent`, `retrievePaymentIntent`, `cancelPaymentIntent`, `createRefund`, `verifyWebhookSignature`).
- **`StripePaymentAdapter`:** Real Stripe SDK integration in **test mode** (`livemode === false`).
- **`MockPaymentAdapter`:** Lightweight adapter strictly for automated tests and explicitly labelled local demos when Stripe credentials are unavailable. **Production Fail-Fast Guard:** Application startup aborts if `NODE_ENV=production` and `PAYMENT_PROVIDER=mock` or Stripe keys are missing.

### Module Ownership & Boundaries

| Module | Owns Tables / Resources | Key Dependencies |
|---|---|---|
| **auth** | `users`, `user_roles`, `refresh_tokens` | `node:crypto` async `scrypt` (`OD-09`), JWT (memory), HttpOnly cookie + CSRF, Web Locks refresh coordination (`OD-12`) |
| **users** | `users`, `addresses` | auth |
| **vendors** | `vendor_applications`, `stores` | auth, storage (S3), audit |
| **catalog** | `categories`, `tax_profiles`, `products`, `product_variants`, `product_images` | vendors, cache (Redis), storage (S3) |
| **inventory** | `inventory`, `inventory_movements`, `stock_reservations` | catalog (composite variant ownership) |
| **cart** | `carts`, `cart_items` | catalog (active check & pricing) |
| **checkout** | `checkout_idempotency_keys`; orchestrates order creation + tax snapshot + reservation + outbox | cart, inventory, orders, payments |
| **orders** | `orders`, `vendor_orders`, `order_items`, `order_item_tax_components` | inventory, vendors |
| **payments** | `payments`, `payment_attempts`, `outbox_events`, `webhook_events`, `refund_requests`, `return_requests`, `refunds`, `payment_reconciliation_records`, `vendor_ledger_entries`, `vendor_settlements` | `PaymentProvider` (Stripe Test / Mock), orders, inventory |
| **admin** | `audit_logs`, moderation, reconciliation, analytics queries | vendors, catalog, orders, payments |
| **cache** | Redis connection, cache-aside helper, stampede lock | Redis |
| **storage** | Direct-to-S3 Presigned POST (`content-length-range` `1..5 MiB`, `quarantine/` prefix), `HeadObject`/magic-byte/checksum verification, promotion to immutable `published/` prefix, CloudFront OAC delivery (`published/*` only) | AWS S3 SDK |
| **jobs** | Dedicated `worker` entrypoint (`dist/worker.js`): lease-based outbox dispatcher, durable webhook inbox worker, 60s reservation expiry sweeper, abandoned quarantine cleanup | inventory, orders, payments, storage |

---

## 4. Redis Cache-Aside & Graceful Degradation Architecture

- **Scope:** Public catalog reads (`GET /api/v1/catalog/products`, `GET /api/v1/catalog/products/:slug`, `GET /api/v1/catalog/categories`, `GET /api/v1/catalog/stores/:slug`).
- **Explicit Exclusion:** Never cache `inventory.available` as checkout authority, user PII, cart contents, payment states, or authentication sessions.
- **Key Schema:** `sf:v1:catalog:products:list:{hash(queryParams)}`, `sf:v1:catalog:product:{id}`, `sf:v1:catalog:categories:tree`.
- **TTL & Stampede Protection:**
  - Base TTL: 60–300 seconds with ±15% random jitter to prevent synchronized expiration.
  - **Public Image Delivery (`OD-06`):** Public catalog images are served via **Amazon CloudFront with Origin Access Control (OAC)** backed by the private S3 bucket (`Block Public Access = ON`), avoiding expiring presigned GET URLs inside cached payloads.
  - High-traffic keys use single-flight mutex (`SET lock_key 1 NX PX 3000`) on cache miss so only one worker queries PostgreSQL while concurrent callers briefly wait/retry.
- **Graceful Degradation:** If Redis is unreachable or times out, catalog reads catch the error, log a structured warning, and **fall back directly to PostgreSQL**. `/health/ready` verifies PostgreSQL as critical (`503` if down) and reports Redis as an optional dependency (`status: "degraded"` if Redis is unavailable, keeping the core application available).
- **Invalidation:** Product create/update/archive, category update, or vendor suspension explicitly deletes affected keys (`DEL` / versioned namespace bump) and logs hit/miss metrics (`sf_cache_hits_total`, `sf_cache_misses_total`).
- **Performance Baseline Gate:** Before enabling Redis in Phase 4, benchmark uncached PostgreSQL catalog endpoints (`avg`, `p50`, `p95`, `p99`), then benchmark with Redis enabled under identical load to verify **≥ 20% average latency improvement** (see `DOC-10` for methodology).

---

## 5. Frontend Architecture (React + TypeScript)

- **Structure (`client/src/`):**
  - `app/`: Router, AuthProvider, QueryClient, ErrorBoundary, global Toast provider.
  - `design-system/`: Design tokens (CSS variables), base UI primitives (`Button`, `Input`, `Select`, `Table`, `Modal`, `Drawer`, `Badge`, `Skeleton`).
  - `features/`: Domain-sliced modules (`auth`, `storefront`, `cart`, `checkout`, `orders`, `vendor`, `admin`) with co-located API hooks and Zod form schemas.
- **Routing & Code Splitting:** Lazy-loaded route groups matching `DOC-08`: Public Customer Storefront (`/`, `/products/:slug`, `/categories/:slug`, `/stores/:slug`, `/cart`, `/checkout`, `/checkout/result`, `/orders/*`, `/me/*`), Vendor Console (`/vendor/*`), and Admin Console (`/admin/*`), guarded by `ProtectedRoute(allowedRoles)`.
- **State Management:**
  - **Server State:** TanStack Query (caching, invalidation, loading/error states, optimistic cart updates).
  - **Client UI State:** React Context / lightweight store for auth session metadata and drawer/modal state (access tokens held **in memory only**; never `localStorage`/`sessionStorage`/`IndexedDB`).
  - **Cross-Tab Refresh Coordination (`OD-12`):** Auth API client uses **intra-tab single-flight refresh** plus **Web Locks API (`navigator.locks.request`)** as the primary cross-tab mutex. Fallback when Web Locks is unavailable: **IndexedDB transactional lock/lease** (short `readwrite` transaction storing `{ lockId, ownerTabId, leaseExpiresAt }` only — zero tokens — with stale-lease recovery and bounded wait). **`BroadcastChannel` alone is NOT a mutual-exclusion lock** and is used only for metadata wake notifications (never carrying bearer tokens). Sequence: acquire lock -> `POST /auth/refresh` using latest shared `HttpOnly` cookie -> browser updates cookie -> keep new access JWT in this tab's memory only -> notify peers via `BroadcastChannel` -> release lock. Waiting tabs serialize their own refresh against the updated cookie. Server-side reuse detection remains strictly enforced.
- **Type-Safe API Contracts:** Shared TypeScript DTO interfaces and Zod schemas ensuring compile-time alignment between frontend requests and backend responses.
