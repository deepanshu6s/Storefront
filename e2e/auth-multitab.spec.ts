import { expect, test } from '@playwright/test';
import {
  assertNoTokensInBrowserStorage,
  createE2eDbClient,
  E2E_ORIGIN,
  loginViaUi,
  seedUserWithRoles,
} from './helpers';

test.describe('Multi-tab authentication, Web Locks, IndexedDB fallback & replay protection', () => {
  test('two tabs share session cleanly via Web Locks with zero false replay and zero stored tokens', async ({
    browser,
  }) => {
    const db = createE2eDbClient();
    await db.connect();
    const user = await seedUserWithRoles(db, ['CUSTOMER'], 'multitab');
    const context = await browser.newContext();
    try {
      const broadcastMessages: unknown[] = [];
      await context.addInitScript(() => {
        const OriginalBC = window.BroadcastChannel;
        if (!OriginalBC) return;
        const win = window as unknown as { __sfBroadcasts: unknown[] };
        win.__sfBroadcasts = [];
        window.BroadcastChannel = class extends OriginalBC {
          override postMessage(message: unknown) {
            win.__sfBroadcasts.push(message);
            super.postMessage(message);
          }
        };
      });

      const tab1 = await context.newPage();
      await loginViaUi(tab1, user.email, user.password);
      await expect(tab1.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      const tab2 = await context.newPage();
      await tab2.goto('/me');
      await expect(tab2.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      // Trigger simultaneous reloads (both tabs hit POST /auth/refresh concurrently under Web Locks).
      await Promise.all([tab1.reload(), tab2.reload()]);
      await expect(tab1.getByRole('heading', { name: 'Your Profile' })).toBeVisible();
      await expect(tab2.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      // Verify zero bearer/refresh tokens persisted anywhere in browser storage or BroadcastChannel.
      await assertNoTokensInBrowserStorage(tab1);
      await assertNoTokensInBrowserStorage(tab2);

      const msgs1 = await tab1.evaluate(
        () => (window as unknown as { __sfBroadcasts?: unknown[] }).__sfBroadcasts ?? [],
      );
      const msgs2 = await tab2.evaluate(
        () => (window as unknown as { __sfBroadcasts?: unknown[] }).__sfBroadcasts ?? [],
      );
      broadcastMessages.push(...msgs1, ...msgs2);
      for (const msg of broadcastMessages) {
        const text = JSON.stringify(msg);
        expect(text).not.toContain('eyJ');
        expect(text.toLowerCase()).not.toContain('accesstoken');
        expect(text.toLowerCase()).not.toContain('refreshtoken');
      }

      // Verify zero false REFRESH_TOKEN_REUSE_DETECTED audit events.
      const reuseRes = await db.query<{ count: string }>(
        `SELECT COUNT(*)::BIGINT AS count FROM audit_logs
         WHERE actor_id = $1 AND action = 'REFRESH_TOKEN_REUSE_DETECTED'`,
        [user.id],
      );
      expect(Number(reuseRes.rows[0]?.count ?? '0')).toBe(0);
    } finally {
      await context.close();
      await db.end();
    }
  });

  test('IndexedDB fallback serializes concurrent refresh and recovers stale expired lease', async ({
    browser,
  }) => {
    const db = createE2eDbClient();
    await db.connect();
    const user = await seedUserWithRoles(db, ['CUSTOMER'], 'idb');
    const context = await browser.newContext();
    try {
      // Force the IndexedDB lease fallback by disabling navigator.locks in both tabs.
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
      });

      const tab1 = await context.newPage();
      await loginViaUi(tab1, user.email, user.password);

      // Seed a stale expired lease in IndexedDB to prove stale-lease recovery & fenced ownership.
      await tab1.evaluate(async () => {
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('storefront-auth-coord', 1);
          req.onupgradeneeded = () => {
            const dbInstance = req.result;
            if (!dbInstance.objectStoreNames.contains('locks')) {
              dbInstance.createObjectStore('locks', { keyPath: 'lockId' });
            }
          };
          req.onsuccess = () => {
            const dbInstance = req.result;
            const tx = dbInstance.transaction('locks', 'readwrite');
            tx.objectStore('locks').put({
              lockId: 'storefront-auth-refresh',
              leaseToken: 'stale-dead-tab-lease',
              leaseExpiresAt: Date.now() - 10_000,
            });
            tx.oncomplete = () => {
              dbInstance.close();
              resolve();
            };
            tx.onerror = () => {
              dbInstance.close();
              reject(tx.error);
            };
          };
          req.onerror = () => reject(req.error);
        });
      });

      const tab2 = await context.newPage();
      await Promise.all([tab1.reload(), tab2.goto('/me')]);

      await expect(tab1.getByRole('heading', { name: 'Your Profile' })).toBeVisible();
      await expect(tab2.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      await assertNoTokensInBrowserStorage(tab1);
      await assertNoTokensInBrowserStorage(tab2);

      // Zero false replay events during IndexedDB concurrent refresh.
      const reuseRes = await db.query<{ count: string }>(
        `SELECT COUNT(*)::BIGINT AS count FROM audit_logs
         WHERE actor_id = $1 AND action = 'REFRESH_TOKEN_REUSE_DETECTED'`,
        [user.id],
      );
      expect(Number(reuseRes.rows[0]?.count ?? '0')).toBe(0);
    } finally {
      await context.close();
      await db.end();
    }
  });

  test('logout, logout-all, network abort during refresh, and closing a tab behave safely', async ({
    browser,
  }) => {
    const db = createE2eDbClient();
    await db.connect();
    const user = await seedUserWithRoles(db, ['CUSTOMER'], 'logout');
    const context = await browser.newContext();
    try {
      const tab1 = await context.newPage();
      await loginViaUi(tab1, user.email, user.password);

      const tab2 = await context.newPage();
      await tab2.goto('/me');
      await expect(tab2.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      // Close tab2 while tab1 continues operating normally.
      await tab2.close();
      await tab1.reload();
      await expect(tab1.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      // Network failure during refresh clears in-memory session safely without crashing.
      const netTab = await context.newPage();
      await netTab.route('**/api/v1/auth/refresh', (route) => route.abort('failed'));
      await netTab.goto('/me');
      await netTab.waitForURL('**/login');
      await expect(netTab.getByRole('heading', { name: 'Sign in to StoreFront' })).toBeVisible();
      await netTab.unroute('**/api/v1/auth/refresh');
      await netTab.close();

      // Logout-all revokes all active refresh families cleanly.
      await tab1.goto('/me/sessions');
      await tab1.getByRole('button', { name: 'Sign out all devices' }).click();
      await tab1.waitForURL('**/login');

      const tab3 = await context.newPage();
      await tab3.goto('/me');
      await tab3.waitForURL('**/login');

      const reuseRes = await db.query<{ count: string }>(
        `SELECT COUNT(*)::BIGINT AS count FROM audit_logs
         WHERE actor_id = $1 AND action = 'REFRESH_TOKEN_REUSE_DETECTED'`,
        [user.id],
      );
      expect(Number(reuseRes.rows[0]?.count ?? '0')).toBe(0);
    } finally {
      await context.close();
      await db.end();
    }
  });

  test('server-side genuine refresh-token replay still revokes family and logs audit event', async ({
    browser,
    request,
  }) => {
    const db = createE2eDbClient();
    await db.connect();
    const user = await seedUserWithRoles(db, ['CUSTOMER'], 'replay');
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await loginViaUi(page, user.email, user.password);

      // Snapshot the initial refresh + CSRF cookies before rotating.
      const oldCookies = await context.cookies(E2E_ORIGIN);
      const oldCookieHeader = oldCookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const oldCsrf = oldCookies.find((c) => c.name === 'sf_csrf')?.value ?? '';
      expect(oldCsrf.length).toBeGreaterThan(10);

      // Rotate the cookie legitimately via browser reload.
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Your Profile' })).toBeVisible();

      // Replay the OLD rotated token directly against the backend.
      const replayRes = await request.post(`${E2E_ORIGIN}/api/v1/auth/refresh`, {
        headers: {
          Origin: E2E_ORIGIN,
          Cookie: oldCookieHeader,
          'X-CSRF-Token': decodeURIComponent(oldCsrf),
        },
      });
      expect(replayRes.status()).toBe(401);
      const body = (await replayRes.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe('REFRESH_TOKEN_REUSED');

      // Family is now revoked — browser reload drops to /login.
      await page.reload();
      await page.waitForURL('**/login');

      const reuseRes = await db.query<{ count: string }>(
        `SELECT COUNT(*)::BIGINT AS count FROM audit_logs
         WHERE actor_id = $1 AND action = 'REFRESH_TOKEN_REUSE_DETECTED'`,
        [user.id],
      );
      expect(Number(reuseRes.rows[0]?.count ?? '0')).toBe(1);
    } finally {
      await context.close();
      await db.end();
    }
  });
});
