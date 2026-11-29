/**
 * IndexedDB-backed offline mutation queue for automatic cloud save.
 * Failed autosave requests are queued here so changes survive page reloads
 * and flush automatically with exponential backoff when connectivity returns.
 */

export interface QueuedMutation {
  key: string; // e.g. "workflow:<id>" or "workflow-settings:<id>" or "settings"
  workspaceId: string;
  method: 'PUT' | 'POST';
  url: string;
  body: unknown;
  updatedAt: string;
  attempts: number;
}

const DB_NAME = 'reconflow-autosave-v1';
const STORE_NAME = 'pending_mutations';

function openQueueDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function enqueueOfflineMutation(mutation: QueuedMutation): Promise<void> {
  const db = await openQueueDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(mutation);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function removeOfflineMutation(key: string): Promise<void> {
  const db = await openQueueDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function listOfflineMutations(workspaceId?: string): Promise<QueuedMutation[]> {
  const db = await openQueueDb();
  if (!db) return [];
  return new Promise<QueuedMutation[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const rows = (req.result as QueuedMutation[]) ?? [];
        resolve(workspaceId ? rows.filter((r) => r.workspaceId === workspaceId) : rows);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function clearOfflineMutations(): Promise<void> {
  const db = await openQueueDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
