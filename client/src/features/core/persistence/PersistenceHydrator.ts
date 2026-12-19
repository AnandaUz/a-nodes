import api from "@/features/core/api";
import { core, EVENTS } from "../core";
import type { DeskSnapshot, BreadcrumbItem } from "../interfaces";
import type { INodeDB } from "@shared/types/INodeDB";
import { areSnapshotsEqual } from "@/features/nodes/snapshotUtils";
import {
  deskSnapshotStore,
  getPendingMutations,
  getPendingMutationsSyncBackup,
} from "@services/storage";
import type { LNode } from "@/features/nodes/LNode/LNode";

export class PersistenceHydrator {
  private readonly BG_LOAD_TIMEOUT_MS = 8000;

  isRestoredNodeStale(
    restored: INodeDB,
    serverNode: { v?: number; lU?: string | Date },
    serverClockOffsetMs: number | null,
  ): boolean {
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
      serverClockOffsetMs !== null ? pTime + serverClockOffsetMs : pTime;
    return sTime > adjustedPTime;
  }

  async initHydration(
    deskId: string,
    restoredDirtyNodes: Map<string, INodeDB>,
    pendingDeleteIds: Set<string>,
  ): Promise<{
    hasCache: boolean;
    cachedSnapshot: DeskSnapshot | null;
    lastBreadcrumbs: BreadcrumbItem[] | null;
    lastServerTime: string | null;
    lastDeskSeq: number | null;
  }> {
    let hasCache = false;
    let cachedSnapshot: DeskSnapshot | null = null;
    let lastBreadcrumbs: BreadcrumbItem[] | null = null;
    let lastServerTime: string | null = null;
    let lastDeskSeq: number | null = null;

    try {
      const [cached, idbPending] = await Promise.all([
        deskSnapshotStore.getSnapshot(deskId),
        getPendingMutations(deskId, {
          excludeAliveOtherTabs: true,
          currentClientId: api.clientId,
        }),
      ]);

      const syncBackupPending =
        typeof getPendingMutationsSyncBackup === "function"
          ? getPendingMutationsSyncBackup(deskId, api.clientId)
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
            restoredDirtyNodes.set(key, node);
          }
        }
        for (const id of pending.deletedIds) {
          pendingDeleteIds.add(id);
        }
      }

      const cleanCachedById = new Map<string, INodeDB>();
      if (cached && Array.isArray(cached.nodes)) {
        for (const n of cached.nodes) {
          if (n._id) cleanCachedById.set(n._id, n);
        }
      }

      const mergedMap = new Map<string, INodeDB>();
      if (cached && Array.isArray(cached.nodes)) {
        for (const n of cached.nodes) {
          if (n._id && pendingDeleteIds.has(n._id)) continue;
          const key = n._id || String(n.s ?? "");
          if (key) mergedMap.set(key, n);
        }
      }
      if (pendingSources.length > 0) {
        for (const [key, n] of restoredDirtyNodes) {
          if (n.inTrash || (n._id && pendingDeleteIds.has(n._id))) {
            mergedMap.delete(key);
          } else {
            mergedMap.set(key, n);
          }
        }
      }

      const mergedNodes = Array.from(mergedMap.values());
      if (mergedNodes.length > 0 || (cached && cached.pageNode)) {
        if (cached?.breadcrumbs) {
          lastBreadcrumbs = cached.breadcrumbs;
        }
        if (cached?.serverTime) {
          lastServerTime = cached.serverTime;
        }
        if (typeof cached?.deskSeq === "number") {
          lastDeskSeq = cached.deskSeq;
        }
        const effectiveCached: DeskSnapshot = {
          nodes: mergedNodes,
          pageNode: cached?.pageNode ?? null,
          ...(cached?.breadcrumbs ? { breadcrumbs: cached.breadcrumbs } : {}),
          ...(cached?.serverTime ? { serverTime: cached.serverTime } : {}),
          ...(lastDeskSeq !== null ? { deskSeq: lastDeskSeq } : {}),
        };
        hasCache = true;
        cachedSnapshot = effectiveCached;
        core.store.emit(EVENTS.server.loaded, effectiveCached);

        if (core.nodeManager?.nodes && restoredDirtyNodes.size > 0) {
          for (const node of core.nodeManager.nodes) {
            if (node._id && restoredDirtyNodes.has(node._id)) {
              node.lastSyncedSnapshot = cleanCachedById.get(node._id);
            }
          }
        }
      }
    } catch (e) {
      console.warn("[ServerPersistence] Ошибка чтения кэша:", e);
    }

    return { hasCache, cachedSnapshot, lastBreadcrumbs, lastServerTime, lastDeskSeq };
  }

  async loadFreshSnapshot(options: {
    deskId: string;
    cachedSnapshot?: DeskSnapshot | null;
    cachedDeskSeq?: number | null | undefined;
    signal?: AbortSignal;
    restoredDirtyNodes: Map<string, INodeDB>;
    serverClockOffsetMs: number | null;
    isPendingOrInFlightDelete: (id?: string) => boolean;
    getProtectedDirtySet: () => { nodes: Set<LNode>; ids: Set<string> };
    hasPendingMutations: () => boolean;
    isUnmounted: () => boolean;
    onCacheCurrentNodes: () => void;
    onPersistPendingMutations?: () => void;
  }): Promise<{
    lastServerTime: string | null;
    lastDeskSeq: number | null;
    lastBreadcrumbs: BreadcrumbItem[] | null;
    lastSyncAt: number | null;
    serverClockOffsetMs: number | null;
  }> {
    const {
      deskId,
      cachedSnapshot,
      cachedDeskSeq,
      signal,
      restoredDirtyNodes,
      serverClockOffsetMs,
      isPendingOrInFlightDelete,
      getProtectedDirtySet,
      hasPendingMutations,
      isUnmounted,
      onCacheCurrentNodes,
      onPersistPendingMutations,
    } = options;

    let lastServerTime: string | null = null;
    let lastDeskSeq: number | null =
      typeof cachedDeskSeq === "number" ? cachedDeskSeq : null;
    let lastBreadcrumbs: BreadcrumbItem[] | null = null;
    let lastSyncAt: number | null = null;
    let currentClockOffsetMs = serverClockOffsetMs;

    const useCursorCheck =
      Boolean(cachedSnapshot) &&
      typeof cachedDeskSeq === "number" &&
      Number.isInteger(cachedDeskSeq) &&
      cachedDeskSeq >= 0;

    const response = useCursorCheck
      ? await api.loadNodes(deskId, undefined, signal, cachedDeskSeq as number)
      : await api.loadNodes(deskId, undefined, signal);
    if (isUnmounted())
      return {
        lastServerTime,
        lastDeskSeq,
        lastBreadcrumbs,
        lastSyncAt,
        serverClockOffsetMs: currentClockOffsetMs,
      };

    if (response) {
      lastSyncAt = Date.now();
      if (response.serverTime) {
        lastServerTime = response.serverTime;
        const serverMs = new Date(response.serverTime).getTime();
        if (Number.isFinite(serverMs)) {
          currentClockOffsetMs = serverMs - Date.now();
        }
      }
      if (typeof response.deskSeq === "number") {
        lastDeskSeq = response.deskSeq;
      }

      if (useCursorCheck && response.unchanged) {
        return {
          lastServerTime,
          lastDeskSeq,
          lastBreadcrumbs: cachedSnapshot?.breadcrumbs ?? null,
          lastSyncAt,
          serverClockOffsetMs: currentClockOffsetMs,
        };
      }

      if (Array.isArray(response.nodes)) {
        let removedStale = false;
        for (const sNode of response.nodes) {
          if (!sNode._id) continue;
          const restored = restoredDirtyNodes.get(sNode._id);
          if (
            restored &&
            this.isRestoredNodeStale(restored, sNode, currentClockOffsetMs)
          ) {
            restoredDirtyNodes.delete(sNode._id);
            removedStale = true;
          }
        }
        if (removedStale) {
          onPersistPendingMutations?.();
        }
      }

      if (useCursorCheck && response.breadcrumbs === undefined) {
        const deltaNodes = (response.nodes || []).filter(
          (n: { _id?: string }) => !isPendingOrInFlightDelete(n._id),
        );
        const removedIds = Array.isArray(response.removedIds)
          ? (response.removedIds as string[])
          : [];
        if (
          core.nodeManager &&
          (deltaNodes.length > 0 || response.pageNode || removedIds.length > 0)
        ) {
          const { nodes: protectedNodes, ids: protectedIds } =
            getProtectedDirtySet();
          core.nodeManager.applyDeltaSnapshot(
            {
              nodes: deltaNodes,
              pageNode: response.pageNode || null,
              ...(removedIds.length > 0 ? { removedIds } : {}),
            },
            protectedNodes,
            protectedIds,
          );
          onCacheCurrentNodes();
        }
        return {
          lastServerTime,
          lastDeskSeq,
          lastBreadcrumbs: cachedSnapshot?.breadcrumbs ?? null,
          lastSyncAt,
          serverClockOffsetMs: currentClockOffsetMs,
        };
      }

      const nodes = (response.nodes || []).filter(
        (n: { _id?: string }) => !isPendingOrInFlightDelete(n._id),
      );
      const freshSnapshot: DeskSnapshot = {
        nodes,
        pageNode: response.pageNode || null,
        breadcrumbs: response.breadcrumbs || [],
        ...(lastServerTime ? { serverTime: lastServerTime } : {}),
        ...(lastDeskSeq !== null ? { deskSeq: lastDeskSeq } : {}),
      };
      if (response.breadcrumbs) {
        lastBreadcrumbs = response.breadcrumbs;
      }

      if (!hasPendingMutations() && !isUnmounted()) {
        void deskSnapshotStore.setSnapshot(deskId, freshSnapshot);
      }

      if (cachedSnapshot && areSnapshotsEqual(cachedSnapshot, freshSnapshot)) {
        return {
          lastServerTime,
          lastDeskSeq,
          lastBreadcrumbs,
          lastSyncAt,
          serverClockOffsetMs: currentClockOffsetMs,
        };
      }
      if (isUnmounted())
        return {
          lastServerTime,
          lastDeskSeq,
          lastBreadcrumbs,
          lastSyncAt,
          serverClockOffsetMs: currentClockOffsetMs,
        };

      if (!hasPendingMutations()) {
        core.store.emit(EVENTS.server.loaded, freshSnapshot);
      } else if (core.nodeManager) {
        const { nodes: protectedNodes, ids: protectedIds } =
          getProtectedDirtySet();
        core.nodeManager.applyDeltaSnapshot(
          freshSnapshot,
          protectedNodes,
          protectedIds,
        );
        onCacheCurrentNodes();
      }
    }

    return {
      lastServerTime,
      lastDeskSeq,
      lastBreadcrumbs,
      lastSyncAt,
      serverClockOffsetMs: currentClockOffsetMs,
    };
  }

  async runBackgroundLoad(options: {
    deskId: string;
    cachedSnapshot: DeskSnapshot | null;
    cachedDeskSeq?: number | null | undefined;
    backgroundAbortController: AbortController;
    restoredDirtyNodes: Map<string, INodeDB>;
    serverClockOffsetMs: number | null;
    isPendingOrInFlightDelete: (id?: string) => boolean;
    getProtectedDirtySet: () => { nodes: Set<LNode>; ids: Set<string> };
    hasPendingMutations: () => boolean;
    isUnmounted: () => boolean;
    onCacheCurrentNodes: () => void;
    onPersistPendingMutations?: () => void;
    onStatusChange: () => void;
  }): Promise<{
    lastServerTime: string | null;
    lastDeskSeq: number | null;
    lastBreadcrumbs: BreadcrumbItem[] | null;
    lastSyncAt: number | null;
    serverClockOffsetMs: number | null;
  }> {
    const bgLoadController = new AbortController();
    const onMainAbort = () => bgLoadController.abort();
    options.backgroundAbortController.signal.addEventListener(
      "abort",
      onMainAbort,
      { once: true },
    );
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          bgLoadController.abort();
          reject(new Error("Background load timeout"));
        }, this.BG_LOAD_TIMEOUT_MS);
      });

      return await Promise.race([
        this.loadFreshSnapshot({
          ...options,
          signal: bgLoadController.signal,
        }),
        timeoutPromise,
      ]);
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
      options.backgroundAbortController.signal.removeEventListener(
        "abort",
        onMainAbort,
      );
    }
  }
}
