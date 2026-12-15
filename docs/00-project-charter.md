# Project Charter: Storefront — Inventory Platform

**Document ID:** `DOC-00`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)  
**Repository:** `https://github.com/deepanshu6s/Storefront.git` (`master`)

---

## 1. Executive Summary

**Storefront: Inventory Platform** is a production-oriented, full-stack, multi-vendor marketplace with a concurrent-safe inventory management system. Unlike single-merchant storefronts, Storefront enables independent vendors to onboard, operate isolated storefronts, manage SKUs and stock levels, and fulfill their own portion of multi-vendor customer checkouts—while providing customers a unified shopping cart and checkout experience, and giving administrators marketplace-wide governance, moderation, and audit visibility.

This project prioritizes **data integrity, financial correctness, security, and maintainability** over rapid prototyping.

---

## 2. Project Objectives & Engineering Outcomes

| ID | Outcome | Measurable Target |
|---|---|---|
| **OBJ-1** | Multi-vendor marketplace | Three core product roles (Customer, Vendor, Admin) with multi-role `user_roles` assignment (vendors retain Customer capabilities) and two internal admin privilege tiers (`ADMIN_OPS`, `SUPER_ADMIN`) |
| **OBJ-2** | Concurrent-safe inventory | Zero negative stock and zero overselling under concurrent checkout load using PostgreSQL transactions and row-level locking (`SELECT ... FOR UPDATE`) |
| **OBJ-3** | Structured REST API | Modular TypeScript/Express.js API with Zod/schema validation, consistent error envelopes, and OpenAPI documentation |
| **OBJ-4** | Stripe payment lifecycle | Clean `PaymentProvider` boundary with `StripePaymentAdapter` (test mode only), server-side INR paise calculation, outbox-backed PaymentIntent creation, raw-body webhook signature verification, and idempotent event processing |
| **OBJ-5** | Redis catalog caching | Cache-aside pattern with stampede protection; **≥ 20% average latency reduction** measured against a reproducible pre-cache baseline |
| **OBJ-6** | Containerization | Multi-stage Docker builds, non-root runtime users, health checks, and Compose environments for dev/test/prod |
| **OBJ-7** | AWS deployment | EC2 (app host + Dockerized Redis), RDS PostgreSQL (private subnet), S3 (private bucket + presigned uploads + CloudFront OAC public catalog delivery) |
| **OBJ-8** | CI/CD automation | GitHub Actions pipeline with lint, typecheck, unit/integration/concurrency tests, Docker build, and OIDC-based AWS deployment |
| **OBJ-9** | Distinctive UI/UX | Editorial commerce storefront + operations consoles built on the *Seashell Garnet Afternoon* palette and WCAG 2.2 AA standards |

---

## 3. Mandatory Technology Stack

No core technology in this table may be substituted without explicit stakeholder approval:

| Layer | Technology | Rationale / Notes |
|---|---|---|
| Frontend | **React.js** + **TypeScript** | Component modularity, strict API contract typing |
| Backend Runtime | **Node.js 24 LTS (`Krypton`)** | Maintenance LTS through April 2028; matches `node:24-slim` & local `v24.21.0` |
| Backend Framework | **Express 5** | Explicit middleware pipeline, raw-body webhook support |
| Primary Database | **PostgreSQL 18 (`18.7` RDS)** (`node-postgres` `pg` + `node-pg-migrate`) | ACID transactions, `SELECT ... FOR UPDATE`, composite FKs, `CHECK` constraints, raw parameterized SQL |
| Caching | **Redis 7.4** (`7.4.x` Extended) | Sub-millisecond cache-aside catalog reads, TTL & lock primitives (Valkey on ElastiCache scale-up) |
| Payments | **Stripe (Test Mode)** | `PaymentIntent` & `Refund` APIs behind `PaymentProvider` boundary; **no Stripe Connect / real payouts** |
| Containerization | **Docker** | Reproducible dev, test, and production parity |
| Cloud Infrastructure | **AWS (EC2, RDS, S3)** | Managed relational DB, durable object storage, controlled compute |
| CI/CD | **GitHub Actions** | Automated quality gates, test suites, OIDC AWS auth |

### Explicitly Excluded Complexity
Microservices, Kubernetes, Kafka, GraphQL, Firebase, ORMs (Prisma/Drizzle/TypeORM), multi-currency checkout, Stripe Connect transfers/real vendor bank payouts, and statutory GST filing/e-invoicing are **out of scope**. The backend follows a **modular monolith** architecture with clear domain boundaries and raw parameterized SQL (`pg`).

### Business Context
- **Marketplace Country & Currency:** India, **INR only** (`₹`, ISO-4217 `INR`, stored as `BIGINT` paise where `1 INR = 100 paise`).
- **Project Purpose:** Portfolio and technical demonstration (no real commercial transactions or real vendor bank payouts).

---

## 4. Non-Negotiable Working Philosophy

1. **Correctness over speed:** Every feature requires frontend integration, backend logic, DB persistence, validation, authorization, error handling, and automated tests.
2. **No fake functionality:** No placeholder buttons, static metrics masquerading as live data, hardcoded payment success, or simulated inventory updates.
3. **Database as source of truth:** Redis never acts as the authority for inventory availability or order state.
4. **Explicit decision-making:** Unresolved architectural or business trade-offs are documented in [11-open-decisions-and-risk-register.md](11-open-decisions-and-risk-register.md) rather than silently assumed.
5. **Strict Git discipline:** Preserve `.git`, stay on `master`, commit at validated checkpoints, never force-push or commit secrets.

---

## 5. Stakeholders & Governance

- **Project Owner / Lead:** Defines business rules, approves open architectural decisions, and authorizes any paid AWS provisioning.
- **Engineering / Architecture (AI Agent):** Executes phased design, implementation, testing, documentation, and verification under strict phase gates.

---

## 6. Phase 0 Exit Criteria

Phase 0 concludes when all 16 planning documents in `docs/` (`DOC-00`–`DOC-15`) are authored, cross-checked for semantic consistency, validated against the Master Project Brief, committed, and pushed to `origin master`. **No application code, packages, migrations, or cloud resources are created in Phase 0.**
