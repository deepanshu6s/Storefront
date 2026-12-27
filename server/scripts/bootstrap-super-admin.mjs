import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scrypt } from 'node:crypto';
import pg from 'pg';

/**
 * Controlled Out-of-Band SUPER_ADMIN Bootstrap / Recovery CLI (OD-11, R-13).
 *
 * - Runs strictly via MIGRATION_DATABASE_URL (migrator -> SET ROLE storefront_owner).
 * - Never exposed via HTTP API; never hardcodes emails, passwords, or secrets.
 * - Requires explicit --email, --full-name, --operator, --authorized-by, --reason,
 *   --expected-count, and BOOTSTRAP_ADMIN_PASSWORD env var (validated under OD-09 policy).
 * - Note: Recovery of an existing email reactivates and grants SUPER_ADMIN without
 *   overwriting password_hash; rotate compromised passwords separately.
 * - Writes structured OUT_OF_BAND_OPERATOR audit_logs row in the same transaction.
 */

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

function parseArg(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : '';
}

const email = parseArg('email').toLowerCase();
const fullName = parseArg('full-name');
const operator = parseArg('operator');
const authorizedBy = parseArg('authorized-by');
const reason = parseArg('reason');
const expectedCountRaw = parseArg('expected-count');
if (!/^\d+$/.test(expectedCountRaw)) {
  throw new Error(
    'Provide --expected-count=<non-negative integer> explicitly (0 for initial bootstrap).',
  );
}
const expectedCount = Number(expectedCountRaw);
const ownerRole = process.env.DB_OWNER_ROLE?.trim() || 'storefront_owner';
if (!/^[a-z_][a-z0-9_]*$/.test(ownerRole) || Buffer.byteLength(ownerRole, 'utf8') > 63) {
  throw new Error(`Invalid DB_OWNER_ROLE identifier: "${ownerRole}"`);
}
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();

if (!migrationUrl) {
  throw new Error('Set MIGRATION_DATABASE_URL (migrator credentials).');
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error('Provide --email=<valid email>.');
}
if (!fullName) {
  throw new Error('Provide --full-name=<operator display name>.');
}
if (!operator || !authorizedBy || !reason) {
  throw new Error('Provide --operator=<id>, --authorized-by=<id>, and --reason=<justification>.');
}
if (!Number.isInteger(expectedCount) || expectedCount < 0) {
  throw new Error('--expected-count must be a non-negative integer.');
}
const normalizedPassword = password.normalize('NFC');
const codePoints = Array.from(normalizedPassword).length;
const byteLength = Buffer.byteLength(normalizedPassword, 'utf8');
if (codePoints < 15 || byteLength > 512) {
  throw new Error(
    'BOOTSTRAP_ADMIN_PASSWORD must be >= 15 Unicode code points and <= 512 UTF-8 bytes.',
  );
}
const loweredPw = normalizedPassword.toLowerCase();
// Synced with server/src/shared/passwordBlocklist.ts (storefront-local-blocklist-v1).
// Deliberately does NOT expose --reset-password; rotate compromised credentials separately.
const BLOCKED_BOOTSTRAP_PASSWORDS = new Set([
  '123456789012345',
  '1234567890123456',
  '0123456789012345',
  '123456789123456',
  '123123123123123',
  '111111111111111',
  '000000000000000',
  '999999999999999',
  'password1234567',
  'password12345678',
  'passwordpassword',
  'correcthorsebatterystaple',
  'qwertyuiopasdfg',
  'qwertyuiopasdfgh',
  'qwertyuiopasdfghjkl',
  'qwerty123456789',
  'qwerty1234567890',
  'asdfghjklzxcvbn',
  'zxcvbnmasdfghjk',
  'letmein12345678',
  'letmeinletmein1',
  'welcome12345678',
  'welcome123456789',
  'admin1234567890',
  'administrator12',
  'administrator123',
  'changeme1234567',
  'changeme12345678',
  'trustno1trustno1',
  'iloveyouiloveyou',
  'iloveyou1234567',
  'princess1234567',
  'football1234567',
  'baseball1234567',
  'sunshine1234567',
  'superman1234567',
  'monkey123456789',
  'dragon123456789',
  'master123456789',
  'india1234567890',
  'storefront12345',
  'storefrontadmin',
  'storefrontpassword',
  'thisismypassword',
  'mysecretpassword',
  'newpassword1234',
  'temp12345678901',
  'abc123abc123abc',
  'abcdefghijklmnop',
  'abcdefghijklmno',
]);
if (
  BLOCKED_BOOTSTRAP_PASSWORDS.has(loweredPw) ||
  /^(.)\1+$/u.test(loweredPw) ||
  /^(.{2,4})\1{3,}$/u.test(loweredPw) ||
  /^storefront[0-9!@#$%^&*_-]*$/u.test(loweredPw)
) {
  throw new Error(
    'BOOTSTRAP_ADMIN_PASSWORD is too common or weak (OD-09). Choose a unique passphrase.',
  );
}

function hashScrypt(nfcPassword) {
  return new Promise((resolvePromise, reject) => {
    const salt = randomBytes(16);
    scrypt(
      Buffer.from(nfcPassword, 'utf8'),
      salt,
      64,
      { N: 16384, r: 8, p: 5, maxmem: 32 * 1024 * 1024 },
      (err, key) => {
        if (err) reject(err);
        else
          resolvePromise(
            `$scrypt$v=1$N=16384,r=8,p=5$${salt.toString('base64url')}$${key.toString('base64url')}`,
          );
      },
    );
  });
}

const SUPER_ADMIN_LOCK_KEY = 4202_0001;
const ssl = process.env.DB_SSL_CA_PATH?.trim()
  ? { rejectUnauthorized: true, ca: readFileSync(process.env.DB_SSL_CA_PATH.trim(), 'utf8') }
  : undefined;

const client = new pg.Client({ connectionString: migrationUrl, ...(ssl ? { ssl } : {}) });

async function main() {
  await client.connect();
  let inTx = false;
  try {
    await client.query(`SET ROLE "${ownerRole}"`);
    const who = await client.query(`SELECT current_user`);
    if (who.rows[0]?.current_user !== ownerRole) {
      throw new Error(
        `Expected current_user="${ownerRole}" after SET ROLE, got "${who.rows[0]?.current_user}"`,
      );
    }
    await client.query('BEGIN');
    inTx = true;
    await client.query(`SELECT pg_advisory_xact_lock($1)`, [SUPER_ADMIN_LOCK_KEY]);

    const countRes = await client.query(
      `SELECT COUNT(*)::BIGINT AS count
       FROM user_roles ur
       JOIN users u ON u.id = ur.user_id
       WHERE ur.role = 'SUPER_ADMIN' AND u.is_active = TRUE`,
    );
    const activeCount = Number(countRes.rows[0]?.count ?? '0');
    if (activeCount !== expectedCount) {
      throw new Error(
        `Refusing bootstrap: active SUPER_ADMIN count is ${activeCount}, expected ${expectedCount}.`,
      );
    }

    const existingUser = await client.query(
      `SELECT id, is_active FROM users WHERE LOWER(email) = LOWER($1) FOR UPDATE`,
      [email],
    );

    let userId;
    let action;
    if ((existingUser.rowCount ?? 0) === 0) {
      const passwordHash = await hashScrypt(normalizedPassword);
      const inserted = await client.query(
        `INSERT INTO users (email, password_hash, full_name, is_active)
         VALUES ($1, $2, $3, TRUE)
         RETURNING id`,
        [email, passwordHash, fullName],
      );
      userId = inserted.rows[0].id;
      await client.query(
        `INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, 'CUSTOMER', NULL), ($1, 'SUPER_ADMIN', NULL)`,
        [userId],
      );
      action = 'SUPER_ADMIN_BOOTSTRAPPED';
    } else {
      userId = existingUser.rows[0].id;
      await client.query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [userId]);
      await client.query(
        `INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, 'CUSTOMER', NULL), ($1, 'SUPER_ADMIN', NULL) ON CONFLICT DO NOTHING`,
        [userId],
      );
      action = 'SUPER_ADMIN_RECOVERED';
    }

    const afterCountRes = await client.query(
      `SELECT COUNT(*)::BIGINT AS count
       FROM user_roles ur
       JOIN users u ON u.id = ur.user_id
       WHERE ur.role = 'SUPER_ADMIN' AND u.is_active = TRUE`,
    );
    const afterCount = Number(afterCountRes.rows[0]?.count ?? '0');

    await client.query(
      `INSERT INTO audit_logs (
         actor_id, actor_role, actor_type, operator_identifier, authorized_by,
         action, entity_type, entity_id, before_state, after_state, reason
       )
       VALUES (NULL, 'OUT_OF_BAND_OPERATOR', 'OUT_OF_BAND_OPERATOR', $1, $2, $3, 'user', $4, $5::JSONB, $6::JSONB, $7)`,
      [
        operator,
        authorizedBy,
        action,
        userId,
        JSON.stringify({ activeSuperAdminCount: activeCount }),
        JSON.stringify({ activeSuperAdminCount: afterCount, grantedRole: 'SUPER_ADMIN' }),
        reason,
      ],
    );

    await client.query('COMMIT');
    inTx = false;
    process.stdout.write(`${action}: userId=${userId}, operator=${operator}\n`);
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
  process.stderr.write(`Bootstrap failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
