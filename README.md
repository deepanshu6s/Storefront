# StoreFront — Multi-Vendor Marketplace & Inventory Platform

StoreFront is a production-oriented, modular-monolith multi-vendor marketplace built with **React 19**, **Node.js 24 LTS**, **Express 5**, **TypeScript 5 (strict)**, **PostgreSQL 18** (`pg` + `node-pg-migrate`, zero ORMs), and **Redis 7.4** (cache-only with graceful PostgreSQL fallback). All monetary values use **INR paise (`BIGINT`)**.

> **Current Status:** Phase 1 — Application Foundation. Catalog, cart, checkout, Stripe test-mode payments, fulfillment, returns/refunds, and vendor/admin consoles are planned for Phases 2–7 per [docs/10-development-roadmap.md](docs/10-development-roadmap.md). No AWS resources are provisioned.

## Repository Structure

```text
StoreFront/
├── AGENTS.md                   # Project engineering rules & invariants
├── .agents/                    # Native read-only reviewers & workflow skills
├── .github/workflows/ci.yml    # SHA-pinned Actions v6 CI (PG 18 + Redis 7.4)
├── compose.yaml                # Local dev stack (PostgreSQL 18 + Redis 7.4)
├── docker-compose.test.yml     # Ephemeral CI test stack (tmpfs, ports 5433/6380)
├── server/                     # Express 5 API + dedicated worker + migrations
│   ├── migrations/             # node-pg-migrate pure SQL migrations (DOC-05)
│   ├── scripts/migrate.mjs     # Cross-platform migration runner
│   ├── src/
│   │   ├── config/             # Zod env validation, Pino redaction, PG/Redis pools
│   │   ├── db/                 # BigInt money math, transactions, 14 reconciliation queries
│   │   ├── middleware/         # Request ID, Zod validation, error envelopes
│   │   ├── modules/            # Modular monolith (cache, health; domain modules in P2-P6)
│   │   ├── app.ts              # Express 5 application factory
│   │   ├── server.ts           # HTTP API entrypoint (dist/server.js)
│   │   └── worker.ts           # Dedicated worker entrypoint (dist/worker.js)
│   └── tests/                  # Vitest unit + PG 18/Redis 7.4 integration tests
├── client/                     # React 19 + Vite 8 + TanStack Query v5 SPA
│   ├── src/
│   │   ├── app/                # Shell & ErrorBoundary
│   │   ├── design-system/      # Seashell Garnet Afternoon tokens, WCAG 2.2 AA, BigInt INR
│   │   └── lib/                # Typed API client
│   └── tests/                  # Vitest + React Testing Library tests
└── docs/                       # Authoritative blueprints DOC-00..DOC-15
```

## Quick Start (Local Development)

See [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md) for full Fedora 44 Docker setup, backups, and troubleshooting.

```bash
cp .env.example .env            # Set POSTGRES_PASSWORD locally (never commit .env)
sudo docker compose up -d       # Start PostgreSQL 18 (5432) & Redis 7.4 (6379)
npm ci                          # Install workspace dependencies
npm run migrate:up              # Apply PostgreSQL 18 schema migrations
npm run dev                     # Run server (3000) and client (5173)
```

## Verification Commands

```bash
npm run format:check            # Prettier check
npm run lint                    # ESLint 9 flat config
npm run typecheck               # Strict TypeScript checks (server & client)
npm run test:unit               # Unit & component tests
npm run test:integration        # PostgreSQL 18 & Redis 7.4 integration tests
npm run build                   # Build server (API + worker) and client bundles
```

## Authoritative Documentation

Start with [docs/00-project-charter.md](docs/00-project-charter.md), [docs/05-database-design.md](docs/05-database-design.md), [docs/07-security-and-testing-strategy.md](docs/07-security-and-testing-strategy.md), [docs/08-ui-ux-design-system.md](docs/08-ui-ux-design-system.md), [docs/10-development-roadmap.md](docs/10-development-roadmap.md), and [docs/11-open-decisions-and-risk-register.md](docs/11-open-decisions-and-risk-register.md).
