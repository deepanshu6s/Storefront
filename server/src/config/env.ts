import { randomBytes } from 'node:crypto';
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

const WEAK_SECRET_SUBSTRINGS = [
  'changeme',
  'change-me',
  'change_me',
  'replace-me',
  'replace_me',
  'placeholder',
  'your-secret',
  'your_secret',
  'default-secret',
  'example-secret',
  'storefront-secret',
];

export function isLowEntropySecret(value: string): boolean {
  if (value.length < 32) return true;
  const lower = value.toLowerCase();
  if (WEAK_SECRET_SUBSTRINGS.some((s) => lower.includes(s))) return true;
  const uniqueChars = new Set(value).size;
  return uniqueChars < 10;
}

export function normalizeCorsOrigins(rawOrigins: string, nodeEnv: string): string[] {
  const tokens = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    throw new Error('Invalid environment configuration: CORS_ORIGINS must not be empty');
  }

  const normalized: string[] = [];
  for (const token of tokens) {
    if (token === '*' || token.includes('*')) {
      throw new Error('Invalid environment configuration: CORS_ORIGINS must not contain wildcards');
    }
    let parsed: URL;
    try {
      parsed = new URL(token);
    } catch {
      throw new Error(`Invalid environment configuration: malformed CORS origin "${token}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `Invalid environment configuration: CORS origin must use http:// or https://`,
      );
    }
    if (nodeEnv === 'production' && parsed.protocol !== 'https:') {
      throw new Error(
        'Production fail-fast guard: CORS_ORIGINS must contain explicit https:// origins only',
      );
    }
    if (
      (parsed.pathname && parsed.pathname !== '/') ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error(
        'Invalid environment configuration: CORS origins must contain scheme, host, and optional port only',
      );
    }
    normalized.push(parsed.origin);
  }
  return Array.from(new Set(normalized));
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
  MIGRATION_DATABASE_URL: z
    .string()
    .url()
    .refine(
      (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
      'MIGRATION_DATABASE_URL must use postgres:// or postgresql:// scheme',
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

  // Auth / JWT / CSRF / Cookies (OD-02, OD-09, OD-12)
  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  JWT_ISSUER: z.string().min(1).max(128).default('storefront-api'),
  JWT_AUDIENCE: z.string().min(1).max(128).default('storefront-client'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(1800).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  CSRF_SECRET: z.string().min(32).optional(),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),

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
  jwtAccessSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  jwtAccessTtlSeconds: number;
  refreshTokenTtlDays: number;
  csrfSecret: string;
  cookieSecure: boolean;
  ephemeralAuthSecrets: boolean;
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
    MIGRATION_DATABASE_URL: input.MIGRATION_DATABASE_URL?.trim() || undefined,
    POSTGRES_PASSWORD: input.POSTGRES_PASSWORD?.length ? input.POSTGRES_PASSWORD : undefined,
    DB_SSL_CA_PATH: input.DB_SSL_CA_PATH?.trim() || undefined,
    JWT_ACCESS_SECRET: input.JWT_ACCESS_SECRET?.length ? input.JWT_ACCESS_SECRET : undefined,
    CSRF_SECRET: input.CSRF_SECRET?.length ? input.CSRF_SECRET : undefined,
    COOKIE_SECURE: input.COOKIE_SECURE?.trim() || undefined,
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

  // OD-10: Never allow API/worker runtime to share migration role/credentials.
  if (raw.MIGRATION_DATABASE_URL) {
    const normalizeHost = (host: string): string => {
      const lower = host.toLowerCase();
      return lower === 'localhost' || lower === '::1' || lower === '[::1]' ? '127.0.0.1' : lower;
    };
    const mUrl = new URL(raw.MIGRATION_DATABASE_URL);
    const rUrl = new URL(databaseUrl);
    const sameTarget =
      normalizeHost(mUrl.hostname) === normalizeHost(rUrl.hostname) &&
      (mUrl.port || '5432') === (rUrl.port || '5432') &&
      decodeURIComponent(mUrl.pathname) === decodeURIComponent(rUrl.pathname) &&
      decodeURIComponent(mUrl.username) === decodeURIComponent(rUrl.username);
    if (sameTarget) {
      throw new Error(
        'Invalid environment configuration: DATABASE_URL must not share the same role/target as MIGRATION_DATABASE_URL (separate app_user and migrator roles per OD-10)',
      );
    }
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
    if (!raw.JWT_ACCESS_SECRET) {
      throw new Error(
        'Production fail-fast guard: JWT_ACCESS_SECRET is required when NODE_ENV=production',
      );
    }
    if (isLowEntropySecret(raw.JWT_ACCESS_SECRET)) {
      throw new Error(
        'Production fail-fast guard: JWT_ACCESS_SECRET is too weak or uses a placeholder value',
      );
    }
    if (!raw.CSRF_SECRET) {
      throw new Error(
        'Production fail-fast guard: CSRF_SECRET is required when NODE_ENV=production',
      );
    }
    if (isLowEntropySecret(raw.CSRF_SECRET)) {
      throw new Error(
        'Production fail-fast guard: CSRF_SECRET is too weak or uses a placeholder value',
      );
    }
    if (raw.JWT_ACCESS_SECRET === raw.CSRF_SECRET) {
      throw new Error(
        'Production fail-fast guard: CSRF_SECRET must be distinct from JWT_ACCESS_SECRET',
      );
    }
    if (raw.COOKIE_SECURE === 'false') {
      throw new Error(
        'Production fail-fast guard: COOKIE_SECURE=false is forbidden when NODE_ENV=production',
      );
    }
    if (raw.TRUST_PROXY === 'false' || raw.TRUST_PROXY === '0') {
      throw new Error(
        'Production fail-fast guard: TRUST_PROXY must be set to the exact reverse-proxy hop count (e.g. 1) when NODE_ENV=production',
      );
    }
    if (!raw.DATABASE_URL) {
      throw new Error(
        'Production fail-fast guard: explicit DATABASE_URL (using app_user) is required when NODE_ENV=production',
      );
    }
  }

  const corsOrigins = normalizeCorsOrigins(raw.CORS_ORIGINS, raw.NODE_ENV);
  const trustProxy: boolean | number =
    raw.TRUST_PROXY === 'false' || raw.TRUST_PROXY === '0' ? false : Number(raw.TRUST_PROXY);
  const cookieSecure = raw.COOKIE_SECURE
    ? raw.COOKIE_SECURE === 'true'
    : raw.NODE_ENV === 'production';

  const ephemeralAuthSecrets = !raw.JWT_ACCESS_SECRET || !raw.CSRF_SECRET;
  const jwtAccessSecret = raw.JWT_ACCESS_SECRET ?? randomBytes(32).toString('base64url');
  const csrfSecret = raw.CSRF_SECRET ?? randomBytes(32).toString('base64url');

  if (jwtAccessSecret === csrfSecret) {
    throw new Error(
      'Invalid environment configuration: CSRF_SECRET must differ from JWT_ACCESS_SECRET',
    );
  }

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
    jwtAccessSecret,
    jwtIssuer: raw.JWT_ISSUER,
    jwtAudience: raw.JWT_AUDIENCE,
    jwtAccessTtlSeconds: raw.JWT_ACCESS_TTL_SECONDS,
    refreshTokenTtlDays: raw.REFRESH_TOKEN_TTL_DAYS,
    csrfSecret,
    cookieSecure,
    ephemeralAuthSecrets,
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
