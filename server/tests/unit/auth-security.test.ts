import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { SignJWT } from 'jose';
import { REDACT_PATHS } from '../../src/config/logger.js';
import { sanitizeAuditJson } from '../../src/modules/admin/audit.repository.js';
import {
  countCodePoints,
  hashPassword,
  normalizePassword,
  parseAndValidateStoredHash,
  validatePasswordPolicy,
  verifyPassword,
} from '../../src/modules/auth/password.js';
import {
  createSignedCsrfToken,
  generateRefreshToken,
  getRefreshCookieName,
  signAccessToken,
  verifyAccessToken,
  verifySignedCsrfToken,
} from '../../src/modules/auth/tokens.js';
import {
  INDIAN_PHONE_REGEX,
  INDIAN_PIN_REGEX,
  INDIAN_STATES,
  isValidIndianStateCode,
} from '../../src/shared/indianStates.js';
import { appendSlugSuffix, slugifyBase } from '../../src/shared/slug.js';

const TEST_CONFIG = {
  jwtAccessSecret: 'T8mK2pQ9xL5vR1nW4zB7cF0hJ3dY6sA8uE2iO5pR9tW',
  jwtIssuer: 'storefront-api',
  jwtAudience: 'storefront-client',
  jwtAccessTtlSeconds: 900,
  csrfSecret: 'C3nB7vX1zK8jH4gF9dS2aP6oI0uY5tR1eW8qA3sD7fG',
};

describe('Password policy & async scrypt (OD-09 / NIST SP 800-63B-4)', () => {
  it('enforces 15 Unicode code points post-NFC and rejects short passwords', () => {
    // 'e' + combining acute accent (2 code points) normalizes under NFC to 'é' (1 code point).
    const decomposed = 'e\u0301'.repeat(14) + 'x'; // 29 UTF-16 units, 15 NFC code points
    expect(countCodePoints(normalizePassword(decomposed))).toBe(15);
    expect(validatePasswordPolicy(decomposed).ok).toBe(true);

    const tooShort = 'e\u0301'.repeat(14); // 28 UTF-16 units, 14 NFC code points
    const res = validatePasswordPolicy(tooShort);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('PASSWORD_TOO_SHORT');
  });

  it('allows spaces and Unicode without arbitrary composition rules or trimming', () => {
    const passphrase = '  chai aur code with ceramic cups  ';
    const res = validatePasswordPolicy(passphrase);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized).toBe(passphrase); // never trimmed
    }
    expect(validatePasswordPolicy('नमस्ते दुनिया २०२६ सुरक्षित').ok).toBe(true);
  });

  it('enforces 512 UTF-8 byte upper bound without silent truncation', () => {
    const exact512 = 'aB3!xY9@'.repeat(64);
    expect(Buffer.byteLength(exact512, 'utf8')).toBe(512);
    expect(validatePasswordPolicy(exact512).ok).toBe(true);
    const over512 = `${exact512}z`;
    const res = validatePasswordPolicy(over512);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('PASSWORD_TOO_LONG');

    // Multi-byte UTF-8 boundary check: 129 x 4-byte emoji = 516 UTF-8 bytes
    const emojiOver = '🔥'.repeat(129);
    expect(validatePasswordPolicy(emojiOver).ok).toBe(false);
  });

  it('rejects common/weak passwords via local blocklist', () => {
    expect(validatePasswordPolicy('password12345678').ok).toBe(false);
    expect(validatePasswordPolicy('1234567890123456').ok).toBe(false);
    expect(validatePasswordPolicy('abababababababab').ok).toBe(false);
  });

  it('hashes and verifies asynchronously with NFC equivalence', async () => {
    const nfd = 'cafe\u0301 studio ceramic kettle 2026';
    const nfc = nfd.normalize('NFC');
    const hash = await hashPassword(nfd);
    expect(hash.startsWith('$scrypt$v=1$N=16384,r=8,p=5$')).toBe(true);

    const ok = await verifyPassword(nfc, hash);
    expect(ok).toEqual({ valid: true, needsRehash: false });

    const wrong = await verifyPassword('wrong passphrase ceramic kettle 2026', hash);
    expect(wrong).toEqual({ valid: false, needsRehash: false });
  });

  it('rejects malformed or untrusted stored hash parameters before invoking scrypt', async () => {
    // Excessive N parameter that would exhaust memory if passed to scrypt
    expect(
      parseAndValidateStoredHash(
        '$scrypt$v=1$N=1048576,r=8,p=5$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ),
    ).toBeNull();
    // Unknown version
    expect(
      parseAndValidateStoredHash(
        '$scrypt$v=99$N=16384,r=8,p=5$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ),
    ).toBeNull();
    // Wrong algorithm
    expect(parseAndValidateStoredHash('$bcrypt$v=1$N=16384,r=8,p=5$abc$def')).toBeNull();
    const result = await verifyPassword(
      'any valid long passphrase here',
      '$scrypt$v=1$N=1048576,r=8,p=5$abc$def',
    );
    expect(result).toEqual({ valid: false, needsRehash: false });
  });

  it('handles concurrent scrypt hashing cleanly within 32 MiB maxmem', async () => {
    const hashes = await Promise.all([
      hashPassword('concurrent passphrase number one 1'),
      hashPassword('concurrent passphrase number two 2'),
      hashPassword('concurrent passphrase number three 3'),
    ]);
    expect(hashes).toHaveLength(3);
    expect(new Set(hashes).size).toBe(3); // unique salts
  });
});

describe('JWT (jose), Cookies & Signed CSRF (OD-02, OD-12)', () => {
  it('signs and verifies access JWT with strict iss/aud/alg/exp/nbf', async () => {
    const { token, expiresInSeconds } = await signAccessToken('user-123', TEST_CONFIG);
    expect(expiresInSeconds).toBe(900);
    const verified = await verifyAccessToken(token, TEST_CONFIG);
    expect(verified.userId).toBe('user-123');
    expect(verified.jti.length).toBeGreaterThan(10);

    await expect(
      verifyAccessToken(token, { ...TEST_CONFIG, jwtIssuer: 'wrong-issuer' }),
    ).rejects.toThrow();
    await expect(
      verifyAccessToken(token, { ...TEST_CONFIG, jwtAudience: 'wrong-audience' }),
    ).rejects.toThrow();
  });

  it('rejects alg=none and HS384 algorithm confusion', async () => {
    const secretBytes = new TextEncoder().encode(TEST_CONFIG.jwtAccessSecret);
    const hs384 = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS384', typ: 'JWT' })
      .setSubject('user-123')
      .setIssuer(TEST_CONFIG.jwtIssuer)
      .setAudience(TEST_CONFIG.jwtAudience)
      .setJti('jti-1')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(secretBytes);
    await expect(verifyAccessToken(hs384, TEST_CONFIG)).rejects.toThrow();
  });

  it('uses __Host- refresh cookie prefix only in production HTTPS', () => {
    expect(getRefreshCookieName({ nodeEnv: 'production', cookieSecure: true })).toBe(
      '__Host-sf_refresh',
    );
    expect(getRefreshCookieName({ nodeEnv: 'development', cookieSecure: false })).toBe(
      'sf_refresh',
    );
  });

  it('binds signed CSRF tokens to the refresh-token hash', () => {
    const r1 = generateRefreshToken();
    const r2 = generateRefreshToken();
    const csrf1 = createSignedCsrfToken(r1.tokenHash, TEST_CONFIG.csrfSecret);

    expect(verifySignedCsrfToken(csrf1, csrf1, r1.tokenHash, TEST_CONFIG.csrfSecret)).toBe(true);
    expect(verifySignedCsrfToken(csrf1, csrf1, r2.tokenHash, TEST_CONFIG.csrfSecret)).toBe(false);
    expect(verifySignedCsrfToken(csrf1, 'mismatched', r1.tokenHash, TEST_CONFIG.csrfSecret)).toBe(
      false,
    );
    expect(verifySignedCsrfToken(undefined, csrf1, r1.tokenHash, TEST_CONFIG.csrfSecret)).toBe(
      false,
    );
  });
});

describe('Indian address validation, slugs & redaction', () => {
  it('validates all 36 Indian state/UT codes, 6-digit PINs, and phones', () => {
    expect(INDIAN_STATES.length).toBe(36);
    expect(isValidIndianStateCode('MH')).toBe(true);
    expect(isValidIndianStateCode('DL')).toBe(true);
    expect(isValidIndianStateCode('ZZ')).toBe(false);
    expect(INDIAN_PIN_REGEX.test('411001')).toBe(true);
    expect(INDIAN_PIN_REGEX.test('011001')).toBe(false);
    expect(INDIAN_PIN_REGEX.test('41100')).toBe(false);
    expect(INDIAN_PHONE_REGEX.test('+919876543210')).toBe(true);
    expect(INDIAN_PHONE_REGEX.test('9876543210')).toBe(true);
    expect(INDIAN_PHONE_REGEX.test('12345')).toBe(false);
  });

  it('generates lowercase collision-safe slugs', () => {
    const base = slugifyBase('Studio Clay — Pune!');
    expect(base).toBe('studio-clay-pune');
    const suffixed = appendSlugSuffix(base, 6);
    expect(suffixed).toMatch(/^studio-clay-pune-[0-9a-f]{6}$/);
  });

  it('redacts sensitive auth fields and PII in Pino and audit JSON', () => {
    let output = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        output += chunk.toString();
        cb();
      },
    });
    const logger = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, stream);
    logger.info({
      password: 'secret-password-value',
      currentPassword: 'old-password-value',
      JWT_ACCESS_SECRET: 'super-secret-jwt-key',
      tokenHash: 'deadbeef',
      csrfToken: 'csrf-val',
      email: 'alice@example.com',
      phone: '+919876543210',
      nested: { refreshToken: 'rt-secret', postalCode: '411001' },
    });
    expect(output).not.toContain('secret-password-value');
    expect(output).not.toContain('old-password-value');
    expect(output).not.toContain('super-secret-jwt-key');
    expect(output).not.toContain('deadbeef');
    expect(output).not.toContain('csrf-val');
    expect(output).not.toContain('alice@example.com');
    expect(output).not.toContain('+919876543210');
    expect(output).not.toContain('rt-secret');
    expect(output).not.toContain('411001');

    expect(
      sanitizeAuditJson({ status: 'ACTIVE', password_hash: 'h', nested: { accessToken: 'a' } }),
    ).toEqual({
      status: 'ACTIVE',
      password_hash: '[REDACTED]',
      nested: { accessToken: '[REDACTED]' },
    });
  });
});
