import api from "@/features/core/api";
import { core } from "../core";
import type { DeskSnapshot } from "../interfaces";
import type { LNode } from "@/features/nodes/LNode/LNode";

export class PersistenceDeltaSync {
  lastServerTime: string | null = null;
  serverClockOffsetMs: number | null = null;
  isFetchingDelta = false;
  hasPendingDelta = false;
  lastDeltaFetchTime = 0;
  lastSyncAt = 0;
  pendingRemovedIds = new Set<string>();

  updateServerClockOffset(serverTime?: string): void {
    if (!serverTime) return;
    const serverMs = new Date(serverTime).getTime();
    if (Number.isFinite(serverMs)) {
      this.serverClockOffsetMs = serverMs - Date.now();
    }
  }

  addPendingRemovedIds(ids: Iterable<string>): void {
    for (const id of ids) {
      this.pendingRemovedIds.add(id);
    }
  }

  async applyDelta(options: {
    deskId: string;
    targetServerTime?: string | undefined;
    signal?: AbortSignal | undefined;
    getProtectedDirtySet: () => { nodes: Set<LNode>; ids: Set<string> };
    isPendingOrInFlightDelete: (id?: string) => boolean;
    onCacheCurrentNodes: () => void;
    isUnmounted: () => boolean;
    onSyncStatusChange: () => void;
  }): Promise<void> {
    const {
      deskId,
      targetServerTime,
      signal,
      getProtectedDirtySet,
      isPendingOrInFlightDelete,
      onCacheCurrentNodes,
      isUnmounted,
      onSyncStatusChange,
    } = options;

    if (isUnmounted()) return;
    if (this.isFetchingDelta) {
      this.hasPendingDelta = true;
      return;
    }
    this.isFetchingDelta = true;
    onSyncStatusChange();
    try {
      do {
        this.hasPendingDelta = false;
        this.lastDeltaFetchTime = Date.now();
        const since = this.lastServerTime ?? undefined;
        const response = await api.loadNodes(deskId, since, signal);
        if (isUnmounted()) return;
        if (response) {
          this.lastSyncAt = Date.now();
          if (response.serverTime) {
            this.lastServerTime = response.serverTime;
            this.updateServerClockOffset(response.serverTime);
          } else if (targetServerTime) {
            this.lastServerTime = targetServerTime;
            this.updateServerClockOffset(targetServerTime);
          }

          const deltaNodes = (response.nodes || []).filter(
            (n: { _id?: string }) => !isPendingOrInFlightDelete(n._id),
          );
          const removedBatch = Array.from(this.pendingRemovedIds);
          this.pendingRemovedIds.clear();
          const deltaSnapshot: DeskSnapshot = {
            nodes: deltaNodes,
            pageNode: response.pageNode || null,
            ...(removedBatch.length > 0 ? { removedIds: removedBatch } : {}),
          };

          if (isUnmounted()) return;

          if (
            core.nodeManager &&
            (deltaSnapshot.nodes.length > 0 ||
              deltaSnapshot.pageNode ||
              (deltaSnapshot.removedIds && deltaSnapshot.removedIds.length > 0))
          ) {
            const { nodes: protectedNodes, ids: protectedIds } =
              getProtectedDirtySet();
            core.nodeManager.applyDeltaSnapshot(
              deltaSnapshot,
              protectedNodes,
              protectedIds,
            );
          }
          onCacheCurrentNodes();
        }
      } while (this.hasPendingDelta && !isUnmounted());
    } catch (err) {
      console.warn("[ServerPersistence] Ошибка применения SSE-дельты:", err);
    } finally {
      this.isFetchingDelta = false;
      onSyncStatusChange();
    }
  }
}
