import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Response } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import type { AppConfig } from '../../config/env.js';

export const ACCESS_TOKEN_ALG = 'HS256' as const;
export const REFRESH_TOKEN_BYTES = 32;
export function getCsrfCookieName(config: Pick<AppConfig, 'nodeEnv' | 'cookieSecure'>): string {
  return config.nodeEnv === 'production' && config.cookieSecure ? '__Host-sf_csrf' : 'sf_csrf';
}

export function getRefreshCookieName(config: Pick<AppConfig, 'nodeEnv' | 'cookieSecure'>): string {
  // Use __Host- prefix in production where Secure + Path=/ + no Domain are guaranteed.
  return config.nodeEnv === 'production' && config.cookieSecure
    ? '__Host-sf_refresh'
    : 'sf_refresh';
}

export interface VerifiedAccessToken {
  userId: string;
  jti: string;
  iat: number;
  exp: number;
}

function getJwtSecretBytes(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  userId: string,
  config: Pick<AppConfig, 'jwtAccessSecret' | 'jwtIssuer' | 'jwtAudience' | 'jwtAccessTtlSeconds'>,
): Promise<{ token: string; expiresInSeconds: number }> {
  const jti = randomUUID();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expSeconds = nowSeconds + config.jwtAccessTtlSeconds;

  const token = await new SignJWT({})
    .setProtectedHeader({ alg: ACCESS_TOKEN_ALG, typ: 'JWT' })
    .setSubject(userId)
    .setIssuer(config.jwtIssuer)
    .setAudience(config.jwtAudience)
    .setJti(jti)
    .setIssuedAt(nowSeconds)
    .setNotBefore(nowSeconds)
    .setExpirationTime(expSeconds)
    .sign(getJwtSecretBytes(config.jwtAccessSecret));

  return { token, expiresInSeconds: config.jwtAccessTtlSeconds };
}

export async function verifyAccessToken(
  token: string,
  config: Pick<AppConfig, 'jwtAccessSecret' | 'jwtIssuer' | 'jwtAudience' | 'jwtAccessTtlSeconds'>,
): Promise<VerifiedAccessToken> {
  const { payload } = await jwtVerify(token, getJwtSecretBytes(config.jwtAccessSecret), {
    algorithms: [ACCESS_TOKEN_ALG],
    typ: 'JWT',
    issuer: config.jwtIssuer,
    audience: config.jwtAudience,
    clockTolerance: 5,
    maxTokenAge: `${config.jwtAccessTtlSeconds + 10}s`,
  });

  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('JWT missing required sub claim');
  }
  if (typeof payload.jti !== 'string' || payload.jti.length === 0) {
    throw new Error('JWT missing required jti claim');
  }
  if (
    typeof payload.iat !== 'number' ||
    typeof payload.nbf !== 'number' ||
    typeof payload.exp !== 'number'
  ) {
    throw new Error('JWT missing required iat/nbf/exp claims');
  }

  return {
    userId: payload.sub,
    jti: payload.jti,
    iat: payload.iat,
    exp: payload.exp,
  };
}

export function generateRefreshToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
  const tokenHash = hashRefreshToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * Signed double-submit CSRF token bound to the current refresh-token hash (OD-02, OD-12).
 * Format: `${nonce}.${hmac_sha256(csrfSecret, `${refreshTokenHash}:${nonce}`)}`
 */
export function createSignedCsrfToken(refreshTokenHash: string, csrfSecret: string): string {
  const nonce = randomBytes(24).toString('base64url');
  const sig = createHmac('sha256', csrfSecret)
    .update(`${refreshTokenHash}:${nonce}`, 'utf8')
    .digest('base64url');
  return `${nonce}.${sig}`;
}

export function verifySignedCsrfToken(
  tokenFromCookie: string | undefined,
  tokenFromHeader: string | undefined,
  refreshTokenHash: string,
  csrfSecret: string,
): boolean {
  if (!tokenFromCookie || !tokenFromHeader) return false;
  if (tokenFromCookie.length !== tokenFromHeader.length) return false;

  const cookieBuf = Buffer.from(tokenFromCookie, 'utf8');
  const headerBuf = Buffer.from(tokenFromHeader, 'utf8');
  if (!timingSafeEqual(cookieBuf, headerBuf)) return false;

  const parts = tokenFromCookie.split('.');
  if (parts.length !== 2) return false;
  const [nonce, providedSig] = parts;
  if (!nonce || !providedSig || nonce.length < 16 || nonce.length > 64) return false;

  const expectedSig = createHmac('sha256', csrfSecret)
    .update(`${refreshTokenHash}:${nonce}`, 'utf8')
    .digest('base64url');

  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

export function getRefreshCookieOptions(
  config: Pick<AppConfig, 'cookieSecure' | 'refreshTokenTtlDays'>,
): CookieOptions {
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
  };
}

export function getCsrfCookieOptions(
  config: Pick<AppConfig, 'cookieSecure' | 'refreshTokenTtlDays'>,
): CookieOptions {
  return {
    httpOnly: false,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: config.refreshTokenTtlDays * 24 * 60 * 60 * 1000,
  };
}

export function setAuthCookies(
  res: Response,
  rawRefreshToken: string,
  refreshTokenHash: string,
  config: Pick<AppConfig, 'nodeEnv' | 'cookieSecure' | 'refreshTokenTtlDays' | 'csrfSecret'>,
): void {
  const refreshCookieName = getRefreshCookieName(config);
  const csrfCookieName = getCsrfCookieName(config);
  const csrfToken = createSignedCsrfToken(refreshTokenHash, config.csrfSecret);
  res.cookie(refreshCookieName, rawRefreshToken, getRefreshCookieOptions(config));
  res.cookie(csrfCookieName, csrfToken, getCsrfCookieOptions(config));
}

export function clearAuthCookies(
  res: Response,
  config: Pick<AppConfig, 'nodeEnv' | 'cookieSecure' | 'refreshTokenTtlDays'>,
): void {
  const refreshCookieName = getRefreshCookieName(config);
  const csrfCookieName = getCsrfCookieName(config);
  res.clearCookie(refreshCookieName, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/',
  });
  res.clearCookie(csrfCookieName, {
    httpOnly: false,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: '/',
  });
}
