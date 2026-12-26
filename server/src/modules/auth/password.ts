import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../middleware/errorHandler.js';
import { isBlockedPassword } from '../../shared/passwordBlocklist.js';

/**
 * Approved Password Hashing & Policy (OD-09 / NIST SP 800-63B-4).
 *
 * - Node.js 24 built-in asynchronous `crypto.scrypt` (never `scryptSync`).
 * - Lower-memory OWASP-listed config: N=16384 (2^14), r=8, p=5, dkLen=64, maxmem=32 MiB.
 *   Honest trade-off: NOT claimed stronger than Argon2id. Benchmark under realistic
 *   production concurrency before deployment (R-10).
 */
export const PASSWORD_MIN_CODE_POINTS = 15;
export const PASSWORD_MAX_UTF8_BYTES = 512;

export interface ScryptProfile {
  version: string;
  N: number;
  r: number;
  p: number;
  keyLen: number;
  saltLen: number;
  maxmem: number;
}

export const CURRENT_SCRYPT_PROFILE: ScryptProfile = {
  version: '1',
  N: 16384,
  r: 8,
  p: 5,
  keyLen: 64,
  saltLen: 16,
  maxmem: 32 * 1024 * 1024,
};

/**
 * Strict allowlist of recognized stored hash parameter profiles.
 * Rejects malformed or untrusted stored parameters BEFORE invoking scrypt to prevent CPU/RAM DoS.
 */
const ALLOWED_PROFILES = new Map<string, ScryptProfile>([
  ['v=1$N=16384,r=8,p=5', CURRENT_SCRYPT_PROFILE],
]);

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const ENCODED_HASH_PATTERN =
  /^\$scrypt\$v=(\d+)\$N=(\d+),r=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

export function normalizePassword(raw: string): string {
  // Identical NFC normalization on registration, login, and password change.
  // Never trim or silently truncate passwords.
  return raw.normalize('NFC');
}

export function countCodePoints(str: string): number {
  return Array.from(str).length;
}

export type PasswordPolicyResult =
  { ok: true; normalized: string } | { ok: false; code: string; message: string };

export function validatePasswordPolicy(raw: string): PasswordPolicyResult {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID_PASSWORD', message: 'Password must be a string.' };
  }
  const normalized = normalizePassword(raw);
  const byteLength = Buffer.byteLength(normalized, 'utf8');
  if (byteLength > PASSWORD_MAX_UTF8_BYTES) {
    return {
      ok: false,
      code: 'PASSWORD_TOO_LONG',
      message: `Password must not exceed ${PASSWORD_MAX_UTF8_BYTES} UTF-8 bytes.`,
    };
  }
  const codePoints = countCodePoints(normalized);
  if (codePoints < PASSWORD_MIN_CODE_POINTS) {
    return {
      ok: false,
      code: 'PASSWORD_TOO_SHORT',
      message: `Password must be at least ${PASSWORD_MIN_CODE_POINTS} characters (Unicode code points).`,
    };
  }
  if (isBlockedPassword(normalized)) {
    return {
      ok: false,
      code: 'PASSWORD_COMPROMISED',
      message: 'Password is too common or weak. Please choose a unique passphrase.',
    };
  }
  return { ok: true, normalized };
}

// In-process concurrency cap (matches default libuv threadpool = 4) to prevent unbounded scrypt RSS spikes.
const MAX_CONCURRENT_SCRYPT = 4;
const MAX_SCRYPT_QUEUE = 16;
let activeScryptJobs = 0;
const scryptWaiters: Array<() => void> = [];

async function acquireScryptSlot(): Promise<void> {
  if (activeScryptJobs < MAX_CONCURRENT_SCRYPT) {
    activeScryptJobs += 1;
    return;
  }
  if (scryptWaiters.length >= MAX_SCRYPT_QUEUE) {
    throw new AppError(
      503,
      'AUTH_SERVICE_BUSY',
      'Authentication service is temporarily busy. Please try again.',
    );
  }
  await new Promise<void>((resolve) => {
    scryptWaiters.push(() => {
      activeScryptJobs += 1;
      resolve();
    });
  });
}

function releaseScryptSlot(): void {
  activeScryptJobs = Math.max(0, activeScryptJobs - 1);
  const next = scryptWaiters.shift();
  if (next) next();
}

async function runScryptAsync(
  passwordBuffer: Buffer,
  salt: Buffer,
  profile: ScryptProfile,
): Promise<Buffer> {
  await acquireScryptSlot();
  try {
    return await new Promise((resolve, reject) => {
      scrypt(
        passwordBuffer,
        salt,
        profile.keyLen,
        {
          N: profile.N,
          r: profile.r,
          p: profile.p,
          maxmem: profile.maxmem,
        },
        (err, derivedKey) => {
          if (err) reject(err);
          else resolve(derivedKey);
        },
      );
    });
  } finally {
    releaseScryptSlot();
  }
}

export async function hashPassword(raw: string): Promise<string> {
  const normalized = normalizePassword(raw);
  const byteLength = Buffer.byteLength(normalized, 'utf8');
  if (byteLength > PASSWORD_MAX_UTF8_BYTES) {
    throw new Error(`Password exceeds maximum ${PASSWORD_MAX_UTF8_BYTES} UTF-8 bytes`);
  }
  const profile = CURRENT_SCRYPT_PROFILE;
  const salt = randomBytes(profile.saltLen);
  const derivedKey = await runScryptAsync(Buffer.from(normalized, 'utf8'), salt, profile);
  return `$scrypt$v=${profile.version}$N=${profile.N},r=${profile.r},p=${profile.p}$${salt.toString('base64url')}$${derivedKey.toString('base64url')}`;
}

export interface ParsedPasswordHash {
  profileKey: string;
  profile: ScryptProfile;
  salt: Buffer;
  derivedKey: Buffer;
}

export function parseAndValidateStoredHash(encoded: string): ParsedPasswordHash | null {
  if (typeof encoded !== 'string' || encoded.length > 512) return null;
  const match = ENCODED_HASH_PATTERN.exec(encoded);
  if (!match) return null;

  const [, version, nStr, rStr, pStr, saltB64, keyB64] = match;
  if (!version || !nStr || !rStr || !pStr || !saltB64 || !keyB64) return null;
  if (!BASE64URL_PATTERN.test(saltB64) || !BASE64URL_PATTERN.test(keyB64)) return null;

  const profileKey = `v=${version}$N=${nStr},r=${rStr},p=${pStr}`;
  const profile = ALLOWED_PROFILES.get(profileKey);
  if (!profile) return null;

  const salt = Buffer.from(saltB64, 'base64url');
  const derivedKey = Buffer.from(keyB64, 'base64url');

  // Strict canonical base64url + length checks prevent malformed inputs from reaching scrypt.
  if (salt.length < profile.saltLen || salt.length > 64) return null;
  if (derivedKey.length !== profile.keyLen) return null;
  if (salt.toString('base64url') !== saltB64 || derivedKey.toString('base64url') !== keyB64) {
    return null;
  }

  return { profileKey, profile, salt, derivedKey };
}

export async function verifyPassword(
  raw: string,
  storedHash: string,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (typeof raw !== 'string') {
    return { valid: false, needsRehash: false };
  }
  const normalized = normalizePassword(raw);
  const byteLength = Buffer.byteLength(normalized, 'utf8');
  if (byteLength > PASSWORD_MAX_UTF8_BYTES) {
    return { valid: false, needsRehash: false };
  }

  const parsed = parseAndValidateStoredHash(storedHash);
  if (!parsed) {
    return { valid: false, needsRehash: false };
  }

  const candidate = await runScryptAsync(
    Buffer.from(normalized, 'utf8'),
    parsed.salt,
    parsed.profile,
  );
  if (candidate.length !== parsed.derivedKey.length) {
    return { valid: false, needsRehash: false };
  }
  const valid = timingSafeEqual(candidate, parsed.derivedKey);
  const currentKey = `v=${CURRENT_SCRYPT_PROFILE.version}$N=${CURRENT_SCRYPT_PROFILE.N},r=${CURRENT_SCRYPT_PROFILE.r},p=${CURRENT_SCRYPT_PROFILE.p}`;
  const needsRehash = valid && parsed.profileKey !== currentKey;
  return { valid, needsRehash };
}

let cachedDummyHash: string | null = null;

/**
 * Generates a per-process random syntactically valid scrypt hash (without running scrypt twice)
 * so unknown-email logins perform exactly one comparable async scrypt work unit even on cold start.
 */
export async function verifyAgainstDummy(raw: string): Promise<void> {
  if (!cachedDummyHash) {
    const profile = CURRENT_SCRYPT_PROFILE;
    const salt = randomBytes(profile.saltLen);
    const derivedKey = randomBytes(profile.keyLen);
    cachedDummyHash = `$scrypt$v=${profile.version}$N=${profile.N},r=${profile.r},p=${profile.p}$${salt.toString('base64url')}$${derivedKey.toString('base64url')}`;
  }
  await verifyPassword(raw, cachedDummyHash);
}
