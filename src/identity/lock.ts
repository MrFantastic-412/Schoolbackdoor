const LOCK_NAME = 'schoolbackdoor_identity_create_v1';
const FALLBACK_LOCK_KEY = 'sb_identity_create_lock_v1';
const LEASE_MS = 30_000;
const WAIT_MS = 50;
const RENEW_MS = 10_000;

interface Lease {
  owner?: string;
  expiresAt?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readLease(): Lease | null {
  try {
    const raw = localStorage.getItem(FALLBACK_LOCK_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Lease | null;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function writeLease(owner: string): boolean {
  try {
    localStorage.setItem(FALLBACK_LOCK_KEY, JSON.stringify({ owner, expiresAt: Date.now() + LEASE_MS }));
    return readLease()?.owner === owner;
  } catch {
    // Without localStorage there is no cross-tab lease to contend for.
    return true;
  }
}

async function withStorageLock<T>(task: () => Promise<T>): Promise<T> {
  const owner = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const deadline = Date.now() + LEASE_MS;
  let acquired = false;

  while (!acquired) {
    const held = readLease();
    if (!held || !held.expiresAt || held.expiresAt < Date.now()) {
      acquired = writeLease(owner);
    }
    if (!acquired) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for the identity lock.');
      await sleep(WAIT_MS);
    }
  }

  const renew = setInterval(() => {
    if (readLease()?.owner === owner) writeLease(owner);
  }, RENEW_MS);

  try {
    return await task();
  } finally {
    clearInterval(renew);
    try {
      if (readLease()?.owner === owner) localStorage.removeItem(FALLBACK_LOCK_KEY);
    } catch {
      // ignore storage failures
    }
  }
}

/**
 * Serializes first-run identity creation across tabs so two tabs cannot each
 * generate and bootstrap a different identity. Uses the Web Locks API when
 * available, with a localStorage lease fallback.
 */
export async function withIdentityLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(LOCK_NAME, () => task());
  }
  return withStorageLock(task);
}
