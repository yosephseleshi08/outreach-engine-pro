/**
 * Persistent IndexedDB Storage for Lead Mockup Screenshots
 * Provides robust offline-first image persistence that doesn't breach the 5MB localStorage quota.
 */

const DB_NAME = 'OutreachPro_MediaVault';
const DB_VERSION = 2;
const STORE_NAME = 'mockup_images';
const LEADS_BACKUP_STORE = 'channel_leads_backup';

let cachedDbPromise: Promise<IDBDatabase> | null = null;
let persistRequested = false;

/**
 * Requests browser persistent storage permission so Safari/iOS/Chromium
 * won't auto-evict IndexedDB and localStorage after 7 days or under disk pressure.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  if (persistRequested) return true;
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return false;
  }
  persistRequested = true;
  try {
    const alreadyPersisted = await navigator.storage.persisted?.();
    if (alreadyPersisted) return true;
    return await navigator.storage.persist();
  } catch (err) {
    console.warn('Could not request persistent storage:', err);
    return false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (cachedDbPromise) {
    return cachedDbPromise;
  }

  cachedDbPromise = new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      cachedDbPromise = null;
      reject(new Error('IndexedDB is not supported in this environment'));
      return;
    }

    const timer = setTimeout(() => {
      if (cachedDbPromise) {
        cachedDbPromise = null;
        reject(new Error('IndexedDB open timed out'));
      }
    }, 8000);

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(LEADS_BACKUP_STORE)) {
        db.createObjectStore(LEADS_BACKUP_STORE);
      }
    };

    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      db.onclose = () => {
        cachedDbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      clearTimeout(timer);
      cachedDbPromise = null;
      reject(request.error || new Error('Failed to open IndexedDB'));
    };

    request.onblocked = () => {
      console.warn('IndexedDB open blocked by another tab.');
    };
  });

  return cachedDbPromise;
}

/**
 * Save an image (dataURL string) to IndexedDB by key, waiting for full transaction commit.
 */
export async function saveMockupImage(key: string, dataUrl: string): Promise<boolean> {
  if (!key || !dataUrl || !dataUrl.trim()) return false;
  try {
    const db = await openDatabase();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(dataUrl, key);

      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('Transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } catch (err) {
    console.error(`Failed to save mockup to IndexedDB for key "${key}":`, err);
    return false;
  }
}

/**
 * Saves multiple evidence images in a single atomic IndexedDB transaction.
 */
export async function saveMockupImagesBatch(
  entries: Array<{ key: string; dataUrl: string }>
): Promise<boolean> {
  const validEntries = entries.filter(
    (entry) => Boolean(entry.key) && Boolean(entry.dataUrl && entry.dataUrl.trim())
  );
  if (validEntries.length === 0) return true;

  try {
    const db = await openDatabase();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const entry of validEntries) {
        store.put(entry.dataUrl, entry.key);
      }

      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('Batch transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Batch transaction aborted'));
    });
  } catch (err) {
    console.error('Failed to batch-save evidence images to IndexedDB:', err);
    return false;
  }
}

/**
 * Retrieve an image from IndexedDB by key
 */
export async function getMockupImage(key: string): Promise<string | null> {
  if (!key) return null;
  try {
    const db = await openDatabase();
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(key);

      request.onsuccess = () => {
        const val = request.result;
        if (typeof val === 'string' && val.trim().length > 0) {
          resolve(val);
        } else {
          resolve(null);
        }
      };

      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn(`Failed to read mockup from IndexedDB for key "${key}":`, err);
    try {
      return sessionStorage.getItem(`mockup_${key}`);
    } catch (_e) {
      return null;
    }
  }
}

export async function listMockupImageKeys(): Promise<string[]> {
  try {
    const db = await openDatabase();
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const keysRequest = store.getAllKeys();

      keysRequest.onsuccess = () => {
        const keys = keysRequest.result || [];
        resolve(keys.filter((k): k is string => typeof k === 'string'));
      };
      keysRequest.onerror = () => reject(keysRequest.error);
    });
  } catch (err) {
    console.warn('Failed to list IndexedDB image keys:', err);
    return [];
  }
}

/**
 * Recovery fallback: finds an image in IndexedDB even if its lead ID or channel changed
 * (e.g. after drag-and-drop reorder, numeric ID move, delete resequencing, or Backstage restore).
 */
export async function findMockupImageByImageId(
  imageId: string,
  preloadedKeys?: string[]
): Promise<{ key: string; dataUrl: string } | null> {
  if (!imageId) return null;
  const suffix = `_${imageId}`;
  try {
    const keys = preloadedKeys ?? (await listMockupImageKeys());
    const matchedKey = keys.find((k) => k.endsWith(suffix));
    if (!matchedKey) return null;
    const dataUrl = await getMockupImage(matchedKey);
    if (dataUrl) {
      return { key: matchedKey, dataUrl };
    }
    return null;
  } catch (err) {
    console.warn(`Failed to scan IndexedDB for imageId "${imageId}":`, err);
    return null;
  }
}

/**
 * Delete an image from IndexedDB by key
 */
export async function deleteMockupImage(key: string): Promise<void> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.error(`Failed to delete mockup from IndexedDB for key "${key}":`, err);
    try {
      sessionStorage.removeItem(`mockup_${key}`);
    } catch (_e) {}
  }
}

/**
 * Generate a deterministic storage key for a lead's mockup
 */
export function getMockupStorageKey(channel: string, leadId: string): string {
  return `mockup_${channel.toLowerCase()}_${leadId}`;
}

export async function saveChannelLeadsToIdb<T = unknown>(
  channel: string,
  leads: T[]
): Promise<boolean> {
  try {
    const db = await openDatabase();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(LEADS_BACKUP_STORE, 'readwrite');
      const store = tx.objectStore(LEADS_BACKUP_STORE);
      store.put(
        { updatedAt: new Date().toISOString(), leads },
        `leads_${channel}`
      );
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('Channel backup transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Channel backup transaction aborted'));
    });
  } catch (err) {
    console.warn(`Failed to mirror ${channel} leads to IndexedDB:`, err);
    return false;
  }
}

export async function loadChannelLeadsFromIdb<T = unknown>(
  channel: string
): Promise<{ updatedAt: string; leads: T[] } | null> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(LEADS_BACKUP_STORE, 'readonly');
      const store = tx.objectStore(LEADS_BACKUP_STORE);
      const request = store.get(`leads_${channel}`);
      request.onsuccess = () => {
        const val = request.result;
        if (val && Array.isArray(val.leads)) {
          resolve({ updatedAt: val.updatedAt || '', leads: val.leads as T[] });
        } else {
          resolve(null);
        }
      };
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn(`Failed to read ${channel} leads backup from IndexedDB:`, err);
    return null;
  }
}

export async function saveInboxLeadsToIdb<T = unknown>(leads: T[]): Promise<void> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(LEADS_BACKUP_STORE, 'readwrite');
      const store = tx.objectStore(LEADS_BACKUP_STORE);
      store.put(
        { updatedAt: new Date().toISOString(), leads },
        'inbox_leads_v1'
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('Failed to mirror inbox leads to IndexedDB:', err);
  }
}

export async function loadInboxLeadsFromIdb<T = unknown>(): Promise<{ updatedAt: string; leads: T[] } | null> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(LEADS_BACKUP_STORE, 'readonly');
      const store = tx.objectStore(LEADS_BACKUP_STORE);
      const request = store.get('inbox_leads_v1');
      request.onsuccess = () => {
        const val = request.result;
        if (val && Array.isArray(val.leads)) {
          resolve({ updatedAt: val.updatedAt || '', leads: val.leads as T[] });
        } else {
          resolve(null);
        }
      };
      request.onerror = () => reject(request.error);
    });
  } catch (err) {
    console.warn('Failed to read inbox leads backup from IndexedDB:', err);
    return null;
  }
}
