# DevOps, Windows 10 Dev Environment, AWS & CI/CD Architecture

**Document ID:** `DOC-09`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint *(No paid AWS infrastructure provisioned in Phase 0.2.1)*

---

## 1. Local Development Environment (Windows 10 Preflight & Options)

### Host Preflight Findings (`2026-12-14`)
- **Host:** Dell Inspiron 3505, **Windows 10 Home Single Language (`2009`, Build `19045.7943`, 64-bit)**.
- **Lifecycle Warning:** Windows 10 reached end of standard servicing on **October 14, 2025** (requires ESU for security patches or upgrade to Windows 11).
- **Hardware & Daemon Reality:** **`5.89 GB` usable RAM** (8 logical processors, `HypervisorPresent: True`), **WSL `3.0.5.0`**, **Docker `29.7.2` / Compose `v5.3.1`**, **Node.js `v24.21.0`**, **npm `11.19.0`**, **Git `2.55.0.windows.2`**. Docker Desktop's Linux daemon was **not running** (`npipe:////./pipe/dockerDesktopLinuxEngine` unavailable), and `5.89 GB` usable RAM is **below Docker Desktop's 8 GB minimum RAM requirement**.
- **OneDrive Location Risk:** The repo currently sits inside OneDrive (`Desktop\F! Project\StoreFront`), which causes file-locking conflicts on `node_modules` / `.git`, slow file watchers, and risk of syncing `.env` secrets. **Recommended (pending owner approval):** relocate to `C:\dev\StoreFront` outside OneDrive while preserving `.git`, `master`, and `origin`.

### Supported Development Workflows
1. **Option A — Windows-Native Dev (Primary for this `5.89 GB` Windows 10 Home Host):** Run Node.js `v24.21.0`, native PostgreSQL `18`, and local/WSL2 Redis (`redis-server` or Memurai) directly, while GitHub Actions Linux CI (`ubuntu-latest`) runs the full Docker Compose integration environment. *Docker Desktop on this 5.89 GB host is NOT a Phase 1 acceptance gate.*
2. **Option B — Existing Fedora Dual-Boot:** Run native Linux Docker Engine + Compose (`docker compose up -d postgres redis`) without Docker Desktop VM overhead.
3. **Option C — Separate Supported Host (≥ 8 GB RAM, Windows 11 / Linux):** Full local Docker Desktop / Compose parity.

### Safe OneDrive → `C:\dev\StoreFront` Relocation Procedure (Owner-Executed)
To eliminate OneDrive file locking on `.git`/`node_modules` and prevent `.env` cloud sync (without modifying `.git`, `master`, or `origin`):
```powershell
New-Item -ItemType Directory -Path "C:\dev" -Force
robocopy "C:\Users\deepa\OneDrive\Desktop\F! Project\StoreFront" "C:\dev\StoreFront" /E /COPYALL /XD node_modules
Set-Location "C:\dev\StoreFront"
git status; git branch -vv; git remote -v; git log -n 3 --oneline
```

### Prerequisites
- **Node.js 24 LTS (`Krypton`)** (matching production `node:24-slim` and host `v24.21.0`).
- **PostgreSQL 18 (`18.7`)** & **Redis 7.4** (via Docker Compose where RAM permits, or native local services on 6 GB hosts).
- **Git for Windows** + **GitHub** (`master` branch).
- **Cross-platform npm scripts:** Root/workspace `package.json` scripts avoid POSIX-only shell syntax (`rm -rf`, `&&`, inline `NODE_ENV=...` in PowerShell 5.1) by using `cross-env` and Node scripts; `.gitattributes` enforces `eol=lf` on `Dockerfile*`, `*.sh`, and `*.sql`.

### Development Commands by Host Option

#### Option A: Windows-Native Development *(Primary Project Implementation Workflow on `5.89 GB` Windows 10 Home)*
*Uses native PostgreSQL 18, a local/WSL2 Redis-compatible service, and native Node.js `v24.21.0` dev servers; Docker integration tests run in GitHub Actions Linux CI.*
```powershell
# 1. Check repository & branch status
git status

# 2. Install workspace dependencies
npm ci

# 3. Verify native PostgreSQL 18 & local/WSL2 Redis services are running, then start dev servers
# (e.g., Get-Service postgresql* ; wsl redis-cli ping)
npm run dev

# 4. Run database migrations (node-pg-migrate against native PG 18)
npm run migrate:up --workspace=server

# 5. Run unit, integration, and concurrency tests
npm test

# 6. Build frontend and backend TypeScript bundles
npm run build
```

#### Option B: Fedora Dual-Boot Development *(Alternative — Native Linux Docker Engine)*
*Runs PostgreSQL 18 and Redis 7.4 containers via native Docker Engine + Docker Compose without Docker Desktop VM overhead.*
```bash
git status
npm ci
docker compose up -d postgres redis
npm run migrate:up --workspace=server
npm run dev
npm test
npm run build
```

#### Option C: Separate Supported Development Machine *(Alternative — ≥ 8 GB RAM Windows 11 / Linux)*
*Full local Docker Desktop / Compose environment.*
```powershell
git status
npm ci
docker compose up -d postgres redis
npm run migrate:up --workspace=server
npm run dev
npm test
npm run build
```

---

## 2. Docker Strategy (Linux Containers)

1. **`compose.yaml` (Development — named `docker-compose.yml` in earlier planning drafts):** PostgreSQL `18` (`postgres:18-alpine`), Redis `7.4` (`redis:7.4-alpine`), Express 5 Backend, React Vite Frontend, optional `stripe/stripe-cli` container behind `profiles: ["stripe"]` (`--forward-to http://server:3000/api/v1/webhooks/stripe`).
2. **`docker-compose.test.yml` (CI / Integration):** Ephemeral PostgreSQL `18` + Redis `7.4` on `tmpfs` (`size=512m`, non-conflicting host ports) for isolated integration and concurrency runs.
3. **`docker-compose.prod.yml` (EC2 Production):** Nginx reverse proxy (Certbot ACME TLS termination + static React bundle + `/api/v1` & `/api/v1/webhooks/stripe` proxy with `X-Forwarded-*` headers & `proxy_buffering off`), Express Backend container (`pg.Pool` `max: 15`, `statement_timeout: 10000`), dedicated **Worker container** (`CMD ["node", "dist/worker.js"]`, `pg.Pool` `max: 5`, running lease-based outbox, durable webhook inbox, 60s expiry sweeper, and quarantine cleanup), and **Dockerized Redis** (`--save "" --appendonly no`, `maxmemory 256mb`, `maxmemory-policy allkeys-lru`, container `mem_limit: 512mb`, `restart: unless-stopped`). Recommended EC2 sizing: **`t4g.small` / `t3.small` (2 GB RAM)**.

### Production Dockerfile Best Practices
- **Multi-stage builds:** Stage 1 (`builder`) installs workspace deps (with `--include-workspace-root` so root `typescript` is available) and compiles TypeScript; Stage 2 (`deps`) copies workspace lockfiles and runs `npm ci --omit=dev --workspace=server` (password hashing uses Node.js 24 built-in `node:crypto` async `scrypt` per **`OD-09`**, superseding the earlier `bcryptjs` note while preserving zero native build toolchains in `node:24-slim`); Stage 3 (`production`) uses **`node:24-slim`**, copies `dist/`, production `node_modules`, and AWS RDS CA bundle (`global-bundle.pem`).
- **3-Identity Database Role & Credential Separation (`OD-10`, `R-12`):** Local Phase 1 Compose (`storefront` / `storefront_test`) currently uses a single superuser+owner role and both `server/scripts/migrate.mjs` and `server/src/config/env.ts` read `DATABASE_URL`. Phase 2 requires **separate credentials and identities across local Compose, integration tests, CI, staging, and production**:
  1. **`storefront_owner`** (`NOLOGIN`): owns schema, tables, sequences, and trigger functions.
  2. **`migrator`** (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, member of `storefront_owner`): runs `node-pg-migrate` (`SET ROLE storefront_owner`) and controlled out-of-band `SUPER_ADMIN` bootstrap via **`MIGRATION_DATABASE_URL`** — **never** passed to API or worker containers.
  3. **`app_user`** (`LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`): application runtime role via **`DATABASE_URL`**. Zero ownership, zero membership in `storefront_owner`/`migrator`, cannot `SET ROLE`, denied `UPDATE`/`DELETE`/`TRUNCATE`/`TRIGGER` on `audit_logs` (and `UPDATE`/`DELETE`/`TRUNCATE` on `inventory_movements`/`vendor_ledger_entries`).
  *(Design update only; Compose/CI files are updated in Phase 2 M2, not in this docs checkpoint.)*
- **Non-root, Signals & Healthcheck:** `USER node`, `CMD ["node", "dist/server.js"]` as PID 1 for clean `SIGTERM` shutdown, `HEALTHCHECK` using native Node `fetch('http://127.0.0.1:3000/health/live')` (since `node:24-slim` omits `curl`/`wget`).
- **`.dockerignore`:** Excludes `node_modules`, `.git`, `.env*`, `dist`, `coverage`.

---

## 3. Progressive AWS Deployment Architecture & Cost Protection

> **AWS Cost Protection Rule:** **Zero** paid AWS resources (EC2, RDS, S3, CloudFront, ECR) may be provisioned without explicit Project Owner authorization. Single-EC2 + Dockerized Redis is a **cost-controlled portfolio deployment** and is **not** a highly available (HA) or fault-tolerant production architecture.

```mermaid
flowchart TB
    USER["Users / Browsers"] -->|HTTPS 443| ALB_NGINX["EC2 (Nginx Reverse Proxy + TLS)"]
    USER -->|Catalog Images HTTPS| CF["Amazon CloudFront (OAC)"]
    CF -->|OAC Private Read (published/* only)| S3[("Amazon S3 Private Bucket")]
    ALB_NGINX -->|Static Assets| FE["React Production Build"]
    ALB_NGINX -->|/api/v1/* & /webhooks/*| BE["Express Backend Container"]
    BE -->|Private Subnet 5432| RDS[("Amazon RDS PostgreSQL")]
    BE -->|Localhost 6379| REDIS[("Dockerized Redis on EC2")]
    BE -->|IAM Instance Profile| S3
    USER -->|Presigned POST Upload (quarantine/)| S3
```

### Component Design & Least-Privilege IAM
- **EC2 (Single App Host):** Public subnet behind Security Group (`80/443` from `0.0.0.0/0`; SSM Session Manager preferred over SSH `22`; **no NAT Gateway** to avoid ~$32/mo baseline cost). Hosts Nginx, Express, Worker, and Dockerized Redis.
- **RDS PostgreSQL:** Private subnet (`PubliclyAccessible = false`), Security Group allows `5432` **only** from EC2 Security Group. Both `pg.Pool` and `node-pg-migrate` connect with `ssl: { rejectUnauthorized: true, ca: global-bundle.pem }`.
- **Amazon S3 (Private Bucket) + CloudFront OAC (`OD-06`):**
  - `Block All Public Access = ON`; S3 CORS allows `POST` from exact frontend origins (`ExposeHeaders: ["ETag"]`); Bucket Policy enforces `aws:SecureTransport = true` and grants `s3:GetObject` **only** to the CloudFront Distribution ARN on **`published/*` prefix** via **Origin Access Control (OAC)** (`quarantine/*` is never publicly accessible).
  - **Uploads:** Backend generates short-lived (5–10 min) **Presigned POST** policies into `quarantine/{storeId}/{uuid}` (`content-length-range: 1..5242880`, MIME allowlist), verifies `HeadObject` + checksum + magic bytes, promotes via `CopyObject` to immutable `published/`, and deletes `quarantine/`. EC2 IAM Instance Role grants `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` scoped to `quarantine/*` and `published/*`, plus `AmazonSSMManagedInstanceCore` and `ssm:GetParametersByPath`.
- **Redis Hosting (`OD-07`):** Dockerized Redis on EC2 (`maxmemory 256mb`, `allkeys-lru`, `--save "" --appendonly no`) with fail-fast client timeouts (`connectTimeout: 1000`, `commandTimeout: 500`, `enableOfflineQueue: false`); `/health/ready` reports Redis as `degraded` if unavailable while catalog falls back to PostgreSQL. Scale-up path: Amazon ElastiCache.
- **Secrets, OIDC & Cost Guard:** Secrets injected via AWS SSM Parameter Store into `chmod 600 .env.prod` (never committed); GitHub Actions OIDC trust policy restricts `sub` to `repo:deepanshu6s/Storefront:ref:refs/heads/master`; configure AWS Budgets alert ($5–$10/mo). Express startup fails fast if `NODE_ENV=production` and `PAYMENT_PROVIDER=mock` or Stripe keys are missing.

---

## 4. Progressive GitHub Actions CI/CD Pipeline

1. **Phase 1 (`ci.yml` on PR & push to `master` on `ubuntu-latest`):** Pin `actions/checkout@v6`, `actions/setup-node@v6`, and `aws-actions/configure-aws-credentials@v6` to full 40-character commit SHAs. Execute `npm ci`, `eslint`, `tsc --noEmit`, unit tests, `docker compose -f docker-compose.test.yml` (ephemeral PostgreSQL 18 + Redis 7.4) `node-pg-migrate` + integration/RBAC/concurrency tests, production bundle + `node:24-slim` Docker build verification.
2. **Phase 2 (Early Dev — Non-Provisioning Staging Prep, `OD-13`):** Author JSON/YAML/Markdown documentation artifacts **only** (no Terraform in Phase 2, zero AWS resources/credentials/secrets created): IAM OIDC trust & EC2 instance-profile policy templates, Security Group specs, RDS TLS (`global-bundle.pem`) & pool config guidance, S3/CloudFront OAC policy templates (for Phase 3+), SSM parameter-name manifest (names only, zero secret values), `docker-compose.prod.yml` & edge Nginx design drafts, and AWS Budgets cost-alert + explicit approval checklists.
3. **Subsequent Phases (Progressive Staging):** Upon owner authorization, progressively enable S3 + CloudFront OAC (Phase 3), RDS + EC2 staging + OIDC `deploy.yml` (`id-token: write`, SSM `send-command`, zero long-lived AWS keys) as modules mature.
4. **Final Deployment:** Production Docker validation, real RDS/S3/CloudFront/Stripe test-mode verification, Playwright E2E, and documented rollback/recovery runbook.
