# System Architecture: Storefront — Inventory Platform

**Document ID:** `DOC-04`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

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
    end

    STRIPE["Stripe API & Webhooks"]

    C -->|HTTPS| EC2
    V -->|HTTPS| EC2
    A -->|HTTPS| EC2
    C <-->|Presigned Upload/Read| S3
    V <-->|Presigned Upload| S3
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

### Module Ownership & Boundaries

| Module | Owns Tables / Resources | Key Dependencies |
|---|---|---|
| **auth** | `users`, `sessions`/`refresh_tokens` | bcrypt/argon2, JWT/cookie |
| **users** | `users`, `addresses` | auth |
| **vendors** | `vendor_applications`, `stores` | auth, storage (S3), audit |
| **catalog** | `categories`, `products`, `product_variants`, `product_images` | vendors, cache (Redis), storage (S3) |
| **inventory** | `inventory`, `inventory_movements`, `stock_reservations` | catalog (variant ownership) |
| **cart** | `carts`, `cart_items` | catalog (active check & pricing) |
| **checkout** | Orchestrates order creation + reservation | cart, inventory, orders, payments |
| **orders** | `orders`, `vendor_orders`, `order_items` | inventory, vendors |
| **payments** | `payments`, `webhook_events`, `refunds` | Stripe SDK, orders, inventory |
| **admin** | `audit_logs`, moderation, analytics queries | vendors, catalog, orders, payments |
| **cache** | Redis connection, cache-aside helper, stampede lock | Redis |
| **storage** | S3 presigned URL generation & MIME/size validation | AWS S3 SDK |
| **jobs** | Scheduled reservation expiry sweeper | inventory, orders |

---

## 4. Redis Cache-Aside Architecture

- **Scope:** Public catalog reads (`GET /products`, `GET /products/:slug`, `GET /categories`, `GET /stores/:slug`).
- **Explicit Exclusion:** Never cache `inventory.available` as checkout authority, user PII, cart contents, or payment states.
- **Key Schema:** `sf:v1:catalog:products:list:{hash(queryParams)}`, `sf:v1:catalog:product:{id}`, `sf:v1:catalog:categories:tree`.
- **TTL & Stampede Protection:**
  - Base TTL: 60–300 seconds with ±15% random jitter to prevent synchronized expiration.
  - High-traffic keys use single-flight mutex (`SET lock_key 1 NX PX 3000`) on cache miss so only one worker queries PostgreSQL while concurrent callers briefly wait/retry.
- **Invalidation:** Product create/update/archive, category update, or vendor suspension explicitly deletes affected keys (`DEL` / versioned namespace bump) and logs hit/miss metrics (`sf_cache_hits_total`, `sf_cache_misses_total`).
- **Performance Baseline Gate:** Before enabling Redis in Phase 4, benchmark uncached PostgreSQL catalog endpoints (`avg`, `p50`, `p95`, `p99`), then benchmark with Redis enabled under identical load to verify **≥ 20% average latency improvement**.

---

## 5. Frontend Architecture (React + TypeScript)

- **Structure (`client/src/`):**
  - `app/`: Router, AuthProvider, QueryClient, ErrorBoundary, global Toast provider.
  - `design-system/`: Design tokens (CSS variables), base UI primitives (`Button`, `Input`, `Select`, `Table`, `Modal`, `Drawer`, `Badge`, `Skeleton`).
  - `features/`: Domain-sliced modules (`auth`, `storefront`, `cart`, `checkout`, `orders`, `vendor`, `admin`) with co-located API hooks and Zod form schemas.
- **Routing & Code Splitting:** Lazy-loaded route groups for `/store/*` (Customer), `/vendor/*` (Vendor Console), and `/admin/*` (Admin Console), guarded by `ProtectedRoute(allowedRoles)`.
- **State Management:**
  - **Server State:** TanStack Query (caching, invalidation, loading/error states, optimistic cart updates).
  - **Client UI State:** React Context / lightweight store for auth session metadata and drawer/modal state.
- **Type-Safe API Contracts:** Shared TypeScript DTO interfaces and Zod schemas ensuring compile-time alignment between frontend requests and backend responses.
