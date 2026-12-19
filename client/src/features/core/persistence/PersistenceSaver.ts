import api from "@/features/core/api";
import {
  savePendingMutationsSyncBackup,
  addQuarantinedNode,
} from "@services/storage";
import { tabSyncChannel } from "@/services/storage/tabSyncChannel";
import { flushPendingViaKeepalive } from "../persistenceKeepalive";
import type { PersistenceQueue } from "./PersistenceQueue";
import type { PersistenceDeltaSync } from "./PersistenceDeltaSync";

export const DEBOUNCE_MS = 1000;

export interface PersistenceSaverContext {
  deskId: string;
  token?: string | undefined;
  queue: PersistenceQueue;
  deltaSync: PersistenceDeltaSync;
  getAbortSignal: () => AbortSignal;
  isActive: () => boolean;
  isUnmounted: () => boolean;
  onRefreshSyncStatus: (extra?: { lastSyncTime?: number }) => void;
  onCacheCurrentNodes: (immediate?: boolean) => void;
}

export class PersistenceSaver {
  private ctx: PersistenceSaverContext;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private isScheduleMicrotaskQueued = false;
  private isFlushingUnmount = false;
  private pendingBatchMutation: { key: string; mutationId: string } | null = null;
  isSaving = false;

  constructor(ctx: PersistenceSaverContext) {
    this.ctx = ctx;
  }

  cancelDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  async saveDirtyNodes(allowWhenUnmounted = false): Promise<void> {
    const { queue, deltaSync, deskId } = this.ctx;

    if (!allowWhenUnmounted && !this.ctx.isActive()) {
      return;
    }
    if (this.isSaving || !queue.hasQueuedMutations()) {
      return;
    }
    this.isSaving = true;
    queue.lastError = null;
    this.ctx.onRefreshSyncStatus();

    const { snapshot, deleteIds, itemsToSend, dirtySnapshots, restoredList } =
      queue.prepareBatch();

    let hasChanges = false;
    let retryScheduled = false;
    const signal = allowWhenUnmounted ? undefined : this.ctx.getAbortSignal();

    try {
      if (snapshot.length > 0) {
        const batchKey = JSON.stringify(snapshot);
        const mutationId =
          this.pendingBatchMutation && this.pendingBatchMutation.key === batchKey
            ? this.pendingBatchMutation.mutationId
            : this.createMutationId();
        this.pendingBatchMutation = { key: batchKey, mutationId };

        try {
          const saveRes = await api.saveNodes(snapshot, signal, mutationId);
          this.pendingBatchMutation = null;
          queue.inFlightRestoredNodes.clear();
          queue.inFlightDirtyNodes.clear();
          const returnedServerTime = queue.applyBatchSaveSuccess(
            itemsToSend,
            saveRes,
            this.ctx.isUnmounted(),
          );
          if (returnedServerTime) {
            deltaSync.updateServerClockOffset(returnedServerTime);
            if (
              !deltaSync.lastServerTime ||
              new Date(returnedServerTime) > new Date(deltaSync.lastServerTime)
            ) {
              deltaSync.lastServerTime = returnedServerTime;
            }
          }
          const returnedSeq =
            !Array.isArray(saveRes) && saveRes?.deskSeqByDesk?.[deskId];
          if (
            typeof returnedSeq === "number" &&
            (deltaSync.lastDeskSeq === null || returnedSeq > deltaSync.lastDeskSeq)
          ) {
            deltaSync.lastDeskSeq = returnedSeq;
          }
          queue.resetRetry();
          deltaSync.lastSyncAt = Date.now();
          hasChanges = true;

          const affectedPageIds: string[] =
            (!Array.isArray(saveRes) && saveRes?.affectedPageIds) || [deskId];
          const movedOutIdsByDesk: Record<string, string[]> =
            (!Array.isArray(saveRes) && saveRes?.movedOutIdsByDesk) || {};

          const allDesksToNotify = new Set<string>([deskId, ...affectedPageIds]);
          for (const targetDeskId of allDesksToNotify) {
            tabSyncChannel.postMessage({
              type: "desk_mutation",
              deskId: targetDeskId,
              senderId: api.clientId,
              ...(returnedServerTime ? { serverTime: returnedServerTime } : {}),
              ...(movedOutIdsByDesk[targetDeskId]
                ? { removedIds: movedOutIdsByDesk[targetDeskId] }
                : {}),
            });
          }
        } catch (err: unknown) {
          queue.inFlightRestoredNodes.clear();
          queue.inFlightDirtyNodes.clear();
          const { isAuth, isBadRequest, isOtherTerminal, msg } =
            queue.classifySaveError(err);

          if (isAuth) {
            this.pendingBatchMutation = null;
            queue.restoreItemsToQueue(itemsToSend, this.ctx.isUnmounted());
            const { nodes: backupNodes, deleteIds: backupDeletes } =
              queue.collectAllPendingSnapshot();
            if (typeof savePendingMutationsSyncBackup === "function") {
              savePendingMutationsSyncBackup(deskId, backupNodes, backupDeletes);
            }
            console.error(
              "[ServerPersistence] Ошибка авторизации при сохранении (401):",
              err,
            );
            queue.lastError = msg || "Сессия истекла";
            queue.resetRetry();
            this.ctx.onRefreshSyncStatus();
            this.dispatchErrorToast(queue.lastError);
          } else if (isBadRequest || isOtherTerminal) {
            this.pendingBatchMutation = null;
            if (itemsToSend.length > 1) {
              let quarantinedCount = 0;
              let lastServerTimeFromSingle: string | undefined;
              let singleLastError = msg || "Ошибка сохранения";

              for (let i = 0; i < itemsToSend.length; i++) {
                const item = itemsToSend[i]!;
                try {
                  const singleRes = await api.saveNodes(
                    [item.db],
                    signal,
                    this.createMutationId(),
                  );
                  const returnedTime = queue.applyBatchSaveSuccess(
                    [item],
                    singleRes,
                    this.ctx.isUnmounted(),
                  );
                  lastServerTimeFromSingle =
                    returnedTime ?? lastServerTimeFromSingle;
                  if (returnedTime) {
                    deltaSync.updateServerClockOffset(returnedTime);
                  }
                  hasChanges = true;
                  deltaSync.lastSyncAt = Date.now();
                } catch (singleErr: unknown) {
                  const singleClass = queue.classifySaveError(singleErr);
                  if (singleClass.isBadRequest || singleClass.isOtherTerminal) {
                    quarantinedCount++;
                    singleLastError =
                      singleClass.msg || "Ошибка сохранения ноды";
                    if (typeof addQuarantinedNode === "function") {
                      addQuarantinedNode(deskId, item.db, singleLastError);
                    }
                    console.error(
                      "[ServerPersistence] Нода изолирована в карантин:",
                      item.db._id,
                      singleErr,
                    );
                  } else if (singleClass.isAuth) {
                    queue.restoreItemsToQueue(
                      itemsToSend.slice(i),
                      this.ctx.isUnmounted(),
                    );
                    queue.lastError = singleClass.msg || "Сессия истекла";
                    queue.resetRetry();
                    break;
                  } else {
                    queue.restoreItemsToQueue(
                      itemsToSend.slice(i),
                      this.ctx.isUnmounted(),
                    );
                    this.handleRetryError(singleClass.msg);
                    retryScheduled = true;
                    break;
                  }
                }
              }

              if (hasChanges) {
                tabSyncChannel.postMessage({
                  type: "desk_mutation",
                  deskId,
                  senderId: api.clientId,
                  ...(lastServerTimeFromSingle
                    ? { serverTime: lastServerTimeFromSingle }
                    : {}),
                });
              }

              if (quarantinedCount > 0 && !retryScheduled) {
                queue.lastError = singleLastError;
                queue.resetRetry();
                this.ctx.onRefreshSyncStatus();
                this.dispatchErrorToast(queue.lastError);
              }
            } else {
              const singleItem = itemsToSend[0];
              if (singleItem && typeof addQuarantinedNode === "function") {
                addQuarantinedNode(
                  deskId,
                  singleItem.db,
                  msg || "Ошибка сохранения",
                );
              }
              console.error(
                "[ServerPersistence] Терминальная ошибка сохранения:",
                err,
              );
              queue.lastError = msg || "Ошибка сохранения";
              queue.resetRetry();
              this.ctx.onRefreshSyncStatus();
              this.dispatchErrorToast(queue.lastError);
            }
          } else {
            queue.restoreItemsToQueue(
              dirtySnapshots.map((s) => ({ node: s.node, db: s.db })),
              this.ctx.isUnmounted(),
            );
            queue.restoreItemsToQueue(
              restoredList.map((db) => ({ db })),
              this.ctx.isUnmounted(),
            );
            console.warn("[ServerPersistence] Ошибка сохранения:", err);
            this.handleRetryError(msg);
            retryScheduled = true;
          }
        }
      }

      if (deleteIds.length > 0) {
        try {
          const delRes = await api.deleteNodesBatch(deleteIds);
          queue.inFlightDeleteIds.clear();
          hasChanges = true;
          const delServerTime =
            delRes && typeof delRes === "object" ? delRes.serverTime : undefined;
          if (delServerTime) {
            deltaSync.lastServerTime = delServerTime;
          }
          const delSeq =
            delRes && typeof delRes === "object"
              ? delRes.deskSeqByDesk?.[deskId]
              : undefined;
          if (
            typeof delSeq === "number" &&
            (deltaSync.lastDeskSeq === null || delSeq > deltaSync.lastDeskSeq)
          ) {
            deltaSync.lastDeskSeq = delSeq;
          }
          const delAffectedDesks =
            (delRes && typeof delRes === "object" && delRes.affectedPageIds) || [
              deskId,
            ];
          const allDelDesks = new Set<string>([deskId, ...delAffectedDesks]);
          for (const targetDeskId of allDelDesks) {
            tabSyncChannel.postMessage({
              type: "desk_mutation",
              deskId: targetDeskId,
              senderId: api.clientId,
              removedIds: deleteIds,
              ...(delServerTime ? { serverTime: delServerTime } : {}),
            });
          }
        } catch (err: unknown) {
          queue.inFlightDeleteIds.clear();
          const isNotFound =
            err instanceof Error &&
            (err.message.includes("404") || err.message.includes("400"));
          if (!isNotFound) {
            const reEditedIds = new Set(
              Array.from(queue.dirtyNodes)
                .map((n) => n._id)
                .filter((id): id is string => Boolean(id)),
            );
            deleteIds.forEach((id) => {
              if (!reEditedIds.has(id) && !queue.restoredDirtyNodes.has(id)) {
                queue.pendingDeleteIds.add(id);
              }
            });
            const delMsg = err instanceof Error ? err.message : undefined;
            this.handleRetryError(delMsg);
            retryScheduled = true;
          }
          console.warn(
            "[ServerPersistence] Ошибка пакетного удаления нод:",
            err,
          );
        }
      }

      if (hasChanges && this.ctx.isActive()) {
        this.ctx.onCacheCurrentNodes();
      }
    } finally {
      queue.clearInFlight();
      queue.persistPendingMutations(deskId);
      this.isSaving = false;
      if (this.ctx.isActive() && queue.hasQueuedMutations()) {
        this.ctx.onRefreshSyncStatus();
        if (!queue.lastError && !retryScheduled) {
          this.scheduleSave();
        }
      } else if (this.isFlushingUnmount && queue.hasQueuedMutations()) {
        this.isFlushingUnmount = false;
        if (hasChanges) {
          void this.saveDirtyNodes(true);
        }
      } else {
        this.ctx.onRefreshSyncStatus(
          hasChanges ? { lastSyncTime: Date.now() } : undefined,
        );
      }
    }
  }

  handleRetryError(errorMessage?: string): void {
    const { queue } = this.ctx;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      this.ctx.onRefreshSyncStatus();
      return;
    }
    const delay = queue.handleRetryBackoff();
    const isPersistentError = queue.retryCount >= 2;
    if (isPersistentError) {
      queue.lastError = errorMessage || "Ошибка синхронизации с сервером";
    }
    this.ctx.onRefreshSyncStatus();
    this.scheduleSave(delay, isPersistentError);
  }

  scheduleSave(delayMs = DEBOUNCE_MS, preserveError = false): void {
    if (!this.ctx.isActive()) return;
    if (!preserveError) {
      this.ctx.queue.lastError = null;
      this.pendingBatchMutation = null;
    }
    this.ctx.onRefreshSyncStatus();
    if (this.isScheduleMicrotaskQueued) return;
    this.isScheduleMicrotaskQueued = true;
    queueMicrotask(() => {
      this.isScheduleMicrotaskQueued = false;
      if (!this.ctx.isActive()) return;
      if (!this.ctx.queue.hasQueuedMutations()) return;
      this.cancelDebounce();
      this.debounceTimer = setTimeout(() => {
        if (!this.ctx.isActive()) return;
        void this.saveDirtyNodes();
        this.debounceTimer = null;
      }, delayMs);
    });
  }

  flushSync(): void {
    const { queue, deskId, token } = this.ctx;
    this.cancelDebounce();

    const { nodes, deleteIds } = queue.collectAllPendingSnapshot();
    if (typeof savePendingMutationsSyncBackup === "function") {
      savePendingMutationsSyncBackup(deskId, nodes, deleteIds);
    }
    queue.persistPendingMutations(deskId);
    this.ctx.onCacheCurrentNodes(true);
    flushPendingViaKeepalive(nodes, deleteIds, token);
  }

  flushOnUnmount(): void {
    if (this.ctx.queue.hasQueuedMutations()) {
      if (this.isSaving) {
        this.isFlushingUnmount = true;
      } else {
        void this.saveDirtyNodes(true);
      }
    }
  }

  private createMutationId(): string {
    return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  private dispatchErrorToast(message: string): void {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("toast:error", {
          detail: { message },
        }),
      );
    }
  }
}
