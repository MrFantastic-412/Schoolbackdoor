import type { StoredIdentityRecord } from './types';

const DB_NAME = 'schoolbackdoor_identity';
const DB_VERSION = 1;
const STORE_NAME = 'identity';
const RECORD_KEY = 'current';

function openIdentityDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('This browser cannot store a secure device key (IndexedDB is not available).'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Unable to open secure key storage.'));
  });
}

export async function loadStoredIdentity(): Promise<StoredIdentityRecord | null> {
  const db = await openIdentityDb();
  try {
    return await new Promise<StoredIdentityRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      request.onsuccess = () => resolve((request.result as StoredIdentityRecord | undefined) || null);
      request.onerror = () => reject(request.error || new Error('Unable to read secure device key.'));
    });
  } finally {
    db.close();
  }
}

export async function saveStoredIdentity(record: StoredIdentityRecord): Promise<void> {
  const db = await openIdentityDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Unable to save secure device key.'));
      tx.onabort = () => reject(tx.error || new Error('Unable to save secure device key.'));
    });
  } finally {
    db.close();
  }
}

export async function clearStoredIdentity(): Promise<void> {
  const db = await openIdentityDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Unable to clear secure device key.'));
      tx.onabort = () => reject(tx.error || new Error('Unable to clear secure device key.'));
    });
  } finally {
    db.close();
  }
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Storage persistence is best-effort and may be unavailable.
  }
  return false;
}
