import { core } from "@/features/core/core";
import {
  createDissolveLinksCommand,
  createSplitLinkCommands,
} from "@/features/core/commands/linkCommands";
import type { Command } from "@/features/core/interfaces";
import type { ILinkKey } from "@/features/core/LinksManager";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { hitTestRectToBezier } from "./linkGeometry";
import { getNodeBodyRect } from "./LinksRenderer";

/**
 * Ищет ближайшую связь под перетаскиваемой одиночной нодой без связей
 * и обновляет подсветку кандидата вставки в `LinksRenderer`.
 */
export function updateSingleNodeLinkInsertCandidate(
  node: LNode | undefined,
  isAlt: boolean,
): ILinkKey | null {
  const renderer = core.linksRenderer;
  const linksManager = core.links;
  if (!renderer || !linksManager) {
    return null;
  }

  if (isAlt || !node || node.links.items.length > 0) {
    renderer.setInsertCandidate(null);
    return null;
  }

  if (node.lID && linksManager.getIncoming(node.lID).length > 0) {
    renderer.setInsertCandidate(null);
    return null;
  }

  const rect = getNodeBodyRect(node);
  let best: ILinkKey | null = null;
  let bestRectDistSq = Infinity;
  let bestCenterDistSq = Infinity;

  for (const item of renderer.getRenderedLinks()) {
    if (
      node.lID &&
      (item.sourceLID === node.lID || item.targetLID === node.lID)
    ) {
      continue;
    }
    const res = hitTestRectToBezier(rect, item.curve, 6);
    if (!res.hit) continue;
    if (
      res.distSqToRect < bestRectDistSq ||
      (res.distSqToRect === bestRectDistSq &&
        res.distSqToCenter < bestCenterDistSq)
    ) {
      bestRectDistSq = res.distSqToRect;
      bestCenterDistSq = res.distSqToCenter;
      best = { sourceLID: item.sourceLID, index: item.index };
    }
  }

  renderer.setInsertCandidate(best);
  return best;
}

/**
 * Обновляет визуальное превью жеста со связями во время перетаскивания:
 * - при зажатом Alt и движении сразу скрывает связи перетаскиваемых нод и рисует обход A -> B;
 * - без Alt подсвечивает кандидата вставки для одиночной ноды без связей.
 */
export function updateDragLinkGesturePreview(params: {
  nodes: Iterable<LNode>;
  isAlt: boolean;
  wasMoving: boolean;
}): ILinkKey | null {
  const { nodes, isAlt, wasMoving } = params;
  const renderer = core.linksRenderer;
  if (!renderer) return null;

  if (isAlt && wasMoving) {
    renderer.setInsertCandidate(null);
    renderer.setDetachPreviewNodes(nodes);
    return null;
  }

  renderer.setDetachPreviewNodes(null);
  const nodeList = Array.isArray(nodes) ? nodes : Array.from(nodes);
  if (nodeList.length !== 1) {
    renderer.setInsertCandidate(null);
    return null;
  }
  return updateSingleNodeLinkInsertCandidate(nodeList[0], isAlt);
}

/**
 * Сбрасывает все визуальные превью жестов со связями после завершения/отмены перетаскивания.
 */
export function clearDragLinkGesturePreview(): void {
  core.linksRenderer?.setInsertCandidate(null);
  core.linksRenderer?.setDetachPreviewNodes(null);
}

/**
 * Выполняет жест со связями при отпускании перетаскивания:
 * отрыв нод с замыканием обходом A -> B при зажатом Alt или вставку одиночной ноды в связь.
 */
export function applyDropLinkGesture(params: {
  movedNodes: LNode[];
  isAlt: boolean;
  wasMoving: boolean;
  pendingInsert: ILinkKey | null;
}): Command[] {
  const { movedNodes, isAlt, wasMoving, pendingInsert } = params;
  const extraCommands: Command[] = [];

  if (isAlt && wasMoving && movedNodes.length > 0) {
    const dissolveCmd = createDissolveLinksCommand(movedNodes);
    if (dissolveCmd) {
      dissolveCmd.execute();
      extraCommands.push(dissolveCmd);
    }
  } else if (pendingInsert && movedNodes.length === 1) {
    const middleNode = movedNodes[0]!;
    const sourceNode = core.nodeManager?.getNodeByLID(pendingInsert.sourceLID);
    const targetLink = sourceNode?.links.items[pendingInsert.index];
    if (targetLink) {
      const splitCmds = createSplitLinkCommands(
        {
          sourceLID: pendingInsert.sourceLID,
          index: pendingInsert.index,
          link: targetLink,
        },
        middleNode,
      );
      for (const cmd of splitCmds) {
        cmd.execute();
      }
      extraCommands.push(...splitCmds);
    }
  }

  return extraCommands;
}
