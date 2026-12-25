import type { Pool, PoolClient } from 'pg';

const RETRYABLE_PG_CODES = new Set(['40P01', '40001']);
const RETRY_DELAYS_MS = [25, 75, 175];

export interface TransactionOptions {
  /** Only enable for cleanly idempotent operations after full rollback (DOC-03 §2.5). */
  retryOnConflict?: boolean;
  maxAttempts?: number;
}

function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const maxAttempts = options.retryOnConflict
    ? Math.max(1, Math.min(options.maxAttempts ?? 3, 3))
    : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const client = await pool.connect();
    let inTransaction = false;
    let rollbackError: Error | undefined;
    try {
      await client.query('BEGIN');
      inTransaction = true;
      const result = await fn(client);
      await client.query('COMMIT');
      inTransaction = false;
      return result;
    } catch (err) {
      if (inTransaction) {
        try {
          await client.query('ROLLBACK');
        } catch (rbErr) {
          // Destroy broken/mid-tx client instead of returning it to the pool.
          rollbackError = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
        }
      }
      const code = getPgErrorCode(err);
      if (
        !rollbackError &&
        options.retryOnConflict &&
        attempt < maxAttempts &&
        code &&
        RETRYABLE_PG_CODES.has(code)
      ) {
        const baseDelay = RETRY_DELAYS_MS[attempt - 1] ?? 175;
        const jitter = Math.floor(Math.random() * 25);
        await sleep(baseDelay + jitter);
        continue;
      }
      throw err;
    } finally {
      client.release(rollbackError);
    }
  }

  throw new Error('Transaction retry loop exited unexpectedly');
}
