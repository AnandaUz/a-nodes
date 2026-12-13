import type { LNode } from "../nodes/LNode/LNode";
import { NODE_TYPES } from "../nodes/node-registry";
import type { BreadcrumbItem } from "../nodes/VNode/lineOfParentsTitle";
import { dateToPlanX } from "./planScale";

/**
 * Определяет, должна ли нода отображаться в текущем режиме (обычный или !стрПлан).
 * Не изменяет модельное поле `node.hidden`, чтобы сохранять состояние свёрнутых списков.
 */
export function isNodeVisibleInMode(node: LNode, planMode: boolean): boolean {
  if (!node || node.inTrash) return false;

  if (node.isOutGroupHeader) {
    return !planMode && !node.hidden;
  }

  if (node.type === NODE_TYPES.REROUTE.id) {
    if (planMode) {
      return Boolean(node.planReroute);
    }
    return !node.planReroute && !node.hidden;
  }

  if (planMode) {
    if (node.hiddenBD || node.isLockedInOutFrame) return false;
    return dateToPlanX(node.deadline) !== null;
  }

  return !node.hidden;
}

/**
 * Возвращает мировые координаты ноды на !стрПлан (с учётом активного перетаскивания).
 */
export function getPlanNodePosition(node: LNode): { x: number; y: number } {
  if (node.vNode?.planDragPos) {
    return node.vNode.planDragPos;
  }
  if (node.type === NODE_TYPES.REROUTE.id && node.planReroute) {
    return {
      x: node.x || 0,
      y: node.planY || 0,
    };
  }
  return {
    x: dateToPlanX(node.deadline) ?? 0,
    y: node.planY || 0,
  };
}

/**
 * Возвращает эффективные мировые координаты ноды для текущего режима.
 */
export function getEffectiveNodeCoords(
  node: LNode,
  planMode: boolean,
): { x: number; y: number } {
  if (planMode) {
    return getPlanNodePosition(node);
  }
  return {
    x: node.x || 0,
    y: node.y || 0,
  };
}

/**
 * Строит цепочку предков для элемента списка, отображаемого отдельной карточкой на !стрПлан.
 */
export function buildPlanListAncestorBreadcrumbs(node: LNode): BreadcrumbItem[] {
  if (
    !node ||
    node.type === NODE_TYPES.TEXT_EDIT_CLONE.id ||
    !node.list?.parentNode
  ) {
    return [];
  }

  const ancestors: LNode[] = [];
  const visited = new Set<LNode>([node]);
  let curr: LNode | null | undefined = node.list.parentNode;
  let depth = 20;

  while (curr && !visited.has(curr) && depth-- > 0) {
    visited.add(curr);
    ancestors.push(curr);
    curr = curr.list?.parentNode;
  }

  if (ancestors.length === 0) return [];
  ancestors.reverse();

  const items: BreadcrumbItem[] = [];
  for (let i = 0; i < ancestors.length; i++) {
    const anc = ancestors[i]!;
    const title = anc.clones?.sourceNode?.title || anc.title || "";
    if (!title) continue;
    const prev = i > 0 ? ancestors[i - 1] : null;
    const isPrevFrame = Boolean(
      (prev as unknown as { frame?: { isFrame?: boolean } })?.frame?.isFrame,
    );
    items.push({
      title,
      sepBefore: items.length > 0 ? (isPrevFrame ? "frame" : "parent") : undefined,
    });
  }

  return items;
}
