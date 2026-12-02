import type { LNode } from "@/features/nodes/LNode/LNode";
import { applyPendingRemoteUpdate } from "@/features/nodes/nodeSnapshotDiff";
import { applyServerState } from "@/features/nodes/applyServerState";
import {
  toDBWithDirtyFields,
  patchLIDInS,
  type INodeDB,
} from "@shared/types/INodeDB";
import Tools from "../Tools";
import { core } from "../core";
import api from "../api";
import {
  savePendingMutations,
  savePendingMutationsSyncBackup,
  clearPendingMutationsSyncBackup,
} from "@services/storage";
import { flushPendingViaKeepalive } from "../persistenceKeepalive";
import { logTextEdit } from "@/features/nodes/textEditDebugLogger";

export interface BatchItem {
  node?: LNode;
  db: INodeDB;
}

export class PersistenceQueue {
  dirtyNodes: Set<LNode> = new Set();
  restoredDirtyNodes: Map<string, INodeDB> = new Map();
  pendingDeleteIds: Set<string> = new Set();

  inFlightDirtyNodes: Map<LNode, INodeDB> = new Map();
  inFlightRestoredNodes: Map<string, INodeDB> = new Map();
  inFlightDeleteIds: Set<string> = new Set();
  pendingCreateCallbacks: Map<LNode, (id: string) => void> = new Map();

  retryCount = 0;
  lastError: string | null = null;
  readonly INITIAL_RETRY_DELAY_MS = 1000;
  readonly MAX_RETRY_DELAY_MS = 30000;

  hasQueuedMutations(): boolean {
    return (
      this.dirtyNodes.size > 0 ||
      this.restoredDirtyNodes.size > 0 ||
      this.pendingDeleteIds.size > 0
    );
  }

  hasInFlightMutations(): boolean {
    return (
      this.inFlightDirtyNodes.size > 0 ||
      this.inFlightRestoredNodes.size > 0 ||
      this.inFlightDeleteIds.size > 0
    );
  }

  hasPendingMutations(): boolean {
    return this.hasQueuedMutations() || this.hasInFlightMutations();
  }

  getPendingCount(): number {
    return (
      this.dirtyNodes.size +
      this.restoredDirtyNodes.size +
      this.pendingDeleteIds.size +
      this.inFlightDirtyNodes.size +
      this.inFlightRestoredNodes.size +
      this.inFlightDeleteIds.size
    );
  }

  isPendingOrInFlightDelete(id?: string): boolean {
    return Boolean(
      id && (this.pendingDeleteIds.has(id) || this.inFlightDeleteIds.has(id)),
    );
  }

  getProtectedDirtySet(): { nodes: Set<LNode>; ids: Set<string> } {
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

  collectAllPendingSnapshot(): {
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

  persistPendingMutations(deskId: string): void {
    try {
      const { nodes, deleteIds } = this.collectAllPendingSnapshot();
      void savePendingMutations(deskId, nodes, deleteIds, api.clientId);
      if (typeof savePendingMutationsSyncBackup === "function") {
        savePendingMutationsSyncBackup(deskId, nodes, deleteIds, api.clientId);
      }
      if (
        nodes.length === 0 &&
        deleteIds.length === 0 &&
        typeof clearPendingMutationsSyncBackup === "function"
      ) {
        clearPendingMutationsSyncBackup(deskId, api.clientId);
      }
    } catch {}
  }

  flushSync(token?: string): void {
    const { nodes: snapshot, deleteIds } = this.collectAllPendingSnapshot();
    flushPendingViaKeepalive(snapshot, deleteIds, token);
  }

  enqueueCreate(
    node: LNode,
    deskId: string,
    onCreated?: (id: string) => void,
  ): void {
    if (node.isLockedInOutFrame) return;
    if (deskId !== "root") {
      node.pageId = deskId;
    }
    if (!node._id) {
      node._id = Tools.generateObjectId();
    }
    if (onCreated) {
      this.pendingCreateCallbacks.set(node, onCreated);
    }
    this.enqueueUpdate(node);
  }

  enqueueUpdate(node: LNode): void {
    if (node.isLockedInOutFrame) return;
    if (node.inTrash) {
      this.enqueueDelete(node);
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
  }

  enqueueDelete(node: LNode): void {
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
  }

  prepareBatch(): {
    snapshot: INodeDB[];
    deleteIds: string[];
    itemsToSend: BatchItem[];
    dirtySnapshots: Array<{ node: LNode; db: INodeDB }>;
    restoredList: INodeDB[];
  } {
    const dirtyList = Array.from(this.dirtyNodes).filter((n) => n._id !== "");
    const liveDirtyIds = new Set(
      dirtyList.map((n) => n._id).filter((id): id is string => Boolean(id)),
    );
    const restoredEntries = Array.from(
      this.restoredDirtyNodes.entries(),
    ).filter(([, db]) => !db._id || !liveDirtyIds.has(db._id));
    const restoredList = restoredEntries.map(([, db]) => db);
    const dirtySnapshots = dirtyList.map((node) => ({
      node,
      db: toDBWithDirtyFields(node),
    }));

    const itemsToSend: BatchItem[] = [];
    const keyToIndex = new Map<string, number>();

    for (const [, db] of restoredEntries) {
      if (
        db._id &&
        (this.pendingDeleteIds.has(db._id) ||
          this.inFlightDeleteIds.has(db._id))
      )
        continue;
      const key = db._id || String(db.s ?? "");
      if (key && !keyToIndex.has(key)) {
        keyToIndex.set(key, itemsToSend.length);
        itemsToSend.push({ db });
      }
    }

    for (const { node, db } of dirtySnapshots) {
      if (
        node.inTrash ||
        (db._id &&
          (this.pendingDeleteIds.has(db._id) ||
            this.inFlightDeleteIds.has(db._id)))
      )
        continue;
      const key =
        db._id || (node.lID ? String(node.lID) : "") || String(db.s ?? "");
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

    return { snapshot, deleteIds, itemsToSend, dirtySnapshots, restoredList };
  }

  restoreItemsToQueue(items: BatchItem[], isUnmounted: boolean): void {
    const currentLiveIds = new Set(
      Array.from(this.dirtyNodes)
        .map((n) => n._id)
        .filter((id): id is string => Boolean(id)),
    );
    for (const { node, db } of items) {
      const id = db._id || node?._id;
      if (
        node?.inTrash ||
        db.inTrash ||
        (id && this.isPendingOrInFlightDelete(id))
      ) {
        continue;
      }
      if (node && !isUnmounted) {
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
  }

  clearInFlight(): void {
    this.inFlightRestoredNodes.clear();
    this.inFlightDirtyNodes.clear();
    this.inFlightDeleteIds.clear();
  }

  applyBatchSaveSuccess(
    sentItems: BatchItem[],
    saveRes:
      | {
          ids?: string[];
          versions?: Record<string, number>;
          serverTime?: string;
          rejectedDeletedIds?: string[];
          mergedNodes?: INodeDB[];
          reassignedLIDs?: Record<string, number>;
        }
      | string[]
      | undefined,
    isUnmounted: boolean,
  ): string | undefined {
    const ids = Array.isArray(saveRes) ? saveRes : saveRes?.ids;
    const versions = Array.isArray(saveRes) ? undefined : saveRes?.versions;
    const returnedServerTime = Array.isArray(saveRes)
      ? undefined
      : saveRes?.serverTime;
    const mergedNodes = Array.isArray(saveRes)
      ? undefined
      : saveRes?.mergedNodes;
    const mergedMap = new Map<string, INodeDB>();
    if (Array.isArray(mergedNodes)) {
      for (const m of mergedNodes) {
        if (m && m._id) mergedMap.set(String(m._id), m);
      }
    }

    if (Array.isArray(ids) && !isUnmounted) {
      const updateDate = returnedServerTime
        ? new Date(returnedServerTime)
        : null;
      const affectedParents = new Set<LNode>();
      sentItems.forEach((item, index) => {
        const savedId = ids[index];
        const targetNode =
          item.node ??
          (savedId ? core.nodeManager?.getNodeById?.(savedId) : undefined);
        if (targetNode && savedId) {
          const cb = item.node ? this.pendingCreateCallbacks.get(item.node) : undefined;
          if (cb && item.node) {
            this.pendingCreateCallbacks.delete(item.node);
            cb(savedId);
          }
          const prevId = targetNode._id;
          targetNode._id = savedId;
          if (!prevId && savedId) {
            logTextEdit("persistence:assignedId", targetNode, {
              savedId,
              nextV: versions?.[savedId],
            });
          }
          targetNode.pendingRestore = false;
          if (updateDate) {
            targetNode.lastUpdate = updateDate;
          }
          const nextV = versions?.[savedId];
          if (typeof nextV === "number") {
            targetNode.v = nextV;
            targetNode.baseV = nextV;
          }

          const reassignedLIDs = Array.isArray(saveRes)
            ? undefined
            : saveRes?.reassignedLIDs;
          if (reassignedLIDs && savedId) {
            const newLID = reassignedLIDs[savedId];
            if (typeof newLID === "number" && newLID !== targetNode.lID) {
              const prevLID = targetNode.lID;
              core.nodeManager?.reassignNodeLID(targetNode, newLID, true);
              logTextEdit("persistence:reassignedLID", targetNode, {
                prevLID,
                newLID,
                savedId,
              });
              if (targetNode.lastSyncedSnapshot) {
                targetNode.lastSyncedSnapshot = {
                  ...targetNode.lastSyncedSnapshot,
                  s: patchLIDInS(targetNode.lastSyncedSnapshot.s, newLID),
                };
              }
            }
          }

          const mergedDoc = mergedMap.get(savedId);
          if (mergedDoc) {
            const finalV =
              typeof nextV === "number"
                ? nextV
                : typeof mergedDoc.v === "number"
                  ? mergedDoc.v
                  : targetNode.v;
            const serverSnap: INodeDB = {
              ...mergedDoc,
              v: finalV,
              baseV: finalV,
            };
            const isEditing =
              targetNode.isEditMode ||
              Boolean(
                document.activeElement &&
                targetNode.vNode?.body?.contains(document.activeElement),
              ) ||
              this.dirtyNodes.has(targetNode);

            if (isEditing) {
              logTextEdit("persistence:postponedToPending", targetNode, {
                isEditing,
                serverTitle: mergedDoc.t,
                localTitle: targetNode.title,
              });
              targetNode.pendingRemoteUpdate = mergedDoc;
              targetNode.lastSyncedSnapshot = serverSnap;
            } else {
              const prevTitle = targetNode.title;
              applyServerState(targetNode, mergedDoc, {
                manager: core.nodeManager,
                isEditMode: false,
                recalculateListPosition: false,
                render: false,
              });
              if (prevTitle !== targetNode.title) {
                logTextEdit("persistence:fromDB_overwroteTitle", targetNode, {
                  prevText: prevTitle,
                  currentText: targetNode.title,
                  serverTitle: mergedDoc.t,
                });
              }
              const parent =
                targetNode.list?.mainParent || targetNode.list?.parentNode;
              if (parent && !parent.inTrash) {
                affectedParents.add(parent);
              }
              targetNode.vNode?.applyPosition();
              targetNode.vNode?.render();
              targetNode.vNode?.renderSVG();
              core.nodeManager?.spatialIndex?.update?.(targetNode);
              targetNode.lastSyncedSnapshot = serverSnap;
            }
          } else {
            const { dirtyFields: _ignoredDirty, ...cleanSynced } = item.db;
            targetNode.lastSyncedSnapshot = {
              ...cleanSynced,
              _id: savedId,
              ...(typeof targetNode.v === "number"
                ? { v: targetNode.v, baseV: targetNode.v }
                : {}),
            };
          }

          const isCurrentlyEditing =
            targetNode.isEditMode ||
            Boolean(
              document.activeElement &&
              targetNode.vNode?.body?.contains(document.activeElement),
            ) ||
            this.dirtyNodes.has(targetNode);

          if (!isCurrentlyEditing && targetNode.pendingRemoteUpdate) {
            const pending = targetNode.pendingRemoteUpdate;
            if (
              pending.inTrash ||
              (typeof pending.v === "number" &&
                typeof targetNode.v === "number" &&
                pending.v > targetNode.v)
            ) {
              if (core.nodeManager) {
                applyPendingRemoteUpdate(targetNode, core.nodeManager);
              }
            } else {
              targetNode.pendingRemoteUpdate = undefined;
            }
          }
        }
      });

      for (const parent of affectedParents) {
        parent.list?.setPositionForChildren?.();
        parent.vNode?.renderSVG?.();
      }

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
            logTextEdit("persistence:rejectedDeleted", localNode, { rejId });
            localNode.inTrash = true;
            core.nodeManager.unregisterNode(localNode);
            core.nodeManager.spatialIndex.remove(localNode);
            localNode.remove();
          }
        }
      }
    }

    return returnedServerTime;
  }

  classifySaveError(err: unknown): {
    isAuth: boolean;
    isBadRequest: boolean;
    isOtherTerminal: boolean;
    msg: string;
  } {
    const status =
      typeof (err as any)?.status === "number"
        ? (err as any).status
        : undefined;
    const msg = err instanceof Error ? err.message : String(err ?? "");
    const isAuth =
      status === 401 || msg.includes("401") || msg.includes("Сессия истекла");
    const isBadRequest = status === 400 || msg.includes("400");
    const isOtherTerminal =
      status === 403 ||
      status === 404 ||
      msg.includes("403") ||
      msg.includes("404");
    return { isAuth, isBadRequest, isOtherTerminal, msg };
  }

  resetRetry(): void {
    this.retryCount = 0;
  }

  handleRetryBackoff(): number {
    const backoff = Math.min(
      this.MAX_RETRY_DELAY_MS,
      this.INITIAL_RETRY_DELAY_MS * Math.pow(2, Math.min(this.retryCount, 5)),
    );
    const jitter = Math.floor(Math.random() * 50);
    this.retryCount++;
    return backoff + jitter;
  }
}
