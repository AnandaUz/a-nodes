import type { INodeDB } from "@shared/types/INodeDB";
import type { DeskSnapshot } from "../../features/core/interfaces";
import {
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  getScopedDeskId,
} from "./storageKeys";

function getCurrentUserId(): string | undefined {
  if (typeof localStorage === "undefined") return undefined;
  try {
    const raw =
      localStorage.getItem(STORAGE_KEYS.AUTH_USER) ??
      localStorage.getItem(LEGACY_STORAGE_KEYS.AUTH_USER);
    if (raw) {
      const u = JSON.parse(raw);
      return u?.id || u?._id || undefined;
    }
  } catch {}
  return undefined;
}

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

export interface PendingMutationEntry {
  storageKey: string;
  deskId: string;
  clientId: string;
  nodes: INodeDB[];
  deletedIds: string[];
  updatedAt?: number;
}

const SYNC_BACKUP_PREFIX = "anodes_pending_backup_";
const QUARANTINE_PREFIX = "anodes_quarantine_";
const MAX_QUARANTINE_ITEMS = 50;

interface StoredSnapshotRecord {
  deskId: string;
  snapshot: DeskSnapshot;
  updatedAt: number;
}

interface LegacyMutationsRecord {
  deskId: string;
  nodes: INodeDB[];
  deletedIds: string[];
  updatedAt: number;
}

interface StoredMutationsRecordV2 {
  storageKey: string;
  deskId: string;
  clientId: string;
  userId?: string;
  nodes: INodeDB[];
  deletedIds: string[];
  updatedAt: number;
}

const DB_NAME = "anodes_storage";
/**
 * Версии схемы:
 * 3 — два стора pending_mutations (legacy) и pending_mutations_v2;
 * 4 — единственный владелец pending_mutations_v2, legacy-стор мигрирован и удалён;
 * 5 — добавлен отдельный store node_bodies для лениво догружаемых полных текстов нод.
 */
const DB_VERSION = 5;
const STORE_NAME = "desk_snapshots";
const LEGACY_MUTATIONS_STORE_NAME = "pending_mutations";
const MUTATIONS_STORE_NAME_V2 = "pending_mutations_v2";
const NODE_BODIES_STORE_NAME = "node_bodies";
const MAX_SNAPSHOTS = 50;
const MAX_MEMORY_FALLBACK = 20;
const MAX_NODE_BODY_MEMORY_FALLBACK = 100;

export interface StoredNodeBodyRecord {
  nodeId: string;
  fullText: string;
  hash: string;
  v?: number | undefined;
  updatedAt: number;
}

let tabAliveLockRelease: (() => void) | null = null;

export function releaseTabAliveLock(): void {
  if (tabAliveLockRelease) {
    tabAliveLockRelease();
    tabAliveLockRelease = null;
  }
}

export function acquireTabAliveLock(clientId: string): void {
  if (
    typeof navigator === "undefined" ||
    !("locks" in navigator) ||
    typeof navigator.locks?.request !== "function"
  ) {
    return;
  }
  navigator.locks
    .request(`anodes_tab_alive_${clientId}`, () => {
      return new Promise<void>((resolve) => {
        tabAliveLockRelease = resolve;
      });
    })
    .catch(() => {});
}

export async function getAliveTabClientIds(): Promise<Set<string>> {
  const result = new Set<string>();
  if (
    typeof navigator === "undefined" ||
    !("locks" in navigator) ||
    typeof navigator.locks?.query !== "function"
  ) {
    return result;
  }
  try {
    const snapshot = await navigator.locks.query();
    const held = snapshot.held || [];
    const prefix = "anodes_tab_alive_";
    for (const lock of held) {
      if (lock.name && lock.name.startsWith(prefix)) {
        result.add(lock.name.slice(prefix.length));
      }
    }
  } catch {}
  return result;
}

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
  private nodeBodyFallback = new Map<string, StoredNodeBodyRecord>();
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
          const upgradeTx = req.transaction;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, {
              keyPath: "deskId",
            });
            store.createIndex("updatedAt", "updatedAt");
          }
          if (!db.objectStoreNames.contains(MUTATIONS_STORE_NAME_V2)) {
            const storeV2 = db.createObjectStore(MUTATIONS_STORE_NAME_V2, {
              keyPath: "storageKey",
            });
            storeV2.createIndex("deskId", "deskId");
            storeV2.createIndex("userId", "userId");
            storeV2.createIndex("updatedAt", "updatedAt");
          }
          if (!db.objectStoreNames.contains(NODE_BODIES_STORE_NAME)) {
            const bodyStore = db.createObjectStore(NODE_BODIES_STORE_NAME, {
              keyPath: "nodeId",
            });
            bodyStore.createIndex("updatedAt", "updatedAt");
            bodyStore.createIndex("hash", "hash");
          }
          // Миграция v3 → v4: переносим записи legacy-стора в v2 и удаляем его.
          if (db.objectStoreNames.contains(LEGACY_MUTATIONS_STORE_NAME)) {
            if (upgradeTx) {
              const legacyStore = upgradeTx.objectStore(
                LEGACY_MUTATIONS_STORE_NAME,
              );
              const v2Store = upgradeTx.objectStore(MUTATIONS_STORE_NAME_V2);
              const cursorReq = legacyStore.openCursor();
              cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (cursor) {
                  const rec = cursor.value as LegacyMutationsRecord;
                  if (
                    (rec.nodes?.length ?? 0) > 0 ||
                    (rec.deletedIds?.length ?? 0) > 0
                  ) {
                    const storageKey = `${rec.deskId}::legacy`;
                    v2Store.put({
                      storageKey,
                      deskId: rec.deskId,
                      clientId: "legacy",
                      nodes: rec.nodes || [],
                      deletedIds: rec.deletedIds || [],
                      updatedAt: rec.updatedAt ?? Date.now(),
                    } satisfies StoredMutationsRecordV2);
                  }
                  cursor.continue();
                } else {
                  db.deleteObjectStore(LEGACY_MUTATIONS_STORE_NAME);
                }
              };
            } else {
              db.deleteObjectStore(LEGACY_MUTATIONS_STORE_NAME);
            }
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
          console.warn(
            "[DeskSnapshotStore] Ошибка открытия IndexedDB, используется fallback:",
            req.error,
          );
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
              const legRecord = legacyReq.result as
                | StoredSnapshotRecord
                | undefined;
              if (legRecord && legRecord.snapshot) {
                resolve(legRecord.snapshot);
              } else {
                resolve(this.readAndMigrateLegacy(deskId));
              }
            };
            legacyReq.onerror = () =>
              resolve(this.readAndMigrateLegacy(deskId));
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
    return this.enqueueWrite(deskId, () =>
      this.writeSnapshotToDB(deskId, snapshot),
    );
  }

  private async writeSnapshotToDB(
    deskId: string,
    snapshot: DeskSnapshot,
  ): Promise<void> {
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
    this.nodeBodyFallback.clear();
    const db = await this.getDB();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const stores = [
          STORE_NAME,
          ...(db.objectStoreNames.contains(MUTATIONS_STORE_NAME_V2)
            ? [MUTATIONS_STORE_NAME_V2]
            : []),
          ...(db.objectStoreNames.contains(NODE_BODIES_STORE_NAME)
            ? [NODE_BODIES_STORE_NAME]
            : []),
        ];
        const tx = db.transaction(stores, "readwrite");
        for (const s of stores) {
          tx.objectStore(s).clear();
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
    clientId: string = "default",
  ): Promise<void> {
    return this.enqueueWrite(deskId, () =>
      this.writePendingMutationsToDB(deskId, nodes, deletedIds, clientId),
    );
  }

  private async writePendingMutationsToDB(
    deskId: string,
    nodes: INodeDB[],
    deletedIds: string[],
    clientId: string = "default",
  ): Promise<void> {
    const key = getScopedDeskId(deskId);
    const storageKey = `${key}::${clientId}`;
    const isEmpty = nodes.length === 0 && deletedIds.length === 0;

    if (isEmpty) {
      this.mutationsFallback.delete(storageKey);
      if (clientId === "default") {
        this.mutationsFallback.delete(key);
        if (key !== deskId) this.mutationsFallback.delete(deskId);
      }
    } else {
      this.mutationsFallback.set(storageKey, {
        nodes,
        deletedIds,
        updatedAt: Date.now(),
      });
    }

    const db = await this.getDB();
    if (!db) return;

    return new Promise((resolve) => {
      try {
        const storeNames = db.objectStoreNames.contains(MUTATIONS_STORE_NAME_V2)
          ? [MUTATIONS_STORE_NAME_V2]
          : [];
        if (storeNames.length === 0) return resolve();

        const tx = db.transaction(storeNames, "readwrite");
        const storeV2 = tx.objectStore(MUTATIONS_STORE_NAME_V2);
        if (isEmpty) {
          storeV2.delete(storageKey);
        } else {
          const userId = getCurrentUserId();
          const record: StoredMutationsRecordV2 = {
            storageKey,
            deskId: key,
            clientId,
            ...(userId ? { userId: String(userId) } : {}),
            nodes,
            deletedIds,
            updatedAt: Date.now(),
          };
          storeV2.put(record);
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getPendingMutations(
    deskId: string,
    options?: { excludeAliveOtherTabs?: boolean; currentClientId?: string },
  ): Promise<PendingMutations | null> {
    const key = getScopedDeskId(deskId);
    const db = await this.getDB();

    const aliveTabs = options?.excludeAliveOtherTabs
      ? await getAliveTabClientIds()
      : new Set<string>();

    const currentClientId = options?.currentClientId || "default";

    // 1. Попытка чтения из IndexedDB v2
    if (db && db.objectStoreNames.contains(MUTATIONS_STORE_NAME_V2)) {
      const records = await new Promise<StoredMutationsRecordV2[]>(
        (resolve) => {
          try {
            const tx = db.transaction(MUTATIONS_STORE_NAME_V2, "readonly");
            const store = tx.objectStore(MUTATIONS_STORE_NAME_V2);
            const index = store.index("deskId");
            const req = index.getAll(key);
            req.onsuccess = () =>
              resolve((req.result as StoredMutationsRecordV2[]) || []);
            req.onerror = () => resolve([]);
          } catch {
            resolve([]);
          }
        },
      );

      if (records.length > 0) {
        return this.resolveMergedMutations(
          deskId,
          this.mergeMutationRecords(
            records,
            key,
            currentClientId,
            aliveTabs,
            options?.excludeAliveOtherTabs,
          ),
          options?.currentClientId,
        );
      }
    }

    // 2. Fallback из memoryFallback
    const memoryRecords: StoredMutationsRecordV2[] = [];
    for (const [sKey, val] of this.mutationsFallback.entries()) {
      if (sKey.startsWith(`${key}::`)) {
        const clientId = sKey.slice(`${key}::`.length);
        memoryRecords.push({
          storageKey: sKey,
          deskId: key,
          clientId,
          nodes: val.nodes,
          deletedIds: val.deletedIds,
          updatedAt: val.updatedAt ?? Date.now(),
        });
      } else if (sKey === key || sKey === deskId) {
        memoryRecords.push({
          storageKey: `${key}::legacy`,
          deskId: key,
          clientId: "legacy",
          nodes: val.nodes,
          deletedIds: val.deletedIds,
          updatedAt: val.updatedAt ?? Date.now(),
        });
      }
    }

    if (memoryRecords.length > 0) {
      return this.resolveMergedMutations(
        deskId,
        this.mergeMutationRecords(
          memoryRecords,
          key,
          currentClientId,
          aliveTabs,
          options?.excludeAliveOtherTabs,
        ),
        options?.currentClientId,
      );
    }

    return null;
  }

  /**
   * Единственный владелец pendingMutations: если при чтении найдены осиротевшие
   * записи других клиентов, стор сам переносит их под текущий clientId и
   * удаляет орфаны — вызывающему коду это знать не нужно.
   */
  private async resolveMergedMutations(
    deskId: string,
    result: { merged: PendingMutations; orphanKeys: string[] } | null,
    explicitClientId: string | undefined,
  ): Promise<PendingMutations | null> {
    if (!result) return null;
    const { merged, orphanKeys } = result;
    if (orphanKeys.length > 0 && explicitClientId) {
      await this.enqueueWrite(deskId, async () => {
        await this.writePendingMutationsToDB(
          deskId,
          merged.nodes,
          merged.deletedIds,
          explicitClientId,
        );
        for (const orphanKey of orphanKeys) {
          await this.removePendingMutationEntry(orphanKey);
        }
      });
    }
    return merged;
  }

  private mergeMutationRecords(
    records: StoredMutationsRecordV2[],
    scopedDeskId: string,
    currentClientId: string,
    aliveTabs: Set<string>,
    excludeAliveOtherTabs?: boolean,
  ): { merged: PendingMutations; orphanKeys: string[] } | null {
    const validRecords = records.filter((rec) => {
      if (
        excludeAliveOtherTabs &&
        rec.clientId !== currentClientId &&
        rec.clientId !== "legacy" &&
        rec.clientId !== "default" &&
        aliveTabs.has(rec.clientId)
      ) {
        return false;
      }
      return (
        (Array.isArray(rec.nodes) && rec.nodes.length > 0) ||
        (Array.isArray(rec.deletedIds) && rec.deletedIds.length > 0)
      );
    });

    if (validRecords.length === 0) return null;

    validRecords.sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));

    const nodesMap = new Map<string, INodeDB>();
    const deletedIdsSet = new Set<string>();
    let maxUpdatedAt = 0;
    const orphanKeys: string[] = [];
    const activeKey = `${scopedDeskId}::${currentClientId}`;

    for (const rec of validRecords) {
      if (rec.storageKey !== activeKey && rec.storageKey) {
        orphanKeys.push(rec.storageKey);
      }
      maxUpdatedAt = Math.max(maxUpdatedAt, rec.updatedAt ?? 0);
      for (const n of rec.nodes || []) {
        const id = n._id || String(n.s ?? "");
        if (id) nodesMap.set(id, n);
      }
      for (const dId of rec.deletedIds || []) {
        deletedIdsSet.add(dId);
      }
    }

    return {
      merged: {
        nodes: Array.from(nodesMap.values()),
        deletedIds: Array.from(deletedIdsSet),
        updatedAt: maxUpdatedAt,
      },
      orphanKeys,
    };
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
        const targetLimit = aggressive
          ? Math.max(10, Math.floor(MAX_SNAPSHOTS / 2))
          : MAX_SNAPSHOTS;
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

  async listPendingMutationEntriesForUser(
    userId: string,
  ): Promise<PendingMutationEntry[]> {
    const entries: PendingMutationEntry[] = [];
    const db = await this.getDB();
    if (db && db.objectStoreNames.contains(MUTATIONS_STORE_NAME_V2)) {
      try {
        const tx = db.transaction(MUTATIONS_STORE_NAME_V2, "readonly");
        const store = tx.objectStore(MUTATIONS_STORE_NAME_V2);
        const index = store.index("userId");
        const records = await new Promise<StoredMutationsRecordV2[]>((resolve) => {
          try {
            const req = index.getAll(userId);
            req.onsuccess = () => resolve((req.result as StoredMutationsRecordV2[]) || []);
            req.onerror = () => resolve([]);
          } catch {
            resolve([]);
          }
        });
        for (const rec of records) {
          if (
            (Array.isArray(rec.nodes) && rec.nodes.length > 0) ||
            (Array.isArray(rec.deletedIds) && rec.deletedIds.length > 0)
          ) {
            const deskId = rec.deskId.replace(new RegExp(`^${userId}:`), "");
            entries.push({
              storageKey: rec.storageKey,
              deskId,
              clientId: rec.clientId,
              nodes: rec.nodes || [],
              deletedIds: rec.deletedIds || [],
              updatedAt: rec.updatedAt,
            });
          }
        }
      } catch {}
    }

    for (const [sKey, val] of this.mutationsFallback.entries()) {
      if (
        (Array.isArray(val.nodes) && val.nodes.length > 0) ||
        (Array.isArray(val.deletedIds) && val.deletedIds.length > 0)
      ) {
        if (!entries.some((e) => e.storageKey === sKey)) {
          const parts = sKey.split("::");
          const scopedDesk = parts[0] || "";
          const clientId = parts[1] || "default";
          const deskId = scopedDesk.replace(new RegExp(`^${userId}:`), "");
          entries.push({
            storageKey: sKey,
            deskId,
            clientId,
            nodes: val.nodes || [],
            deletedIds: val.deletedIds || [],
            ...(val.updatedAt !== undefined ? { updatedAt: val.updatedAt } : {}),
          });
        }
      }
    }

    return entries;
  }

  async removePendingMutationEntry(storageKey: string): Promise<void> {
    this.mutationsFallback.delete(storageKey);
    const legacySuffix = "::legacy";
    if (storageKey.endsWith(legacySuffix)) {
      this.mutationsFallback.delete(
        storageKey.slice(0, -legacySuffix.length),
      );
    }
    const db = await this.getDB();
    if (db && db.objectStoreNames.contains(MUTATIONS_STORE_NAME_V2)) {
      try {
        const tx = db.transaction(MUTATIONS_STORE_NAME_V2, "readwrite");
        const store = tx.objectStore(MUTATIONS_STORE_NAME_V2);
        await new Promise<void>((resolve) => {
          try {
            const req = store.delete(storageKey);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
          } catch {
            resolve();
          }
        });
      } catch {}
    }
  }

  private setNodeBodyFallback(record: StoredNodeBodyRecord): void {
    if (this.nodeBodyFallback.size >= MAX_NODE_BODY_MEMORY_FALLBACK) {
      const oldestKey = this.nodeBodyFallback.keys().next().value;
      if (oldestKey) this.nodeBodyFallback.delete(oldestKey);
    }
    this.nodeBodyFallback.set(record.nodeId, record);
  }

  async getNodeBody(nodeId: string): Promise<StoredNodeBodyRecord | null> {
    if (!nodeId) return null;
    const db = await this.getDB();
    if (!db || !db.objectStoreNames.contains(NODE_BODIES_STORE_NAME)) {
      return this.nodeBodyFallback.get(nodeId) ?? null;
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(NODE_BODIES_STORE_NAME, "readonly");
        const store = tx.objectStore(NODE_BODIES_STORE_NAME);
        const req = store.get(nodeId);
        req.onsuccess = () => {
          const res = req.result as StoredNodeBodyRecord | undefined;
          if (res) {
            this.setNodeBodyFallback(res);
          }
          resolve(res ?? null);
        };
        req.onerror = () => resolve(this.nodeBodyFallback.get(nodeId) ?? null);
      } catch {
        resolve(this.nodeBodyFallback.get(nodeId) ?? null);
      }
    });
  }

  async setNodeBody(record: StoredNodeBodyRecord): Promise<void> {
    if (!record.nodeId) return;
    this.setNodeBodyFallback(record);
    const db = await this.getDB();
    if (!db || !db.objectStoreNames.contains(NODE_BODIES_STORE_NAME)) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(NODE_BODIES_STORE_NAME, "readwrite");
        tx.objectStore(NODE_BODIES_STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async deleteNodeBody(nodeId: string): Promise<void> {
    if (!nodeId) return;
    this.nodeBodyFallback.delete(nodeId);
    const db = await this.getDB();
    if (!db || !db.objectStoreNames.contains(NODE_BODIES_STORE_NAME)) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(NODE_BODIES_STORE_NAME, "readwrite");
        tx.objectStore(NODE_BODIES_STORE_NAME).delete(nodeId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clearNodeBodies(): Promise<void> {
    this.nodeBodyFallback.clear();
    const db = await this.getDB();
    if (!db || !db.objectStoreNames.contains(NODE_BODIES_STORE_NAME)) return;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(NODE_BODIES_STORE_NAME, "readwrite");
        tx.objectStore(NODE_BODIES_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export const deskSnapshotStore = new DeskSnapshotStore();

export const nodeBodyStore = {
  get: (nodeId: string) => deskSnapshotStore.getNodeBody(nodeId),
  set: (record: StoredNodeBodyRecord) => deskSnapshotStore.setNodeBody(record),
  delete: (nodeId: string) => deskSnapshotStore.deleteNodeBody(nodeId),
  clear: () => deskSnapshotStore.clearNodeBodies(),
};

export const listPendingMutationEntriesForUser = (userId: string) =>
  deskSnapshotStore.listPendingMutationEntriesForUser(userId);
export const removePendingMutationEntry = (storageKey: string) =>
  deskSnapshotStore.removePendingMutationEntry(storageKey);

export const savePendingMutations = (
  deskId: string,
  nodes: INodeDB[],
  deletedIds: string[],
  clientId: string = "default",
): Promise<void> =>
  deskSnapshotStore.savePendingMutations(deskId, nodes, deletedIds, clientId);

export const getPendingMutations = (
  deskId: string,
  options?: { excludeAliveOtherTabs?: boolean; currentClientId?: string },
): Promise<PendingMutations | null> =>
  deskSnapshotStore.getPendingMutations(deskId, options);

const quarantineMemoryFallback = new Map<string, QuarantinedNodeEntry[]>();

export function savePendingMutationsSyncBackup(
  deskId: string,
  nodes: INodeDB[],
  deletedIds: string[],
  clientId: string = "default",
): void {
  if (typeof localStorage === "undefined") return;
  const scopedId = getScopedDeskId(deskId);
  const key = `${SYNC_BACKUP_PREFIX}${scopedId}::${clientId}`;
  const legacyKey = `${SYNC_BACKUP_PREFIX}${scopedId}`;
  try {
    if (nodes.length === 0 && deletedIds.length === 0) {
      localStorage.removeItem(key);
      if (clientId === "default") {
        localStorage.removeItem(legacyKey);
        if (deskId !== scopedId)
          localStorage.removeItem(`${SYNC_BACKUP_PREFIX}${deskId}`);
      }
      return;
    }
    const payload: PendingMutations = {
      nodes,
      deletedIds,
      updatedAt: Date.now(),
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch (err) {
    console.warn(
      "[DeskSnapshotStore] Ошибка записи sync-бэкапа в localStorage:",
      err,
    );
  }
}

export function getPendingMutationsSyncBackup(
  deskId: string,
  clientId: string = "default",
): PendingMutations | null {
  if (typeof localStorage === "undefined") return null;
  const scopedKey = `${SYNC_BACKUP_PREFIX}${getScopedDeskId(deskId)}`;
  const key = `${scopedKey}::${clientId}`;
  const rawKey = `${SYNC_BACKUP_PREFIX}${deskId}`;
  try {
    const raw =
      localStorage.getItem(key) ??
      (clientId === "default"
        ? (localStorage.getItem(scopedKey) ??
          (rawKey !== scopedKey ? localStorage.getItem(rawKey) : null))
        : null);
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
        ...(typeof parsed.updatedAt === "number"
          ? { updatedAt: parsed.updatedAt }
          : {}),
      };
    }
  } catch {}
  return null;
}

export function clearPendingMutationsSyncBackup(
  deskId: string,
  clientId: string = "default",
): void {
  if (typeof localStorage === "undefined") return;
  const scopedDeskId = getScopedDeskId(deskId);
  const scopedKey = `${SYNC_BACKUP_PREFIX}${scopedDeskId}`;
  const key = `${scopedKey}::${clientId}`;
  const rawKey = `${SYNC_BACKUP_PREFIX}${deskId}`;
  try {
    localStorage.removeItem(key);
    localStorage.removeItem(scopedKey);
    localStorage.removeItem(`${scopedKey}::default`);
    if (rawKey !== scopedKey) {
      localStorage.removeItem(rawKey);
      localStorage.removeItem(`${rawKey}::default`);
    }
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
      localStorage.setItem(
        `${QUARANTINE_PREFIX}${scopedId}`,
        JSON.stringify(next),
      );
    } catch {}
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("quarantine:updated"));
  }
}

export function removeQuarantinedNode(deskId: string, nodeId: string): void {
  const scopedId = getScopedDeskId(deskId);
  const existing = getQuarantinedNodes(deskId);
  const next = existing.filter((e) => e.node._id !== nodeId);
  quarantineMemoryFallback.set(scopedId, next);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(
        `${QUARANTINE_PREFIX}${scopedId}`,
        JSON.stringify(next),
      );
    } catch {}
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("quarantine:updated"));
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
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("quarantine:updated"));
  }
}
