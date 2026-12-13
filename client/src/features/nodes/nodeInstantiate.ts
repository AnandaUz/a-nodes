import { core, EVENTS } from "../core/core";
import Tools from "../core/Tools";
import { NODE_TYPES } from "./node-registry";
import { fromDB } from "@shared/types/INodeDB";
import type { INodeDB } from "@shared/types/INodeDB";
import type { NodeManager } from "./NodeManager";
import type { LNode } from "./LNode/LNode";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import { applyTreeVisibility } from "./nodeTreeUtils";

export interface InstantiateSubgraphOptions {
  moveCutPageNodes?: boolean;
  canMoveCutNode?: (id: string) => boolean;
}

export function instantiateSubgraph(
  manager: NodeManager,
  rawNodes: INodeDB[],
  offset: { x: number; y: number },
  options?: InstantiateSubgraphOptions,
): LNode[] {
  if (!rawNodes.length) return [];

  const lidMap = new Map<number, number>();
  const idMap = new Map<string, string>();
  const createdNodes: LNode[] = [];

  for (const nodeData of rawNodes) {
    const rawType = nodeData.T ?? (nodeData as any).type;
    const isFrameAdaptation =
      rawType === NODE_TYPES.FRAME.main || rawType === 21;
    const type = isFrameAdaptation ? NODE_TYPES.TEXT_EDIT.id : (rawType ?? 0);
    const node = manager.addNode(type);

    fromDB(nodeData, node);

    if (isFrameAdaptation) {
      (node as LNode_TextEdit).frame.isFrame = true;
    }

    const oldId = nodeData._id;
    const existingActive = oldId ? manager.getNodeById(oldId) : undefined;
    const shouldMoveCutPage =
      Boolean(options?.moveCutPageNodes) &&
      type === NODE_TYPES.PAGE.id &&
      Boolean(oldId) &&
      (options?.canMoveCutNode?.(oldId!) ?? true) &&
      (!existingActive || Boolean(existingActive.inTrash));

    if (shouldMoveCutPage && oldId) {
      node._id = oldId;
      node.pendingRestore = true;
    } else {
      node._id = Tools.generateObjectId();
      if (oldId) {
        idMap.set(oldId, node._id);
      }
    }

    const oldLID = node.lID;
    if (oldLID) {
      const newLID = manager.generateLID();
      lidMap.set(oldLID, newLID);
      node.lID = newLID;
    } else if ((node as LNode_TextEdit).frame?.isFrame) {
      node.lID = manager.generateLID();
    }

    node.pageId = core.mode.deskId;
    node.inTrash = false;
    node.hiddenBD = false;
    node.hidden = false;
    node.links.clear();

    const originalX = nodeData.x ?? 0;
    const originalY = nodeData.y ?? 0;
    node.x = Tools.getDiskPosition(originalX + offset.x);
    node.y = Math.round(originalY + offset.y);

    if (nodeData.exData) {
      node.exData = structuredClone(nodeData.exData);
    }

    createdNodes.push(node);
  }

  for (const node of createdNodes) {
    if (node.list.parentLID) {
      node.list.parentLID = lidMap.get(node.list.parentLID);
    }

    const rawLNode = node as LNode & {
      outFrameLID?: number | undefined;
      isLockedInOutFrame?: boolean | undefined;
    };
    if (rawLNode.outFrameLID) {
      const mappedOutLID = lidMap.get(rawLNode.outFrameLID);
      if (mappedOutLID !== undefined) {
        rawLNode.outFrameLID = mappedOutLID;
      } else {
        rawLNode.outFrameLID = undefined;
        rawLNode.isLockedInOutFrame = false;
      }
    }

    if (node.clones) {
      if (node.clones.mainNodeLID) {
        if (lidMap.has(node.clones.mainNodeLID)) {
          node.clones.mainNodeLID = lidMap.get(node.clones.mainNodeLID)!;
        } else {
          node.clones.mainNodeLID = 0;
          if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
            node.type = NODE_TYPES.TEXT_EDIT.id;
          }
        }
      }
      if (node.clones.sourceNodeId) {
        if (idMap.has(node.clones.sourceNodeId)) {
          node.clones.sourceNodeId = idMap.get(node.clones.sourceNodeId)!;
        } else if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
          node.type = NODE_TYPES.TEXT_EDIT.id;
        }
      }
    }

    const frame = (node as LNode_TextEdit).frame;
    if (frame) {
      frame.parentsLID = frame.parentsLID
        .map((id) => lidMap.get(id))
        .filter((id): id is number => id !== undefined);
    }

    manager.registerNode(node);
    manager.spatialIndex.insert(node);

    if (core.serverPersistence) {
      core.serverPersistence.createNode(node, (id: string) => {
        if (id && id !== node._id) {
          manager.unregisterNode(node);
          node._id = id;
          manager.registerNode(node);
        }
      });
    }
    core.store.emit(EVENTS.node.created, node);
  }

  for (const node of createdNodes) {
    if (node.list.parentLID) {
      const parentNode = manager.getNodeByLID(node.list.parentLID);
      if (parentNode) {
        node.list.initParent(parentNode);
      }
    }
  }

  manager.initCloneLinks();

  for (const node of createdNodes) {
    core.nodeRenderer?.createVNode(node);
    node.repeatMode.refreshIndicator();
  }

  const createdFrames = createdNodes.filter(
    (n) => (n as LNode_TextEdit).frame?.isFrame,
  ) as LNode_TextEdit[];

  for (const frameNode of createdFrames) {
    frameNode.frame.init();
  }
  for (const frameNode of createdFrames) {
    frameNode.frame.initBtns();
  }
  for (const frameNode of createdFrames) {
    frameNode.frame.setBtnsState();
  }

  for (const node of createdNodes) {
    node.vNode?.refreshBodyRect();
  }

  const updatedRoots = new Set<LNode>();
  for (const node of createdNodes) {
    if (!node.list.parentNode) {
      applyTreeVisibility(node);
    }
    const root = node.list.mainParent || node;
    if (!updatedRoots.has(root)) {
      updatedRoots.add(root);
      root.list.setPositionForChildren();
      root.list.checkTree();
      root.vNode?.renderSVG();
      root.save();
    }
    node.save();
    manager.spatialIndex.update(node);
  }

  for (const frameNode of createdFrames) {
    frameNode.frame.redrawPaths();
  }

  return createdNodes;
}

export function processNodeLinksAndCompatibility(
  node: LNode,
  manager: NodeManager,
  silent = false,
): boolean {
  const isSilent = silent || Boolean(manager.isHydrating);
  let normalized = node.forCompatibility(isSilent);

  // конвертация старой версии clones
  if (node.exData?.ownerNodesIds) {
    const sourceNodeId = node.exData.ownerNodesIds[0];
    if (sourceNodeId) {
      const mainNode = manager.getNodeById(sourceNodeId);
      if (mainNode) {
        manager.ensureLID(mainNode, isSilent);
        node.clones.mainNode = mainNode;
        node.exData.ownerNodesIds = undefined;
        normalized = true;
        if (!isSilent) node.save();
      }
    }
  }

  // если дата repeatMode вышла, то показывает
  if (node.repeatMode.date) {
    const now = new Date();
    if (node.repeatMode.date < now) {
      if (node.hiddenBD) {
        node.hiddenBD = false;
        normalized = true;
        if (!isSilent) node.save();
      }
    }
  }
  // показываем кому быть видимым кому нет
  node.hidden = node.hiddenBD;
  if (node.isLockedInOutFrame) return normalized;
  if (node.list.parentLID && node.list.parentLID !== node.lID) {
    const parentNode = manager.getNodeByLID(node.list.parentLID);
    let hasCycle = false;
    let check: LNode | null | undefined = parentNode;
    const visited = new Set<LNode>([node]);
    while (check) {
      if (visited.has(check)) {
        hasCycle = true;
        break;
      }
      visited.add(check);
      check = check.list?.parentNode;
    }
    if (hasCycle) {
      node.list.parentLID = undefined;
      if (node.list.parentNode) {
        node.list.parentNode.list.children?.delete(node);
        node.list.parentNode.list.invalidateChildrenOrder();
        node.list.parentNode.vNode?.refreshListBtns?.();
        node.list.parentNode = null;
      }
    } else if (parentNode && !parentNode.inTrash) {
      if (node.list.parentNode !== parentNode) {
        if (node.list.parentNode) {
          node.list.parentNode.list.children?.delete(node);
          node.list.parentNode.list.invalidateChildrenOrder();
          node.list.parentNode.vNode?.refreshListBtns?.();
        }
        node.list.initParent(parentNode);
      }
    } else if (parentNode && parentNode.inTrash) {
      if (node.list.parentNode) {
        node.list.parentNode.list.children?.delete(node);
        node.list.parentNode.list.invalidateChildrenOrder();
        node.list.parentNode.vNode?.refreshListBtns?.();
        node.list.parentNode = null;
      }
      node.list.parentLID = undefined;
    } else {
      // Родитель временно не найден в NodeManager (частичная дельта или разный порядок загрузки).
      // Не сбрасываем parentLID, чтобы не уничтожить связь в БД при автосохранении.
      if (node.list.parentNode) {
        node.list.parentNode.list.children?.delete(node);
        node.list.parentNode.list.invalidateChildrenOrder();
        node.list.parentNode.vNode?.refreshListBtns?.();
        node.list.parentNode = null;
      }
    }
  } else if (node.list.parentNode) {
    node.list.parentNode.list.children?.delete(node);
    node.list.parentNode.list.invalidateChildrenOrder();
    node.list.parentNode.vNode?.refreshListBtns?.();
    node.list.parentNode = null;
  }

  const frame = (node as LNode_TextEdit).frame;
  if (frame && frame.parentsLID?.length) {
    frame.parentsLID = frame.parentsLID.filter((pLid) => {
      const pNode = manager.getNodeByLID(pLid);
      return (
        pNode &&
        !pNode.inTrash &&
        ((pNode as LNode_TextEdit).frame?.isFrame || pNode.type === 4)
      );
    });
  }
  return normalized;
}
