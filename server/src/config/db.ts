import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import type { AppConfig } from './env.js';

export interface DbPoolOptions {
  connectionString: string;
  max: number;
  statementTimeoutMs: number;
  sslCaPath?: string;
  applicationName?: string;
  onError?: (err: Error) => void;
}

export function createDbPool(options: DbPoolOptions): Pool {
  const ssl = options.sslCaPath
    ? {
        rejectUnauthorized: true,
        ca: readFileSync(options.sslCaPath, 'utf8'),
      }
    : undefined;

  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: options.statementTimeoutMs,
    application_name: options.applicationName ?? 'storefront',
    ...(ssl ? { ssl } : {}),
  });

  // Prevent idle PostgreSQL disconnect errors from crashing the process via uncaughtException.
  pool.on('error', (err) => {
    options.onError?.(err);
  });

  return pool;
}

export function createApiDbPool(config: AppConfig, onError?: (err: Error) => void): Pool {
  return createDbPool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    statementTimeoutMs: config.dbStatementTimeoutMs,
    sslCaPath: config.dbSslCaPath,
    applicationName: 'storefront-api',
    onError,
  });
}

export function createWorkerDbPool(config: AppConfig, onError?: (err: Error) => void): Pool {
  return createDbPool({
    connectionString: config.databaseUrl,
    max: config.dbWorkerPoolMax,
    statementTimeoutMs: config.dbStatementTimeoutMs,
    sslCaPath: config.dbSslCaPath,
    applicationName: 'storefront-worker',
    onError,
  });
}

export async function checkDatabaseHealth(pool: Pool): Promise<{ ok: boolean; latencyMs: number }> {
  const start = performance.now();
  try {
    await pool.query('SELECT 1 AS ok');
    return { ok: true, latencyMs: Math.round(performance.now() - start) };
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - start) };
  }
}
