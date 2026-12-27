import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';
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

function normalizeHost(hostname) {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower === '::1' || lower === '[::1]') {
    return '127.0.0.1';
  }
  return lower;
}

function normalizeDbIdentity(rawUrl) {
  const u = new URL(rawUrl);
  return {
    username: decodeURIComponent(u.username),
    host: normalizeHost(u.hostname),
    port: u.port || '5432',
    db: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

function resolveMigrationDatabaseUrl() {
  // OD-10: Migrations use MIGRATION_DATABASE_URL (migrator), NEVER app_user DATABASE_URL.
  const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  if (!migrationUrl) {
    throw new Error(
      'Error: Set MIGRATION_DATABASE_URL (migrator credentials) before running migrations. Runtime DATABASE_URL (app_user) is intentionally rejected.',
    );
  }
  const runtimeUrl = process.env.DATABASE_URL?.trim();
  if (runtimeUrl) {
    const mId = normalizeDbIdentity(migrationUrl);
    const rId = normalizeDbIdentity(runtimeUrl);
    if (
      mId.username === rId.username &&
      mId.host === rId.host &&
      mId.port === rId.port &&
      mId.db === rId.db
    ) {
      throw new Error(
        'Error: MIGRATION_DATABASE_URL must use a distinct database role from runtime DATABASE_URL (OD-10).',
      );
    }
  }
  return migrationUrl;
}

const command = process.argv[2] ?? 'up';
if (!['up', 'down', 'status'].includes(command)) {
  process.stderr.write(
    `Error: Unsupported migrate command "${command}". Use up, down, or status.\n`,
  );
  process.exit(1);
}

const ownerRole = process.env.DB_OWNER_ROLE?.trim() || 'storefront_owner';
const runtimeRole = process.env.APP_USER?.trim() || 'app_user';
const ssl = process.env.DB_SSL_CA_PATH?.trim()
  ? { rejectUnauthorized: true, ca: readFileSync(process.env.DB_SSL_CA_PATH.trim(), 'utf8') }
  : undefined;

const client = new pg.Client({
  connectionString: resolveMigrationDatabaseUrl(),
  ...(ssl ? { ssl } : {}),
});

async function main() {
  await client.connect();
  try {
    if (!/^[a-z_][a-z0-9_]*$/.test(ownerRole) || Buffer.byteLength(ownerRole, 'utf8') > 63) {
      throw new Error(`Invalid DB_OWNER_ROLE identifier: "${ownerRole}"`);
    }
    if (!/^[a-z_][a-z0-9_]*$/.test(runtimeRole) || Buffer.byteLength(runtimeRole, 'utf8') > 63) {
      throw new Error(`Invalid APP_USER identifier: "${runtimeRole}"`);
    }
    if (ownerRole === runtimeRole) {
      throw new Error('DB_OWNER_ROLE and APP_USER must be distinct.');
    }

    // Execute SET ROLE on the exact single pg.Client passed into node-pg-migrate runner()
    // so every created table, index, trigger, and pgmigrations row belongs to storefront_owner.
    const roleCheck = await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists`,
      [ownerRole],
    );
    if (!roleCheck.rows[0]?.exists) {
      throw new Error(
        `Required schema-owner role "${ownerRole}" does not exist. Run npm run db:init-roles first.`,
      );
    }
    await client.query(`SET ROLE "${ownerRole}"`);
    const who = await client.query(`SELECT current_user, session_user`);
    if (who.rows[0]?.current_user !== ownerRole) {
      throw new Error(
        `Expected current_user="${ownerRole}" after SET ROLE, got "${who.rows[0]?.current_user}"`,
      );
    }

    const direction = command === 'down' ? 'down' : 'up';
    const dryRun = command === 'status';
    const count = command === 'down' ? 1 : undefined;

    await runner({
      dbClient: client,
      dir: resolve(serverDir, 'migrations'),
      migrationsTable: 'pgmigrations',
      direction,
      dryRun,
      checkOrder: true,
      singleTransaction: true,
      ...(count !== undefined ? { count } : {}),
    });

    // DB-01: Prevent default-privilege leak on pgmigrations & its sequence for app_user.
    // Skip during read-only status dry-runs.
    if (command !== 'status') {
      const appRoleExistsRes = await client.query(
        `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists`,
        [runtimeRole],
      );
      const appRoleExists = Boolean(appRoleExistsRes.rows[0]?.exists);

      const migTableRes = await client.query(
        `SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'pgmigrations') AS exists`,
      );
      if (migTableRes.rows[0]?.exists) {
        await client.query(`REVOKE ALL ON TABLE public.pgmigrations FROM PUBLIC`);
        if (appRoleExists) {
          await client.query(`REVOKE ALL ON TABLE public.pgmigrations FROM "${runtimeRole}"`);
        }
      }

      const migSeqRes = await client.query(
        `SELECT EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'pgmigrations_id_seq') AS exists`,
      );
      if (migSeqRes.rows[0]?.exists) {
        await client.query(`REVOKE ALL ON SEQUENCE public.pgmigrations_id_seq FROM PUBLIC`);
        if (appRoleExists) {
          await client.query(
            `REVOKE ALL ON SEQUENCE public.pgmigrations_id_seq FROM "${runtimeRole}"`,
          );
        }
      }

      // DBI-01: Enforce append-only grants for the configured APP_USER (supports custom role names).
      if (appRoleExists) {
        for (const appendOnlyTable of [
          'audit_logs',
          'inventory_movements',
          'vendor_ledger_entries',
        ]) {
          const tblExists = await client.query(
            `SELECT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = $1) AS exists`,
            [appendOnlyTable],
          );
          if (tblExists.rows[0]?.exists) {
            await client.query(
              `REVOKE ALL ON TABLE public."${appendOnlyTable}" FROM PUBLIC, "${runtimeRole}"`,
            );
            await client.query(
              `GRANT SELECT, INSERT ON TABLE public."${appendOnlyTable}" TO "${runtimeRole}"`,
            );
          }
        }
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  process.stderr.write(`Migration failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
