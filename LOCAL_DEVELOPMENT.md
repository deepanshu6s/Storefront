# StoreFront — Local Development Infrastructure Guide

This guide covers the local Docker development stack for StoreFront on **Fedora 44 x86_64** (~5.7 GiB total RAM). It matches the exact configuration in [compose.yaml](compose.yaml), [.env.example](.env.example), and [.gitignore](.gitignore).

For authoritative architecture and policy decisions, see [AGENTS.md](AGENTS.md), [05-database-design.md](docs/05-database-design.md), [09-devops-aws-cicd-architecture.md](docs/09-devops-aws-cicd-architecture.md), and [11-open-decisions-and-risk-register.md](docs/11-open-decisions-and-risk-register.md).

---

## 1. Fedora Prerequisites

- **OS:** Fedora 44 x86_64 (Option B — native Linux Docker Engine, no Docker Desktop VM overhead).
- **Docker Engine:** `29.10.x` (tested against `29.10.2`) with Docker Compose `v5.x` (`v5.8.1`) and Buildx `v0.39.x`.
- **Docker Socket Access:** Ensure your user can talk to `/var/run/docker.sock` (either prefix commands with `sudo`, or add your user to the `docker` group and start a new login session).
- **Memory Budget:** Combined hard limits in [compose.yaml](compose.yaml) are **`768 MiB`** (`512m` PostgreSQL + `256m` Redis) and **`1.5` CPUs**, sized conservatively for a ~5.7 GiB RAM host.

Verify CLI versions:

```bash
docker --version
docker compose version
docker buildx version
```

---

## 2. Environment Setup (No Secrets in Git)

1. Copy the non-secret template to a local `.env`:
   ```bash
   cp .env.example .env
   chmod 600 .env
   ```
2. Open `.env` in your editor and set a local-only `POSTGRES_PASSWORD` (do **not** paste secrets into chat, commits, or shell history). Configure `MIGRATOR_PASSWORD`, `APP_USER_PASSWORD`, `MIGRATION_DATABASE_URL`, and `DATABASE_URL` as described in §5.
3. Verify `.env` permissions and Git ignore rules **without printing file contents**:
   ```bash
   ls -la .env
   git check-ignore -v .env
   docker compose config --quiet
   ```
   Expected: `.env` shows `-rw-------` (`0600`), `git check-ignore` reports `.gitignore:2:.env`, and `docker compose config --quiet` exits `0`.

[.gitignore](.gitignore) ignores `.env` and `.env.*` while keeping `.env.example` trackable (`!.env.example`).

---

## 3. Starting PostgreSQL 18 and Redis 7.4

From the repository root:

```bash
docker compose up -d
```

Because `compose.yaml` sets `POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?...}`, Compose fails fast if `.env` or `POSTGRES_PASSWORD` is missing. Both services use `restart: unless-stopped` and bind to `127.0.0.1` only.

---

## 4. Checking Health and Logs

Check container status and health checks:

```bash
docker compose ps
```

Run explicit readiness probes:

```bash
# PostgreSQL 18 readiness
docker compose exec postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'

# Redis 7.4 ping
docker compose exec redis redis-cli ping
```

Inspect logs (bounded to `10m` × `3` files per container via `json-file` driver):

```bash
docker compose logs --tail=100 postgres
docker compose logs --tail=100 redis
docker compose logs -f postgres redis
```

Check live memory/CPU usage against container limits:

```bash
docker stats --no-stream storefront-postgres-1 storefront-redis-1
```

*(Note: Container names follow Compose project `name: storefront`; confirm exact names with `docker compose ps`.)*

---

## 5. Local Connection Settings (3-Identity Role Separation — `OD-10`)

StoreFront separates PostgreSQL access across four distinct responsibilities:

- **Bootstrap administrator (`POSTGRES_USER` / `BOOTSTRAP_DATABASE_URL`):** Used **only** for container initialization, pre-creating `pgcrypto`, and running `npm run db:init-roles --workspace=server`. Never pass to the API, worker, or migrations.
- **`DB_OWNER_ROLE` (`storefront_owner`, `NOLOGIN`):** Owns all tables, views, sequences, functions, procedures, and `pgmigrations`.
- **`MIGRATOR_USER` (`migrator`, `MIGRATION_DATABASE_URL`):** Restricted `LOGIN NOINHERIT` role with `SET TRUE, INHERIT FALSE, ADMIN FALSE` membership in `storefront_owner`. Used **only** by `migrate.mjs`, `preflight-phase2.mjs`, and `bootstrap-super-admin.mjs`.
- **`APP_USER` (`app_user`, `DATABASE_URL`):** Least-privilege `LOGIN NOINHERIT` runtime role with zero privileged memberships (`SELECT, INSERT` only on append-only `audit_logs`, `inventory_movements`, `vendor_ledger_entries`; no access to `pgmigrations`). Used by the API (`server.js`) and worker (`worker.js`).

### Fresh Database vs. Existing Volume Upgrade

1. **Fresh Docker volume:** When `MIGRATOR_PASSWORD` and `APP_USER_PASSWORD` (each >= 12 chars, distinct) are set before first start, `docker-init-roles.sh` initializes roles and pre-creates `pgcrypto` automatically.
2. **Existing Phase 1 volume upgrade:** Back up the database first (see §8), ensure `MIGRATOR_PASSWORD`, `APP_USER_PASSWORD`, `MIGRATION_DATABASE_URL`, `DATABASE_URL`, `JWT_ACCESS_SECRET`, and `CSRF_SECRET` are set in `.env` (mode `0600`), then run:

```bash
npm run db:init-roles --workspace=server         # Idempotent: creates/updates roles & transfers ownership
npm run db:preflight:phase2 --workspace=server   # Read-only Phase 2 preflight (13 checks)
npm run migrate:up --workspace=server            # Runs as migrator -> SET ROLE storefront_owner
```

Do **not** run `migrate:down` against your development database after Phase 2 audit metadata has been written (the down migration intentionally aborts if populated audit attribution or `revoked_reason` data exists).

### Running API, Worker, Tests & Playwright E2E

```bash
npm run build                                    # Build server & client bundles
npm run dev:server                               # API on http://127.0.0.1:3000 (uses DATABASE_URL=app_user)
npm run dev:worker --workspace=server            # Worker standby process (uses DATABASE_URL=app_user)
npm run dev:client                               # Vite SPA on http://127.0.0.1:5173 (proxies /api & /health)
npm run test:unit                                # Server + client unit tests
npm run test:integration                         # Live PG 18 (app_user) + Redis 7.4 integration tests
npm run test:e2e                                 # Playwright multi-tab & axe-core WCAG 2.2 AA suite
```

All local E2E runs automatically use `/usr/bin/google-chrome` when installed (`CI !== 'true'`); CI installs Playwright Chromium headless shell. Set `E2E_DATABASE_URL` to a disposable test database `app_user` URL (never your normal dev database) and include `http://127.0.0.1:4173` in `CORS_ORIGINS` while API (`:3000`) and built SPA preview (`:4173`) run.

### Production Docker Builds (Sequential on ~5.7 GiB RAM)

```bash
sudo docker build -f server/Dockerfile -t storefront-server:phase2-final .
sudo docker build -f client/Dockerfile -t storefront-client:phase2-final .
```

All ports bind exclusively to loopback (`127.0.0.1`). Exact variable names from [.env.example](.env.example) and [compose.yaml](compose.yaml):

| Service | Host | Env Variable(s) | Default | Notes |
|---|---|---|---|---|
| **PostgreSQL 18** | `127.0.0.1` | `POSTGRES_PORT` | `5432` | `postgres:18-alpine` (`mem_limit: 512m`, `shm_size: 128m`) |
| **PostgreSQL DB** | — | `POSTGRES_DB` | `storefront` | Single source of truth (ACID inventory, orders, payments, ledger) |
| **PostgreSQL Bootstrap User** | — | `POSTGRES_USER` | `storefront` | Bootstrap / `db:init-roles` only |
| **Schema Owner Role** | — | `DB_OWNER_ROLE` | `storefront_owner` | `NOLOGIN` owner of all schema objects |
| **Migration URL** | `127.0.0.1` | `MIGRATION_DATABASE_URL` | *(commented example)* | `postgresql://migrator:<password>@127.0.0.1:5432/storefront` |
| **Runtime Database URL** | `127.0.0.1` | `DATABASE_URL` | *(commented example)* | `postgresql://app_user:<password>@127.0.0.1:5432/storefront` |
| **Redis 7.4** | `127.0.0.1` | `REDIS_PORT` | `6379` | `redis:7.4-alpine` (`mem_limit: 256m`) |
| **Redis Max Memory** | — | `REDIS_MAXMEMORY` | `128mb` | Local low-RAM default (`256mb` on EC2 per `OD-07`) |
| **Redis URL** | `127.0.0.1` | `REDIS_URL` | `redis://127.0.0.1:6379` | Disposable cache-only; no password configured for loopback dev |

---

## 6. Connecting with `psql` Inside the Container

Using the container's own environment variables avoids placing your password on the command line:

```bash
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

Quick sanity queries inside `psql`:

```sql
SELECT version();
SHOW data_directory;
\dt
\q
```

`SHOW data_directory;` should return `/var/lib/postgresql/18/docker`.

---

## 7. Stopping Containers (Preserving PostgreSQL Data)

Stop and remove containers/network while keeping the named volume `postgres_data` (`storefront_postgres_data`) intact:

```bash
docker compose down
```

Or pause/stop without removing containers:

```bash
docker compose stop
```

Start again later with `docker compose up -d` (all PostgreSQL data persists).

---

## 8. Safe PostgreSQL Backup and Restore

Store backups **outside** the repository (or ensure backup files are never committed).

### Backup (Custom Compressed Format)

```bash
mkdir -p "$HOME/storefront-backups"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > "$HOME/storefront-backups/storefront-$(date +%Y%m%d-%H%M%S).dump"
```

### Restore (Into Running `postgres` Container)

```bash
BACKUP_FILE="$HOME/storefront-backups/<filename>.dump"
docker compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' \
  < "$BACKUP_FILE"
```

Review the backup filename carefully before restoring, because `--clean --if-exists` drops and recreates objects present in the dump.

---

## 9. Destructive Database Reset

> **WARNING — DESTRUCTIVE OPERATION:** The command below **permanently deletes** the `storefront_postgres_data` volume and **every database, table, and row inside it**. Never run this unless you intentionally want a completely blank local database (or have verified a backup first).

```bash
docker compose down -v
docker compose up -d
```

When PostgreSQL starts with a new empty volume, it re-initializes `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` from your current `.env`.

---

## 10. Volume Persistence & Redis Cache-Only Behavior

- **PostgreSQL 18 Volume Layout:** The official `postgres:18-alpine` image mounts **`/var/lib/postgresql`** (not the obsolete PostgreSQL 17 `/var/lib/postgresql/data` target). Compose mounts the named volume `postgres_data` (`storefront_postgres_data`) at `/var/lib/postgresql`, with `PGDATA` defaulting to `/var/lib/postgresql/18/docker`. This layout supports clean future `pg_upgrade` operations and preserves data across `docker compose down` / image updates.
- **Redis Cache-Only (`OD-07`):** Redis runs with `--save "" --appendonly no --maxmemory ${REDIS_MAXMEMORY:-128mb} --maxmemory-policy allkeys-lru`. It has **no persistent volume**, loses cached keys on restart, and is strictly for public catalog caching. Authentication, inventory availability, orders, payments, and ledgers **never** depend on Redis.

---

## 11. Troubleshooting

| Symptom | Likely Cause & Fix |
|---|---|
| `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock` | Your shell user lacks `docker` group access. Run with `sudo docker compose ...` or ask to add your user to the `docker` group and re-login. |
| `required variable POSTGRES_PASSWORD is missing a value` | `.env` is missing or `POSTGRES_PASSWORD` is blank. Copy `.env.example` to `.env` and set a local value. |
| `Bind for 127.0.0.1:5432 failed: port is already allocated` (or `6379`) | Another local PostgreSQL/Redis process is using the port. Stop the conflicting service or override `POSTGRES_PORT` / `REDIS_PORT` in `.env`. |
| `postgres` container fails health check or exits on startup | Run `docker compose logs --tail=100 postgres`. Changing `POSTGRES_USER`/`POSTGRES_PASSWORD` in `.env` after volume creation does **not** alter an existing initialized cluster; update credentials via `psql` or reset only if data is disposable. |
| PostgreSQL 18 volume error referencing `/var/lib/postgresql/data` | Keep the Compose mount target at `/var/lib/postgresql` (never revert to the PG 17 `/var/lib/postgresql/data` mount). |
| Container restarted with exit code `137` (OOMKilled) | Host RAM pressure (~5.7 GiB total). Close unused heavy apps or check `docker stats` / `free -h`. |
| `redis` unreachable from app | Redis is optional (`OD-07`). Check `docker compose ps` and `docker compose logs redis`; catalog reads gracefully fall back to PostgreSQL and `/health/ready` reports `degraded`. |
