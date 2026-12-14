# DevOps, Windows 10 Dev Environment, AWS & CI/CD Architecture

**Document ID:** `DOC-09`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Refined Blueprint *(No paid AWS infrastructure provisioned in Phase 0.1)*

---

## 1. Local Development Environment (Windows 10 Preflight & Options)

### Host Preflight Findings (`2026-12-14`)
- **Host:** Dell Inspiron 3505, **Windows 10 Home Single Language (`2009`, Build `19045.7943`, 64-bit)**.
- **Lifecycle Warning:** Windows 10 reached end of standard servicing on **October 14, 2025** (requires ESU for security patches or upgrade to Windows 11).
- **Hardware & Daemon Reality:** **`5.89 GB` usable RAM** (8 logical processors, `HypervisorPresent: True`), **WSL `3.0.5.0`**, **Docker `29.7.2` / Compose `v5.3.1`**, **Node.js `v24.21.0`**, **npm `11.19.0`**, **Git `2.55.0.windows.2`**. Docker Desktop's Linux daemon was **not running** (`npipe:////./pipe/dockerDesktopLinuxEngine` unavailable), and `5.89 GB` usable RAM is **below Docker Desktop's 8 GB minimum RAM requirement**.
- **OneDrive Location Risk:** The repo currently sits inside OneDrive (`Desktop\F! Project\StoreFront`), which causes file-locking conflicts on `node_modules` / `.git`, slow file watchers, and risk of syncing `.env` secrets. **Recommended (pending owner approval):** relocate to `C:\dev\StoreFront` outside OneDrive while preserving `.git`, `master`, and `origin`.

### Supported Development Workflows
1. **Docker Desktop (WSL2) — If RAM ≥ 8 GB / Upgraded Host / Linux (Fedora):** Run `docker compose up -d postgres redis` and native `npm run dev`.
2. **Low-RAM Fallback (On `5.89 GB` Windows 10 Host):** Run **native PostgreSQL 18 + local Redis/Memurai or lightweight WSL2 services** for day-to-day dev while retaining Docker Compose (`postgres:18-alpine`, `redis:7.4-alpine`, `node:24-slim`) in GitHub Actions CI and EC2 production.

### Prerequisites
- **Node.js 24 LTS (`Krypton`)** (matching production `node:24-slim` and host `v24.21.0`).
- **PostgreSQL 18 (`18.7`)** & **Redis 7.4** (via Docker Compose where RAM permits, or native local services on 6 GB hosts).
- **Git for Windows** + **GitHub** (`master` branch).
- **Cross-platform npm scripts:** Root/workspace `package.json` scripts avoid POSIX-only shell syntax (`rm -rf`, `&&`, inline `NODE_ENV=...` in PowerShell 5.1) by using `cross-env` and Node scripts; `.gitattributes` enforces `eol=lf` on `Dockerfile*`, `*.sh`, and `*.sql`.

### Standard Windows PowerShell Commands
```powershell
# 1. Check repository & branch status
git status

# 2. Install workspace dependencies
npm ci

# 3. Start local Docker services (PostgreSQL 18 + Redis 7.4) & dev servers
docker compose up -d postgres redis
npm run dev

# 4. Run database migrations (node-pg-migrate)
npm run migrate:up --workspace=server

# 5. Run unit, integration, and concurrency tests
npm test

# 6. Build frontend and backend TypeScript bundles
npm run build
```

---

## 2. Docker Strategy (Linux Containers)

1. **`docker-compose.yml` (Development):** PostgreSQL `18` (`postgres:18-alpine`), Redis `7.4` (`redis:7.4-alpine`), Express 5 Backend, React Vite Frontend, optional `stripe/stripe-cli` container behind `profiles: ["stripe"]` (`--forward-to http://server:3000/api/v1/webhooks/stripe`).
2. **`docker-compose.test.yml` (CI / Integration):** Ephemeral PostgreSQL `18` + Redis `7.4` on `tmpfs` (`size=512m`, non-conflicting host ports) for isolated integration and concurrency runs.
3. **`docker-compose.prod.yml` (EC2 Production):** Nginx reverse proxy (Certbot ACME TLS termination + static React bundle + `/api/v1` & `/api/v1/webhooks/stripe` proxy with `X-Forwarded-*` headers & `proxy_buffering off`), Express Backend container (`pg.Pool` `max: 15`, `statement_timeout: 10000`), dedicated **Worker container** (`CMD ["node", "dist/worker.js"]`, `pg.Pool` `max: 5`, running lease-based outbox, durable webhook inbox, 60s expiry sweeper, and quarantine cleanup), and **Dockerized Redis** (`--save "" --appendonly no`, `maxmemory 256mb`, `maxmemory-policy allkeys-lru`, container `mem_limit: 512mb`, `restart: unless-stopped`). Recommended EC2 sizing: **`t4g.small` / `t3.small` (2 GB RAM)**.

### Production Dockerfile Best Practices
- **Multi-stage builds:** Stage 1 (`builder`) installs deps and compiles TypeScript; Stage 2 (`deps`) copies workspace lockfiles and runs `npm ci --omit=dev --workspace=server` (using `bcryptjs` to avoid native build toolchains in `node:24-slim`); Stage 3 (`production`) uses **`node:24-slim`**, copies `dist/`, production `node_modules`, and AWS RDS CA bundle (`global-bundle.pem`).
- **Non-root, Signals & Healthcheck:** `USER node`, `CMD ["node", "dist/server.js"]` as PID 1 for clean `SIGTERM` shutdown, `HEALTHCHECK` using native Node `fetch('http://127.0.0.1:3000/health/live')` (since `node:24-slim` omits `curl`/`wget`).
- **`.dockerignore`:** Excludes `node_modules`, `.git`, `.env*`, `dist`, `coverage`.

---

## 3. Progressive AWS Deployment Architecture & Cost Protection

> **AWS Cost Protection Rule:** **Zero** paid AWS resources (EC2, RDS, S3, CloudFront, ECR) may be provisioned without explicit Project Owner authorization. Single-EC2 + Dockerized Redis is a **cost-controlled portfolio deployment** and is **not** a highly available (HA) or fault-tolerant production architecture.

```mermaid
flowchart TB
    USER["Users / Browsers"] -->|HTTPS 443| ALB_NGINX["EC2 (Nginx Reverse Proxy + TLS)"]
    USER -->|Catalog Images HTTPS| CF["Amazon CloudFront (OAC)"]
    CF -->|OAC Private Read| S3[("Amazon S3 Private Bucket")]
    ALB_NGINX -->|Static Assets| FE["React Production Build"]
    ALB_NGINX -->|/api/v1/* & /webhooks/*| BE["Express Backend Container"]
    BE -->|Private Subnet 5432| RDS[("Amazon RDS PostgreSQL")]
    BE -->|Localhost 6379| REDIS[("Dockerized Redis on EC2")]
    BE -->|IAM Instance Profile| S3
    USER -->|Presigned PUT Upload| S3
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

1. **Phase 1 (`ci.yml` on PR & push to `master`):** `npm ci`, `eslint`, `tsc --noEmit`, unit tests, ephemeral Postgres + Redis `node-pg-migrate` + integration/RBAC/concurrency tests, production bundle + Docker build verification.
2. **Early Dev (Staging Prep):** Author Terraform/CloudFormation or deployment scripts, IAM OIDC role policies, Security Group specs, and S3/RDS connectivity configs **without provisioning paid AWS resources**.
3. **Subsequent Phases (Progressive Staging):** Upon owner authorization, progressively enable S3 + CloudFront OAC (Phase 3), RDS + EC2 staging + OIDC `deploy.yml` (`id-token: write`, SSM `send-command`, zero long-lived AWS keys) as modules mature.
4. **Final Deployment:** Production Docker validation, real RDS/S3/CloudFront/Stripe test-mode verification, Playwright E2E, and documented rollback/recovery runbook.
