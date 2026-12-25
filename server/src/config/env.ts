import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT_ENV = resolve(__dirname, '../../../.env');

let envLoaded = false;

export function loadLocalEnvOnce(): void {
  if (envLoaded) return;
  envLoaded = true;
  if (process.env.NODE_ENV === 'production') return;
  if (!existsSync(REPO_ROOT_ENV)) return;
  const content = readFileSync(REPO_ROOT_ENV, 'utf8');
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

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGINS: z.string().default('http://127.0.0.1:5173,http://localhost:5173'),
  TRUST_PROXY: z.enum(['0', '1', '2', '3', 'false']).default('false'),

  DATABASE_URL: z
    .string()
    .url()
    .refine(
      (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
      'DATABASE_URL must use postgres:// or postgresql:// scheme',
    )
    .optional(),
  POSTGRES_HOST: z.string().min(1).default('127.0.0.1'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('storefront'),
  POSTGRES_USER: z.string().min(1).default('storefront'),
  POSTGRES_PASSWORD: z.string().optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(15),
  DB_WORKER_POOL_MAX: z.coerce.number().int().min(1).max(20).default(5),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  DB_SSL_CA_PATH: z.string().min(1).optional(),

  REDIS_URL: z
    .string()
    .min(1)
    .refine(
      (val) => val.startsWith('redis://') || val.startsWith('rediss://'),
      'REDIS_URL must use redis:// or rediss:// scheme',
    )
    .default('redis://127.0.0.1:6379'),
  REDIS_ENABLED: z.enum(['true', 'false']).default('true'),

  PAYMENT_PROVIDER: z.enum(['stripe', 'mock']).default('mock'),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  corsOrigins: string[];
  trustProxy: boolean | number;
  databaseUrl: string;
  dbPoolMax: number;
  dbWorkerPoolMax: number;
  dbStatementTimeoutMs: number;
  dbSslCaPath: string | undefined;
  redisUrl: string;
  redisEnabled: boolean;
  paymentProvider: 'stripe' | 'mock';
  stripeSecretKey: string | undefined;
  stripeWebhookSecret: string | undefined;
}

export function buildDatabaseUrlFromParts(parts: {
  host: string;
  port: number;
  db: string;
  user: string;
  password: string;
}): string {
  const user = encodeURIComponent(parts.user);
  const password = encodeURIComponent(parts.password);
  const db = encodeURIComponent(parts.db);
  return `postgresql://${user}:${password}@${parts.host}:${parts.port}/${db}`;
}

export function parseEnv(input: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = rawEnvSchema.safeParse({
    ...input,
    DATABASE_URL: input.DATABASE_URL?.trim() || undefined,
    POSTGRES_PASSWORD: input.POSTGRES_PASSWORD?.length ? input.POSTGRES_PASSWORD : undefined,
    DB_SSL_CA_PATH: input.DB_SSL_CA_PATH?.trim() || undefined,
    STRIPE_SECRET_KEY: input.STRIPE_SECRET_KEY?.trim() || undefined,
    STRIPE_WEBHOOK_SECRET: input.STRIPE_WEBHOOK_SECRET?.trim() || undefined,
  });

  if (!parsed.success) {
    const summary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${summary}`);
  }

  const raw = parsed.data;

  // Resolve DATABASE_URL without logging or hardcoding credentials.
  let databaseUrl = raw.DATABASE_URL;
  if (!databaseUrl) {
    if (!raw.POSTGRES_PASSWORD) {
      throw new Error(
        'Invalid environment configuration: set DATABASE_URL or POSTGRES_PASSWORD in environment/.env',
      );
    }
    databaseUrl = buildDatabaseUrlFromParts({
      host: raw.POSTGRES_HOST,
      port: raw.POSTGRES_PORT,
      db: raw.POSTGRES_DB,
      user: raw.POSTGRES_USER,
      password: raw.POSTGRES_PASSWORD,
    });
  }

  // OD-03: StoreFront permits Stripe Test Mode keys only across all environments.
  if (raw.STRIPE_SECRET_KEY && !raw.STRIPE_SECRET_KEY.startsWith('sk_test_')) {
    throw new Error(
      'Invalid environment configuration: StoreFront permits Stripe Test Mode keys (sk_test_*) only per OD-03',
    );
  }
  if (raw.STRIPE_WEBHOOK_SECRET && !raw.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) {
    throw new Error(
      'Invalid environment configuration: STRIPE_WEBHOOK_SECRET must start with whsec_',
    );
  }

  // OD-03 Production fail-fast guards: never run MockPaymentAdapter or omit Stripe keys/CORS in production.
  const corsOrigins = raw.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (raw.NODE_ENV === 'production') {
    if (raw.PAYMENT_PROVIDER === 'mock') {
      throw new Error(
        'Production fail-fast guard: PAYMENT_PROVIDER=mock is forbidden when NODE_ENV=production',
      );
    }
    if (!raw.STRIPE_SECRET_KEY || !raw.STRIPE_WEBHOOK_SECRET) {
      throw new Error(
        'Production fail-fast guard: STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are required when NODE_ENV=production',
      );
    }
    if (!input.CORS_ORIGINS?.trim()) {
      throw new Error(
        'Production fail-fast guard: CORS_ORIGINS must be explicitly configured when NODE_ENV=production',
      );
    }
    if (corsOrigins.some((origin) => origin === '*' || !origin.startsWith('https://'))) {
      throw new Error(
        'Production fail-fast guard: CORS_ORIGINS must contain explicit https:// origins (no wildcards)',
      );
    }
  }

  const trustProxy: boolean | number =
    raw.TRUST_PROXY === 'false' || raw.TRUST_PROXY === '0' ? false : Number(raw.TRUST_PROXY);

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    host: raw.HOST,
    logLevel: raw.LOG_LEVEL,
    corsOrigins,
    trustProxy,
    databaseUrl,
    dbPoolMax: raw.DB_POOL_MAX,
    dbWorkerPoolMax: raw.DB_WORKER_POOL_MAX,
    dbStatementTimeoutMs: raw.DB_STATEMENT_TIMEOUT_MS,
    dbSslCaPath: raw.DB_SSL_CA_PATH,
    redisUrl: raw.REDIS_URL,
    redisEnabled: raw.REDIS_ENABLED === 'true',
    paymentProvider: raw.PAYMENT_PROVIDER,
    stripeSecretKey: raw.STRIPE_SECRET_KEY,
    stripeWebhookSecret: raw.STRIPE_WEBHOOK_SECRET,
  };
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    loadLocalEnvOnce();
    cachedConfig = parseEnv(process.env);
  }
  return cachedConfig;
}
