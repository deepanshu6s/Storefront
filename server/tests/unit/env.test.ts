import { describe, expect, it } from 'vitest';
import { buildDatabaseUrlFromParts, parseEnv } from '../../src/config/env.js';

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
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
        PAYMENT_PROVIDER: 'mock',
      }),
    ).toThrow(/PAYMENT_PROVIDER=mock is forbidden/);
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

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
        PAYMENT_PROVIDER: 'stripe',
        STRIPE_SECRET_KEY: 'sk_test_example',
        STRIPE_WEBHOOK_SECRET: 'whsec_example',
      }),
    ).toThrow(/CORS_ORIGINS/);
  });

  it('accepts valid production Stripe test-mode configuration', () => {
    const config = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
      CORS_ORIGINS: 'https://storefront.example.com',
      PAYMENT_PROVIDER: 'stripe',
      STRIPE_SECRET_KEY: 'sk_test_example',
      STRIPE_WEBHOOK_SECRET: 'whsec_example',
    });
    expect(config.paymentProvider).toBe('stripe');
    expect(config.nodeEnv).toBe('production');
  });
});
