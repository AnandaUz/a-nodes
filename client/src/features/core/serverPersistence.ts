import api from "@/features/core/api";
import { core, EVENTS } from "./core";
import Tools from "./Tools";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import { toDB, toDBWithDirtyFields, type INodeDB } from "@shared/types/INodeDB";
import type { DeskSnapshot, BreadcrumbItem } from "./interfaces";
import { areSnapshotsEqual } from "@/features/nodes/snapshotUtils";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import { getUser } from "@services/auth.service";
import {
  deskSnapshotStore,
  getPendingMutations,
  savePendingMutations,
  savePendingMutationsSyncBackup,
  getPendingMutationsSyncBackup,
  clearPendingMutationsSyncBackup,
  addQuarantinedNode,
} from "@services/storage";
import { flushPendingViaKeepalive } from "./persistenceKeepalive";
import { PersistenceSSEClient } from "./persistenceSSE";
import { tabSyncChannel } from "@/services/storage/tabSyncChannel";
import { syncStatus } from "./syncStatus";

interface ServerPersistenceOptions {
  apiUrl: string; // например '/api/desks'
  deskId: string;
  token?: string | undefined; // JWT из твоей auth-системы
}
const DEBOUNCE_MS = 1000; // серверу даём чуть больше времени
export class ServerPersistence {
  private opts: ServerPersistenceOptions;

  // data: LNode[] = [];
  private dirtyNodes: Set<LNode> = new Set();
  private restoredDirtyNodes: Map<string, INodeDB> = new Map();
  private pendingDeleteIds: Set<string> = new Set();
  private inFlightDirtyNodes: Map<LNode, INodeDB> = new Map();
  private inFlightRestoredNodes: Map<string, INodeDB> = new Map();
  private inFlightDeleteIds: Set<string> = new Set();
  private pendingCreateCallbacks: Map<LNode, (id: string) => void> = new Map();

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private cacheTimer: ReturnType<typeof setTimeout> | null = null;
  private isScheduleMicrotaskQueued = false;
  private unsubscribers: Array<() => void> = [];
  private isSaving = false;
  private isBackgroundLoading = false;
  private isUnmounted = false;
  private isFlushingUnmount = false;
  private retryCount = 0;
  private lastError: string | null = null;
  private readonly INITIAL_RETRY_DELAY_MS = 1000;
  private readonly MAX_RETRY_DELAY_MS = 30000;
  private readonly BG_LOAD_TIMEOUT_MS = 3500;
  private readonly FOCUS_SYNC_THRESHOLD_MS = 30000;

  private sseClient: PersistenceSSEClient;
  private backgroundAbortController: AbortController = new AbortController();
  private lastServerTime: string | null = null;
  private serverClockOffsetMs: number | null = null;
  private lastBreadcrumbs: BreadcrumbItem[] | null = null;
  private isFetchingDelta = false;
  private hasPendingDelta = false;
  private lastDeltaFetchTime = 0;
  private lastSyncAt = 0;
  private pendingRemovedIds = new Set<string>();
  private reconciliationTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: ServerPersistenceOptions) {
    this.opts = opts;
    this.sseClient = new PersistenceSSEClient({
      deskId: opts.deskId,
      isActive: () => !this.isUnmounted && core.serverPersistence === this,
      onNodesUpdated: (serverTime, removedIds) => {
        if (removedIds) {
          removedIds.forEach((id) => this.pendingRemovedIds.add(id));
        }
        void this.applyDelta(serverTime);
      },
      onReconnect: () => {
        void this.applyDelta();
      },
    });

    const unsubTabSync = tabSyncChannel.subscribe((msg) => {
      if (this.isUnmounted || core.serverPersistence !== this) return;
      if (msg.deskId !== this.opts.deskId || msg.senderId === api.clientId) return;

      if (msg.type === "desk_mutation") {
        if (msg.removedIds) {
          msg.removedIds.forEach((id) => this.pendingRemovedIds.add(id));
        }
        void this.applyDelta(msg.serverTime);
      }
    });

    this.unsubscribers = [
      unsubTabSync,
      core.store.on(EVENTS.node.updated, (node) => {
        this.updateNode(node);
      }),
      core.store.on(EVENTS.node.inTrash, (node) => {
        this.deleteNode(node);
      }),
    ];

    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", this.onBeforeUnload);
      window.addEventListener("pagehide", this.onBeforeUnload);
      window.addEventListener("focus", this.onVisibilityOrFocus);
      window.addEventListener("online", this.onOnline);
      window.addEventListener("offline", this.onOffline);
      window.addEventListener("auth:login", this.onAuthLogin);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityOrFocus);
    }

    this.reconciliationTimer = setInterval(() => {
      if (
        !this.isUnmounted &&
        core.serverPersistence === this &&
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        void this.applyDelta();
      }
    }, 60000);
    (this.reconciliationTimer as any)?.unref?.();
  }
  async init(): Promise<void> {
    let hasCache = false;
    let cachedSnapshot: DeskSnapshot | null = null;
    try {
      const [cached, idbPending] = await Promise.all([
        deskSnapshotStore.getSnapshot(this.opts.deskId),
        getPendingMutations(this.opts.deskId),
      ]);
      if (this.isUnmounted || core.serverPersistence !== this) return;

      const syncBackupPending =
        typeof getPendingMutationsSyncBackup === "function"
          ? getPendingMutationsSyncBackup(this.opts.deskId)
          : null;

      const pendingSources = [idbPending, syncBackupPending]
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));

      for (const pending of pendingSources) {
        const pendingTime = pending.updatedAt ?? Date.now();
        for (const node of pending.nodes) {
          const key = node._id || String(node.s ?? "");
          if (key) {
            (node as any)._pendingTime = pendingTime;
            this.restoredDirtyNodes.set(key, node);
          }
        }
        for (const id of pending.deletedIds) {
          this.pendingDeleteIds.add(id);
        }
      }

      const mergedMap = new Map<string, INodeDB>();
      if (cached && Array.isArray(cached.nodes)) {
        for (const n of cached.nodes) {
          if (n._id && this.pendingDeleteIds.has(n._id)) continue;
          const key = n._id || String(n.s ?? "");
          if (key) mergedMap.set(key, n);
        }
      }
      if (pendingSources.length > 0) {
        for (const [key, n] of this.restoredDirtyNodes) {
          if (n.inTrash || (n._id && this.pendingDeleteIds.has(n._id))) {
            mergedMap.delete(key);
          } else {
            mergedMap.set(key, n);
          }
        }
      }

      const mergedNodes = Array.from(mergedMap.values());
      if (mergedNodes.length > 0 || (cached && cached.pageNode)) {
        if (cached?.breadcrumbs) {
          this.lastBreadcrumbs = cached.breadcrumbs;
        }
        if (cached?.serverTime) {
          this.lastServerTime = cached.serverTime;
        }
        const effectiveCached: DeskSnapshot = {
          nodes: mergedNodes,
          pageNode: cached?.pageNode ?? null,
          ...(cached?.breadcrumbs ? { breadcrumbs: cached.breadcrumbs } : {}),
          ...(cached?.serverTime ? { serverTime: cached.serverTime } : {}),
        };
        hasCache = true;
        cachedSnapshot = effectiveCached;
        core.store.emit(EVENTS.server.loaded, effectiveCached);
      }
    } catch (e) {
      console.warn("[ServerPersistence] Ошибка чтения кэша:", e);
    }

    if (hasCache) {
      void (async () => {
        const bgLoadController = new AbortController();
        const onMainAbort = () => bgLoadController.abort();
        this.backgroundAbortController.signal.addEventListener(
          "abort",
          onMainAbort,
          { once: true },
        );
        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        this.isBackgroundLoading = true;
        this.refreshSyncStatus();
        try {
          const timeoutPromise = new Promise<void>((_, reject) => {
            timeoutId = setTimeout(() => {
              bgLoadController.abort();
              reject(new Error("Background load timeout"));
            }, this.BG_LOAD_TIMEOUT_MS);
          });
          await Promise.race([
            this.load(cachedSnapshot, bgLoadController.signal),
            timeoutPromise,
          ]);
        } catch (err: any) {
          if (err?.name !== "AbortError") {
            console.warn("[ServerPersistence] Фоновая загрузка нод не удалась:", err);
          }
        } finally {
          if (timeoutId !== null) clearTimeout(timeoutId);
          this.backgroundAbortController.signal.removeEventListener(
            "abort",
            onMainAbort,
          );
          this.isBackgroundLoading = false;
          this.refreshSyncStatus();
        }
      })();
    } else {
      await this.load().catch((err: any) => {
        if (err?.name !== "AbortError") {
          console.warn("[ServerPersistence] Загрузка нод не удалась:", err);
        }
      });
    }

    if (this.isUnmounted || core.serverPersistence !== this) return;

    void this.initSSE();
  }

  private hasQueuedMutations(): boolean {
    return (
      this.dirtyNodes.size > 0 ||
      this.restoredDirtyNodes.size > 0 ||
      this.pendingDeleteIds.size > 0
    );
  }

  private hasInFlightMutations(): boolean {
    return (
      this.inFlightDirtyNodes.size > 0 ||
      this.inFlightRestoredNodes.size > 0 ||
      this.inFlightDeleteIds.size > 0
    );
  }

  private hasPendingMutations(): boolean {
    return this.hasQueuedMutations() || this.hasInFlightMutations();
  }

  private getPendingCount(): number {
    return (
      this.dirtyNodes.size +
      this.restoredDirtyNodes.size +
      this.pendingDeleteIds.size +
      this.inFlightDirtyNodes.size +
      this.inFlightRestoredNodes.size +
      this.inFlightDeleteIds.size
    );
  }

  private refreshSyncStatus(extra?: { lastSyncTime?: number }): void {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    const pendingCount = this.getPendingCount();

    if (this.lastError) {
      syncStatus.setStatus({
        state: "error",
        pendingCount,
        errorMessage: this.lastError,
      });
      return;
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      syncStatus.setStatus({
        state: "offline",
        pendingCount,
      });
      return;
    }

    if (pendingCount > 0 || this.isSaving) {
      syncStatus.setStatus({
        state: "saving",
        pendingCount,
      });
      return;
    }

    if (this.isBackgroundLoading || this.isFetchingDelta) {
      syncStatus.setStatus({
        state: "syncing",
        pendingCount: 0,
      });
      return;
    }

    syncStatus.setStatus({
      state: "synced",
      pendingCount: 0,
      ...(extra?.lastSyncTime ? { lastSyncTime: extra.lastSyncTime } : {}),
    });
  }

  syncLocalCacheOnly(): void {
    this.cacheCurrentNodes();
  }

  private isPendingOrInFlightDelete(id?: string): boolean {
    return Boolean(
      id && (this.pendingDeleteIds.has(id) || this.inFlightDeleteIds.has(id)),
    );
  }

  private getProtectedDirtySet(): { nodes: Set<LNode>; ids: Set<string> } {
    const nodes = new Set<LNode>();
    const ids = new Set<string>();
    for (const node of this.dirtyNodes) {
      nodes.add(node);
      if (node._id) ids.add(node._id);
    }
    for (const [node, db] of this.inFlightDirtyNodes) {
      nodes.add(node);
      if (node._id) ids.add(node._id);
      if (db._id) ids.add(db._id);
    }
    for (const db of this.restoredDirtyNodes.values()) {
      if (db._id) ids.add(db._id);
    }
    for (const db of this.inFlightRestoredNodes.values()) {
      if (db._id) ids.add(db._id);
    }
    return { nodes, ids };
  }

  private collectAllPendingSnapshot(): {
    nodes: INodeDB[];
    deleteIds: string[];
  } {
    const deleteIds = new Set<string>([
      ...this.inFlightDeleteIds,
      ...this.pendingDeleteIds,
    ]);
    const nodesMap = new Map<string, INodeDB>();
    const put = (db: INodeDB, fallbackKey = "") => {
      if (db._id && deleteIds.has(db._id)) return;
      const key = db._id || fallbackKey || String(db.s ?? "");
      if (key) nodesMap.set(key, db);
    };

    for (const [key, db] of this.inFlightRestoredNodes) {
      put(db, key);
    }
    for (const [, db] of this.inFlightDirtyNodes) {
      put(db);
    }
    for (const [key, db] of this.restoredDirtyNodes) {
      put(db, key);
    }
    for (const node of this.dirtyNodes) {
      if (node._id !== "") {
        const db = toDBWithDirtyFields(node);
        if (db._id) deleteIds.delete(db._id);
        put(db, String(node.lID || ""));
      }
    }

    return {
      nodes: Array.from(nodesMap.values()),
      deleteIds: Array.from(deleteIds),
    };
  }

  private persistPendingMutations(): void {
    try {
      const { nodes, deleteIds } = this.collectAllPendingSnapshot();
      void savePendingMutations(this.opts.deskId, nodes, deleteIds);
      if (
        nodes.length === 0 &&
        deleteIds.length === 0 &&
        typeof clearPendingMutationsSyncBackup === "function"
      ) {
        clearPendingMutationsSyncBackup(this.opts.deskId);
      }
    } catch {}
  }

  private updateServerClockOffset(serverTime?: string): void {
    if (!serverTime) return;
    const serverMs = new Date(serverTime).getTime();
    if (Number.isFinite(serverMs)) {
      this.serverClockOffsetMs = serverMs - Date.now();
    }
  }

  private isRestoredNodeStale(restored: INodeDB, serverNode: any): boolean {
    const serverV = typeof serverNode.v === "number" ? serverNode.v : undefined;
    const restoredBaseV =
      typeof restored.baseV === "number"
        ? restored.baseV
        : typeof restored.v === "number"
          ? restored.v
          : undefined;

    if (serverV !== undefined && restoredBaseV !== undefined) {
      return serverV > restoredBaseV;
    }

    const pTime = (restored as any)._pendingTime ?? 0;
    const sTime = serverNode.lU ? new Date(serverNode.lU).getTime() : 0;
    if (!Number.isFinite(sTime) || sTime <= 0 || pTime <= 0) return false;

    const adjustedPTime =
      this.serverClockOffsetMs !== null
        ? pTime + this.serverClockOffsetMs
        : pTime;
    return sTime > adjustedPTime;
  }

  private async load(
    cachedSnapshot?: DeskSnapshot | null,
    signal: AbortSignal = this.backgroundAbortController.signal,
  ): Promise<void> {
    if (this.hasQueuedMutations()) {
      this.scheduleSave();
    }
    if (this.isUnmounted || core.serverPersistence !== this) return;

    const response = await api.loadNodes(
      this.opts.deskId,
      undefined,
      signal,
    );
    if (this.isUnmounted || core.serverPersistence !== this) return;
    if (response) {
      this.lastSyncAt = Date.now();
      if (response.serverTime) {
        this.lastServerTime = response.serverTime;
        this.updateServerClockOffset(response.serverTime);
      }
      if (Array.isArray(response.nodes)) {
        for (const sNode of response.nodes) {
          if (!sNode._id) continue;
          const restored = this.restoredDirtyNodes.get(sNode._id);
          if (restored && this.isRestoredNodeStale(restored, sNode)) {
            this.restoredDirtyNodes.delete(sNode._id);
          }
        }
      }
      const nodes = (response.nodes || []).filter(
        (n: { _id?: string }) => !this.isPendingOrInFlightDelete(n._id),
      );
      const freshSnapshot: DeskSnapshot = {
        nodes,
        pageNode: response.pageNode || null,
        breadcrumbs: response.breadcrumbs || [],
        ...(this.lastServerTime ? { serverTime: this.lastServerTime } : {}),
      };
      if (response.breadcrumbs) {
        this.lastBreadcrumbs = response.breadcrumbs;
      }

      if (!this.hasPendingMutations() && !this.isUnmounted && core.serverPersistence === this) {
        void deskSnapshotStore.setSnapshot(this.opts.deskId, freshSnapshot);
      }

      if (cachedSnapshot && areSnapshotsEqual(cachedSnapshot, freshSnapshot)) {
        return;
      }
      if (this.isUnmounted || core.serverPersistence !== this) return;
      if (!this.hasPendingMutations()) {
        core.store.emit(EVENTS.server.loaded, freshSnapshot);
      } else if (core.nodeManager) {
        const { nodes: protectedNodes, ids: protectedIds } =
          this.getProtectedDirtySet();
        core.nodeManager.applyDeltaSnapshot(
          freshSnapshot,
          protectedNodes,
          protectedIds,
        );
        this.cacheCurrentNodes();
      }
    }
  }
  createNode(node: LNode, onCreated?: (id: string) => void): void {
    if (this.opts.deskId !== "root") {
      node.pageId = this.opts.deskId;
    }
    if (!node._id) {
      node._id = Tools.generateObjectId();
    }
    if (onCreated) {
      this.pendingCreateCallbacks.set(node, onCreated);
    }
    void this.updateNode(node);
  }
  async updateNode(node: LNode): Promise<void> {
    if (node.isLockedInOutFrame) return;
    if (node.inTrash) {
      this.deleteNode(node);
      return;
    }
    node.lastUpdate = new Date();
    if (node._id) {
      this.pendingDeleteIds.delete(node._id);
      this.restoredDirtyNodes.delete(node._id);
      for (const [k, v] of this.restoredDirtyNodes) {
        if (v._id === node._id) this.restoredDirtyNodes.delete(k);
      }
    }
    if (node.lID) {
      this.restoredDirtyNodes.delete(String(node.lID));
    }
    if (!this.dirtyNodes.has(node)) this.dirtyNodes.add(node);
    this.persistPendingMutations();
    this.cacheCurrentNodes();
    this.scheduleSave();
  }
  deleteNode(node: LNode): void {
    if (node.isLockedInOutFrame) return;
    this.dirtyNodes.delete(node);
    this.pendingCreateCallbacks.delete(node);
    if (node._id) {
      this.restoredDirtyNodes.delete(node._id);
      for (const [k, v] of this.restoredDirtyNodes) {
        if (v._id === node._id) this.restoredDirtyNodes.delete(k);
      }
      this.pendingDeleteIds.add(node._id);
    }
    if (node.lID) {
      this.restoredDirtyNodes.delete(String(node.lID));
    }
    this.persistPendingMutations();
    this.cacheCurrentNodes();
    this.scheduleSave();
  }
  private async save(allowWhenUnmounted = false): Promise<void> {
    if (
      !allowWhenUnmounted &&
      (this.isUnmounted || core.serverPersistence !== this)
    ) {
      return;
    }
    if (this.isSaving || !this.hasQueuedMutations()) {
      return;
    }
    this.isSaving = true;
    this.lastError = null;
    this.refreshSyncStatus();

    const dirtyList = Array.from(this.dirtyNodes).filter((n) => n._id !== "");
    const liveDirtyIds = new Set(
      dirtyList.map((n) => n._id).filter((id): id is string => Boolean(id)),
    );
    const restoredEntries = Array.from(this.restoredDirtyNodes.entries()).filter(
      ([, db]) => !db._id || !liveDirtyIds.has(db._id),
    );
    const restoredList = restoredEntries.map(([, db]) => db);
    const dirtySnapshots = dirtyList.map((node) => ({
      node,
      db: toDBWithDirtyFields(node),
    }));

    const itemsToSend: Array<{ node?: LNode; db: INodeDB }> = [];
    const keyToIndex = new Map<string, number>();

    for (const [, db] of restoredEntries) {
      if (db._id && (this.pendingDeleteIds.has(db._id) || this.inFlightDeleteIds.has(db._id))) continue;
      const key = db._id || String(db.s ?? "");
      if (key && !keyToIndex.has(key)) {
        keyToIndex.set(key, itemsToSend.length);
        itemsToSend.push({ db });
      }
    }

    for (const { node, db } of dirtySnapshots) {
      if (node.inTrash || (db._id && (this.pendingDeleteIds.has(db._id) || this.inFlightDeleteIds.has(db._id)))) continue;
      const key = db._id || (node.lID ? String(node.lID) : "") || String(db.s ?? "");
      if (key) {
        if (keyToIndex.has(key)) {
          const idx = keyToIndex.get(key)!;
          itemsToSend[idx] = { node, db };
        } else {
          keyToIndex.set(key, itemsToSend.length);
          itemsToSend.push({ node, db });
        }
      }
    }

    const snapshot = itemsToSend.map((item) => item.db);
    const deleteIds = Array.from(this.pendingDeleteIds);

    this.inFlightRestoredNodes.clear();
    for (const [key, db] of restoredEntries) {
      this.inFlightRestoredNodes.set(key, db);
    }
    this.inFlightDirtyNodes.clear();
    for (const { node, db } of dirtySnapshots) {
      this.inFlightDirtyNodes.set(node, db);
    }
    this.inFlightDeleteIds.clear();
    for (const id of deleteIds) {
      this.inFlightDeleteIds.add(id);
    }

    this.restoredDirtyNodes.clear();
    this.dirtyNodes.clear();
    this.pendingDeleteIds.clear();

    let hasChanges = false;
    let retryScheduled = false;
    const signal = allowWhenUnmounted
      ? undefined
      : this.backgroundAbortController.signal;

    const applyBatchSaveSuccess = (
      sentItems: Array<{ node?: LNode; db: INodeDB }>,
      saveRes:
        | {
            ids?: string[];
            versions?: Record<string, number>;
            serverTime?: string;
            rejectedDeletedIds?: string[];
          }
        | string[]
        | undefined,
    ) => {
      const ids = Array.isArray(saveRes) ? saveRes : saveRes?.ids;
      const versions = Array.isArray(saveRes) ? undefined : saveRes?.versions;
      const returnedServerTime = Array.isArray(saveRes)
        ? undefined
        : saveRes?.serverTime;

      if (returnedServerTime) {
        this.updateServerClockOffset(returnedServerTime);
        if (
          !this.lastServerTime ||
          new Date(returnedServerTime) > new Date(this.lastServerTime)
        ) {
          this.lastServerTime = returnedServerTime;
        }
      }

      if (
        Array.isArray(ids) &&
        !this.isUnmounted &&
        core.serverPersistence === this
      ) {
        const updateDate = returnedServerTime
          ? new Date(returnedServerTime)
          : null;
        sentItems.forEach((item, index) => {
          const savedId = ids[index];
          if (item.node && savedId) {
            const cb = this.pendingCreateCallbacks.get(item.node);
            if (cb) {
              this.pendingCreateCallbacks.delete(item.node);
              cb(savedId);
            }
            item.node._id = savedId;
            if (updateDate) {
              item.node.lastUpdate = updateDate;
            }
            const nextV = versions?.[savedId];
            if (typeof nextV === "number") {
              item.node.v = nextV;
              item.node.baseV = nextV;
            }
            const { dirtyFields: _ignoredDirty, ...cleanSynced } = item.db;
            item.node.lastSyncedSnapshot = {
              ...cleanSynced,
              _id: savedId,
              ...(typeof item.node.v === "number"
                ? { v: item.node.v, baseV: item.node.v }
                : {}),
            };
          }
        });

        const rejectedDeletedIds: string[] = Array.isArray(saveRes)
          ? []
          : (saveRes as any)?.rejectedDeletedIds || [];
        if (rejectedDeletedIds.length > 0 && core.nodeManager) {
          for (const rejId of rejectedDeletedIds) {
            this.pendingDeleteIds.delete(rejId);
            const localNode = Array.from(core.nodeManager.nodes).find(
              (n) => n._id === rejId,
            );
            if (localNode && !localNode.inTrash) {
              localNode.inTrash = true;
              core.nodeManager.unregisterNode(localNode);
              core.nodeManager.spatialIndex.remove(localNode);
              localNode.remove();
            }
          }
        }
      }

      return returnedServerTime;
    };

    const restoreItemsToQueue = (
      items: Array<{ node?: LNode; db: INodeDB }>,
    ) => {
      const currentLiveIds = new Set(
        Array.from(this.dirtyNodes)
          .map((n) => n._id)
          .filter((id): id is string => Boolean(id)),
      );
      for (const { node, db } of items) {
        const id = db._id || node?._id;
        if (node?.inTrash || db.inTrash || (id && this.isPendingOrInFlightDelete(id))) {
          continue;
        }
        if (node && !this.isUnmounted) {
          this.dirtyNodes.add(node);
          if (id) currentLiveIds.add(id);
        } else {
          if (id && currentLiveIds.has(id)) continue;
          const key = id || String(db.s ?? "");
          if (key && !this.restoredDirtyNodes.has(key)) {
            this.restoredDirtyNodes.set(key, db);
          }
        }
      }
    };

    const classifySaveError = (err: any) => {
      const status = typeof err?.status === "number" ? err.status : undefined;
      const msg = err instanceof Error ? err.message : String(err ?? "");
      const isAuth =
        status === 401 ||
        msg.includes("401") ||
        msg.includes("Сессия истекла");
      const isBadRequest = status === 400 || msg.includes("400");
      const isOtherTerminal =
        status === 403 ||
        status === 404 ||
        msg.includes("403") ||
        msg.includes("404");
      return { isAuth, isBadRequest, isOtherTerminal, msg };
    };

    try {
      if (snapshot.length > 0) {
        try {
          const saveRes = await api.saveNodes(snapshot, signal);
          this.inFlightRestoredNodes.clear();
          this.inFlightDirtyNodes.clear();
          const returnedServerTime = applyBatchSaveSuccess(itemsToSend, saveRes);
          this.retryCount = 0;
          this.lastSyncAt = Date.now();
          hasChanges = true;
          tabSyncChannel.postMessage({
            type: "desk_mutation",
            deskId: this.opts.deskId,
            senderId: api.clientId,
            ...(returnedServerTime ? { serverTime: returnedServerTime } : {}),
          });
        } catch (err: any) {
          this.inFlightRestoredNodes.clear();
          this.inFlightDirtyNodes.clear();
          const { isAuth, isBadRequest, isOtherTerminal, msg } =
            classifySaveError(err);

          if (isAuth) {
            // При 401 не теряем несохранённые правки — сохраняем их в очереди и pending_mutations до повторного входа
            restoreItemsToQueue(itemsToSend);
            const { nodes: backupNodes, deleteIds: backupDeletes } =
              this.collectAllPendingSnapshot();
            if (typeof savePendingMutationsSyncBackup === "function") {
              savePendingMutationsSyncBackup(
                this.opts.deskId,
                backupNodes,
                backupDeletes,
              );
            }
            console.error("[ServerPersistence] Ошибка авторизации при сохранении (401):", err);
            this.lastError = msg || "Сессия истекла";
            this.retryCount = 0;
            this.refreshSyncStatus();
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("toast:error", {
                  detail: { message: this.lastError },
                }),
              );
            }
          } else if (isBadRequest) {
            if (itemsToSend.length > 1) {
              // Изоляция проблемных нод: переотправляем батч по одной ноде
              let quarantinedCount = 0;
              let lastServerTimeFromSingle: string | undefined;
              let singleLastError = msg || "Ошибка валидации ноды (400)";

              for (let i = 0; i < itemsToSend.length; i++) {
                const item = itemsToSend[i]!;
                try {
                  const singleRes = await api.saveNodes([item.db], signal);
                  lastServerTimeFromSingle =
                    applyBatchSaveSuccess([item], singleRes) ??
                    lastServerTimeFromSingle;
                  hasChanges = true;
                  this.lastSyncAt = Date.now();
                } catch (singleErr: any) {
                  const singleClass = classifySaveError(singleErr);
                  if (singleClass.isBadRequest) {
                    quarantinedCount++;
                    singleLastError =
                      singleClass.msg || "Невалидная нода перемещена в карантин";
                    if (typeof addQuarantinedNode === "function") {
                      addQuarantinedNode(
                        this.opts.deskId,
                        item.db,
                        singleLastError,
                      );
                    }
                    console.error(
                      "[ServerPersistence] Нода изолирована в карантин (400):",
                      item.db._id,
                      singleErr,
                    );
                  } else if (singleClass.isAuth) {
                    restoreItemsToQueue(itemsToSend.slice(i));
                    this.lastError = singleClass.msg || "Сессия истекла";
                    this.retryCount = 0;
                    break;
                  } else if (singleClass.isOtherTerminal) {
                    singleLastError = singleClass.msg || "Ошибка сохранения";
                    console.error(
                      "[ServerPersistence] Терминальная ошибка сохранения ноды:",
                      singleErr,
                    );
                  } else {
                    restoreItemsToQueue(itemsToSend.slice(i));
                    this.handleRetryError();
                    retryScheduled = true;
                    break;
                  }
                }
              }

              if (hasChanges) {
                tabSyncChannel.postMessage({
                  type: "desk_mutation",
                  deskId: this.opts.deskId,
                  senderId: api.clientId,
                  ...(lastServerTimeFromSingle
                    ? { serverTime: lastServerTimeFromSingle }
                    : {}),
                });
              }

              if (quarantinedCount > 0 && !retryScheduled) {
                this.lastError = singleLastError;
                this.retryCount = 0;
                this.refreshSyncStatus();
                if (typeof window !== "undefined") {
                  window.dispatchEvent(
                    new CustomEvent("toast:error", {
                      detail: { message: this.lastError },
                    }),
                  );
                }
              }
            } else {
              const singleItem = itemsToSend[0];
              if (singleItem && typeof addQuarantinedNode === "function") {
                addQuarantinedNode(
                  this.opts.deskId,
                  singleItem.db,
                  msg || "Ошибка сохранения (400)",
                );
              }
              console.error("[ServerPersistence] Терминальная ошибка сохранения:", err);
              this.lastError = msg || "Ошибка сохранения";
              this.retryCount = 0;
              this.refreshSyncStatus();
              if (typeof window !== "undefined") {
                window.dispatchEvent(
                  new CustomEvent("toast:error", {
                    detail: { message: this.lastError },
                  }),
                );
              }
            }
          } else if (isOtherTerminal) {
            console.error("[ServerPersistence] Терминальная ошибка сохранения:", err);
            this.lastError = msg || "Ошибка сохранения";
            this.retryCount = 0;
            this.refreshSyncStatus();
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("toast:error", {
                  detail: { message: this.lastError },
                }),
              );
            }
          } else {
            // при сетевых/5xx/429 ошибках возвращаем ноды обратно в очередь
            restoreItemsToQueue(
              dirtySnapshots.map((s) => ({ node: s.node, db: s.db })),
            );
            restoreItemsToQueue(restoredList.map((db) => ({ db })));
            console.warn("[ServerPersistence] Ошибка сохранения:", err);
            this.handleRetryError();
            retryScheduled = true;
          }
        }
      }

      if (deleteIds.length > 0) {
        try {
          await api.deleteNodesBatch(deleteIds);
          this.inFlightDeleteIds.clear();
          hasChanges = true;
          tabSyncChannel.postMessage({
            type: "desk_mutation",
            deskId: this.opts.deskId,
            senderId: api.clientId,
            removedIds: deleteIds,
          });
        } catch (err) {
          this.inFlightDeleteIds.clear();
          const isNotFound =
            err instanceof Error &&
            (err.message.includes("404") || err.message.includes("400"));
          if (!isNotFound) {
            const reEditedIds = new Set(
              Array.from(this.dirtyNodes)
                .map((n) => n._id)
                .filter((id): id is string => Boolean(id)),
            );
            deleteIds.forEach((id) => {
              if (!reEditedIds.has(id) && !this.restoredDirtyNodes.has(id)) {
                this.pendingDeleteIds.add(id);
              }
            });
          }
          console.warn("[ServerPersistence] Ошибка пакетного удаления нод:", err);
        }
      }

      if (hasChanges && !this.isUnmounted && core.serverPersistence === this) {
        this.cacheCurrentNodes();
      }
    } finally {
      this.inFlightRestoredNodes.clear();
      this.inFlightDirtyNodes.clear();
      this.inFlightDeleteIds.clear();
      this.persistPendingMutations();
      this.isSaving = false;
      if (
        !this.isUnmounted &&
        core.serverPersistence === this &&
        this.hasQueuedMutations()
      ) {
        this.refreshSyncStatus();
        if (!this.lastError && !retryScheduled) {
          this.scheduleSave();
        }
      } else if (this.isFlushingUnmount && this.hasQueuedMutations()) {
        this.isFlushingUnmount = false;
        if (hasChanges) {
          void this.save(true);
        }
      } else {
        this.refreshSyncStatus(hasChanges ? { lastSyncTime: Date.now() } : undefined);
      }
    }
  }

  private handleRetryError(): void {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      this.refreshSyncStatus();
      return;
    }
    this.refreshSyncStatus();
    const backoff = Math.min(
      this.MAX_RETRY_DELAY_MS,
      this.INITIAL_RETRY_DELAY_MS * Math.pow(2, Math.min(this.retryCount, 5)),
    );
    const jitter = Math.floor(Math.random() * 50);
    this.retryCount++;
    this.scheduleSave(backoff + jitter);
  }

  scheduleSave(delayMs = DEBOUNCE_MS): void {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    this.lastError = null;
    this.refreshSyncStatus();
    if (this.isScheduleMicrotaskQueued) return;
    this.isScheduleMicrotaskQueued = true;
    queueMicrotask(() => {
      this.isScheduleMicrotaskQueued = false;
      if (this.isUnmounted || core.serverPersistence !== this) return;
      if (!this.hasQueuedMutations()) return;
      if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        if (this.isUnmounted || core.serverPersistence !== this) return;
        void this.save();
        this.debounceTimer = null;
      }, delayMs);
    });
  }

  /** Синхронный сброс грязных нод через keepalive fetch (при закрытии/перезагрузке вкладки) */
  private flushSync(): void {
    const { nodes: snapshot, deleteIds } = this.collectAllPendingSnapshot();
    flushPendingViaKeepalive(snapshot, deleteIds, this.opts.token);
  }

  private cacheCurrentNodes(immediate = false): void {
    if (this.cacheTimer !== null) {
      clearTimeout(this.cacheTimer);
      this.cacheTimer = null;
    }
    const execute = () => {
      try {
        if (this.isUnmounted || core.serverPersistence !== this) return;
        if (!core.nodeManager?.nodes) return;
        const nodes = Array.from(core.nodeManager.nodes.values())
          .filter(
            (n) =>
              !n.inTrash &&
              !n.isLockedInOutFrame &&
              !this.isPendingOrInFlightDelete(n._id),
          )
          .map((n) => {
            const snap = toDB(n);
            return n.type === NODE_TYPES.PAGE.id && n.out !== undefined
              ? { ...snap, out: n.out }
              : snap;
          });
        const pageNode = core.nodeManager.pageNode
          ? {
              ...toDB(core.nodeManager.pageNode),
              ...(core.nodeManager.pageNode.out !== undefined
                ? { out: core.nodeManager.pageNode.out }
                : {}),
            }
          : null;
        const user = getUser();
        const isHome =
          this.opts.deskId === "root" ||
          Boolean(
            user?.settings?.homeId && this.opts.deskId === user.settings.homeId,
          );

        const breadcrumbs = isHome
          ? []
          : (this.lastBreadcrumbs ?? breadcrumbsService.getItems());

        void deskSnapshotStore.setSnapshot(this.opts.deskId, {
          nodes,
          pageNode,
          ...(breadcrumbs.length > 0 ? { breadcrumbs } : {}),
          ...(this.lastServerTime ? { serverTime: this.lastServerTime } : {}),
        });
      } catch {}
    };

    if (immediate) {
      execute();
    } else {
      this.cacheTimer = setTimeout(() => {
        this.cacheTimer = null;
        execute();
      }, 50);
    }
  }

  private onBeforeUnload = (event?: Event) => {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const { nodes, deleteIds } = this.collectAllPendingSnapshot();
    if (typeof savePendingMutationsSyncBackup === "function") {
      savePendingMutationsSyncBackup(this.opts.deskId, nodes, deleteIds);
    }
    this.persistPendingMutations();
    this.cacheCurrentNodes(true);
    this.flushSync();

    const currentState = syncStatus.getStatus().state;
    const isOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    const shouldWarnBeforeClose =
      this.hasPendingMutations() &&
      (isOffline ||
        this.isSaving ||
        currentState === "saving" ||
        currentState === "offline" ||
        currentState === "error");

    if (event && event.type === "beforeunload" && shouldWarnBeforeClose) {
      event.preventDefault();
      (event as BeforeUnloadEvent).returnValue = "";
    }
  };

  private onAuthLogin = () => {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    this.lastError = null;
    this.retryCount = 0;
    if (this.hasQueuedMutations()) {
      this.scheduleSave(0);
    } else {
      this.refreshSyncStatus();
    }
  };

  private onOffline = () => {
    this.refreshSyncStatus();
  };

  private onOnline = () => {
    this.retryCount = 0;
    this.lastError = null;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.refreshSyncStatus();
    void (async () => {
      if (this.hasPendingMutations()) {
        await this.save();
      }
      if (this.sseClient.isClosed()) {
        void this.initSSE();
      }
      await this.applyDelta();
    })();
  };

  private onVisibilityOrFocus = () => {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;

    const sseClosed = this.sseClient.isClosed();
    if (sseClosed) {
      void this.initSSE();
    }

    const now = Date.now();
    if (
      !sseClosed &&
      this.lastSyncAt > 0 &&
      now - this.lastSyncAt < this.FOCUS_SYNC_THRESHOLD_MS
    ) {
      return;
    }

    if (now - this.lastDeltaFetchTime < 1000) return;
    this.lastDeltaFetchTime = now;

    void this.applyDelta();
  };

  private async applyDelta(targetServerTime?: string): Promise<void> {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    if (this.isFetchingDelta) {
      this.hasPendingDelta = true;
      return;
    }
    this.isFetchingDelta = true;
    this.refreshSyncStatus();
    try {
      do {
        this.hasPendingDelta = false;
        this.lastDeltaFetchTime = Date.now();
        const since = this.lastServerTime ?? undefined;
        const response = await api.loadNodes(
          this.opts.deskId,
          since,
          this.backgroundAbortController.signal,
        );
        if (this.isUnmounted || core.serverPersistence !== this) return;
        if (response) {
          this.lastSyncAt = Date.now();
          if (response.serverTime) {
            this.lastServerTime = response.serverTime;
          } else if (targetServerTime) {
            this.lastServerTime = targetServerTime;
          }

          const deltaNodes = (response.nodes || []).filter(
            (n: { _id?: string }) => !this.isPendingOrInFlightDelete(n._id),
          );
          const removedBatch = Array.from(this.pendingRemovedIds);
          this.pendingRemovedIds.clear();
          const deltaSnapshot: DeskSnapshot = {
            nodes: deltaNodes,
            pageNode: response.pageNode || null,
            ...(removedBatch.length > 0 ? { removedIds: removedBatch } : {}),
          };

          if (this.isUnmounted || core.serverPersistence !== this) return;

          if (
            core.nodeManager &&
            (deltaSnapshot.nodes.length > 0 ||
              deltaSnapshot.pageNode ||
              (deltaSnapshot.removedIds && deltaSnapshot.removedIds.length > 0))
          ) {
            const { nodes: protectedNodes, ids: protectedIds } =
              this.getProtectedDirtySet();
            core.nodeManager.applyDeltaSnapshot(
              deltaSnapshot,
              protectedNodes,
              protectedIds,
            );
          }
          this.cacheCurrentNodes();
        }
      } while (this.hasPendingDelta && !this.isUnmounted && core.serverPersistence === this);
    } catch (err) {
      console.warn("[ServerPersistence] Ошибка применения SSE-дельты:", err);
    } finally {
      this.isFetchingDelta = false;
      this.refreshSyncStatus();
    }
  }

  private async initSSE(): Promise<void> {
    await this.sseClient.connect();
  }

  private closeSSE(): void {
    this.sseClient.destroy();
  }

  unmount() {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    // Сохраняем актуальный кэш доски и фиксируем dirty-ноды в plain INodeDB-снимки до очистки NodeManager
    this.cacheCurrentNodes(true);
    for (const node of this.dirtyNodes) {
      if (node._id !== "") {
        const db = toDBWithDirtyFields(node);
        const key = db._id || String(node.lID || db.s || "");
        if (key) this.restoredDirtyNodes.set(key, db);
      }
    }
    this.dirtyNodes.clear();
    const unmountSnapshot = this.collectAllPendingSnapshot();
    if (
      (unmountSnapshot.nodes.length > 0 || unmountSnapshot.deleteIds.length > 0) &&
      typeof savePendingMutationsSyncBackup === "function"
    ) {
      savePendingMutationsSyncBackup(
        this.opts.deskId,
        unmountSnapshot.nodes,
        unmountSnapshot.deleteIds,
      );
    }
    this.persistPendingMutations();

    this.isUnmounted = true;
    this.isBackgroundLoading = false;
    this.isFetchingDelta = false;
    this.lastError = null;
    syncStatus.reset();
    if (this.reconciliationTimer !== null) {
      clearInterval(this.reconciliationTimer);
      this.reconciliationTimer = null;
    }
    this.backgroundAbortController.abort();
    this.closeSSE();
    this.unsubscribers.forEach((fn) => fn());
    this.unsubscribers = [];
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", this.onBeforeUnload);
      window.removeEventListener("pagehide", this.onBeforeUnload);
      window.removeEventListener("focus", this.onVisibilityOrFocus);
      window.removeEventListener("online", this.onOnline);
      window.removeEventListener("offline", this.onOffline);
      window.removeEventListener("auth:login", this.onAuthLogin);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityOrFocus);
    }

    if (this.hasQueuedMutations()) {
      if (this.isSaving) {
        this.isFlushingUnmount = true;
      } else {
        void this.save(true);
      }
    }
  }
}
