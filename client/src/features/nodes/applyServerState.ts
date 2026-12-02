import { fromDB, type INodeDB, type INodeSnapshot } from "@shared/types/INodeDB";
import type { LNode } from "./LNode/LNode";
import type { NodeManager } from "./NodeManager";

export interface ApplyServerStateContext {
  manager?: NodeManager | undefined;
  isEditMode?: boolean | undefined;
  preserveTitle?: boolean | undefined;
  recalculateListPosition?: boolean | undefined;
  render?: boolean | undefined;
}

/**
 * Применяет серверное состояние к существующей живой ноде.
 * В отличие от `fromDB()` (гидратации новой ноды), защищает клиентские поля
 * (`title` в edit-режиме, `lID`, позицию ребёнка списка при `x/y == null`)
 * и пересчитывает раскладку списка ровно один раз.
 */
export function applyServerState(
  node: LNode,
  data: INodeSnapshot | INodeDB,
  ctx?: ApplyServerStateContext,
): LNode {
  const activeEl =
    typeof document !== "undefined" ? document.activeElement : null;
  const isEditing =
    ctx?.isEditMode ??
    Boolean(
      node.isEditMode || (activeEl && node.vNode?.body?.contains(activeEl)),
    );
  const shouldPreserveTitle = Boolean(ctx?.preserveTitle || isEditing);

  const oldLID = node.lID;
  const prevTitle = node.title;
  const prevX = node.x;
  const prevY = node.y;
  const wasListChild = Boolean(node.list?.parentNode || node.list?.parentLID);

  fromDB(data, node);

  if (oldLID && (isEditing || !node.lID)) {
    node.lID = oldLID;
  }

  if (shouldPreserveTitle) {
    node.title = prevTitle;
  }

  const isListChild = Boolean(
    node.list?.parentNode || node.list?.parentLID || wasListChild,
  );
  if (isListChild && ((data.x == null && data.y == null) || isEditing)) {
    node.x = prevX;
    node.y = prevY;
  }

  if (ctx?.manager) {
    if (
      oldLID &&
      oldLID !== node.lID &&
      ctx.manager.nodesByLID?.get(oldLID) === node
    ) {
      ctx.manager.nodesByLID.delete(oldLID);
    }
    ctx.manager.registerNode?.(node);
  }

  if (ctx?.recalculateListPosition !== false) {
    const mainParent = node.list?.mainParent || node.list?.parentNode;
    if (
      mainParent &&
      !mainParent.inTrash &&
      (node.list?.parentNode || node.list?.parentLID || node.list?.children?.size)
    ) {
      mainParent.list?.setPositionForChildren?.();
    }
  }

  if (ctx?.render !== false) {
    node.vNode?.applyPosition?.(true);
    node.vNode?.refreshIndicators?.();
    node.vNode?.render?.();
    node.vNode?.renderSVG?.();
    ctx?.manager?.spatialIndex?.update?.(node);
  }

  return node;
}
