# DevOps, Windows 10 Dev Environment, AWS & CI/CD Architecture

**Document ID:** `DOC-09`  
**Phase:** Phase 0.1 — Architecture Correction & Blueprint Refinement  
**Status:** Refined Blueprint *(No paid AWS infrastructure provisioned in Phase 0.1)*

---

## 1. Local Development Environment (Windows 10 + PowerShell)

The primary development environment is **Windows 10** using **PowerShell** (`master` branch in Git). Production Docker containers remain Linux-based (`node:22-slim`).

### Prerequisites
- **Node.js 22 LTS** (matching production `node:22-slim`).
- **Docker Desktop for Windows** (with **WSL2** backend enabled where supported by the host machine).
- **Git for Windows** + **GitHub** (`master` branch).
- **Cross-platform npm scripts:** Root/workspace `package.json` scripts avoid POSIX-only shell syntax (`rm -rf`, `&&` assumptions in PowerShell 5.1) by using Node/cross-platform tooling.

### Standard Windows PowerShell Commands
```powershell
# 1. Check repository & branch status
git status

# 2. Install workspace dependencies
npm ci

# 3. Start local Docker services (PostgreSQL 16 + Redis 7) & dev servers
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

1. **`docker-compose.yml` (Development):** PostgreSQL 16, Redis 7.4 (or 7.2+), Express 5 Backend, React Vite Frontend, optional Stripe CLI container for local webhook forwarding.
2. **`docker-compose.test.yml` (CI / Integration):** Ephemeral PostgreSQL + Redis on `tmpfs` for isolated integration and concurrency runs.
3. **`docker-compose.prod.yml` (EC2 Production):** Nginx reverse proxy (TLS termination + static React bundle + `/api/v1` & `/api/v1/webhooks/stripe` proxy), Express Backend container, and **Dockerized Redis** (`maxmemory 256mb`, `maxmemory-policy allkeys-lru`, `restart: unless-stopped`).

### Production Dockerfile Best Practices
- **Multi-stage builds:** Stage 1 (`builder`) installs deps and compiles TypeScript; Stage 2 (`deps`) runs `npm ci --omit=dev`; Stage 3 (`production`) uses **`node:22-slim`**, copies `dist/` and production `node_modules`.
- **Non-root & Signals:** `USER node`, `CMD ["node", "dist/server.js"]` as PID 1 for clean `SIGTERM` shutdown, `HEALTHCHECK` on `/health/live`.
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
- **EC2 (Single App Host):** Public subnet behind Security Group (`80/443` from `0.0.0.0/0`; SSM Session Manager preferred over SSH `22`). Hosts Nginx, Express, and Dockerized Redis (shares EC2 CPU/RAM; not zero-cost).
- **RDS PostgreSQL:** Private subnet (`PubliclyAccessible = false`), Security Group allows `5432` **only** from EC2 Security Group.
- **Amazon S3 (Private Bucket) + CloudFront OAC (`OD-06`):**
  - `Block All Public Access = ON`; Bucket Policy enforces `aws:SecureTransport = true` and grants `s3:GetObject` **only** to the CloudFront Distribution ARN via **Origin Access Control (OAC)**.
  - **Uploads:** Backend generates short-lived (5–10 min) Presigned PUT URLs using EC2 IAM Instance Role (`s3:PutObject` scoped to `stores/*` and `products/*`), never exposing permanent credentials to the browser.
- **Redis Hosting (`OD-07`):** Dockerized Redis on EC2 (`maxmemory`, `allkeys-lru`) for cache-only data; `/health/ready` reports Redis as `degraded` if unavailable while catalog falls back to PostgreSQL. Scale-up path: Amazon ElastiCache.
- **Secrets & Startup Guard:** Secrets injected via AWS SSM Parameter Store / Secrets Manager. Express startup fails fast if `NODE_ENV=production` and `PAYMENT_PROVIDER=mock` or Stripe keys are missing.

---

## 4. Progressive GitHub Actions CI/CD Pipeline

1. **Phase 1 (`ci.yml` on PR & push to `master`):** `npm ci`, `eslint`, `tsc --noEmit`, unit tests, ephemeral Postgres + Redis `node-pg-migrate` + integration/RBAC/concurrency tests, production bundle + Docker build verification.
2. **Early Dev (Staging Prep):** Author Terraform/CloudFormation or deployment scripts, IAM OIDC role policies, Security Group specs, and S3/RDS connectivity configs **without provisioning paid AWS resources**.
3. **Subsequent Phases (Progressive Staging):** Upon owner authorization, progressively enable S3 + CloudFront OAC (Phase 3), RDS + EC2 staging + OIDC `deploy.yml` (`id-token: write`, SSM `send-command`, zero long-lived AWS keys) as modules mature.
4. **Final Deployment:** Production Docker validation, real RDS/S3/CloudFront/Stripe test-mode verification, Playwright E2E, and documented rollback/recovery runbook.
