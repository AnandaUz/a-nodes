import api from "@/features/core/api";
import { nodeBodyStore } from "@/services/storage/deskSnapshotStore";
import type { ILNode } from "@shared/types/ILNode";
import { isNodeBodyOverThreshold } from "@shared/utils/nodeBody";

const inFlightBodyLoads = new Map<string, Promise<string | undefined>>();

export function applyFullBodyToNode(node: ILNode, fullText: string): void {
  if (node.lastSyncedSnapshot) {
    node.lastSyncedSnapshot = {
      ...node.lastSyncedSnapshot,
      t: fullText,
    };
  }
  node.title = fullText;
  node.isBodyLoaded = true;
}

/**
 * Ленивая догрузка полного тела заметки (сначала из IndexedDB store `node_bodies`, затем с сервера).
 * Дедуплицирует параллельные запросы по `node._id`.
 */
export async function ensureNodeBodyLoaded(
  node: ILNode,
  options?: { forceNetwork?: boolean },
): Promise<string | undefined> {
  if (!node._id || !node.hasBody) {
    return node.title;
  }
  if (node.isBodyLoaded && !options?.forceNetwork) {
    return node.title;
  }

  const nodeId = node._id;
  const existingPromise = inFlightBodyLoads.get(nodeId);
  if (existingPromise) {
    return existingPromise;
  }

  const loadPromise = (async () => {
    try {
      if (!options?.forceNetwork) {
        const cached = await nodeBodyStore.get(nodeId);
        if (
          cached &&
          (cached.v === undefined || node.v === undefined || cached.v === node.v)
        ) {
          applyFullBodyToNode(node, cached.fullText);
          return cached.fullText;
        }
      }

      const remote = await api.getNodeBody(nodeId);
      await nodeBodyStore.set({
        nodeId,
        fullText: remote.fullText,
        hash: remote.hash,
        v: node.v,
        updatedAt: Date.now(),
      });
      applyFullBodyToNode(node, remote.fullText);
      return remote.fullText;
    } finally {
      inFlightBodyLoads.delete(nodeId);
    }
  })();

  inFlightBodyLoads.set(nodeId, loadPromise);
  return loadPromise;
}

export async function cacheNodeBodyIfLarge(
  nodeId: string | undefined,
  text: string | undefined,
  v?: number,
): Promise<void> {
  if (!nodeId || !text) return;
  if (!isNodeBodyOverThreshold(text)) {
    await nodeBodyStore.delete(nodeId);
    return;
  }
  await nodeBodyStore.set({
    nodeId,
    fullText: text,
    hash: "",
    v,
    updatedAt: Date.now(),
  });
}

export function clearInFlightBodyLoads(): void {
  inFlightBodyLoads.clear();
}
