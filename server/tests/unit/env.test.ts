import { describe, expect, it } from 'vitest';
import { buildDatabaseUrlFromParts, normalizeCorsOrigins, parseEnv } from '../../src/config/env.js';

const STRONG_JWT = 'K9xP2mQ8vL4rT7wN1zB6cF3hJ5dY0sA9uE8iO4pR2tW';
const STRONG_CSRF = 'M4nB8vC2xZ6lK9jH3gF7dS1aP5oI8uY2tR6eW0qA4sD';

function validProdEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://app_user:strongpass1234@127.0.0.1:5432/storefront',
    CORS_ORIGINS: 'https://storefront.example.com',
    TRUST_PROXY: '1',
    COOKIE_SECURE: 'true',
    JWT_ACCESS_SECRET: STRONG_JWT,
    CSRF_SECRET: STRONG_CSRF,
    PAYMENT_PROVIDER: 'stripe',
    STRIPE_SECRET_KEY: 'sk_test_example',
    STRIPE_WEBHOOK_SECRET: 'whsec_example',
    ...overrides,
  };
}

describe('env config validation', () => {
  it('builds encoded DATABASE_URL from POSTGRES_* parts', () => {
    const url = buildDatabaseUrlFromParts({
      host: '127.0.0.1',
      port: 5432,
      db: 'storefront',
      user: 'sf_user',
      password: 'p@ss/word:1#',
    });
    expect(url).toBe('postgresql://sf_user:p%40ss%2Fword%3A1%23@127.0.0.1:5432/storefront');
  });

  it('rejects missing DATABASE_URL and POSTGRES_PASSWORD', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        DATABASE_URL: '',
        POSTGRES_PASSWORD: '',
      }),
    ).toThrow(/DATABASE_URL or POSTGRES_PASSWORD/);
  });

  it('enforces production fail-fast guard against PAYMENT_PROVIDER=mock (OD-03)', () => {
    expect(() => parseEnv(validProdEnv({ PAYMENT_PROVIDER: 'mock' }))).toThrow(
      /PAYMENT_PROVIDER=mock is forbidden/,
    );
  });

  it('enforces sk_test_* prefix across all environments including dev/test (OD-03)', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
        PAYMENT_PROVIDER: 'stripe',
        STRIPE_SECRET_KEY: 'sk_live_not_allowed',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
      }),
    ).toThrow(/sk_test_\*/);
  });

  it('rejects TRUST_PROXY=true and missing/wildcard CORS_ORIGINS in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
        TRUST_PROXY: 'true',
      }),
    ).toThrow(/TRUST_PROXY/);

    expect(() => parseEnv(validProdEnv({ CORS_ORIGINS: '' }))).toThrow(/CORS_ORIGINS/);
    expect(() => parseEnv(validProdEnv({ CORS_ORIGINS: 'https://*.example.com' }))).toThrow(
      /wildcards/,
    );
    expect(() => parseEnv(validProdEnv({ CORS_ORIGINS: 'http://storefront.example.com' }))).toThrow(
      /https:\/\//,
    );
  });

  it('normalizes CORS origins using URL parsing', () => {
    expect(
      normalizeCorsOrigins(
        'https://StoreFront.Example.com/, https://storefront.example.com',
        'production',
      ),
    ).toEqual(['https://storefront.example.com']);
    expect(() => normalizeCorsOrigins('https://example.com/path', 'production')).toThrow(
      /scheme, host/,
    );
  });

  it('enforces JWT, CSRF, COOKIE_SECURE, TRUST_PROXY, and role separation guards in production', () => {
    expect(() => parseEnv(validProdEnv({ JWT_ACCESS_SECRET: undefined }))).toThrow(
      /JWT_ACCESS_SECRET/,
    );
    expect(() =>
      parseEnv(validProdEnv({ JWT_ACCESS_SECRET: 'changeme_changeme_changeme_changeme' })),
    ).toThrow(/weak or uses a placeholder/);
    expect(() => parseEnv(validProdEnv({ CSRF_SECRET: STRONG_JWT }))).toThrow(/distinct/);
    expect(() => parseEnv(validProdEnv({ COOKIE_SECURE: 'false' }))).toThrow(/COOKIE_SECURE=false/);
    expect(() => parseEnv(validProdEnv({ TRUST_PROXY: 'false' }))).toThrow(/TRUST_PROXY/);
    expect(() =>
      parseEnv(
        validProdEnv({
          MIGRATION_DATABASE_URL:
            'postgresql://app_user:otherpass@localhost:5432/storefront?sslmode=verify-full',
        }),
      ),
    ).toThrow(/must not share the same role\/target/);
  });

  it('accepts valid production Stripe test-mode + Phase 2 auth configuration', () => {
    const config = parseEnv(validProdEnv());
    expect(config.paymentProvider).toBe('stripe');
    expect(config.nodeEnv).toBe('production');
    expect(config.cookieSecure).toBe(true);
    expect(config.trustProxy).toBe(1);
    expect(config.ephemeralAuthSecrets).toBe(false);
  });
});
