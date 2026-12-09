import { core } from "../core/core";
import {
  captureMoveHistoryNodes,
  commitMoveHistoryTransaction,
} from "../core/commands/historyCommands";
import type { LNode } from "./LNode/LNode";
import type { LNode_TextEdit } from "@features/nodes/LNode/LNode_TextEdit";
import type { NodeManager } from "./NodeManager";
import { getRectForNodes, gatherSubtree } from "./nodeTreeUtils";
import { DropSlotService } from "./DropSlotService";
import {
  findDropCandidate,
  attachNodesToCandidate,
  detachOrKeepNodes,
} from "./nodeDropLayout";

export { initCloneLinks } from "./cloneHierarchy";

/**
 * @contract
 *   Предусловия: набор узлов nodes загружен на канвас.
 *   Постусловия: позиционирует всех потомков для каждого корневого узла дерева.
 */
export function setPositionForAllLinkedChildNodes(
  nodes: Iterable<LNode>,
): void {
  for (const node of nodes) {
    if (!node.list) continue;
    if (node.list.parentNode) continue;
    if (!node.list.children || node.list.children.size < 1) continue;
    node.list.setPositionForChildren();
  }
}

function separateSelectedNodes(selectedNodes: Set<LNode>) {
  const selectedParentsNodes: LNode[] = [];
  selectedNodes.forEach((node: LNode) => {
    const parentNode = node.list.parentNode;
    if (parentNode && selectedNodes.has(parentNode)) return;
    selectedParentsNodes.push(node);
  });
  selectedParentsNodes.sort((a, b) => a.y - b.y);

  const frameNodes: LNode_TextEdit[] = [];
  const regularNodes: LNode[] = [];
  selectedParentsNodes.forEach((node) => {
    if (node.frame?.isFrame) {
      frameNodes.push(node as LNode_TextEdit);
    } else {
      regularNodes.push(node);
    }
  });

  return { selectedParentsNodes, frameNodes, regularNodes };
}

function refreshModifiedTrees(
  willRefParent: LNode[],
  wasRef: Set<LNode>,
  isCandidateDrop: boolean,
): void {
  willRefParent.forEach((node) => {
    const mainParent = node.list.mainParent;
    if (!mainParent) return;
    if (wasRef.has(mainParent)) return;
    wasRef.add(mainParent);

    const oldPositions = new Map<LNode, { x: number; y: number }>();
    const frameBgEl = mainParent.vNode?.elFrameBg;
    let oldFrameRect: DOMRect | null = null;
    if (mainParent.frame?.isFrame && frameBgEl) {
      const transform = frameBgEl.style.transform;
      const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(transform);
      if (match && match[1] && match[2]) {
        oldFrameRect = new DOMRect(
          parseFloat(match[1]),
          parseFloat(match[2]),
          parseFloat(frameBgEl.style.width) || 0,
          parseFloat(frameBgEl.style.height) || 0,
        );
      } else {
        oldFrameRect = mainParent.getNodeRect();
      }
    }
    mainParent.list.forEachChildren((ch) => {
      oldPositions.set(ch, { x: ch.x, y: ch.y });
    });

    if (isCandidateDrop) {
      mainParent.list.syncChildrenCoordinates();
    }
    mainParent.list.checkTree();
    mainParent.list.setPositionForChildren(
      undefined,
      0,
      0,
      true,
      false,
      true,
      oldPositions,
      oldFrameRect,
    );

    if (isCandidateDrop && mainParent.frame?.isFrame) {
      const fp = mainParent as LNode_TextEdit;
      fp.frame.initBtns();
      fp.frame.setBtnsState();
    }

    mainParent.list.forEachChildren((child) => {
      child.vNode?.refreshListBtns?.();
    });
    mainParent.vNode?.refreshListBtns?.();

    mainParent.save();
  });
}

/**
 * @contract
 *   Предусловия: завершено перетаскивание узлов в core.selectManager.selectedNodes.
 *   Постусловия: пересчитывает привязку к родителям (присоединение к списку/фрейму или отсоединение),
 *                актуализирует координаты и фиксирует транзакцию перемещения в истории.
 * @invariants
 *   Все мутации графа транслируются в историю через commitMoveHistoryTransaction.
 */
export function handleSelectedNodesMoved(manager: NodeManager): void {
  const selectedNodes = core.selectManager.selectedNodes;
  if (selectedNodes.size < 1) return;

  const isShift = Boolean(core.mode.isShiftDrag || core.mode.mouseStatus.shift);
  const movedNodes = new Set(selectedNodes.values());
  const visited = new Set<LNode>();

  if (!isShift) {
    selectedNodes.forEach((node) => {
      gatherSubtree(node, visited, movedNodes);
    });
  }

  const movedNodeRect = getRectForNodes(movedNodes);
  const { selectedParentsNodes, frameNodes, regularNodes } =
    separateSelectedNodes(selectedNodes);

  const refNode = regularNodes[0] || selectedParentsNodes[0];
  const refRoot = refNode?.list?.mainParent;

  const dropSlot = DropSlotService.getInstance().consumeLastSlot();
  let byNode: LNode | undefined;
  let overRect: DOMRect;

  if (dropSlot) {
    byNode = dropSlot.byNode;
    if (refNode) {
      const targetX = dropSlot.indicatorX;
      const targetY = dropSlot.slotY;
      const deltaX = targetX - refNode.x;
      const deltaY = targetY - refNode.y;
      if (deltaX !== 0 || deltaY !== 0) {
        movedNodes.forEach((node) => {
          node.moveTo({ x: node.x + deltaX, y: node.y + deltaY }, false);
          node.vNode?.refreshBodyRect?.();
        });
      }
    }
    overRect = {
      x: dropSlot.indicatorX,
      y: dropSlot.isBefore ? byNode.y - 1 : byNode.y + 1,
      width: dropSlot.indicatorWidth,
      height: 20,
    } as DOMRect;
  } else {
    const res = findDropCandidate(
      movedNodes,
      movedNodeRect,
      refNode,
      refRoot,
      selectedParentsNodes,
      regularNodes,
    );
    byNode = res.byNode;
    overRect = res.overRect;
  }

  if (byNode) {
    captureMoveHistoryNodes([byNode]);
    if (byNode.list.parentNode) {
      captureMoveHistoryNodes([byNode.list.parentNode]);
    }
    if (dropSlot?.targetParent) {
      captureMoveHistoryNodes([dropSlot.targetParent]);
    }
  }
  regularNodes.forEach((node) => {
    if (node.list.parentNode) {
      captureMoveHistoryNodes([node.list.parentNode]);
    }
  });

  frameNodes.forEach((fn) => {
    fn.save();
    fn.frame.bringToFront();
    fn.frame.redrawPaths();
  });

  const wasRef = new Set<LNode>();
  if (byNode) {
    const willRefParent = attachNodesToCandidate(
      manager,
      byNode,
      regularNodes,
      selectedParentsNodes,
      movedNodes,
      overRect,
      refRoot,
      isShift,
      dropSlot,
    );
    refreshModifiedTrees(willRefParent, wasRef, true);
  } else {
    const willRefParent = detachOrKeepNodes(regularNodes, movedNodes, isShift);
    refreshModifiedTrees(willRefParent, wasRef, false);
  }

  core.mode.isShiftDrag = false;
  commitMoveHistoryTransaction(selectedNodes);

  const syncedOutFrames = new Set<string>();
  movedNodes.forEach((node) => {
    if (node.isLockedInOutFrame && !node.isOutGroupHeader && node.outFrameLID) {
      const pageNode = node.list.mainParent;
      if (pageNode && pageNode.type === 4) {
        const key = `${pageNode._id}:${node.outFrameLID}`;
        if (!syncedOutFrames.has(key)) {
          syncedOutFrames.add(key);
          (pageNode as unknown as { syncOutFrameOrder?: (lid: number) => void })
            .syncOutFrameOrder?.(node.outFrameLID);
        }
      }
    }
  });
}
