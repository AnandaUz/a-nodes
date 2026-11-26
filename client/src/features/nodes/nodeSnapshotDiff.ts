import { core } from "../core/core";
import { NODE_TYPES } from "./node-registry";
import { fromDB, toDB } from "@shared/types/INodeDB";
import type { INodeSnapshot } from "@shared/types/INodeDB";
import type { DeskSnapshot } from "../core/interfaces";
import type { NodeManager } from "./NodeManager";
import type { LNode } from "./LNode/LNode";
import type { LNode_Page } from "./LNode/LNode_Page";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import { applyTreeVisibility } from "./nodeTreeUtils";
import { areNodesEqual } from "./snapshotUtils";
import { processNodeLinksAndCompatibility } from "./nodeInstantiate";

export interface DiffSnapshotOptions {
  isDelta?: boolean | undefined;
  dirtyNodes?: Set<LNode> | undefined;
  dirtyNodeIds?: Set<string> | undefined;
}

function isNodeBeingEdited(
  node: LNode,
  dirtyNodes?: Set<LNode>,
  dirtyNodeIds?: Set<string>,
): boolean {
  if (dirtyNodes?.has(node)) return true;
  if (node._id && dirtyNodeIds?.has(node._id)) return true;
  if (
    typeof document !== "undefined" &&
    document.activeElement &&
    node.vNode?.body?.contains(document.activeElement)
  ) {
    return true;
  }
  return false;
}

export function diffDeskSnapshot(
  manager: NodeManager,
  snapshot: DeskSnapshot,
  options?: DiffSnapshotOptions,
): void {
  const isDelta = options?.isDelta ?? false;
  const dirtyNodes = options?.dirtyNodes;
  const dirtyNodeIds = options?.dirtyNodeIds;
  const snapshotNodes = snapshot.nodes || [];
  const snapshotMap = new Map<string, INodeSnapshot>();

  for (const rawData of snapshotNodes) {
    if (rawData.isLockedInOutFrame) continue;
    const id = rawData._id;
    if (!id) continue;
    const nodeData = { ...rawData };
    const rawType = rawData.T ?? (rawData as any).type;
    const isLegacyFrame = rawType === NODE_TYPES.FRAME.main || rawType === 21;
    if (isLegacyFrame) {
      nodeData.T = NODE_TYPES.TEXT_EDIT.id;
      (nodeData as any)._isLegacyFrame = true;
    }
    snapshotMap.set(id, nodeData);
  }

  const existingMap = new Map<string, LNode>();
  const toRemove: LNode[] = [];

  for (const node of manager.nodes) {
    if (node.isLockedInOutFrame) continue;
    if (!node._id) continue;
    existingMap.set(node._id, node);

    if (isNodeBeingEdited(node, dirtyNodes, dirtyNodeIds)) {
      continue;
    }

    const freshData = snapshotMap.get(node._id);
    if (isDelta) {
      if (freshData && (freshData.inTrash || freshData.ok)) {
        toRemove.push(node);
      }
    } else {
      if (!freshData || freshData.inTrash || freshData.ok) {
        toRemove.push(node);
      }
    }
  }

  // 1. Удаляем отсутствующие / помеченные в корзину
  for (const node of toRemove) {
    core.selectManager?.selectedNodes.delete(node);
    node.unselect();
    node.remove();
    manager.unregisterNode(node);
    manager.spatialIndex.remove(node);
    existingMap.delete(node._id!);
  }
  if (core.selectManager) {
    core.mode.selectedVNodeCount = core.selectManager.selectedNodes.size;
  }

  const addedNodes: LNode[] = [];
  const updatedNodes: LNode[] = [];

  // 2. Добавляем новые и обновляем изменившиеся
  for (const [id, nodeData] of snapshotMap) {
    if (nodeData.inTrash || nodeData.ok) continue;
    const existing = existingMap.get(id);

    if (existing) {
      if (isNodeBeingEdited(existing, dirtyNodes, dirtyNodeIds)) {
        continue;
      }
      const currentDB: INodeSnapshot =
        existing.type === NODE_TYPES.PAGE.id && existing.out !== undefined
          ? { ...toDB(existing), out: existing.out }
          : toDB(existing);
      if (!areNodesEqual(currentDB, nodeData)) {
        const oldLID = existing.lID;
        fromDB(nodeData, existing);
        if (
          oldLID &&
          oldLID !== existing.lID &&
          manager.nodesByLID.get(oldLID) === existing
        ) {
          manager.nodesByLID.delete(oldLID);
        }
        manager.registerNode(existing);
        updatedNodes.push(existing);
      }
    } else {
      if (dirtyNodeIds?.has(id)) {
        continue;
      }
      const rawType = nodeData.T ?? (nodeData as any).type;
      const isFrameAdaptation = Boolean((nodeData as any)._isLegacyFrame);
      const newNode = manager.addNode(
        isFrameAdaptation ? NODE_TYPES.TEXT_EDIT.id : rawType || 0,
      );
      if (!newNode) continue;
      fromDB(nodeData, newNode);
      if (isFrameAdaptation) {
        (newNode as LNode_TextEdit).frame.isFrame = true;
        newNode.save();
      }
      manager.registerNode(newNode);
      addedNodes.push(newNode);
    }
  }

  // Рендерим новые ноды в DOM
  for (const node of addedNodes) {
    core.nodeRenderer.createVNode(node);
    manager.spatialIndex.insert(node);
  }

  // Защита от коллизий lID с сохранением целостности дерева
  const seenLIDs = new Map<number, LNode>();
  for (const node of manager.nodes) {
    if (node.isLockedInOutFrame) continue;
    if (!node.lID) continue;

    const existing = seenLIDs.get(node.lID);
    if (!existing) {
      seenLIDs.set(node.lID, node);
      continue;
    }

    const sharedLID = node.lID;
    const nodeHasLinks =
      (node.list?.children?.size ?? 0) > 0 ||
      (node.frame?.children?.size ?? 0) > 0 ||
      (node.clones?.nodes?.size ?? 0) > 0;
    const existingHasLinks =
      (existing.list?.children?.size ?? 0) > 0 ||
      (existing.frame?.children?.size ?? 0) > 0 ||
      (existing.clones?.nodes?.size ?? 0) > 0;

    let survivor = existing;
    let targetToReassign = node;
    if (nodeHasLinks && !existingHasLinks) {
      survivor = node;
      targetToReassign = existing;
      seenLIDs.set(sharedLID, survivor);
    }

    const newLID = manager.generateLID();
    manager.reassignNodeLID(targetToReassign, newLID);
    manager.nodesByLID.set(sharedLID, survivor);
    seenLIDs.set(newLID, targetToReassign);
  }

  // Обновляем визуализацию изменившихся
  for (const node of updatedNodes) {
    processNodeLinksAndCompatibility(node, manager);
    node.vNode?.applyPosition();
    node.vNode?.render();
    node.repeatMode.refreshIndicator();
    manager.spatialIndex.update(node);
    if (node.clones?.nodes && node.clones.nodes.size > 0) {
      node.clones.nodes.forEach((cloneNode) => {
        cloneNode.vNode?.render();
      });
    }
  }

  for (const node of addedNodes) {
    processNodeLinksAndCompatibility(node, manager);
  }

  // 3. Обновляем pageNode
  if (snapshot.pageNode) {
    if (!manager.pageNode) {
      manager.pageNode = manager.addNode(NODE_TYPES.PAGE.id) as LNode_Page;
    }
    if (!isNodeBeingEdited(manager.pageNode, dirtyNodes, dirtyNodeIds)) {
      fromDB(snapshot.pageNode, manager.pageNode);
      core.desk?.updateTitle();
    }
  }

  // 4. Дерево видимости и связи
  manager.nodes.forEach((node) => {
    if (!node.list.parentNode) {
      applyTreeVisibility(node);
    }
    if (node.type === NODE_TYPES.PAGE.id) {
      (node as LNode_Page).checkOutNodesMode();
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

  manager.initCloneLinks();
  manager.setPositionForAllLinkedChildNodes();

  const frames = Array.from(manager.nodes).filter(
    (n) => (n as LNode_TextEdit).frame?.isFrame || n.type === NODE_TYPES.PAGE.id,
  ) as LNode_TextEdit[];

  for (const frameNode of frames) {
    frameNode.frame.init();
  }
  for (const frameNode of frames) {
    frameNode.frame.initBtns();
  }
  for (const frameNode of frames) {
    frameNode.frame.setBtnsState();
    frameNode.frame.bringToFront();
  }

  for (const node of updatedNodes) {
    node.vNode?.renderSVG();
  }
  for (const node of addedNodes) {
    node.vNode?.renderSVG();
  }
}
