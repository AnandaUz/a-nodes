import api from "@/features/core/api";
import { core } from "../core";
import type { DeskSnapshot } from "../interfaces";
import type { LNode } from "@/features/nodes/LNode/LNode";

export class PersistenceDeltaSync {
  lastServerTime: string | null = null;
  lastDeskSeq: number | null = null;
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
        const response =
          typeof this.lastDeskSeq === "number"
            ? await api.loadNodes(deskId, undefined, signal, this.lastDeskSeq)
            : await api.loadNodes(
                deskId,
                this.lastServerTime ?? undefined,
                signal,
              );
        if (isUnmounted()) return;
        if (response) {
          this.lastSyncAt = Date.now();
          if (typeof response.deskSeq === "number") {
            this.lastDeskSeq = response.deskSeq;
          }
          if (response.serverTime) {
            this.lastServerTime = response.serverTime;
            this.updateServerClockOffset(response.serverTime);
          } else if (targetServerTime) {
            this.lastServerTime = targetServerTime;
            this.updateServerClockOffset(targetServerTime);
          }

          if (response.unchanged) {
            continue;
          }

          const deltaNodes = (response.nodes || []).filter(
            (n: { _id?: string }) => !isPendingOrInFlightDelete(n._id),
          );
          const combinedRemoved = new Set<string>(this.pendingRemovedIds);
          if (Array.isArray(response.removedIds)) {
            for (const rId of response.removedIds) combinedRemoved.add(rId);
          }
          this.pendingRemovedIds.clear();
          const removedBatch = Array.from(combinedRemoved);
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

  applyInlineDelta(options: {
    inlineNodes: import("@shared/types/INodeDB").INodeDB[];
    removedIds?: string[];
    serverTime?: string;
    getProtectedDirtySet: () => { nodes: Set<LNode>; ids: Set<string> };
    isPendingOrInFlightDelete: (id?: string) => boolean;
    onCacheCurrentNodes: () => void;
  }): void {
    const {
      inlineNodes,
      removedIds,
      serverTime,
      getProtectedDirtySet,
      isPendingOrInFlightDelete,
      onCacheCurrentNodes,
    } = options;
    if (serverTime) {
      this.lastServerTime = serverTime;
      this.updateServerClockOffset(serverTime);
    }
    this.lastSyncAt = Date.now();
    const deltaNodes = inlineNodes.filter((n) => !isPendingOrInFlightDelete(n._id));
    const deltaSnapshot: DeskSnapshot = {
      nodes: deltaNodes,
      pageNode: null,
      ...(removedIds && removedIds.length > 0 ? { removedIds } : {}),
    };
    if (
      core.nodeManager &&
      (deltaNodes.length > 0 || (removedIds && removedIds.length > 0))
    ) {
      const { nodes: protectedNodes, ids: protectedIds } = getProtectedDirtySet();
      core.nodeManager.applyDeltaSnapshot(deltaSnapshot, protectedNodes, protectedIds);
      onCacheCurrentNodes();
    }
  }

  async reconcileWithManifest(options: {
    deskId: string;
    manifest: { versions: Record<string, number>; serverTime: string };
    getProtectedDirtySet: () => { nodes: Set<LNode>; ids: Set<string> };
    isPendingOrInFlightDelete: (id?: string) => boolean;
    onCacheCurrentNodes: () => void;
    applyDelta: () => Promise<void>;
  }): Promise<void> {
    const {
      manifest,
      getProtectedDirtySet,
      onCacheCurrentNodes,
      applyDelta,
    } = options;
    if (!core.nodeManager) return;

    const { nodes: protectedNodes, ids: protectedIds } = getProtectedDirtySet();
    const manifestVersions = manifest.versions || {};
    const removedGhostIds: string[] = [];
    let hasMissingOrOutdated = false;

    for (const node of core.nodeManager.nodes) {
      if (
        !node._id ||
        node.isLockedInOutFrame ||
        protectedIds.has(node._id) ||
        protectedNodes.has(node)
      ) {
        continue;
      }
      if (!(node._id in manifestVersions)) {
        removedGhostIds.push(node._id);
      } else {
        const serverV = manifestVersions[node._id];
        if (
          typeof serverV === "number" &&
          typeof node.v === "number" &&
          serverV > node.v
        ) {
          hasMissingOrOutdated = true;
        }
      }
    }

    if (removedGhostIds.length > 0) {
      core.nodeManager.applyDeltaSnapshot(
        { nodes: [], pageNode: null, removedIds: removedGhostIds },
        protectedNodes,
        protectedIds,
      );
      onCacheCurrentNodes();
    }

    if (hasMissingOrOutdated) {
      await applyDelta();
    }
  }
}
