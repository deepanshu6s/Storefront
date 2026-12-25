import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createApiDbPool } from '../../src/config/db.js';
import { parseEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/config/logger.js';
import { signAccessToken } from '../../src/modules/auth/tokens.js';
import { hashPassword } from '../../src/modules/auth/password.js';

const ORIGIN = 'http://127.0.0.1:5173';
const PASSWORD = 'ceramic studio test passphrase 2026!';

function extractCookies(res: request.Response): {
  cookieHeader: string;
  csrfToken: string;
  refreshRaw: string;
} {
  const rawSetCookie = res.headers['set-cookie'];
  const list = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : [];
  let csrfToken = '';
  let refreshRaw = '';
  const pairs: string[] = [];
  for (const item of list) {
    const pair = item.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (val) pairs.push(`${key}=${val}`);
    if (key === 'sf_csrf') csrfToken = decodeURIComponent(val);
    if (key === 'sf_refresh' || key === '__Host-sf_refresh') refreshRaw = decodeURIComponent(val);
  }
  return { cookieHeader: pairs.join('; '), csrfToken, refreshRaw };
}

describe('Phase 2 Auth, Roles, RBAC, Addresses, Vendor Onboarding & Audit Integration', () => {
  const logger = createLogger('silent', 'test-p2');
  let pool: Pool;
  let adminPool: Pool | null = null;
  let app: ReturnType<typeof createApp>;
  let config: ReturnType<typeof parseEnv>;

  beforeAll(() => {
    config = parseEnv({
      ...process.env,
      NODE_ENV: 'test',
      CORS_ORIGINS: ORIGIN,
      JWT_ACCESS_SECRET:
        process.env.JWT_ACCESS_SECRET ?? 'test_jwt_secret_for_phase2_integration_suite_32bytes_min',
      CSRF_SECRET:
        process.env.CSRF_SECRET ?? 'test_csrf_secret_for_phase2_integration_suite_32bytes_min',
      REDIS_ENABLED: 'false',
    });
    pool = createApiDbPool(config);
    if (process.env.MIGRATION_DATABASE_URL) {
      adminPool = createApiDbPool({
        ...config,
        databaseUrl: process.env.MIGRATION_DATABASE_URL,
      });
    }
    app = createApp({ config, logger, pool, redis: null });
  });

  afterAll(async () => {
    await pool.end();
    if (adminPool) await adminPool.end();
  });

  async function seedRoleUser(role: 'ADMIN_OPS' | 'SUPER_ADMIN', emailPrefix: string) {
    const id = randomUUID();
    const email = `${emailPrefix}-${id}@example.com`;
    const pwHash = await hashPassword(PASSWORD);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, $3, $4)`,
      [id, email, pwHash, role],
    );
    await pool.query(
      `INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, 'CUSTOMER', NULL), ($1, $2, NULL)`,
      [id, role],
    );
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email, password: PASSWORD });
    expect(loginRes.status).toBe(200);
    return {
      id,
      email,
      accessToken: loginRes.body.data.accessToken as string,
      cookies: extractCookies(loginRes),
    };
  }

  it('enforces least-privilege app_user immutability on audit_logs (OD-10 / R-12)', async () => {
    const who = await pool.query<{ current_user: string }>('SELECT current_user');
    const currentUser = who.rows[0]?.current_user;
    if (currentUser !== 'app_user') {
      // Only skip if someone manually runs against superuser; CI runs as actual app_user.
      throw new Error(`Integration tests must run as app_user, got "${currentUser}"`);
    }

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO audit_logs (actor_type, action, entity_type, entity_id, reason)
       VALUES ('SYSTEM_WORKER', 'TEST_IMMUTABLE_EVENT', 'test', '1', 'Privilege test')
       RETURNING id`,
    );
    const logId = inserted.rows[0]!.id;

    await expect(
      pool.query(`UPDATE audit_logs SET action = 'TAMPERED' WHERE id = $1`, [logId]),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(pool.query(`DELETE FROM audit_logs WHERE id = $1`, [logId])).rejects.toMatchObject(
      { code: '42501' },
    );

    await expect(pool.query(`TRUNCATE TABLE audit_logs`)).rejects.toMatchObject({ code: '42501' });

    await expect(
      pool.query(
        `CREATE TRIGGER evil_trg AFTER INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION set_updated_at()`,
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(pool.query(`ALTER TABLE audit_logs ADD COLUMN evil TEXT`)).rejects.toMatchObject({
      code: '42501',
    });

    await expect(pool.query(`SET ROLE storefront_owner`)).rejects.toMatchObject({ code: '42501' });
    await expect(pool.query(`SET ROLE migrator`)).rejects.toMatchObject({ code: '42501' });
  });

  it('registers CUSTOMER only, rejects escalation, rotates refresh, detects replay, and handles expired-JWT logout', async () => {
    const email = `cust-${randomUUID()}@example.com`;

    // Reject role escalation in register body
    const esc = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .send({ email, password: PASSWORD, fullName: 'Attacker', role: 'SUPER_ADMIN' });
    expect(esc.status).toBe(400);

    // Reject weak password (<15 code points)
    const weak = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .send({ email, password: 'short', fullName: 'Weak' });
    expect(weak.status).toBe(400);

    // Valid registration
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .send({ email, password: PASSWORD, fullName: 'Priya Buyer' });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.roles).toEqual(['CUSTOMER']);
    expect(reg.body.data.user.passwordHash).toBeUndefined();
    expect(reg.body.data.refreshToken).toBeUndefined();

    const initial = extractCookies(reg);
    expect(initial.csrfToken.length).toBeGreaterThan(20);
    expect(initial.refreshRaw.length).toBeGreaterThan(20);

    // Duplicate case-insensitive email -> 409
    const dup = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .send({ email: email.toUpperCase(), password: PASSWORD, fullName: 'Dup' });
    expect(dup.status).toBe(409);

    // CSRF checks fail closed on refresh
    const noOrigin = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', initial.cookieHeader)
      .set('X-CSRF-Token', initial.csrfToken);
    expect(noOrigin.status).toBe(403);

    const badCsrf = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', initial.cookieHeader)
      .set('X-CSRF-Token', 'invalid-csrf');
    expect(badCsrf.status).toBe(403);

    // Normal refresh rotation
    const ref1 = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', initial.cookieHeader)
      .set('X-CSRF-Token', initial.csrfToken);
    expect(ref1.status).toBe(200);
    const rotated = extractCookies(ref1);
    expect(rotated.refreshRaw).not.toBe(initial.refreshRaw);

    // Replay of OLD rotated token -> 401 + whole family revoked & audit logged BEFORE returning 401
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', initial.cookieHeader)
      .set('X-CSRF-Token', initial.csrfToken);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    // Rotated child token is now ALSO revoked!
    const afterReplay = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', rotated.cookieHeader)
      .set('X-CSRF-Token', rotated.csrfToken);
    expect(afterReplay.status).toBe(401);

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE actor_id = $1 AND action = 'REFRESH_TOKEN_REUSE_DETECTED'`,
      [reg.body.data.user.id],
    );
    expect(audit.rowCount).toBe(1);

    // Login again and test logout with NO access JWT (expired-JWT logout per OD-12)
    const login2 = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email, password: PASSWORD });
    expect(login2.status).toBe(200);
    const c2 = extractCookies(login2);

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', c2.cookieHeader)
      .set('X-CSRF-Token', c2.csrfToken);
    expect(logoutRes.status).toBe(200);

    // Presenting logged-out token returns 401 REFRESH_TOKEN_INVALID (NOT reuse audit storm)
    const postLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', ORIGIN)
      .set('Cookie', c2.cookieHeader)
      .set('X-CSRF-Token', c2.csrfToken);
    expect(postLogout.status).toBe(401);
    expect(postLogout.body.error.code).toBe('REFRESH_TOKEN_INVALID');

    // Repeated logout with no cookie is safe/idempotent
    const repeatLogout = await request(app).post('/api/v1/auth/logout').set('Origin', ORIGIN);
    expect(repeatLogout.status).toBe(200);
  });

  it('enforces address CRUD, Indian validation, default uniqueness, and vendor onboarding multi-role preservation', async () => {
    const email = `seller-${randomUUID()}@example.com`;
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .send({ email, password: PASSWORD, fullName: 'Arjun Patel' });
    const token = reg.body.data.accessToken as string;
    const userId = reg.body.data.user.id as string;

    // Invalid state code / PIN
    const badAddr = await request(app)
      .post('/api/v1/me/addresses')
      .set('Authorization', `Bearer ${token}`)
      .send({
        label: 'Bad',
        recipientName: 'Arjun',
        line1: '123 Road',
        city: 'Pune',
        stateCode: 'ZZ',
        postalCode: '01234',
        phone: '+919876543210',
      });
    expect(badAddr.status).toBe(400);

    // Create two addresses concurrently defaulting
    const [a1, a2] = await Promise.all([
      request(app).post('/api/v1/me/addresses').set('Authorization', `Bearer ${token}`).send({
        label: 'Home',
        recipientName: 'Arjun Patel',
        line1: '10 MG Road',
        city: 'Pune',
        stateCode: 'MH',
        postalCode: '411001',
        phone: '+919876543210',
        isDefault: true,
      }),
      request(app).post('/api/v1/me/addresses').set('Authorization', `Bearer ${token}`).send({
        label: 'Studio',
        recipientName: 'Arjun Patel',
        line1: '20 Residency Road',
        city: 'Bengaluru',
        stateCode: 'KA',
        postalCode: '560025',
        phone: '9876543210',
        isDefault: true,
      }),
    ]);
    expect(a1.status).toBe(201);
    expect(a2.status).toBe(201);

    const defaults = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::BIGINT AS count FROM addresses WHERE user_id = $1 AND is_default = TRUE`,
      [userId],
    );
    expect(Number(defaults.rows[0]?.count)).toBe(1);

    // Submit vendor application
    const appRes = await request(app)
      .post('/api/v1/vendor/applications')
      .set('Authorization', `Bearer ${token}`)
      .send({
        proposedStoreName: `Terracotta House ${randomUUID().slice(0, 6)}`,
        businessEmail: 'studio@example.com',
        originStateCode: 'MH',
        description: 'Handcrafted terracotta mugs and pour-over sets made in Pune.',
      });
    expect(appRes.status).toBe(201);
    const appId = appRes.body.data.id as string;

    // Duplicate PENDING blocked
    const dupApp = await request(app)
      .post('/api/v1/vendor/applications')
      .set('Authorization', `Bearer ${token}`)
      .send({
        proposedStoreName: 'Another Store',
        businessEmail: 'studio2@example.com',
        originStateCode: 'KA',
        description: 'Trying to submit a second pending application.',
      });
    expect(dupApp.status).toBe(409);

    // Admin approval grants VENDOR while preserving CUSTOMER
    const ops = await seedRoleUser('ADMIN_OPS', 'ops');
    const [approve1, approve2] = await Promise.all([
      request(app)
        .post(`/api/v1/admin/vendor-applications/${appId}/approve`)
        .set('Authorization', `Bearer ${ops.accessToken}`)
        .send({ reviewNotes: 'Verified business details.' }),
      request(app)
        .post(`/api/v1/admin/vendor-applications/${appId}/approve`)
        .set('Authorization', `Bearer ${ops.accessToken}`)
        .send({ reviewNotes: 'Concurrent duplicate click.' }),
    ]);
    const statuses = [approve1.status, approve2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const rolesRes = await pool.query<{ role: string }>(
      `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role ASC`,
      [userId],
    );
    expect(rolesRes.rows.map((r) => r.role)).toEqual(['CUSTOMER', 'VENDOR']);
  });

  it('enforces OD-11 ADMIN_OPS vs SUPER_ADMIN boundaries and immediate deactivation revocation', async () => {
    const ops1 = await seedRoleUser('ADMIN_OPS', 'ops1');
    const ops2 = await seedRoleUser('ADMIN_OPS', 'ops2');
    const superAdmin = await seedRoleUser('SUPER_ADMIN', 'super');

    const custEmail = `target-${randomUUID()}@example.com`;
    const custReg = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', ORIGIN)
      .send({ email: custEmail, password: PASSWORD, fullName: 'Target Buyer' });
    const custId = custReg.body.data.user.id as string;
    const custToken = custReg.body.data.accessToken as string;

    // Customer cannot access admin routes
    const custAdmin = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${custToken}`);
    expect(custAdmin.status).toBe(403);

    // ADMIN_OPS cannot deactivate self, peer ADMIN_OPS, or SUPER_ADMIN
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/users/${ops1.id}/status`)
          .set('Authorization', `Bearer ${ops1.accessToken}`)
          .send({ isActive: false, reason: 'Trying self deactivate' })
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/users/${ops2.id}/status`)
          .set('Authorization', `Bearer ${ops1.accessToken}`)
          .send({ isActive: false, reason: 'Trying peer deactivate' })
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/users/${superAdmin.id}/status`)
          .set('Authorization', `Bearer ${ops1.accessToken}`)
          .send({ isActive: false, reason: 'Trying super deactivate' })
      ).status,
    ).toBe(403);

    // ADMIN_OPS cannot grant roles
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/users/${custId}/roles`)
          .set('Authorization', `Bearer ${ops1.accessToken}`)
          .send({ role: 'ADMIN_OPS', action: 'GRANT', reason: 'Escalation attempt' })
      ).status,
    ).toBe(403);

    // Even SUPER_ADMIN cannot grant SUPER_ADMIN via HTTP API
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/users/${custId}/roles`)
          .set('Authorization', `Bearer ${superAdmin.accessToken}`)
          .send({ role: 'SUPER_ADMIN', action: 'GRANT', reason: 'Forbidden API grant' })
      ).status,
    ).toBe(400);

    // SUPER_ADMIN cannot deactivate SUPER_ADMIN via ordinary endpoint
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/users/${superAdmin.id}/status`)
          .set('Authorization', `Bearer ${superAdmin.accessToken}`)
          .send({ isActive: false, reason: 'Self deactivate super' })
      ).status,
    ).toBe(403);

    // ADMIN_OPS CAN deactivate ordinary customer -> unexpired JWT rejected immediately!
    const deactivate = await request(app)
      .patch(`/api/v1/admin/users/${custId}/status`)
      .set('Authorization', `Bearer ${ops1.accessToken}`)
      .send({ isActive: false, reason: 'Policy violation review' });
    expect(deactivate.status).toBe(200);

    const afterDeact = await request(app)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${custToken}`);
    expect(afterDeact.status).toBe(401);
    expect(afterDeact.body.error.code).toBe('ACCOUNT_DISABLED');

    // Verify JWT signed with wrong secret is rejected even with valid shape
    const fakeToken = await signAccessToken(custId, {
      ...config,
      jwtAccessSecret: 'wrong_secret_for_signature_test_at_least_32_bytes',
    });
    const fakeRes = await request(app)
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${fakeToken.token}`);
    expect(fakeRes.status).toBe(401);
  });
});
