import {
  fromDB,
  type INodeDB,
  type INodeSnapshot,
} from "@shared/types/INodeDB";
import type { LNode } from "./LNode/LNode";
import type { NodeManager } from "./NodeManager";
import { rulesToKeepLocal } from "./fieldOwnership";
import { assertInvariant } from "./devInvariants";

export interface ApplyServerStateContext {
  manager?: NodeManager | undefined;
  isEditMode?: boolean | undefined;
  preserveTitle?: boolean | undefined;
  recalculateListPosition?: boolean | undefined;
  render?: boolean | undefined;
}

/**
 * Серверное состояние старше известной клиенту серверной версии (`baseV`) — его нужно
 * отбросить без `pendingRemoteUpdate` и ручных проверок у вызывающего.
 */
export function isStaleServerState(
  node: Pick<LNode, "baseV">,
  data: Pick<INodeSnapshot, "v">,
): boolean {
  return (
    typeof data.v === "number" &&
    typeof node.baseV === "number" &&
    data.v < node.baseV
  );
}

/**
 * Применяет серверное состояние к существующей живой ноде.
 * В отличие от `fromDB()` (гидратации новой ноды), защищает клиентские поля
 * по таблице владения (`NODE_FIELD_OWNERSHIP`), отбрасывает устаревшие версии
 * и пересчитывает раскладку списка ровно один раз.
 */
export function applyServerState(
  node: LNode,
  data: INodeSnapshot | INodeDB,
  ctx?: ApplyServerStateContext,
): LNode {
  if (isStaleServerState(node, data)) return node;

  const activeEl =
    typeof document !== "undefined" ? document.activeElement : null;
  const isEditing =
    ctx?.isEditMode ??
    Boolean(
      node.isEditMode || (activeEl && node.vNode?.body?.contains(activeEl)),
    );

  const oldLID = node.lID;
  const hadBodyLoaded = Boolean(node.isBodyLoaded);
  const prevVersion = node.baseV;
  const prev = { title: node.title, x: node.x, y: node.y };
  const wasListMember = Boolean(node.list?.parentNode || node.list?.parentLID);

  fromDB(data, node);

  if (
    data.hasBody &&
    hadBodyLoaded &&
    typeof data.v === "number" &&
    typeof prevVersion === "number" &&
    data.v === prevVersion
  ) {
    node.title = prev.title;
    node.isBodyLoaded = true;
    if (node.lastSyncedSnapshot) {
      node.lastSyncedSnapshot = {
        ...node.lastSyncedSnapshot,
        t: prev.title,
      };
    }
  }

  const keepLocal = rulesToKeepLocal({
    isEditing,
    preserveTitle: Boolean(ctx?.preserveTitle),
    isListMember:
      wasListMember || Boolean(node.list?.parentNode || node.list?.parentLID),
    serverHasNoPosition: data.x == null && data.y == null,
    hadLocalLID: Boolean(oldLID),
    serverLIDMissing: !node.lID,
  });
  if (keepLocal.includes("lID")) node.lID = oldLID;
  if (keepLocal.includes("title")) node.title = prev.title;
  if (keepLocal.includes("x")) node.x = prev.x;
  if (keepLocal.includes("y")) node.y = prev.y;

  if (ctx?.manager) {
    if (
      oldLID &&
      oldLID !== node.lID &&
      ctx.manager.nodesByLID?.get(oldLID) === node
    ) {
      ctx.manager.nodesByLID.delete(oldLID);
    }
    if (node !== ctx.manager.pageNode) {
      ctx.manager.registerNode?.(node);
    }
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

  assertInvariant(
    !(isEditing && oldLID && node.lID !== oldLID),
    "lIDChangedInEditMode",
    node,
    { oldLID, newLID: node.lID },
  );
  if (ctx?.recalculateListPosition !== false) {
    assertInvariant(
      !(
        node.list?.parentNode &&
        node.list.tab >= 0 &&
        node.x === 0 &&
        node.y === 0
      ),
      "listChildAtOrigin",
      node,
      { x: node.x, y: node.y, tab: node.list?.tab },
    );
  }

  return node;
}
