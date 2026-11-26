import api from "@/features/core/api";
import { core, EVENTS } from "./core";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import { toDB, toDBWithDirtyFields } from "@shared/types/INodeDB";
import type { BreadcrumbItem } from "./interfaces";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import { getUser } from "@services/auth.service";
import {
  deskSnapshotStore,
  savePendingMutationsSyncBackup,
  addQuarantinedNode,
} from "@services/storage";
import { PersistenceSSEClient } from "./persistenceSSE";
import { tabSyncChannel } from "@/services/storage/tabSyncChannel";
import { syncStatus } from "./syncStatus";
import { PersistenceQueue } from "./persistence/PersistenceQueue";
import { PersistenceHydrator } from "./persistence/PersistenceHydrator";
import { PersistenceDeltaSync } from "./persistence/PersistenceDeltaSync";

interface ServerPersistenceOptions {
  apiUrl: string; // например '/api/desks'
  deskId: string;
  token?: string | undefined; // JWT из твоей auth-системы
}

const DEBOUNCE_MS = 1000;

export class ServerPersistence {
  private opts: ServerPersistenceOptions;

  private queue: PersistenceQueue = new PersistenceQueue();
  private hydrator: PersistenceHydrator = new PersistenceHydrator();
  private deltaSync: PersistenceDeltaSync = new PersistenceDeltaSync();

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private cacheTimer: ReturnType<typeof setTimeout> | null = null;
  private isScheduleMicrotaskQueued = false;
  private unsubscribers: Array<() => void> = [];
  private isSaving = false;
  private isBackgroundLoading = false;
  private isUnmounted = false;
  private isFlushingUnmount = false;

  private readonly FOCUS_SYNC_THRESHOLD_MS = 30000;

  private sseClient: PersistenceSSEClient;
  private backgroundAbortController: AbortController = new AbortController();
  private lastBreadcrumbs: BreadcrumbItem[] | null = null;
  private reconciliationTimer: ReturnType<typeof setInterval> | null = null;

  get dirtyNodes(): Set<LNode> {
    return this.queue.dirtyNodes;
  }
  set dirtyNodes(v: Set<LNode>) {
    this.queue.dirtyNodes = v;
  }

  get restoredDirtyNodes(): Map<string, any> {
    return this.queue.restoredDirtyNodes;
  }
  set restoredDirtyNodes(v: Map<string, any>) {
    this.queue.restoredDirtyNodes = v;
  }

  get pendingDeleteIds(): Set<string> {
    return this.queue.pendingDeleteIds;
  }
  set pendingDeleteIds(v: Set<string>) {
    this.queue.pendingDeleteIds = v;
  }

  get inFlightDirtyNodes(): Map<LNode, any> {
    return this.queue.inFlightDirtyNodes;
  }

  get inFlightRestoredNodes(): Map<string, any> {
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
    this.sseClient = new PersistenceSSEClient({
      deskId: opts.deskId,
      isActive: () => !this.isUnmounted && core.serverPersistence === this,
      onNodesUpdated: (serverTime, removedIds) => {
        if (removedIds) {
          this.deltaSync.addPendingRemovedIds(removedIds);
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
          this.deltaSync.addPendingRemovedIds(msg.removedIds);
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
    if (
      !allowWhenUnmounted &&
      (this.isUnmounted || core.serverPersistence !== this)
    ) {
      return;
    }
    if (this.isSaving || !this.queue.hasQueuedMutations()) {
      return;
    }
    this.isSaving = true;
    this.queue.lastError = null;
    this.refreshSyncStatus();

    const { snapshot, deleteIds, itemsToSend, dirtySnapshots, restoredList } =
      this.queue.prepareBatch();

    let hasChanges = false;
    let retryScheduled = false;
    const signal = allowWhenUnmounted
      ? undefined
      : this.backgroundAbortController.signal;

    try {
      if (snapshot.length > 0) {
        try {
          const saveRes = await api.saveNodes(snapshot, signal);
          this.queue.inFlightRestoredNodes.clear();
          this.queue.inFlightDirtyNodes.clear();
          const returnedServerTime = this.queue.applyBatchSaveSuccess(
            itemsToSend,
            saveRes,
            this.isUnmounted,
          );
          if (returnedServerTime) {
            this.deltaSync.updateServerClockOffset(returnedServerTime);
            if (
              !this.deltaSync.lastServerTime ||
              new Date(returnedServerTime) > new Date(this.deltaSync.lastServerTime)
            ) {
              this.deltaSync.lastServerTime = returnedServerTime;
            }
          }
          this.queue.resetRetry();
          this.deltaSync.lastSyncAt = Date.now();
          hasChanges = true;
          tabSyncChannel.postMessage({
            type: "desk_mutation",
            deskId: this.opts.deskId,
            senderId: api.clientId,
            ...(returnedServerTime ? { serverTime: returnedServerTime } : {}),
          });
        } catch (err: unknown) {
          this.queue.inFlightRestoredNodes.clear();
          this.queue.inFlightDirtyNodes.clear();
          const { isAuth, isBadRequest, isOtherTerminal, msg } =
            this.queue.classifySaveError(err);

          if (isAuth) {
            this.queue.restoreItemsToQueue(itemsToSend, this.isUnmounted);
            const { nodes: backupNodes, deleteIds: backupDeletes } =
              this.queue.collectAllPendingSnapshot();
            if (typeof savePendingMutationsSyncBackup === "function") {
              savePendingMutationsSyncBackup(
                this.opts.deskId,
                backupNodes,
                backupDeletes,
              );
            }
            console.error(
              "[ServerPersistence] Ошибка авторизации при сохранении (401):",
              err,
            );
            this.queue.lastError = msg || "Сессия истекла";
            this.queue.resetRetry();
            this.refreshSyncStatus();
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("toast:error", {
                  detail: { message: this.queue.lastError },
                }),
              );
            }
          } else if (isBadRequest) {
            if (itemsToSend.length > 1) {
              let quarantinedCount = 0;
              let lastServerTimeFromSingle: string | undefined;
              let singleLastError = msg || "Ошибка валидации ноды (400)";

              for (let i = 0; i < itemsToSend.length; i++) {
                const item = itemsToSend[i]!;
                try {
                  const singleRes = await api.saveNodes([item.db], signal);
                  const returnedTime = this.queue.applyBatchSaveSuccess(
                    [item],
                    singleRes,
                    this.isUnmounted,
                  );
                  lastServerTimeFromSingle =
                    returnedTime ?? lastServerTimeFromSingle;
                  if (returnedTime) {
                    this.deltaSync.updateServerClockOffset(returnedTime);
                  }
                  hasChanges = true;
                  this.deltaSync.lastSyncAt = Date.now();
                } catch (singleErr: unknown) {
                  const singleClass = this.queue.classifySaveError(singleErr);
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
                    this.queue.restoreItemsToQueue(
                      itemsToSend.slice(i),
                      this.isUnmounted,
                    );
                    this.queue.lastError = singleClass.msg || "Сессия истекла";
                    this.queue.resetRetry();
                    break;
                  } else if (singleClass.isOtherTerminal) {
                    singleLastError = singleClass.msg || "Ошибка сохранения";
                    console.error(
                      "[ServerPersistence] Терминальная ошибка сохранения ноды:",
                      singleErr,
                    );
                  } else {
                    this.queue.restoreItemsToQueue(
                      itemsToSend.slice(i),
                      this.isUnmounted,
                    );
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
                this.queue.lastError = singleLastError;
                this.queue.resetRetry();
                this.refreshSyncStatus();
                if (typeof window !== "undefined") {
                  window.dispatchEvent(
                    new CustomEvent("toast:error", {
                      detail: { message: this.queue.lastError },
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
              this.queue.lastError = msg || "Ошибка сохранения";
              this.queue.resetRetry();
              this.refreshSyncStatus();
              if (typeof window !== "undefined") {
                window.dispatchEvent(
                  new CustomEvent("toast:error", {
                    detail: { message: this.queue.lastError },
                  }),
                );
              }
            }
          } else if (isOtherTerminal) {
            console.error("[ServerPersistence] Терминальная ошибка сохранения:", err);
            this.queue.lastError = msg || "Ошибка сохранения";
            this.queue.resetRetry();
            this.refreshSyncStatus();
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("toast:error", {
                  detail: { message: this.queue.lastError },
                }),
              );
            }
          } else {
            this.queue.restoreItemsToQueue(
              dirtySnapshots.map((s) => ({ node: s.node, db: s.db })),
              this.isUnmounted,
            );
            this.queue.restoreItemsToQueue(
              restoredList.map((db) => ({ db })),
              this.isUnmounted,
            );
            console.warn("[ServerPersistence] Ошибка сохранения:", err);
            this.handleRetryError();
            retryScheduled = true;
          }
        }
      }

      if (deleteIds.length > 0) {
        try {
          await api.deleteNodesBatch(deleteIds);
          this.queue.inFlightDeleteIds.clear();
          hasChanges = true;
          tabSyncChannel.postMessage({
            type: "desk_mutation",
            deskId: this.opts.deskId,
            senderId: api.clientId,
            removedIds: deleteIds,
          });
        } catch (err) {
          this.queue.inFlightDeleteIds.clear();
          const isNotFound =
            err instanceof Error &&
            (err.message.includes("404") || err.message.includes("400"));
          if (!isNotFound) {
            const reEditedIds = new Set(
              Array.from(this.queue.dirtyNodes)
                .map((n) => n._id)
                .filter((id): id is string => Boolean(id)),
            );
            deleteIds.forEach((id) => {
              if (
                !reEditedIds.has(id) &&
                !this.queue.restoredDirtyNodes.has(id)
              ) {
                this.queue.pendingDeleteIds.add(id);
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
      this.queue.clearInFlight();
      this.queue.persistPendingMutations(this.opts.deskId);
      this.isSaving = false;
      if (
        !this.isUnmounted &&
        core.serverPersistence === this &&
        this.queue.hasQueuedMutations()
      ) {
        this.refreshSyncStatus();
        if (!this.queue.lastError && !retryScheduled) {
          this.scheduleSave();
        }
      } else if (this.isFlushingUnmount && this.queue.hasQueuedMutations()) {
        this.isFlushingUnmount = false;
        if (hasChanges) {
          void this.save(true);
        }
      } else {
        this.refreshSyncStatus(
          hasChanges ? { lastSyncTime: Date.now() } : undefined,
        );
      }
    }
  }

  private handleRetryError(): void {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      this.refreshSyncStatus();
      return;
    }
    this.refreshSyncStatus();
    const delay = this.queue.handleRetryBackoff();
    this.scheduleSave(delay);
  }

  scheduleSave(delayMs = DEBOUNCE_MS): void {
    if (this.isUnmounted || core.serverPersistence !== this) return;
    this.queue.lastError = null;
    this.refreshSyncStatus();
    if (this.isScheduleMicrotaskQueued) return;
    this.isScheduleMicrotaskQueued = true;
    queueMicrotask(() => {
      this.isScheduleMicrotaskQueued = false;
      if (this.isUnmounted || core.serverPersistence !== this) return;
      if (!this.queue.hasQueuedMutations()) return;
      if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        if (this.isUnmounted || core.serverPersistence !== this) return;
        void this.save();
        this.debounceTimer = null;
      }, delayMs);
    });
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
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const { nodes, deleteIds } = this.queue.collectAllPendingSnapshot();
    if (typeof savePendingMutationsSyncBackup === "function") {
      savePendingMutationsSyncBackup(this.opts.deskId, nodes, deleteIds);
    }
    this.queue.persistPendingMutations(this.opts.deskId);
    this.cacheCurrentNodes(true);
    this.queue.flushSync(this.opts.token);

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
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.refreshSyncStatus();
    void (async () => {
      if (this.queue.hasPendingMutations()) {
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
    if (typeof document === "undefined" || document.visibilityState !== "visible")
      return;

    const sseClosed = this.sseClient.isClosed();
    if (sseClosed) {
      void this.initSSE();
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
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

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

    if (this.queue.hasQueuedMutations()) {
      if (this.isSaving) {
        this.isFlushingUnmount = true;
      } else {
        void this.save(true);
      }
    }
  }
}
