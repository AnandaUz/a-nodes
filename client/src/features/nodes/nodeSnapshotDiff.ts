import { core } from "../core/core";
import { NODE_TYPES } from "./node-registry";
import { fromDB, toDB } from "@shared/types/INodeDB";
import { applyIncomingState } from "./incomingStateApplier";
import { applyServerState } from "./applyServerState";
import type { INodeSnapshot } from "@shared/types/INodeDB";
import type { DeskSnapshot } from "../core/interfaces";
import type { NodeManager } from "./NodeManager";
import type { LNode } from "./LNode/LNode";
import type { LNode_Page } from "./LNode/LNode_Page";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import { applyTreeVisibility, syncNodeDOMVisibility } from "./nodeTreeUtils";
import { areNodesEqual } from "./snapshotUtils";
import { processNodeLinksAndCompatibility } from "./nodeInstantiate";
import { logTextEdit } from "./textEditDebugLogger";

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
  if (node.isEditMode) return true;
  if (dirtyNodes?.has(node)) return true;
  if (node._id && dirtyNodeIds?.has(node._id)) return true;
  const activeEl =
    typeof document !== "undefined" ? document.activeElement : null;
  if (activeEl && node.vNode?.body?.contains(activeEl)) {
    return true;
  }
  if (node.clones?.nodes?.size) {
    for (const clone of node.clones.nodes) {
      if (clone.isEditMode) return true;
      if (activeEl && clone.vNode?.body?.contains(activeEl)) {
        return true;
      }
    }
  }
  return false;
}

export function applyPendingRemoteUpdate(
  node: LNode,
  manager: NodeManager,
  options?: { preserveTitle?: boolean },
): void {
  const data = node.pendingRemoteUpdate;
  if (!data) return;
  node.pendingRemoteUpdate = undefined;
  if (data.inTrash) {
    core.selectManager?.selectedNodes.delete(node);
    node.unselect();
    node.remove();
    manager.unregisterNode(node);
    manager.spatialIndex.remove(node);
    return;
  }
  const prevTitle = node.title;
  applyIncomingState(node, data, {
    source: "pending",
    isProtected: false,
    apply: { manager, preserveTitle: options?.preserveTitle },
  });
  if (options?.preserveTitle) {
    node.lastSyncedSnapshot = { ...data, t: data.t ?? "" };
  }
  logTextEdit("applyPendingRemoteUpdate", node, {
    prevText: prevTitle,
    currentText: node.title,
    remoteText: data.t,
    preserveTitle: options?.preserveTitle,
  });
}

export function diffDeskSnapshot(
  manager: NodeManager,
  snapshot: DeskSnapshot,
  options?: DiffSnapshotOptions,
): void {
  const prevHydrating = Boolean(manager.isHydrating);
  manager.isHydrating = true;
  let hasNormalizedChanges = false;
  try {
  const isDelta = options?.isDelta ?? false;
  const dirtyNodes = options?.dirtyNodes;
  const dirtyNodeIds = options?.dirtyNodeIds;
  const snapshotNodes = snapshot.nodes || [];
  const removedIdsSet = new Set<string>(snapshot.removedIds || []);
  const snapshotMap = new Map<string, INodeSnapshot>();

  for (const rawData of snapshotNodes) {
    if (rawData.isLockedInOutFrame) continue;
    if (
      rawData.isExternalCloneSource ||
      (rawData.pI &&
        manager.pageNode?._id &&
        String(rawData.pI) !== String(manager.pageNode._id))
    ) {
      manager.upsertExternalCloneSource(rawData);
      continue;
    }
    const id = rawData._id;
    if (!id) continue;
    const nodeData = { ...rawData };
    const rawType = rawData.T ?? (rawData as { type?: number }).type;
    const isLegacyFrame = rawType === NODE_TYPES.FRAME.main || rawType === 21;
    if (isLegacyFrame) {
      nodeData.T = NODE_TYPES.TEXT_EDIT.id;
      (nodeData as { _isLegacyFrame?: boolean })._isLegacyFrame = true;
    }
    snapshotMap.set(id, nodeData);
  }

  const existingMap = new Map<string, LNode>();
  const toRemove: LNode[] = [];

  for (const node of manager.nodes) {
    if (node.isLockedInOutFrame) continue;
    if (!node._id) continue;
    existingMap.set(node._id, node);

    const freshData = snapshotMap.get(node._id);
    const isNodeRemoved = isDelta
      ? removedIdsSet.has(node._id) || Boolean(freshData && freshData.inTrash)
      : (!freshData || Boolean(freshData.inTrash));

    if (isNodeBeingEdited(node, dirtyNodes, dirtyNodeIds)) {
      if (isNodeRemoved) {
        logTextEdit("snapshot:postponedRemove", node, {
          isDelta,
          inRemovedIds: removedIdsSet.has(node._id),
          remoteInTrash: Boolean(freshData?.inTrash),
        });
        node.pendingRemoteUpdate = freshData ?? { _id: node._id, inTrash: true };
      }
      continue;
    }

    if (isNodeRemoved) {
      toRemove.push(node);
    }
  }

  const removedListParents = new Set<LNode>();

  // 1. Удаляем отсутствующие / помеченные в корзину с санитацией связей
  for (const node of toRemove) {
    logTextEdit("snapshot:remove", node, {
      isDelta,
      inRemovedIds: Boolean(node._id && removedIdsSet.has(node._id)),
      hadFreshData: Boolean(node._id && snapshotMap.has(node._id)),
    });
    const listRoot = node.list?.mainParent || node.list?.parentNode;
    if (listRoot && listRoot !== node) {
      removedListParents.add(listRoot);
    }
    node.inTrash = true;
    core.selectManager?.selectedNodes.delete(node);
    node.unselect();

    // Санитация связей списков
    if (node.list?.children && node.list.children.size > 0) {
      for (const child of node.list.children) {
        if (child.list) {
          child.list.parentNode = null;
          child.list.parentLID = 0;
          child.list.tab = 0;
          child.list.index = 0;
          hasNormalizedChanges = true;
        }
      }
      node.list.children.clear();
    }
    if (node.list?.parentNode) {
      const parent = node.list.parentNode;
      parent.list?.children?.delete(node);
      parent.list?.invalidateChildrenOrder?.();
      parent.list?.invalidateRectCache?.();
      parent.vNode?.refreshListBtns?.();
      node.list.parentNode = null;
    }

    // Санитация связей фреймов
    if (node.frame?.children && node.frame.children.size > 0) {
      const removedLID = node.lID;
      for (const child of node.frame.children) {
        if (child.frame && Array.isArray(child.frame.parentsLID) && removedLID) {
          child.frame.parentsLID = child.frame.parentsLID.filter((p) => p !== removedLID);
          hasNormalizedChanges = true;
        }
      }
      node.frame.children.clear();
    }
    if (node.frame && Array.isArray(node.frame.parentsLID)) {
      for (const pLID of node.frame.parentsLID) {
        const parentFrame = manager.getNodeByLID(pLID);
        parentFrame?.frame?.children?.delete(node as unknown as LNode_TextEdit);
      }
    }

    // Санитация связей клонов
    if (node.clones?.mainNode) {
      node.clones.mainNode.clones?.nodes?.delete(node);
    }
    if (node.clones?.nodes && node.clones.nodes.size > 0) {
      for (const clone of node.clones.nodes) {
        if (clone.clones) {
          clone.clones.mainNodeLID = 0;
          (clone.clones as unknown as { _mainNode?: LNode | undefined })._mainNode = undefined;
          hasNormalizedChanges = true;
        }
      }
      node.clones.nodes.clear();
    }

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
    if (nodeData.inTrash) continue;
    const existing = existingMap.get(id);

    if (existing) {
      if (isNodeBeingEdited(existing, dirtyNodes, dirtyNodeIds)) {
        logTextEdit("snapshot:postponedUpdate", existing, {
          isDelta,
          remoteText: nodeData.t,
          remoteV: nodeData.v,
        });
        applyIncomingState(existing, nodeData, {
          source: "sse",
          isProtected: true,
        });
        continue;
      }
      const incomingType = nodeData.T ?? (nodeData as { type?: number }).type;
      if (incomingType !== undefined && incomingType !== existing.type) {
        const prevParent = existing.list?.parentNode;
        const prevChildren = Array.from(existing.list?.children ?? []);
        if (prevParent?.list?.children) {
          prevParent.list.children.delete(existing);
        }
        if (existing.clones?.mainNode) {
          existing.clones.mainNode.clones?.nodes?.delete(existing);
        }
        if (existing.clones?.nodes && existing.clones.nodes.size > 0) {
          for (const clone of existing.clones.nodes) {
            if (clone.clones) {
              clone.clones.mainNodeLID = 0;
              (clone.clones as unknown as { _mainNode?: LNode | undefined })._mainNode = undefined;
            }
          }
          existing.clones.nodes.clear();
        }
        core.selectManager?.selectedNodes.delete(existing);
        existing.unselect();
        existing.remove();
        manager.unregisterNode(existing);
        manager.spatialIndex.remove(existing);
        existingMap.delete(id);

        const replacement = manager.addNode(incomingType);
        if (replacement) {
          fromDB(nodeData, replacement);
          manager.registerNode(replacement);
          for (const ch of prevChildren) {
            if (!ch.inTrash) {
              if (!replacement.list.children) {
                replacement.list.children = new Set();
              }
              replacement.list.children.add(ch);
              ch.list.parentNode = replacement;
            }
          }
          addedNodes.push(replacement);
        }
        continue;
      }
      const currentDB: INodeSnapshot =
        existing.type === NODE_TYPES.PAGE.id && existing.out !== undefined
          ? { ...toDB(existing), out: existing.out }
          : toDB(existing);
      if (!areNodesEqual(currentDB, nodeData)) {
        const oldLID = existing.lID;
        const prevTitle = existing.title;
        const result = applyIncomingState(existing, nodeData, {
          source: "sse",
          isProtected: false,
          apply: { manager, recalculateListPosition: false, render: false },
        });
        if (result !== "applied") continue;
        if (prevTitle !== existing.title || oldLID !== existing.lID) {
          logTextEdit("snapshot:update", existing, {
            isDelta,
            prevText: prevTitle,
            currentText: existing.title,
            oldLID,
            newLID: existing.lID,
            remoteV: nodeData.v,
          });
        }
        updatedNodes.push(existing);
      }
    } else {
      if (dirtyNodeIds?.has(id)) {
        continue;
      }
      const rawType = nodeData.T ?? (nodeData as { type?: number }).type;
      const isFrameAdaptation = Boolean((nodeData as { _isLegacyFrame?: boolean })._isLegacyFrame);
      const newNode = manager.addNode(
        isFrameAdaptation ? NODE_TYPES.TEXT_EDIT.id : rawType || 0,
      );
      if (!newNode) continue;
      fromDB(nodeData, newNode);
      if (isFrameAdaptation) {
        (newNode as LNode_TextEdit).frame.isFrame = true;
        hasNormalizedChanges = true;
      }
      manager.registerNode(newNode);
      addedNodes.push(newNode);
      if (isDelta || existingMap.size > 0) {
        logTextEdit("snapshot:add", newNode, {
          isDelta,
          remoteV: nodeData.v,
        });
      }
    }
  }

  // Рендерим новые ноды в DOM
  for (const node of addedNodes) {
    core.nodeRenderer.createVNode(node);
    manager.spatialIndex.insert(node);
  }

  // Защита от коллизий lID с детерминированным выбором победителя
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
    const nodeScore =
      (node.list?.children?.size ?? 0) +
      (node.frame?.children?.size ?? 0) +
      (node.clones?.nodes?.size ?? 0);
    const existingScore =
      (existing.list?.children?.size ?? 0) +
      (existing.frame?.children?.size ?? 0) +
      (existing.clones?.nodes?.size ?? 0);

    const nodeId = node._id ?? "";
    const existingId = existing._id ?? "";

    const nodeWins =
      nodeScore > existingScore ||
      (nodeScore === existingScore &&
        nodeId !== "" &&
        (existingId === "" || nodeId < existingId));

    let survivor = existing;
    let targetToReassign = node;
    if (nodeWins) {
      survivor = node;
      targetToReassign = existing;
      seenLIDs.set(sharedLID, survivor);
    }

    const newLID = manager.generateLID();
    manager.reassignNodeLID(targetToReassign, newLID, true);
    manager.nodesByLID.set(sharedLID, survivor);
    seenLIDs.set(newLID, targetToReassign);
    hasNormalizedChanges = true;
  }

  // Обновляем визуализацию изменившихся
  for (const node of updatedNodes) {
    if (processNodeLinksAndCompatibility(node, manager, true)) {
      hasNormalizedChanges = true;
    }
    node.vNode?.applyPosition?.();
    node.vNode?.render?.();
    node.repeatMode.refreshIndicator();
    manager.spatialIndex.update(node);
    if (node.clones?.nodes && node.clones.nodes.size > 0) {
      node.clones.nodes.forEach((cloneNode) => {
        if (!cloneNode.isEditMode) {
          cloneNode.vNode?.render();
        }
      });
    }
  }

  for (const node of addedNodes) {
    if (processNodeLinksAndCompatibility(node, manager, true)) {
      hasNormalizedChanges = true;
    }
  }

  // 3. Обновляем pageNode только при реальных изменениях
  if (snapshot.pageNode) {
    if (!manager.pageNode) {
      manager.pageNode = manager.addNode(NODE_TYPES.PAGE.id) as LNode_Page;
    }
    if (!isNodeBeingEdited(manager.pageNode, dirtyNodes, dirtyNodeIds)) {
      const currentDB = toDB(manager.pageNode);
      if (!areNodesEqual(currentDB, snapshot.pageNode)) {
        applyServerState(manager.pageNode, snapshot.pageNode, {
          manager,
          recalculateListPosition: false,
          render: false,
        });
        core.desk?.updateTitle();
      }
    }
  }

  // 4. Дерево видимости и связи
  manager.nodes.forEach((node) => {
    if (!node.list.parentNode) {
      node.hidden = Boolean(node.hiddenBD);
      syncNodeDOMVisibility(node);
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

  const hasCloneChanges =
    !isDelta ||
    toRemove.some(
      (n) =>
        n.clones?.mainNodeLID ||
        n.clones?.sourceNodeId ||
        (n.clones?.nodes?.size ?? 0) > 0,
    ) ||
    addedNodes.some(
      (n) =>
        n.clones?.mainNodeLID ||
        n.clones?.sourceNodeId ||
        (n.clones?.nodes?.size ?? 0) > 0,
    ) ||
    updatedNodes.some(
      (n) =>
        n.clones?.mainNodeLID ||
        n.clones?.sourceNodeId ||
        n.type === NODE_TYPES.PAGE.id ||
        (n.clones?.nodes?.size ?? 0) > 0,
    );

  if (hasCloneChanges) {
    manager.initCloneLinks();
  }

  if (!isDelta) {
    manager.setPositionForAllLinkedChildNodes();
  } else {
    const affectedParents = new Set<LNode>();
    for (const n of [...addedNodes, ...updatedNodes, ...toRemove]) {
      const p = n.list?.mainParent || n.list?.parentNode;
      if (p && !p.inTrash) affectedParents.add(p);
    }
    for (const p of removedListParents) {
      const root = p.list?.mainParent || p;
      if (root && !root.inTrash) affectedParents.add(root);
    }
    for (const p of affectedParents) {
      p.list.setPositionForChildren();
      p.vNode?.renderSVG();
    }
  }

  const hasFrameChanges =
    !isDelta ||
    toRemove.some(
      (n) => n.frame?.isFrame || ((n.frame?.parentsLID?.length ?? 0) > 0),
    ) ||
    addedNodes.some(
      (n) => n.frame?.isFrame || ((n.frame?.parentsLID?.length ?? 0) > 0),
    ) ||
    updatedNodes.some(
      (n) => n.frame?.isFrame || ((n.frame?.parentsLID?.length ?? 0) > 0),
    );

  if (hasFrameChanges) {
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
  }

  for (const node of updatedNodes) {
    node.vNode?.renderSVG();
  }
  for (const node of addedNodes) {
    node.vNode?.renderSVG();
  }
  } finally {
    manager.isHydrating = prevHydrating;
  }

  if (hasNormalizedChanges) {
    core.serverPersistence?.syncLocalCacheOnly?.();
  }
}
