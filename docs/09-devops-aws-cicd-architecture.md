# DevOps, Docker, AWS & CI/CD Architecture: Storefront — Inventory Platform

**Document ID:** `DOC-09`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review *(No paid AWS infrastructure provisioned in Phase 0)*

---

## 1. Docker Strategy

### Environments
1. **`docker-compose.yml` (Development):** PostgreSQL 16, Redis 7, Backend (hot-reload), Frontend (Vite dev server), optional Stripe CLI container for local webhook forwarding.
2. **`docker-compose.test.yml` (CI / Integration):** Ephemeral PostgreSQL + Redis on tmpfs for fast, isolated integration and concurrency test runs.
3. **`docker-compose.prod.yml` (EC2 Production):** Nginx reverse proxy (TLS termination + static React bundle serving + `/api` & `/webhooks` proxy to Express), Express Backend container, Redis container (or ElastiCache; see Section 2).

### Production Dockerfile Best Practices
- **Multi-stage builds:** Stage 1 (`builder`) installs all deps and compiles TypeScript (`tsc` / Vite); Stage 2 (`deps`) runs `npm ci --omit=dev`; Stage 3 (`production`) uses `node:22-slim` (or `node:24-slim`), copies only `dist/` and production `node_modules`.
- **Non-root execution:** `USER node` with `--chown=node:node` on copied artifacts.
- **Signal handling:** `CMD ["node", "dist/server.js"]` directly as PID 1 (no `npm start` wrapper) for clean `SIGTERM` graceful shutdown.
- **Health checks:** `HEALTHCHECK` hitting `/health/live`.
- **`.dockerignore`:** Excludes `node_modules`, `.git`, `.env*`, `dist`, `coverage`.

---

## 2. AWS Deployment Architecture

```mermaid
flowchart TB
    USER["Users / Browsers"] -->|HTTPS 443| ALB_NGINX["EC2 (Nginx Reverse Proxy + TLS)"]
    ALB_NGINX -->|Static Assets| FE["React Production Build"]
    ALB_NGINX -->|/api/* & /webhooks/*| BE["Express Backend Container"]
    BE -->|Private Subnet 5432| RDS[("Amazon RDS PostgreSQL")]
    BE -->|Local / VPC 6379| REDIS[("Redis")]
    BE -->|IAM Instance Profile| S3[("Amazon S3 Private Bucket")]
    USER <-->|HTTPS Presigned URLs| S3
```

### Component Design
- **EC2 (Application Host):** Placed in public subnet (or behind ALB if added later), Security Group allows `80/443` from `0.0.0.0/0` and `22` restricted (or SSM Session Manager with no SSH port open).
- **RDS PostgreSQL:** Placed in **private subnet** (`PubliclyAccessible = false`). Security Group allows port `5432` **only** from the EC2 Security Group. Automated daily backups + Multi-AZ option for production.
- **Amazon S3 (Private Bucket):**
  - Block All Public Access = **ON**.
  - Bucket Policy enforces `aws:SecureTransport = true` (HTTPS only).
  - **Uploads:** Backend generates short-lived (5–10 min) Presigned POST/PUT URLs using EC2 IAM Instance Role (`s3:PutObject` scoped to `stores/*` and `products/*`).
  - **Reads:** Either short-lived Presigned GET URLs or Amazon CloudFront with Origin Access Control (OAC) for cached public catalog images (see Open Decisions `DOC-11`).
- **Redis Hosting Trade-off (Container on EC2 vs. AWS ElastiCache):**
  - *Initial Deployment Recommendation:* Run Redis as a **container on the EC2 host** (with `maxmemory` and `allkeys-lru` policy). Avoids ~$15–$50/month ElastiCache cost and VPC subnet complexity while keeping sub-millisecond localhost latency.
  - *Scale-up Path:* Migrate to Amazon ElastiCache when scaling beyond a single EC2 instance.

---

## 3. GitHub Actions CI/CD Pipeline

### Workflow 1: Continuous Integration (`ci.yml` on PR & push to `master`)
1. `actions/checkout@v4` & `actions/setup-node@v4` (with `npm` cache).
2. `npm ci` (workspace/backend/frontend).
3. Lint (`eslint`) & Typecheck (`tsc --noEmit`).
4. Unit tests (`vitest`).
5. Start PostgreSQL + Redis service containers $\rightarrow$ run DB migrations $\rightarrow$ run API integration, RBAC security, and concurrency tests.
6. Build production React & Express bundles + verify Docker multi-stage build.

### Workflow 2: Deployment (`deploy.yml` on push to `master` after CI passes)
- **Authentication:** Uses **GitHub Actions OIDC** (`permissions: id-token: write` + `aws-actions/configure-aws-credentials@v4`) assuming a scoped AWS IAM Role—**zero long-lived `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` stored in GitHub Secrets**.
- **Steps:** Build & push Docker image to Amazon ECR $\rightarrow$ trigger deployment on EC2 via AWS Systems Manager (SSM `send-command`) $\rightarrow$ pull new image, run DB migrations, restart Compose stack, verify `/health/ready`.
