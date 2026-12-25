/**
 * Cross-tab refresh coordination (OD-12 / R-11).
 *
 * - Primary: Web Locks API (`navigator.locks.request`) exclusive mutex.
 * - Fallback: IndexedDB transactional lock/lease storing coordination metadata ONLY
 *   (`{ lockId, ownerTabId, leaseExpiresAt }` — ZERO tokens ever persisted).
 * - BroadcastChannel is used ONLY for wake/invalidation notifications (NEVER as a lock,
 *   and NEVER carrying bearer tokens).
 *
 * Each tab executes its own serialized `POST /auth/refresh` against the latest shared
 * `HttpOnly` cookie and keeps the returned access JWT strictly in its own memory.
 */

const LOCK_NAME = 'storefront-auth-refresh';
const IDB_NAME = 'storefront-auth-coord';
const IDB_STORE = 'locks';
const IDB_VERSION = 1;
const DEFAULT_LEASE_MS = 10_000;
const DEFAULT_WAIT_MS = 15_000;

interface LeaseRecord {
  lockId: string;
  leaseToken: string;
  leaseExpiresAt: number;
}

const TAB_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab_${Math.random().toString(36).slice(2)}`;

function createNotificationChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel('storefront-auth-notify');
  } catch {
    return null;
  }
}

function notifyLockReleased(): void {
  const ch = createNotificationChannel();
  if (!ch) return;
  try {
    ch.postMessage({ type: 'refresh-released', at: Date.now() });
  } finally {
    ch.close();
  }
}

function waitForNotificationOrTimeout(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const ch = createNotificationChannel();
    const timer = setTimeout(() => {
      ch?.close();
      resolve();
    }, ms);
    if (ch) {
      ch.onmessage = () => {
        clearTimeout(timer);
        ch.close();
        resolve();
      };
    }
  });
}

function openCoordDb(timeoutMs = 3000): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Timed out opening coordination IndexedDB'));
      }
    }, timeoutMs);
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'lockId' });
      }
    };
    req.onsuccess = () => {
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(req.result);
    };
    req.onblocked = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('Coordination IndexedDB upgrade blocked'));
      }
    };
    req.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(req.error ?? new Error('Failed to open coordination IndexedDB'));
      }
    };
  });
}

async function tryAcquireIdbLease(leaseToken: string, leaseMs: number): Promise<boolean> {
  const db = await openCoordDb();
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const getReq = store.get(LOCK_NAME);
      let acquired = false;

      getReq.onsuccess = () => {
        const existing = getReq.result as LeaseRecord | undefined;
        const now = Date.now();
        if (!existing || existing.leaseExpiresAt <= now) {
          const next: LeaseRecord = {
            lockId: LOCK_NAME,
            leaseToken,
            leaseExpiresAt: now + leaseMs,
          };
          store.put(next);
          acquired = true;
        }
      };
      getReq.onerror = () => reject(getReq.error ?? new Error('IndexedDB lease read failed'));
      tx.oncomplete = () => resolve(acquired);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB lease transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB lease transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function releaseIdbLease(leaseToken: string): Promise<void> {
  const db = await openCoordDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const getReq = store.get(LOCK_NAME);
      getReq.onsuccess = () => {
        const existing = getReq.result as LeaseRecord | undefined;
        if (existing && existing.leaseToken === leaseToken) {
          store.delete(LOCK_NAME);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB release failed'));
    });
  } finally {
    db.close();
  }
}

export async function runWithIndexedDbLease<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  options: { leaseMs?: number; maxWaitMs?: number } = {},
): Promise<T> {
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_WAIT_MS;
  const deadline = Date.now() + maxWaitMs;
  const leaseToken =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${TAB_ID}_${Math.random().toString(36).slice(2)}`;

  while (Date.now() < deadline) {
    const acquired = await tryAcquireIdbLease(leaseToken, leaseMs);
    if (acquired) {
      const controller = new AbortController();
      // Abort work before the lease expires so a slow request cannot outlive exclusivity.
      const abortAfterMs = Math.max(50, Math.min(leaseMs - 50, leaseMs - 500));
      const leaseGuard = setTimeout(() => controller.abort(), abortAfterMs);
      try {
        return await fn(controller.signal);
      } finally {
        clearTimeout(leaseGuard);
        try {
          await releaseIdbLease(leaseToken);
        } catch {
          // Never mask fn() result/error on transient IDB release failures; lease expires automatically.
        } finally {
          notifyLockReleased();
        }
      }
    }
    const waitMs = Math.min(
      250 + Math.floor(Math.random() * 150),
      Math.max(25, deadline - Date.now()),
    );
    await waitForNotificationOrTimeout(waitMs);
  }

  throw new Error('Timed out waiting for cross-tab session refresh lock.');
}

export async function withCrossTabRefreshLock<T>(
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  // Primary: native Web Locks API exclusive mutex.
  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request(LOCK_NAME, { mode: 'exclusive' }, async () => {
      const controller = new AbortController();
      try {
        return await fn(controller.signal);
      } finally {
        notifyLockReleased();
      }
    });
  }

  // Fallback: IndexedDB transactional lock/lease (metadata only, zero tokens).
  if (typeof indexedDB !== 'undefined') {
    return runWithIndexedDbLease(fn);
  }

  // Non-browser / restricted test runner without Web Locks or IndexedDB: run directly.
  const controller = new AbortController();
  return fn(controller.signal);
}
