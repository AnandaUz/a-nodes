import api from "@/features/core/api";
import { core, EVENTS } from "./core";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import { toDB, toDBWithDirtyFields, type INodeDB } from "@shared/types/INodeDB";
import type { BreadcrumbItem } from "./interfaces";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import { getUser } from "@services/auth.service";
import {
  deskSnapshotStore,
  savePendingMutationsSyncBackup,
} from "@services/storage";
import { PersistenceSSEClient } from "./persistenceSSE";
import { tabSyncChannel } from "@/services/storage/tabSyncChannel";
import { syncStatus } from "./syncStatus";
import { PersistenceQueue } from "./persistence/PersistenceQueue";
import { PersistenceHydrator } from "./persistence/PersistenceHydrator";
import { PersistenceDeltaSync } from "./persistence/PersistenceDeltaSync";
import { DEBOUNCE_MS, PersistenceSaver } from "./persistence/PersistenceSaver";

interface ServerPersistenceOptions {
  apiUrl: string; // например '/api/desks'
  deskId: string;
  token?: string | undefined; // JWT из твоей auth-системы
}

export class ServerPersistence {
  private opts: ServerPersistenceOptions;

  private queue: PersistenceQueue = new PersistenceQueue();
  private hydrator: PersistenceHydrator = new PersistenceHydrator();
  private deltaSync: PersistenceDeltaSync = new PersistenceDeltaSync();
  private saver: PersistenceSaver;

  private cacheTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribers: Array<() => void> = [];
  private isBackgroundLoading = false;
  private isUnmounted = false;

  private readonly FOCUS_SYNC_THRESHOLD_MS = 30000;

  private sseClient: PersistenceSSEClient;
  private backgroundAbortController: AbortController = new AbortController();
  private lastBreadcrumbs: BreadcrumbItem[] | null = null;
  private reconciliationTimer: ReturnType<typeof setInterval> | null = null;
  private hasPendingRemoteSync = false;
  private pendingRemoteServerTime: string | undefined = undefined;

  get isSaving(): boolean {
    return this.saver.isSaving;
  }

  get dirtyNodes(): Set<LNode> {
    return this.queue.dirtyNodes;
  }
  set dirtyNodes(v: Set<LNode>) {
    this.queue.dirtyNodes = v;
  }

  get restoredDirtyNodes(): Map<string, INodeDB> {
    return this.queue.restoredDirtyNodes;
  }
  set restoredDirtyNodes(v: Map<string, INodeDB>) {
    this.queue.restoredDirtyNodes = v;
  }

  get pendingDeleteIds(): Set<string> {
    return this.queue.pendingDeleteIds;
  }
  set pendingDeleteIds(v: Set<string>) {
    this.queue.pendingDeleteIds = v;
  }

  get inFlightDirtyNodes(): Map<LNode, INodeDB> {
    return this.queue.inFlightDirtyNodes;
  }

  get inFlightRestoredNodes(): Map<string, INodeDB> {
    return this.queue.inFlightRestoredNodes;
  }

  get inFlightDeleteIds(): Set<string> {
    return this.queue.inFlightDeleteIds;
  }

  get retryCount(): number {
    return this.queue.retryCount;
  }
  set retryCount(v: number) {
    this.queue.retryCount = v;
  }

  get lastError(): string | null {
    return this.queue.lastError;
  }
  set lastError(v: string | null) {
    this.queue.lastError = v;
  }

  get lastServerTime(): string | null {
    return this.deltaSync.lastServerTime;
  }
  set lastServerTime(v: string | null) {
    this.deltaSync.lastServerTime = v;
  }

  get serverClockOffsetMs(): number | null {
    return this.deltaSync.serverClockOffsetMs;
  }
  set serverClockOffsetMs(v: number | null) {
    this.deltaSync.serverClockOffsetMs = v;
  }

  get lastSyncAt(): number {
    return this.deltaSync.lastSyncAt;
  }
  set lastSyncAt(v: number) {
    this.deltaSync.lastSyncAt = v;
  }

  constructor(opts: ServerPersistenceOptions) {
    this.opts = opts;
    this.saver = new PersistenceSaver({
      deskId: opts.deskId,
      token: opts.token,
      queue: this.queue,
      deltaSync: this.deltaSync,
      getAbortSignal: () => this.backgroundAbortController.signal,
      isActive: () => !this.isUnmounted && core.serverPersistence === this,
      isUnmounted: () => this.isUnmounted,
      onRefreshSyncStatus: (extra) => this.refreshSyncStatus(extra),
      onCacheCurrentNodes: (immediate) => this.cacheCurrentNodes(immediate),
    });
    this.sseClient = new PersistenceSSEClient({
      deskId: opts.deskId,
      isActive: () => !this.isUnmounted && core.serverPersistence === this,
      onNodesUpdated: (serverTime, removedIds) => {
        if (removedIds) {
          this.deltaSync.addPendingRemovedIds(removedIds);
        }
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.hasPendingRemoteSync = true;
          if (serverTime) {
            this.pendingRemoteServerTime = serverTime;
          }
        } else {
          void this.applyDelta(serverTime);
        }
      },
      onReconnect: () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.hasPendingRemoteSync = true;
        } else {
          void this.applyDelta();
        }
      },
    });

    const unsubTabSync = tabSyncChannel.subscribe((msg) => {
      if (this.isUnmounted || core.serverPersistence !== this) return;

      if (msg.type === "sse_reconnected") {
        if (msg.senderId === api.clientId) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.hasPendingRemoteSync = true;
        } else {
          void this.applyDelta();
        }
        return;
      }

      if (msg.deskId !== this.opts.deskId || msg.senderId === api.clientId) return;

      if (msg.type === "desk_mutation") {
        if (msg.removedIds) {
          this.deltaSync.addPendingRemovedIds(msg.removedIds);
        }
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.hasPendingRemoteSync = true;
          if (msg.serverTime) {
            this.pendingRemoteServerTime = msg.serverTime;
          }
        } else {
          void this.applyDelta(msg.serverTime);
        }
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
    (this.reconciliationTimer as unknown as { unref?: () => void })?.unref?.();
  }

  async init(): Promise<void> {
    const { hasCache, cachedSnapshot, lastBreadcrumbs, lastServerTime } =
      await this.hydrator.initHydration(
        this.opts.deskId,
        this.queue.restoredDirtyNodes,
        this.queue.pendingDeleteIds,
      );

    if (this.isUnmounted || core.serverPersistence !== this) return;
    if (lastBreadcrumbs) this.lastBreadcrumbs = lastBreadcrumbs;
    if (lastServerTime) {
      this.deltaSync.lastServerTime = lastServerTime;
      this.deltaSync.updateServerClockOffset(lastServerTime);
    }

    if (this.queue.hasQueuedMutations()) {
      this.scheduleSave();
    }

    if (hasCache) {
      void (async () => {
        this.isBackgroundLoading = true;
        this.refreshSyncStatus();
        try {
          const res = await this.hydrator.runBackgroundLoad({
            deskId: this.opts.deskId,
            cachedSnapshot,
            backgroundAbortController: this.backgroundAbortController,
            restoredDirtyNodes: this.queue.restoredDirtyNodes,
            serverClockOffsetMs: this.deltaSync.serverClockOffsetMs,
            isPendingOrInFlightDelete: (id) => this.queue.isPendingOrInFlightDelete(id),
            getProtectedDirtySet: () => this.queue.getProtectedDirtySet(),
            hasPendingMutations: () => this.queue.hasPendingMutations(),
            isUnmounted: () => this.isUnmounted || core.serverPersistence !== this,
            onCacheCurrentNodes: () => this.cacheCurrentNodes(),
            onStatusChange: () => this.refreshSyncStatus(),
          });
          if (res.lastServerTime) {
            this.deltaSync.lastServerTime = res.lastServerTime;
            this.deltaSync.updateServerClockOffset(res.lastServerTime);
          }
          if (res.lastBreadcrumbs) this.lastBreadcrumbs = res.lastBreadcrumbs;
          if (res.lastSyncAt) this.deltaSync.lastSyncAt = res.lastSyncAt;
          if (res.serverClockOffsetMs !== null && res.serverClockOffsetMs !== undefined) {
            this.deltaSync.serverClockOffsetMs = res.serverClockOffsetMs;
          }
        } catch (err: unknown) {
          if ((err as { name?: string })?.name !== "AbortError") {
            console.warn("[ServerPersistence] Фоновая загрузка нод не удалась:", err);
          }
        } finally {
          this.isBackgroundLoading = false;
          this.refreshSyncStatus();
        }
      })();
    } else {
      await this.hydrator
        .loadFreshSnapshot({
          deskId: this.opts.deskId,
          cachedSnapshot,
          signal: this.backgroundAbortController.signal,
          restoredDirtyNodes: this.queue.restoredDirtyNodes,
          serverClockOffsetMs: this.deltaSync.serverClockOffsetMs,
          isPendingOrInFlightDelete: (id) => this.queue.isPendingOrInFlightDelete(id),
          getProtectedDirtySet: () => this.queue.getProtectedDirtySet(),
          hasPendingMutations: () => this.queue.hasPendingMutations(),
          isUnmounted: () => this.isUnmounted || core.serverPersistence !== this,
          onCacheCurrentNodes: () => this.cacheCurrentNodes(),
        })
        .then((res) => {
          if (res.lastServerTime) {
            this.deltaSync.lastServerTime = res.lastServerTime;
            this.deltaSync.updateServerClockOffset(res.lastServerTime);
          }
          if (res.lastBreadcrumbs) this.lastBreadcrumbs = res.lastBreadcrumbs;
          if (res.lastSyncAt) this.deltaSync.lastSyncAt = res.lastSyncAt;
          if (res.serverClockOffsetMs !== null && res.serverClockOffsetMs !== undefined) {
            this.deltaSync.serverClockOffsetMs = res.serverClockOffsetMs;
          }
        })
        .catch((err: unknown) => {
          if ((err as { name?: string })?.name !== "AbortError") {
            console.warn("[ServerPersistence] Загрузка нод не удалась:", err);
          }
        });
    }

    if (this.isUnmounted || core.serverPersistence !== this) return;

    void this.initSSE();
  }

  private refreshSyncStatus(extra?: { lastSyncTime?: number }): void {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    const pendingCount = this.queue.getPendingCount();

    if (this.queue.lastError) {
      syncStatus.setStatus({
        state: "error",
        pendingCount,
        errorMessage: this.queue.lastError,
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

    if (this.isBackgroundLoading || this.deltaSync.isFetchingDelta) {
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

  createNode(node: LNode, onCreated?: (id: string) => void): void {
    if (node.isLockedInOutFrame) return;
    this.queue.enqueueCreate(node, this.opts.deskId, onCreated);
    this.queue.persistPendingMutations(this.opts.deskId);
    this.cacheCurrentNodes();
    this.scheduleSave();
  }

  async updateNode(node: LNode): Promise<void> {
    if (node.isLockedInOutFrame) return;
    if (node.inTrash) {
      this.deleteNode(node);
      return;
    }
    this.queue.enqueueUpdate(node);
    this.queue.persistPendingMutations(this.opts.deskId);
    this.cacheCurrentNodes();
    this.scheduleSave();
  }

  deleteNode(node: LNode): void {
    if (node.isLockedInOutFrame) return;
    this.queue.enqueueDelete(node);
    this.queue.persistPendingMutations(this.opts.deskId);
    this.cacheCurrentNodes();
    this.scheduleSave();
  }

  private async save(allowWhenUnmounted = false): Promise<void> {
    await this.saver.saveDirtyNodes(allowWhenUnmounted);
  }

  scheduleSave(delayMs = DEBOUNCE_MS, preserveError = false): void {
    this.saver.scheduleSave(delayMs, preserveError);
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
              !this.queue.isPendingOrInFlightDelete(n._id),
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
          ...(this.deltaSync.lastServerTime
            ? { serverTime: this.deltaSync.lastServerTime }
            : {}),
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
    this.saver.flushSync();

    const currentState = syncStatus.getStatus().state;
    const isOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    const shouldWarnBeforeClose =
      this.queue.hasPendingMutations() &&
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
    this.queue.lastError = null;
    this.queue.resetRetry();
    if (this.queue.hasQueuedMutations()) {
      this.scheduleSave(0);
    } else {
      this.refreshSyncStatus();
    }
  };

  private onOffline = () => {
    this.refreshSyncStatus();
  };

  private onOnline = () => {
    this.queue.resetRetry();
    this.queue.lastError = null;
    this.saver.cancelDebounce();
    this.refreshSyncStatus();
    void (async () => {
      if (this.queue.hasPendingMutations()) {
        await this.save();
      }
      if (this.sseClient.isClosed()) {
        void this.initSSE();
      }
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        await this.applyDelta();
      } else {
        this.hasPendingRemoteSync = true;
      }
    })();
  };

  private onVisibilityOrFocus = () => {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    if (typeof document === "undefined" || document.visibilityState !== "visible")
      return;

    const sseClosed = this.sseClient.isClosed();
    if (sseClosed) {
      void this.initSSE();
    }

    if (this.hasPendingRemoteSync) {
      this.hasPendingRemoteSync = false;
      const targetTime = this.pendingRemoteServerTime;
      this.pendingRemoteServerTime = undefined;
      void this.applyDelta(targetTime);
      return;
    }

    const now = Date.now();
    if (
      !sseClosed &&
      this.deltaSync.lastSyncAt > 0 &&
      now - this.deltaSync.lastSyncAt < this.FOCUS_SYNC_THRESHOLD_MS
    ) {
      return;
    }

    if (now - this.deltaSync.lastDeltaFetchTime < 1000) return;
    this.deltaSync.lastDeltaFetchTime = now;

    void this.applyDelta();
  };

  private async applyDelta(targetServerTime?: string): Promise<void> {
    await this.deltaSync.applyDelta({
      deskId: this.opts.deskId,
      targetServerTime,
      signal: this.backgroundAbortController.signal,
      getProtectedDirtySet: () => this.queue.getProtectedDirtySet(),
      isPendingOrInFlightDelete: (id) => this.queue.isPendingOrInFlightDelete(id),
      onCacheCurrentNodes: () => this.cacheCurrentNodes(),
      isUnmounted: () => this.isUnmounted || core.serverPersistence !== this,
      onSyncStatusChange: () => this.refreshSyncStatus(),
    });
  }

  private async initSSE(): Promise<void> {
    await this.sseClient.connect();
  }

  private closeSSE(): void {
    this.sseClient.destroy();
  }

  unmount() {
    this.saver.cancelDebounce();

    this.cacheCurrentNodes(true);
    for (const node of this.queue.dirtyNodes) {
      if (node._id !== "") {
        const db = toDBWithDirtyFields(node);
        const key = db._id || String(node.lID || db.s || "");
        if (key) this.queue.restoredDirtyNodes.set(key, db);
      }
    }
    this.queue.dirtyNodes.clear();
    const unmountSnapshot = this.queue.collectAllPendingSnapshot();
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
    this.queue.persistPendingMutations(this.opts.deskId);

    this.isUnmounted = true;
    this.isBackgroundLoading = false;
    this.deltaSync.isFetchingDelta = false;
    this.queue.lastError = null;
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

    this.saver.flushOnUnmount();
  }
}
