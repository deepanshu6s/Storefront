import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRootEnv = resolve(__dirname, '../../.env');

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

const usingMigrationUrl = Boolean(process.env.MIGRATION_DATABASE_URL?.trim());
const connectionString =
  process.env.MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!connectionString) {
  process.stderr.write(
    'Set MIGRATION_DATABASE_URL (or DATABASE_URL) to run read-only preflight.\n',
  );
  process.exit(1);
}
const ownerRole = process.env.DB_OWNER_ROLE?.trim() || 'storefront_owner';
if (!/^[a-z_][a-z0-9_]*$/.test(ownerRole)) {
  process.stderr.write(`Invalid DB_OWNER_ROLE identifier: "${ownerRole}"\n`);
  process.exit(1);
}

/**
 * Strictly read-only Phase 2 preflight checks (Part E §10 / OD-10).
 * Reports offending row identifiers only — NEVER prints token hashes or PII,
 * and NEVER modifies or deletes any rows.
 */
const PREFLIGHT_CHECKS = [
  {
    id: 1,
    name: 'Duplicate default addresses per user',
    sql: `SELECT user_id AS offending_id, COUNT(*)::INTEGER AS count FROM addresses WHERE is_default = TRUE GROUP BY user_id HAVING COUNT(*) > 1`,
  },
  {
    id: 2,
    name: 'Duplicate APPROVED vendor applications per user',
    sql: `SELECT user_id AS offending_id, COUNT(*)::INTEGER AS count FROM vendor_applications WHERE status = 'APPROVED' GROUP BY user_id HAVING COUNT(*) > 1`,
  },
  {
    id: 3,
    name: 'Store slug collisions under LOWER(slug)',
    sql: `SELECT LOWER(slug) AS offending_id, COUNT(*)::INTEGER AS count FROM stores GROUP BY LOWER(slug) HAVING COUNT(*) > 1`,
  },
  {
    id: 4,
    name: 'Unnormalized store slugs (uppercase or whitespace)',
    sql: `SELECT id AS offending_id FROM stores WHERE slug <> LOWER(BTRIM(slug)) OR BTRIM(slug) = ''`,
  },
  {
    id: 5,
    name: 'Inconsistent vendor_applications review fields or self-review',
    sql: `
      SELECT id AS offending_id
      FROM vendor_applications
      WHERE (status = 'PENDING' AND (reviewed_by IS NOT NULL OR reviewed_at IS NOT NULL))
         OR (status = 'APPROVED' AND (reviewed_by IS NULL OR reviewed_at IS NULL))
         OR (status = 'REJECTED' AND (reviewed_by IS NULL OR reviewed_at IS NULL OR review_notes IS NULL OR BTRIM(review_notes) = ''))
         OR (reviewed_by IS NOT NULL AND reviewed_by = user_id)
    `,
  },
  {
    id: 6,
    name: 'refresh_tokens self-replacement',
    sql: `SELECT id AS offending_id FROM refresh_tokens WHERE replaced_by_token_id = id`,
  },
  {
    id: 7,
    name: 'refresh_tokens invalid replacement reference',
    sql: `
      SELECT rt.id AS offending_id
      FROM refresh_tokens rt
      LEFT JOIN refresh_tokens rep ON rep.id = rt.replaced_by_token_id
      WHERE rt.replaced_by_token_id IS NOT NULL AND rep.id IS NULL
    `,
  },
  {
    id: 8,
    name: 'refresh_tokens cross-user or cross-family replacement',
    sql: `
      SELECT rt.id AS offending_id
      FROM refresh_tokens rt
      JOIN refresh_tokens rep ON rep.id = rt.replaced_by_token_id
      WHERE rep.user_id <> rt.user_id OR rep.family_id <> rt.family_id
    `,
  },
  {
    id: 9,
    name: 'refresh_tokens rotated without revoked_at',
    sql: `SELECT id AS offending_id FROM refresh_tokens WHERE replaced_by_token_id IS NOT NULL AND revoked_at IS NULL`,
  },
  {
    id: 10,
    name: 'refresh_tokens duplicate replaced_by_token_id',
    sql: `SELECT replaced_by_token_id AS offending_id, COUNT(*)::INTEGER AS count FROM refresh_tokens WHERE replaced_by_token_id IS NOT NULL GROUP BY replaced_by_token_id HAVING COUNT(*) > 1`,
  },
  {
    id: 11,
    name: 'refresh_tokens more than one active token per family',
    sql: `SELECT family_id AS offending_id, COUNT(*)::INTEGER AS count FROM refresh_tokens WHERE revoked_at IS NULL GROUP BY family_id HAVING COUNT(*) > 1`,
  },
  {
    id: 12,
    name: 'refresh_tokens expires_at <= created_at or revoked_at < created_at',
    sql: `SELECT id AS offending_id FROM refresh_tokens WHERE expires_at <= created_at OR (revoked_at IS NOT NULL AND revoked_at < created_at)`,
  },
];

const ssl = process.env.DB_SSL_CA_PATH?.trim()
  ? { rejectUnauthorized: true, ca: readFileSync(process.env.DB_SSL_CA_PATH.trim(), 'utf8') }
  : undefined;

const client = new pg.Client({ connectionString, ...(ssl ? { ssl } : {}) });

async function main() {
  await client.connect();
  try {
    // migrator is NOINHERIT (WITH SET TRUE, INHERIT FALSE, ADMIN FALSE), so assume
    // storefront_owner explicitly before running read-only preflight SELECTs.
    if (usingMigrationUrl) {
      await client.query(`SET ROLE "${ownerRole}"`);
      const who = await client.query(`SELECT current_user`);
      if (who.rows[0]?.current_user !== ownerRole) {
        throw new Error(
          `Expected current_user="${ownerRole}" after SET ROLE, got "${who.rows[0]?.current_user}"`,
        );
      }
    }
    await client.query('BEGIN READ ONLY');
    let failures = 0;

    // DB-03: Check pre-Phase-2 revoked refresh_tokens missing revoked_reason.
    const colRes = await client.query(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'refresh_tokens' AND column_name = 'revoked_reason'
       ) AS has_col`,
    );
    const hasRevokedReason = Boolean(colRes.rows[0]?.has_col);
    const revokedCheck = hasRevokedReason
      ? {
          id: 13,
          name: 'refresh_tokens revoked_reason enum, pairing, or rotated consistency',
          sql: `
            SELECT id AS offending_id FROM refresh_tokens
            WHERE (revoked_at IS NOT NULL AND revoked_reason IS NULL)
               OR (revoked_at IS NULL AND revoked_reason IS NOT NULL)
               OR (replaced_by_token_id IS NOT NULL AND revoked_reason IS DISTINCT FROM 'ROTATED')
               OR (revoked_reason IS NOT NULL AND revoked_reason NOT IN (
                 'ROTATED', 'LOGOUT', 'LOGOUT_ALL', 'PASSWORD_CHANGE',
                 'USER_DEACTIVATED', 'ADMIN_REVOKED', 'SESSION_REVOKED',
                 'REUSE_DETECTED', 'EXPIRED'
               ))
          `,
        }
      : {
          id: 13,
          name: 'refresh_tokens pre-Phase-2 revoked rows requiring revoked_reason before migration',
          sql: `SELECT id AS offending_id FROM refresh_tokens WHERE revoked_at IS NOT NULL`,
        };

    for (const check of [...PREFLIGHT_CHECKS, revokedCheck]) {
      const res = await client.query(check.sql);
      if ((res.rowCount ?? 0) > 0) {
        failures += 1;
        const ids = res.rows.slice(0, 20).map((r) => String(r.offending_id));
        process.stderr.write(
          `FAIL [${check.id}] ${check.name}: ${res.rowCount} violation(s). Sample IDs: ${ids.join(', ')}\n`,
        );
      } else {
        process.stdout.write(`PASS [${check.id}] ${check.name}\n`);
      }
    }
    await client.query('COMMIT');
    if (failures > 0) {
      process.exitCode = 1;
    } else {
      process.stdout.write('All 13 read-only Phase 2 preflight checks passed.\n');
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  process.stderr.write(`Preflight failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
