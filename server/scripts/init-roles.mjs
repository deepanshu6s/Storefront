import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(__dirname, '..');
const repoRootEnv = resolve(serverDir, '../.env');

function loadEnvIfPresent() {
  if (process.env.NODE_ENV === 'production') return;
  if (!existsSync(repoRootEnv)) return;
  const content = readFileSync(repoRootEnv, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvIfPresent();

function quoteIdent(ident) {
  if (!/^[a-z_][a-z0-9_]*$/.test(ident) || Buffer.byteLength(ident, 'utf8') > 63) {
    throw new Error(
      `Invalid PostgreSQL identifier (must match [a-z_][a-z0-9_]*, <= 63 bytes): "${ident}"`,
    );
  }
  return `"${ident}"`;
}

function resolveBootstrapUrl() {
  if (process.env.BOOTSTRAP_DATABASE_URL?.trim()) {
    return process.env.BOOTSTRAP_DATABASE_URL.trim();
  }
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) {
    throw new Error(
      'Set BOOTSTRAP_DATABASE_URL or POSTGRES_PASSWORD before running init-roles.mjs.',
    );
  }
  const host = process.env.POSTGRES_HOST ?? '127.0.0.1';
  const port = process.env.POSTGRES_PORT ?? '5432';
  const db = encodeURIComponent(process.env.POSTGRES_DB ?? 'storefront');
  const user = encodeURIComponent(process.env.POSTGRES_USER ?? 'storefront');
  return `postgresql://${user}:${encodeURIComponent(password)}@${host}:${port}/${db}`;
}

const ownerRole = process.env.DB_OWNER_ROLE?.trim() || 'storefront_owner';
const migratorRole = process.env.MIGRATOR_USER?.trim() || 'migrator';
const appUserRole = process.env.APP_USER?.trim() || 'app_user';
// Validate all role identifiers strictly and enforce pairwise distinctness before any DDL.
quoteIdent(ownerRole);
quoteIdent(migratorRole);
quoteIdent(appUserRole);
if (ownerRole === migratorRole || ownerRole === appUserRole || migratorRole === appUserRole) {
  throw new Error('DB_OWNER_ROLE, MIGRATOR_USER, and APP_USER must be pairwise distinct.');
}
const migratorPassword = process.env.MIGRATOR_PASSWORD;
const appUserPassword = process.env.APP_USER_PASSWORD;

if (!migratorPassword || migratorPassword.length < 12) {
  throw new Error('Set MIGRATOR_PASSWORD (>= 12 chars) before running init-roles.mjs.');
}
if (!appUserPassword || appUserPassword.length < 12) {
  throw new Error('Set APP_USER_PASSWORD (>= 12 chars) before running init-roles.mjs.');
}
if (migratorPassword === appUserPassword) {
  throw new Error('MIGRATOR_PASSWORD and APP_USER_PASSWORD must be distinct.');
}

const ssl = process.env.DB_SSL_CA_PATH?.trim()
  ? { rejectUnauthorized: true, ca: readFileSync(process.env.DB_SSL_CA_PATH.trim(), 'utf8') }
  : undefined;

const client = new pg.Client({
  connectionString: resolveBootstrapUrl(),
  ...(ssl ? { ssl } : {}),
});

const APPEND_ONLY_TABLES = ['audit_logs', 'inventory_movements', 'vendor_ledger_entries'];

async function main() {
  await client.connect();
  let inTx = false;
  try {
    await client.query('BEGIN');
    inTx = true;

    // 1. Create or enforce non-login schema owner role (standalone DDL — no password in DO $$).
    const ownerExists = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [
      ownerRole,
    ]);
    if ((ownerExists.rowCount ?? 0) === 0) {
      await client.query(
        `CREATE ROLE ${quoteIdent(ownerRole)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
    } else {
      await client.query(
        `ALTER ROLE ${quoteIdent(ownerRole)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
      );
    }

    // 2. Create or update restricted migrator login (NOINHERIT; explicit SET ROLE storefront_owner required).
    const migratorExists = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [
      migratorRole,
    ]);
    const escapedMigratorPw = client.escapeLiteral(migratorPassword);
    if ((migratorExists.rowCount ?? 0) === 0) {
      await client.query(
        `CREATE ROLE ${quoteIdent(migratorRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD ${escapedMigratorPw}`,
      );
    } else {
      await client.query(
        `ALTER ROLE ${quoteIdent(migratorRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD ${escapedMigratorPw}`,
      );
    }

    // PG 16+/18 explicit membership options: SET TRUE, INHERIT FALSE, ADMIN FALSE
    await client.query(
      `GRANT ${quoteIdent(ownerRole)} TO ${quoteIdent(migratorRole)} WITH SET TRUE, INHERIT FALSE, ADMIN FALSE`,
    );

    // 3. Create or update least-privilege runtime app_user login (NOINHERIT, zero privileged memberships).
    const appExists = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [
      appUserRole,
    ]);
    const escapedAppPw = client.escapeLiteral(appUserPassword);
    if ((appExists.rowCount ?? 0) === 0) {
      await client.query(
        `CREATE ROLE ${quoteIdent(appUserRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD ${escapedAppPw}`,
      );
    } else {
      await client.query(
        `ALTER ROLE ${quoteIdent(appUserRole)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS PASSWORD ${escapedAppPw}`,
      );
    }

    // Defensively remove any accidental membership of app_user in owner/migrator.
    await client.query(`REVOKE ${quoteIdent(ownerRole)} FROM ${quoteIdent(appUserRole)}`);
    await client.query(`REVOKE ${quoteIdent(migratorRole)} FROM ${quoteIdent(appUserRole)}`);

    // 4. Transfer existing schema public objects (non-destructive upgrade for Phase 1 volumes).
    await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
    await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${quoteIdent(ownerRole)}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${quoteIdent(migratorRole)}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${quoteIdent(appUserRole)}`);

    const tablesRes = await client.query(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
    `);
    for (const row of tablesRes.rows) {
      await client.query(
        `ALTER TABLE public.${quoteIdent(row.tablename)} OWNER TO ${quoteIdent(ownerRole)}`,
      );
    }

    const seqsRes = await client.query(`
      SELECT sequencename
      FROM pg_sequences
      WHERE schemaname = 'public'
    `);
    for (const row of seqsRes.rows) {
      await client.query(
        `ALTER SEQUENCE public.${quoteIdent(row.sequencename)} OWNER TO ${quoteIdent(ownerRole)}`,
      );
    }

    const viewsRes = await client.query(`
      SELECT viewname
      FROM pg_views
      WHERE schemaname = 'public'
    `);
    for (const row of viewsRes.rows) {
      await client.query(
        `ALTER VIEW public.${quoteIdent(row.viewname)} OWNER TO ${quoteIdent(ownerRole)}`,
      );
    }

    const funcsRes = await client.query(`
      SELECT p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
        AND NOT EXISTS (
          SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_proc'::regclass
            AND d.objid = p.oid
            AND d.deptype = 'e'
        )
    `);
    for (const row of funcsRes.rows) {
      const kind = row.prokind === 'p' ? 'PROCEDURE' : 'FUNCTION';
      await client.query(
        `ALTER ${kind} public.${quoteIdent(row.proname)}(${row.args}) OWNER TO ${quoteIdent(ownerRole)}`,
      );
    }

    // 5. Default privileges for future migrations executed under storefront_owner.
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdent(ownerRole)} IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdent(ownerRole)} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${quoteIdent(appUserRole)}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdent(ownerRole)} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${quoteIdent(appUserRole)}`,
    );

    // 6. Explicit grants on existing tables (strictly least-privilege).
    for (const row of tablesRes.rows) {
      const table = row.tablename;
      const qualified = `public.${quoteIdent(table)}`;
      await client.query(
        `REVOKE ALL ON TABLE ${qualified} FROM PUBLIC, ${quoteIdent(appUserRole)}`,
      );
      if (table === 'pgmigrations') {
        // node-pg-migrate tracking table is owned/used by storefront_owner only.
        continue;
      }
      if (APPEND_ONLY_TABLES.includes(table)) {
        await client.query(
          `GRANT SELECT, INSERT ON TABLE ${qualified} TO ${quoteIdent(appUserRole)}`,
        );
      } else {
        await client.query(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${qualified} TO ${quoteIdent(appUserRole)}`,
        );
      }
    }

    for (const row of seqsRes.rows) {
      const qualified = `public.${quoteIdent(row.sequencename)}`;
      await client.query(
        `REVOKE ALL ON SEQUENCE ${qualified} FROM PUBLIC, ${quoteIdent(appUserRole)}`,
      );
      if (row.sequencename !== 'pgmigrations_id_seq') {
        await client.query(
          `GRANT USAGE, SELECT ON SEQUENCE ${qualified} TO ${quoteIdent(appUserRole)}`,
        );
      }
    }

    // Ensure bootstrap admin retains visibility only; commit idempotent role configuration.
    await client.query('COMMIT');
    inTx = false;
    process.stdout.write(
      `Roles configured cleanly: owner=${ownerRole}, migrator=${migratorRole}, runtime=${appUserRole}\n`,
    );
  } catch (err) {
    if (inTx) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  process.stderr.write(`init-roles failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
