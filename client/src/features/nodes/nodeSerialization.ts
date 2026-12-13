import { core, EVENTS } from "../core/core";
import { NODE_TYPES } from "./node-registry";
import { fromDB } from "@shared/types/INodeDB";
import type { DeskSnapshot } from "../core/interfaces";
import type { NodeManager } from "./NodeManager";
import type { LNode_Page } from "./LNode/LNode_Page";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import { applyTreeVisibility } from "./nodeTreeUtils";
import {
  instantiateSubgraph,
  processNodeLinksAndCompatibility,
} from "./nodeInstantiate";
import {
  diffDeskSnapshot,
  type DiffSnapshotOptions,
} from "./nodeSnapshotDiff";

export { instantiateSubgraph, diffDeskSnapshot, type DiffSnapshotOptions };

export function loadDeskSnapshot(
  manager: NodeManager,
  snapshot: DeskSnapshot,
): void {
  if (!snapshot || !Array.isArray(snapshot.nodes)) return;

  if (manager.nodes.size > 0) {
    diffDeskSnapshot(manager, snapshot);
    return;
  }

  const prevHydrating = manager.isHydrating;
  manager.isHydrating = true;
  let hasNormalizedChanges = false;
  try {
    manager.clear();

    for (const nodeData of snapshot.nodes) {
      if (nodeData.isLockedInOutFrame || nodeData.inTrash) continue;
      if (
        nodeData.isExternalCloneSource ||
        (nodeData.pI &&
          snapshot.pageNode?._id &&
          String(nodeData.pI) !== String(snapshot.pageNode._id))
      ) {
        manager.upsertExternalCloneSource(nodeData);
        continue;
      }
      const { _id } = nodeData;
      if (!_id) continue;

      // адаптация - переделываю тип фреймов, в ноду фрейм
      let isFrameAdaptation = false;
      let rawType = nodeData.T ?? (nodeData as any).type;
      if (rawType === NODE_TYPES.FRAME.main || rawType === 21) {
        nodeData.T = NODE_TYPES.TEXT_EDIT.id;
        rawType = NODE_TYPES.TEXT_EDIT.id;
        isFrameAdaptation = true;
      }
      const node = manager.addNode(rawType || 0);
      if (!node) continue;
      fromDB(nodeData, node);
      manager.registerNode(node);

      // адаптация - переделываю тип фреймов, в ноду фрейм (тихая нормализация без node.save())
      if (isFrameAdaptation) {
        (node as LNode_TextEdit).frame.isFrame = true;
        hasNormalizedChanges = true;
      }
    }

    if (snapshot.pageNode) {
      manager.pageNode = manager.addNode(NODE_TYPES.PAGE.id) as LNode_Page;
      fromDB(snapshot.pageNode, manager.pageNode);
    }

    manager.nodes.forEach((node) => {
      if (processNodeLinksAndCompatibility(node, manager, true)) {
        hasNormalizedChanges = true;
      }
    });

    manager.nodes.forEach((node) => {
      if (node.list?.children && node.list.children.size > 0) {
        const sorted = node.list.getSortedChildren();
        sorted.forEach((ch, idx) => {
          if (ch.list && ch.list.index !== idx) {
            ch.list.index = idx;
          }
        });
      }
    });

    manager.nodes.forEach((node) => {
      if (!node.list.parentNode) {
        applyTreeVisibility(node);
      }
      if (node.type === NODE_TYPES.PAGE.id) {
        (node as LNode_Page).checkOutNodesMode();
      }
    });

    manager.initCloneLinks();
    core.links?.rebuildIndex();

    core.store.emit(EVENTS.NodeManager.reInitAlnodes, undefined);
  } finally {
    manager.isHydrating = prevHydrating;
  }

  if (hasNormalizedChanges) {
    core.serverPersistence?.syncLocalCacheOnly?.();
  }
}
