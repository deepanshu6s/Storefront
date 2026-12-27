import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import pg from 'pg';
import { hashPassword } from '../server/dist/modules/auth/password.js';

export const E2E_ORIGIN = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173';
export const E2E_PASSWORD = 'ceramic studio browser e2e passphrase 2026!';

export function createE2eDbClient(): pg.Client {
  const connectionString = process.env.E2E_DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error(
      'Set E2E_DATABASE_URL to a disposable test database (app_user) before running E2E tests.',
    );
  }
  return new pg.Client({ connectionString });
}

export async function seedUserWithRoles(
  client: pg.Client,
  roles: Array<'CUSTOMER' | 'VENDOR' | 'ADMIN_OPS' | 'SUPER_ADMIN'>,
  prefix = 'e2e',
): Promise<{ id: string; email: string; password: string; fullName: string }> {
  const id = randomUUID();
  const email = `${prefix}-${id.slice(0, 8)}@example.com`;
  const fullName = `E2E ${prefix}`;
  const passwordHash = await hashPassword(E2E_PASSWORD);
  await client.query(
    `INSERT INTO users (id, email, password_hash, full_name, is_active)
     VALUES ($1, $2, $3, $4, TRUE)`,
    [id, email, passwordHash, fullName],
  );
  for (const role of roles) {
    await client.query(
      `INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, $2, NULL) ON CONFLICT DO NOTHING`,
      [id, role],
    );
  }
  return { id, email, password: E2E_PASSWORD, fullName };
}

export async function loginViaUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/me');
}

export async function assertNoTokensInBrowserStorage(page: Page): Promise<void> {
  const storageSnapshot = await page.evaluate(async () => {
    const ls = Object.entries(localStorage);
    const ss = Object.entries(sessionStorage);

    const idbRecords: unknown[] = [];
    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>((resolve) => {
        const req = indexedDB.open('storefront-auth-coord', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('locks')) {
            db.createObjectStore('locks', { keyPath: 'lockId' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction('locks', 'readonly');
            const getAll = tx.objectStore('locks').getAll();
            getAll.onsuccess = () => {
              idbRecords.push(...(Array.isArray(getAll.result) ? getAll.result : []));
            };
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => {
              db.close();
              resolve();
            };
          } catch {
            db.close();
            resolve();
          }
        };
        req.onerror = () => resolve();
      });
    }
    return { ls, ss, idbRecords };
  });

  if (storageSnapshot.ls.length !== 0) {
    throw new Error(
      `Expected empty localStorage, found keys: ${storageSnapshot.ls.map(([k]) => k).join(', ')}`,
    );
  }
  if (storageSnapshot.ss.length !== 0) {
    throw new Error(
      `Expected empty sessionStorage, found keys: ${storageSnapshot.ss.map(([k]) => k).join(', ')}`,
    );
  }
  for (const record of storageSnapshot.idbRecords) {
    const serialized = JSON.stringify(record);
    if (
      serialized.includes('eyJ') ||
      serialized.toLowerCase().includes('accesstoken') ||
      serialized.toLowerCase().includes('refreshtoken') ||
      serialized.toLowerCase().includes('csrf')
    ) {
      throw new Error('Unexpected token-like data found in IndexedDB coordination store');
    }
  }
}
