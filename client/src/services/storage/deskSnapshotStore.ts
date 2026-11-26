import type { INodeDB } from "@shared/types/INodeDB";
import type { DeskSnapshot } from "../../features/core/interfaces";
import { LEGACY_STORAGE_KEYS, getScopedDeskId } from "./storageKeys";

export interface PendingMutations {
  nodes: INodeDB[];
  deletedIds: string[];
  updatedAt?: number;
}

export interface QuarantinedNodeEntry {
  deskId: string;
  node: INodeDB;
  error: string;
  quarantinedAt: number;
}

const SYNC_BACKUP_PREFIX = "anodes_pending_backup_";
const QUARANTINE_PREFIX = "anodes_quarantine_";
const MAX_QUARANTINE_ITEMS = 50;

interface StoredSnapshotRecord {
  deskId: string;
  snapshot: DeskSnapshot;
  updatedAt: number;
}

interface StoredMutationsRecord {
  deskId: string;
  nodes: INodeDB[];
  deletedIds: string[];
  updatedAt: number;
}

const DB_NAME = "anodes_storage";
const DB_VERSION = 2;
const STORE_NAME = "desk_snapshots";
const MUTATIONS_STORE_NAME = "pending_mutations";
const MAX_SNAPSHOTS = 50;
const MAX_MEMORY_FALLBACK = 20;

async function withStorageLock<T>(
  lockKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (
    typeof navigator !== "undefined" &&
    "locks" in navigator &&
    typeof navigator.locks?.request === "function"
  ) {
    return navigator.locks.request(`anodes_storage_${lockKey}`, async () => {
      return fn();
    });
  }
  return fn();
}

class DeskSnapshotStore {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryFallback = new Map<string, DeskSnapshot>();
  private mutationsFallback = new Map<string, PendingMutations>();
  private writeQueues = new Map<string, Promise<void>>();

  private enqueueWrite<T>(deskId: string, task: () => Promise<T>): Promise<T> {
    const key = getScopedDeskId(deskId);
    const prev = this.writeQueues.get(key) ?? Promise.resolve();
    let resolveRes!: (v: T) => void;
    let rejectRes!: (e: any) => void;
    const taskPromise = new Promise<T>((res, rej) => {
      resolveRes = res;
      rejectRes = rej;
    });

    const next = prev
      .catch(() => {})
      .then(async () => {
        try {
          const res = await withStorageLock(key, () => task());
          resolveRes(res);
        } catch (e) {
          rejectRes(e);
        }
      });

    this.writeQueues.set(key, next);
    next.finally(() => {
      if (this.writeQueues.get(key) === next) {
        this.writeQueues.delete(key);
      }
    });

    return taskPromise;
  }

  private setMemoryFallback(key: string, snapshot: DeskSnapshot): void {
    if (this.memoryFallback.size >= MAX_MEMORY_FALLBACK) {
      const oldestKey = this.memoryFallback.keys().next().value;
      if (oldestKey) this.memoryFallback.delete(oldestKey);
    }
    this.memoryFallback.set(key, snapshot);
  }

  private getDB(): Promise<IDBDatabase | null> {
    if (typeof window === "undefined" || typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: "deskId" });
            store.createIndex("updatedAt", "updatedAt");
          }
          if (!db.objectStoreNames.contains(MUTATIONS_STORE_NAME)) {
            db.createObjectStore(MUTATIONS_STORE_NAME, { keyPath: "deskId" });
          }
        };
        req.onblocked = () => {
          console.warn("[DeskSnapshotStore] Открытие IndexedDB заблокировано");
          this.dbPromise = null;
          resolve(null);
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          console.warn("[DeskSnapshotStore] Ошибка открытия IndexedDB, используется fallback:", req.error);
          this.dbPromise = null;
          resolve(null);
        };
      } catch (err) {
        console.warn("[DeskSnapshotStore] IndexedDB недоступен:", err);
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  async getSnapshot(deskId: string): Promise<DeskSnapshot | null> {
    const key = getScopedDeskId(deskId);
    const db = await this.getDB();
    if (!db) {
      if (this.memoryFallback.has(key)) {
        return this.memoryFallback.get(key) ?? null;
      }
      if (key !== deskId && this.memoryFallback.has(deskId)) {
        return this.memoryFallback.get(deskId) ?? null;
      }
      return this.readAndMigrateLegacy(deskId);
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(key);

        req.onsuccess = () => {
          const record = req.result as StoredSnapshotRecord | undefined;
          if (record && record.snapshot) {
            resolve(record.snapshot);
          } else if (key !== deskId) {
            const legacyReq = store.get(deskId);
            legacyReq.onsuccess = () => {
              const legRecord = legacyReq.result as StoredSnapshotRecord | undefined;
              if (legRecord && legRecord.snapshot) {
                resolve(legRecord.snapshot);
              } else {
                resolve(this.readAndMigrateLegacy(deskId));
              }
            };
            legacyReq.onerror = () => resolve(this.readAndMigrateLegacy(deskId));
          } else {
            resolve(this.readAndMigrateLegacy(deskId));
          }
        };

        req.onerror = () => {
          resolve(this.readAndMigrateLegacy(deskId));
        };
        tx.onabort = () => {
          resolve(this.readAndMigrateLegacy(deskId));
        };
      } catch {
        resolve(this.readAndMigrateLegacy(deskId));
      }
    });
  }

  async setSnapshot(deskId: string, snapshot: DeskSnapshot): Promise<void> {
    return this.enqueueWrite(deskId, () => this.writeSnapshotToDB(deskId, snapshot));
  }

  private async writeSnapshotToDB(deskId: string, snapshot: DeskSnapshot): Promise<void> {
    const key = getScopedDeskId(deskId);
    this.removeLegacyKey(deskId);

    const db = await this.getDB();
    if (!db) {
      this.setMemoryFallback(key, snapshot);
      return;
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const record: StoredSnapshotRecord = {
          deskId: key,
          snapshot,
          updatedAt: Date.now(),
        };
        store.put(record);

        tx.oncomplete = () => {
          this.memoryFallback.delete(key);
          this.pruneOldSnapshots(db);
          resolve();
        };
        const handleFailure = (err?: any) => {
          if (err?.name === "QuotaExceededError") {
            this.pruneOldSnapshots(db, true);
          }
          this.setMemoryFallback(key, snapshot);
          resolve();
        };
        tx.onerror = (e) => handleFailure(tx.error || (e.target as any)?.error);
        tx.onabort = () => handleFailure(tx.error);
      } catch {
        this.setMemoryFallback(key, snapshot);
        resolve();
      }
    });
  }

  async deleteSnapshot(deskId: string): Promise<void> {
    const key = getScopedDeskId(deskId);
    this.memoryFallback.delete(key);
    this.memoryFallback.delete(deskId);
    this.removeLegacyKey(deskId);

    const db = await this.getDB();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        store.delete(key);
        if (key !== deskId) store.delete(deskId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clearSnapshots(): Promise<void> {
    this.memoryFallback.clear();
    this.mutationsFallback.clear();
    const db = await this.getDB();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const stores = db.objectStoreNames.contains(MUTATIONS_STORE_NAME)
          ? [STORE_NAME, MUTATIONS_STORE_NAME]
          : [STORE_NAME];
        const tx = db.transaction(stores, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        if (stores.includes(MUTATIONS_STORE_NAME)) {
          tx.objectStore(MUTATIONS_STORE_NAME).clear();
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async savePendingMutations(
    deskId: string,
    nodes: INodeDB[],
    deletedIds: string[],
  ): Promise<void> {
    return this.enqueueWrite(deskId, () =>
      this.writePendingMutationsToDB(deskId, nodes, deletedIds),
    );
  }

  private async writePendingMutationsToDB(
    deskId: string,
    nodes: INodeDB[],
    deletedIds: string[],
  ): Promise<void> {
    const key = getScopedDeskId(deskId);
    const isEmpty = nodes.length === 0 && deletedIds.length === 0;
    if (isEmpty) {
      this.mutationsFallback.delete(key);
      if (key !== deskId) this.mutationsFallback.delete(deskId);
    } else {
      this.mutationsFallback.set(key, { nodes, deletedIds, updatedAt: Date.now() });
    }

    const db = await this.getDB();
    if (!db || !db.objectStoreNames.contains(MUTATIONS_STORE_NAME)) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(MUTATIONS_STORE_NAME, "readwrite");
        const store = tx.objectStore(MUTATIONS_STORE_NAME);
        if (isEmpty) {
          store.delete(key);
          if (key !== deskId) store.delete(deskId);
        } else {
          const record: StoredMutationsRecord = {
            deskId: key,
            nodes,
            deletedIds,
            updatedAt: Date.now(),
          };
          store.put(record);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getPendingMutations(deskId: string): Promise<PendingMutations | null> {
    const key = getScopedDeskId(deskId);
    const db = await this.getDB();
    if (!db || !db.objectStoreNames.contains(MUTATIONS_STORE_NAME)) {
      return this.mutationsFallback.get(key) ?? (key !== deskId ? this.mutationsFallback.get(deskId) ?? null : null);
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(MUTATIONS_STORE_NAME, "readonly");
        const store = tx.objectStore(MUTATIONS_STORE_NAME);
        const req = store.get(key);

        req.onsuccess = () => {
          const record = req.result as StoredMutationsRecord | undefined;
          if (
            record &&
            ((Array.isArray(record.nodes) && record.nodes.length > 0) ||
              (Array.isArray(record.deletedIds) && record.deletedIds.length > 0))
          ) {
            resolve({
              nodes: record.nodes ?? [],
              deletedIds: record.deletedIds ?? [],
              updatedAt: record.updatedAt,
            });
          } else if (key !== deskId) {
            const legReq = store.get(deskId);
            legReq.onsuccess = () => {
              const legRecord = legReq.result as StoredMutationsRecord | undefined;
              if (
                legRecord &&
                ((Array.isArray(legRecord.nodes) && legRecord.nodes.length > 0) ||
                  (Array.isArray(legRecord.deletedIds) && legRecord.deletedIds.length > 0))
              ) {
                resolve({
                  nodes: legRecord.nodes ?? [],
                  deletedIds: legRecord.deletedIds ?? [],
                  updatedAt: legRecord.updatedAt,
                });
              } else {
                resolve(this.mutationsFallback.get(key) ?? this.mutationsFallback.get(deskId) ?? null);
              }
            };
            legReq.onerror = () => resolve(this.mutationsFallback.get(key) ?? null);
          } else {
            resolve(this.mutationsFallback.get(key) ?? null);
          }
        };

        req.onerror = () => {
          resolve(this.mutationsFallback.get(key) ?? null);
        };
        tx.onabort = () => {
          resolve(this.mutationsFallback.get(key) ?? null);
        };
      } catch {
        resolve(this.mutationsFallback.get(key) ?? null);
      }
    });
  }

  private readAndMigrateLegacy(deskId: string): DeskSnapshot | null {
    if (typeof localStorage === "undefined") return null;
    const legacyKey = `${LEGACY_STORAGE_KEYS.CACHE_PREFIX}${deskId}`;
    try {
      const raw = localStorage.getItem(legacyKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as DeskSnapshot;
      if (parsed && Array.isArray(parsed.nodes)) {
        void this.setSnapshot(deskId, parsed);
        localStorage.removeItem(legacyKey);
        return parsed;
      }
    } catch {}
    return null;
  }

  private removeLegacyKey(deskId: string): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.removeItem(`${LEGACY_STORAGE_KEYS.CACHE_PREFIX}${deskId}`);
    } catch {}
  }

  private pruneOldSnapshots(db: IDBDatabase, aggressive = false): void {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const countReq = store.count();

      countReq.onsuccess = () => {
        const count = countReq.result;
        const targetLimit = aggressive ? Math.max(10, Math.floor(MAX_SNAPSHOTS / 2)) : MAX_SNAPSHOTS;
        if (count <= targetLimit) return;

        const toDeleteCount = count - targetLimit;
        const index = store.index("updatedAt");
        const cursorReq = index.openCursor();
        let deleted = 0;

        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor && deleted < toDeleteCount) {
            cursor.delete();
            deleted++;
            cursor.continue();
          }
        };
      };
    } catch {}
  }
}

export const deskSnapshotStore = new DeskSnapshotStore();

export const savePendingMutations = (
  deskId: string,
  nodes: INodeDB[],
  deletedIds: string[],
): Promise<void> => deskSnapshotStore.savePendingMutations(deskId, nodes, deletedIds);

export const getPendingMutations = (
  deskId: string,
): Promise<PendingMutations | null> => deskSnapshotStore.getPendingMutations(deskId);

const quarantineMemoryFallback = new Map<string, QuarantinedNodeEntry[]>();

export function savePendingMutationsSyncBackup(
  deskId: string,
  nodes: INodeDB[],
  deletedIds: string[],
): void {
  if (typeof localStorage === "undefined") return;
  const key = `${SYNC_BACKUP_PREFIX}${getScopedDeskId(deskId)}`;
  try {
    if (nodes.length === 0 && deletedIds.length === 0) {
      localStorage.removeItem(key);
      const rawKey = `${SYNC_BACKUP_PREFIX}${deskId}`;
      if (rawKey !== key) localStorage.removeItem(rawKey);
      return;
    }
    const payload: PendingMutations = {
      nodes,
      deletedIds,
      updatedAt: Date.now(),
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch (err) {
    console.warn("[DeskSnapshotStore] Ошибка записи sync-бэкапа в localStorage:", err);
  }
}

export function getPendingMutationsSyncBackup(
  deskId: string,
): PendingMutations | null {
  if (typeof localStorage === "undefined") return null;
  const scopedKey = `${SYNC_BACKUP_PREFIX}${getScopedDeskId(deskId)}`;
  const rawKey = `${SYNC_BACKUP_PREFIX}${deskId}`;
  try {
    const raw =
      localStorage.getItem(scopedKey) ??
      (rawKey !== scopedKey ? localStorage.getItem(rawKey) : null);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingMutations;
    if (
      parsed &&
      ((Array.isArray(parsed.nodes) && parsed.nodes.length > 0) ||
        (Array.isArray(parsed.deletedIds) && parsed.deletedIds.length > 0))
    ) {
      return {
        nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
        deletedIds: Array.isArray(parsed.deletedIds) ? parsed.deletedIds : [],
        ...(typeof parsed.updatedAt === "number" ? { updatedAt: parsed.updatedAt } : {}),
      };
    }
  } catch {}
  return null;
}

export function clearPendingMutationsSyncBackup(deskId: string): void {
  if (typeof localStorage === "undefined") return;
  const scopedKey = `${SYNC_BACKUP_PREFIX}${getScopedDeskId(deskId)}`;
  const rawKey = `${SYNC_BACKUP_PREFIX}${deskId}`;
  try {
    localStorage.removeItem(scopedKey);
    if (rawKey !== scopedKey) localStorage.removeItem(rawKey);
  } catch {}
}

export function addQuarantinedNode(
  deskId: string,
  node: INodeDB,
  error: string,
): void {
  const scopedId = getScopedDeskId(deskId);
  const existing = getQuarantinedNodes(deskId);
  const filtered = node._id
    ? existing.filter((entry) => entry.node._id !== node._id)
    : existing;
  const next: QuarantinedNodeEntry[] = [
    ...filtered,
    {
      deskId,
      node,
      error,
      quarantinedAt: Date.now(),
    },
  ].slice(-MAX_QUARANTINE_ITEMS);

  quarantineMemoryFallback.set(scopedId, next);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(`${QUARANTINE_PREFIX}${scopedId}`, JSON.stringify(next));
    } catch {}
  }
}

export function getQuarantinedNodes(deskId: string): QuarantinedNodeEntry[] {
  const scopedId = getScopedDeskId(deskId);
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(`${QUARANTINE_PREFIX}${scopedId}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          quarantineMemoryFallback.set(scopedId, parsed);
          return parsed;
        }
      }
    } catch {}
  }
  return quarantineMemoryFallback.get(scopedId) ?? [];
}

export function clearQuarantinedNodes(deskId: string): void {
  const scopedId = getScopedDeskId(deskId);
  quarantineMemoryFallback.delete(scopedId);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(`${QUARANTINE_PREFIX}${scopedId}`);
    } catch {}
  }
}


