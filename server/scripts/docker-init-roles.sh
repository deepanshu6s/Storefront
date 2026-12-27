#!/bin/sh
set -eu

# Idempotent 3-identity role initialization for fresh PostgreSQL 18 containers (OD-10, R-12).
# Reads passwords from environment inside psql via \getenv (never via CLI -v flags).

if [ -z "${MIGRATOR_PASSWORD:-}" ] || [ -z "${APP_USER_PASSWORD:-}" ]; then
  echo "Skipping init-roles: MIGRATOR_PASSWORD or APP_USER_PASSWORD not set (run npm run db:init-roles)."
  exit 0
fi

# Mirror init-roles.mjs validation: >= 12 chars and distinct credentials.
if [ "${#MIGRATOR_PASSWORD}" -lt 12 ]; then
  echo "Error: MIGRATOR_PASSWORD must be at least 12 characters." >&2
  exit 1
fi
if [ "${#APP_USER_PASSWORD}" -lt 12 ]; then
  echo "Error: APP_USER_PASSWORD must be at least 12 characters." >&2
  exit 1
fi
if [ "${MIGRATOR_PASSWORD}" = "${APP_USER_PASSWORD}" ]; then
  echo "Error: MIGRATOR_PASSWORD and APP_USER_PASSWORD must be distinct." >&2
  exit 1
fi

export OWNER_ROLE="${DB_OWNER_ROLE:-storefront_owner}"
export MIGRATOR_ROLE="${MIGRATOR_USER:-migrator}"
export APP_ROLE="${APP_USER:-app_user}"

for ident in "$OWNER_ROLE" "$MIGRATOR_ROLE" "$APP_ROLE"; do
  if [ "${#ident}" -gt 63 ]; then
    echo "Error: PostgreSQL identifier exceeds 63 bytes: \"$ident\"" >&2
    exit 1
  fi
  case "$(LC_ALL=C printf '%s' "$ident")" in
    ''|*[!a-z0-9_]*|[0-9]*)
      echo "Error: Invalid PostgreSQL identifier: \"$ident\"" >&2
      exit 1
      ;;
  esac
done

if [ "$OWNER_ROLE" = "$MIGRATOR_ROLE" ] || [ "$OWNER_ROLE" = "$APP_ROLE" ] || [ "$MIGRATOR_ROLE" = "$APP_ROLE" ]; then
  echo "Error: DB_OWNER_ROLE, MIGRATOR_USER, and APP_USER must be pairwise distinct." >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'
\getenv owner_role OWNER_ROLE
\getenv migrator_role MIGRATOR_ROLE
\getenv app_role APP_ROLE
\getenv migrator_pw MIGRATOR_PASSWORD
\getenv app_pw APP_USER_PASSWORD

SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', :'owner_role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'owner_role')\gexec

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD %L', :'migrator_role', :'migrator_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migrator_role')\gexec

SELECT format('GRANT %I TO %I WITH SET TRUE, INHERIT FALSE, ADMIN FALSE', :'owner_role', :'migrator_role')\gexec

SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD %L', :'app_role', :'app_pw')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role')\gexec

SELECT format('REVOKE %I FROM %I', :'owner_role', :'app_role')\gexec
SELECT format('REVOKE %I FROM %I', :'migrator_role', :'app_role')\gexec

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT USAGE, CREATE ON SCHEMA public TO %I', :'owner_role')\gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'migrator_role')\gexec
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_role')\gexec

-- Pre-create pgcrypto as bootstrap admin so non-superuser storefront_owner does not need
-- database-level CREATE privilege when running initial-schema.sql.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC', :'owner_role')\gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'owner_role', :'app_role')\gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', :'owner_role', :'app_role')\gexec
EOSQL
