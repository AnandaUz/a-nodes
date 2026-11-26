import api from "@/features/core/api";
import { core, EVENTS } from "./core";
import Tools from "./Tools";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import { toDB, type INodeDB } from "@shared/types/INodeDB";
import type { DeskSnapshot } from "./interfaces";
import { areSnapshotsEqual } from "@/features/nodes/snapshotUtils";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import {
  deskSnapshotStore,
  getPendingMutations,
  savePendingMutations,
} from "@services/storage";
import { flushPendingViaKeepalive } from "./persistenceKeepalive";
import { PersistenceSSEClient } from "./persistenceSSE";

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
  private isUnmounted = false;
  private isFlushingUnmount = false;

  private sseClient: PersistenceSSEClient;
  private lastServerTime: string | null = null;
  private isFetchingDelta = false;
  private hasPendingDelta = false;
  private lastDeltaFetchTime = 0;

  constructor(opts: ServerPersistenceOptions) {
    this.opts = opts;
    this.sseClient = new PersistenceSSEClient({
      deskId: opts.deskId,
      isActive: () => !this.isUnmounted && core.serverPersistence === this,
      onNodesUpdated: (serverTime) => {
        void this.applyDelta(serverTime);
      },
    });

    this.unsubscribers = [
      core.store.on(EVENTS.node.updated, (node) => {
        this.updateNode(node);
      }),
      core.store.on(EVENTS.node.inTrash, (node) => {
        this.deleteNode(node);
      }),
    ];

    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", this.onBeforeUnload);
      window.addEventListener("focus", this.onVisibilityOrFocus);
      window.addEventListener("online", this.onOnline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityOrFocus);
    }
  }
  async init(): Promise<void> {
    let hasCache = false;
    let cachedSnapshot: DeskSnapshot | null = null;
    try {
      const [cached, pending] = await Promise.all([
        deskSnapshotStore.getSnapshot(this.opts.deskId),
        getPendingMutations(this.opts.deskId),
      ]);
      if (this.isUnmounted || core.serverPersistence !== this) return;

      if (pending) {
        for (const node of pending.nodes) {
          const key = node._id || String(node.s ?? "");
          if (key) this.restoredDirtyNodes.set(key, node);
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
      if (pending) {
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
        const effectiveCached: DeskSnapshot = {
          nodes: mergedNodes,
          pageNode: cached?.pageNode ?? null,
          ...(cached?.breadcrumbs ? { breadcrumbs: cached.breadcrumbs } : {}),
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
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("loader:mini:show"));
        }
        try {
          await this.load(cachedSnapshot);
        } catch (err) {
          console.warn("[ServerPersistence] Фоновая загрузка нод не удалась:", err);
        } finally {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("loader:mini:hide"));
          }
        }
      })();
    } else {
      await this.load().catch((err) => {
        console.warn("[ServerPersistence] Загрузка нод не удалась:", err);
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
        const db = toDB(node);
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
    } catch {}
  }

  private async load(cachedSnapshot?: DeskSnapshot | null): Promise<void> {
    if (this.hasQueuedMutations()) {
      await this.save();
    }
    if (this.isUnmounted || core.serverPersistence !== this) return;

    const response = await api.loadNodes(this.opts.deskId);
    if (this.isUnmounted || core.serverPersistence !== this) return;
    if (response) {
      if (response.serverTime) {
        this.lastServerTime = response.serverTime;
      }
      const nodes = (response.nodes || []).filter(
        (n: { _id?: string }) => !this.isPendingOrInFlightDelete(n._id),
      );
      const freshSnapshot: DeskSnapshot = {
        nodes,
        pageNode: response.pageNode || null,
        breadcrumbs: response.breadcrumbs || [],
      };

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
      db: toDB(node),
    }));

    const snapshotMap = new Map<string, INodeDB>();
    for (const [, db] of restoredEntries) {
      if (db._id && (this.pendingDeleteIds.has(db._id) || this.inFlightDeleteIds.has(db._id))) continue;
      const key = db._id || String(db.s ?? "");
      if (key && !snapshotMap.has(key)) snapshotMap.set(key, db);
    }
    for (const { node, db } of dirtySnapshots) {
      if (node.inTrash || (db._id && (this.pendingDeleteIds.has(db._id) || this.inFlightDeleteIds.has(db._id)))) continue;
      const key = db._id || String(node.lID || "") || String(db.s ?? "");
      if (key) snapshotMap.set(key, db);
    }
    const snapshot = Array.from(snapshotMap.values());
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
    try {
      if (snapshot.length > 0) {
        try {
          const ids = await api.saveNodes(snapshot);
          this.inFlightRestoredNodes.clear();
          this.inFlightDirtyNodes.clear();
          if (
            Array.isArray(ids) &&
            !this.isUnmounted &&
            core.serverPersistence === this
          ) {
            const offset = restoredList.length;
            dirtyList.forEach((node, index) => {
              const savedId = ids[offset + index];
              const cb = this.pendingCreateCallbacks.get(node);
              if (cb && savedId) {
                this.pendingCreateCallbacks.delete(node);
                cb(savedId);
              }
              if (savedId) {
                node._id = savedId;
              }
            });
          }
          hasChanges = true;
        } catch (err) {
          this.inFlightRestoredNodes.clear();
          this.inFlightDirtyNodes.clear();
          // при ошибке возвращаем ноды обратно в очередь, не воскрешая удалённые
          const currentLiveIds = new Set(
            Array.from(this.dirtyNodes)
              .map((n) => n._id)
              .filter((id): id is string => Boolean(id)),
          );
          dirtySnapshots.forEach(({ node, db }) => {
            const id = db._id || node._id;
            if (node.inTrash || (id && this.isPendingOrInFlightDelete(id))) return;
            if (this.isUnmounted) {
              const key = id || String(db.s ?? "");
              if (key && !this.restoredDirtyNodes.has(key)) {
                this.restoredDirtyNodes.set(key, db);
              }
            } else {
              this.dirtyNodes.add(node);
              if (id) currentLiveIds.add(id);
            }
          });
          restoredList.forEach((n) => {
            if (n.inTrash || (n._id && this.isPendingOrInFlightDelete(n._id))) return;
            if (n._id && currentLiveIds.has(n._id)) return;
            const key = n._id || String(n.s ?? "");
            if (key && !this.restoredDirtyNodes.has(key)) {
              this.restoredDirtyNodes.set(key, n);
            }
          });
          console.warn("[ServerPersistence] Ошибка сохранения:", err);
        }
      }

      if (deleteIds.length > 0) {
        try {
          await api.deleteNodesBatch(deleteIds);
          this.inFlightDeleteIds.clear();
          hasChanges = true;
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
        this.scheduleSave();
      } else if (this.isFlushingUnmount && this.hasQueuedMutations()) {
        this.isFlushingUnmount = false;
        if (hasChanges) {
          void this.save(true);
        }
      }
    }
  }

  scheduleSave(): void {
    if (this.isUnmounted || core.serverPersistence !== this) return;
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
      }, DEBOUNCE_MS);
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
        const pageNode = core.nodeManager.pageNode ? toDB(core.nodeManager.pageNode) : null;
        const breadcrumbs = breadcrumbsService.getItems();
        void deskSnapshotStore.setSnapshot(this.opts.deskId, {
          nodes,
          pageNode,
          ...(breadcrumbs.length > 0 ? { breadcrumbs } : {}),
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

  private onBeforeUnload = () => {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("loader:mini:hide"));
    }
    this.persistPendingMutations();
    this.cacheCurrentNodes(true);
    this.flushSync();
  };

  private onOnline = () => {
    void (async () => {
      if (this.hasPendingMutations()) {
        await this.save();
      }
      this.onVisibilityOrFocus();
    })();
  };

  private onVisibilityOrFocus = () => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;

    if (this.sseClient.isClosed()) {
      void this.initSSE();
    }

    const now = Date.now();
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
    try {
      do {
        this.hasPendingDelta = false;
        this.lastDeltaFetchTime = Date.now();
        const since = this.lastServerTime ?? undefined;
        const response = await api.loadNodes(this.opts.deskId, since);
        if (this.isUnmounted || core.serverPersistence !== this) return;
        if (response) {
          if (response.serverTime) {
            this.lastServerTime = response.serverTime;
          } else if (targetServerTime) {
            this.lastServerTime = targetServerTime;
          }

          const deltaNodes = (response.nodes || []).filter(
            (n: { _id?: string }) => !this.isPendingOrInFlightDelete(n._id),
          );
          const deltaSnapshot: DeskSnapshot = {
            nodes: deltaNodes,
            pageNode: response.pageNode || null,
          };

          if (this.isUnmounted || core.serverPersistence !== this) return;

          if (
            core.nodeManager &&
            (deltaSnapshot.nodes.length > 0 || deltaSnapshot.pageNode)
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
    }
  }

  private async initSSE(): Promise<void> {
    await this.sseClient.connect();
  }

  private closeSSE(): void {
    this.sseClient.close();
  }

  unmount() {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("loader:mini:hide"));
    }

    // Сохраняем актуальный кэш доски и фиксируем dirty-ноды в plain INodeDB-снимки до очистки NodeManager
    this.cacheCurrentNodes(true);
    for (const node of this.dirtyNodes) {
      if (node._id !== "") {
        const db = toDB(node);
        const key = db._id || String(node.lID || db.s || "");
        if (key) this.restoredDirtyNodes.set(key, db);
      }
    }
    this.dirtyNodes.clear();
    this.persistPendingMutations();

    this.isUnmounted = true;
    this.closeSSE();
    this.unsubscribers.forEach((fn) => fn());
    this.unsubscribers = [];
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", this.onBeforeUnload);
      window.removeEventListener("focus", this.onVisibilityOrFocus);
      window.removeEventListener("online", this.onOnline);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityOrFocus);
    }

    // Синхронный сброс keepalive-чанками (<= 48 KiB)
    this.flushSync();

    if (this.hasQueuedMutations()) {
      if (this.isSaving) {
        this.isFlushingUnmount = true;
      } else {
        void this.save(true);
      }
    }
  }
}
