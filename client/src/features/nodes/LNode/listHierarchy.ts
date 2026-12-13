import Tools from "@/features/core/Tools";
import { GRID } from "@/features/core/CONST";
import { core } from "@/features/core/core";
import type { LNode } from "./LNode";
import type TList from "./TList";
import { NODE_TYPES } from "../node-registry";

export function getNodeGlobalTab(node: LNode, root: LNode): number {
  let total = 0;
  let curr: LNode | null | undefined = node;
  const visited = new Set<LNode>();
  while (curr && curr !== root) {
    if (visited.has(curr)) break;
    visited.add(curr);
    total += curr.list.tab ?? 0;
    curr = curr.list.parentNode;
  }
  return total;
}

/**
 * @contract
 *   Предусловия: owner — корневой или промежуточный узел иерархии списка.
 *   Постусловия: производит балансировку табов (tab) и индексов (index) всех потомков
 *                относительно уровней отступа GRID.x; исключает циклические ссылки.
 * @invariants
 *   Ни один ребенок не может иметь tab > 2 относительно своего родителя.
 */
export function checkTree(owner: LNode): void {
  if (owner.type === 4) return;
  const descendants: LNode[] = [];
  const visitedGather = new Set<LNode>();
  const gather = (node: LNode) => {
    if (visitedGather.has(node)) return;
    visitedGather.add(node);
    if (node.list.children) {
      for (const child of node.list.children) {
        if (!child.hidden) {
          descendants.push(child);
          gather(child);
        }
      }
    }
  };
  gather(owner);
  // Сортируем по высоте (y)
  descendants.sort((a, b) => a.y - b.y);

  const list = [owner, ...descendants];
  const excluded = new Set<LNode>();

  type TLevelParent = { node: LNode; count: number } | undefined | null;
  const levelsParents: TLevelParent[] = [];
  levelsParents[-1] = { node: owner, count: 0 };
  let lastLevel = 0;

  list.forEach((chNode, index) => {
    if (index === 0) return;
    if (!chNode) return;

    const rawTabIndex =
      chNode.hidden || chNode.hiddenBD
        ? (chNode.list.parentNode
            ? getNodeGlobalTab(chNode, owner)
            : (chNode.list.tab ?? 0))
        : Math.round(
            (Tools.getDiskPosition(chNode.x) - Tools.getDiskPosition(owner.x)) /
              GRID.x,
          );

    const parentIsExcluded =
      chNode.list.parentNode && excluded.has(chNode.list.parentNode);

    if (rawTabIndex < 0 || parentIsExcluded) {
      excluded.add(chNode);
      chNode.list.clearParent();
      chNode.save();
      return;
    }

    const tabIndex = Math.min(rawTabIndex, lastLevel + 2);
    lastLevel = tabIndex;

    levelsParents[tabIndex] = { node: chNode, count: 0 };
    levelsParents.splice(tabIndex + 1);

    let t = 1;
    let mParent: TLevelParent = null;
    while (tabIndex - t >= -1) {
      mParent = levelsParents[tabIndex - t];
      if (mParent) break;
      t++;
    }

    let isChanged = false;

    if (chNode.list && chNode.list.parentNode !== mParent?.node) {
      const oldParent = chNode.list.parentNode;
      chNode.list.parentNode?.list.children?.delete(chNode);
      oldParent?.list.invalidateChildrenOrder();
      oldParent?.list.invalidateRectCache();
      oldParent?.vNode?.refreshListBtns?.();
      const s = mParent?.node.list;
      if (s && !s.children) s.children = new Set();
      s?.children?.add(chNode);
      s?.invalidateChildrenOrder();
      s?.invalidateRectCache();
      mParent?.node.vNode?.refreshListBtns?.();
      chNode.list.parentNode = mParent?.node || null;
      isChanged = true;
    }
    if (mParent?.node && chNode.list.parentLID !== mParent.node.lID) {
      chNode.list.parentLID = mParent.node.lID;
      isChanged = true;
    }
    if (mParent && chNode) {
      const t = Math.min(
        2,
        Math.max(
          0,
          Math.round(
            (Tools.getDiskPosition(chNode.x) -
              Tools.getDiskPosition(mParent.node.x)) /
              GRID.x,
          ),
        ),
      );
      if (chNode.list.tab !== t) {
        chNode.list.tab = t;
        isChanged = true;
      }
      if (chNode.list.index !== mParent.count) {
        chNode.list.index = mParent.count;
        isChanged = true;
      }
    }
    if (mParent) mParent.count++;

    if (isChanged) chNode.save();
  });
}

/**
 * @contract
 *   Предусловия: owner прикреплен или открепляется от list.parentNode.
 *   Постусловия: очищает родительские ссылки, сбрасывает tab = 0,
 *                возвращает список родителей, требующих обновления геометрии.
 */
export function clearParent(list: TList, owner: LNode): LNode[] {
  if (owner.isLockedInOutFrame) {
    return list.parentNode ? [list.parentNode] : [];
  }
  const willRefParent: LNode[] = [];
  const parentNode = list.parentNode;
  if (parentNode) {
    parentNode.list.children?.delete(owner);
    parentNode.list.invalidateChildrenOrder();
    parentNode.list.invalidateRectCache();
    parentNode.vNode?.refreshListBtns?.();
    willRefParent.push(parentNode);

    if (!owner.x && !owner.y) {
      const currentX = parentNode.x + GRID.x * (list.tab || 1);
      const currentY = parentNode.y + (parentNode.vNode?.height ?? 50);
      owner.setRawX(Tools.getDiskPosition(currentX));
      owner.setRawY(Math.round(currentY));
    }

    const isRepeat =
      (owner.repeatMode?.mode ?? 0) > 0 ||
      !!owner.repeatMode?.date;
    if ((owner.hiddenBD || owner.hidden) && !isRepeat) {
      owner.hiddenBD = false;
      owner.hidden = false;
      owner.vNode?.show();
      owner.vNode?.refreshIndicators?.();
      if (list.children?.size) {
        list.forEachChildren((child) => {
          const childIsRepeat =
            (child.repeatMode?.mode ?? 0) > 0 || !!child.repeatMode?.date;
          if (!child.hiddenBD && !childIsRepeat) {
            child.hidden = false;
            child.vNode?.show();
            child.vNode?.refreshIndicators?.();
          }
        });
        list.setPositionForChildren();
      }
    }
  }
  list.parentLID = undefined;
  list.parentNode = null;
  list.index = undefined;
  list.tab = 0;
  if (owner.vNode?.body) {
    delete owner.vNode.body.dataset.totaltab;
    owner.vNode.refreshBodyRect();
  }
  owner.save();

  return willRefParent;
}

export function isNodeOrAncestorCollapsed(node: LNode): boolean {
  let curr: LNode | null | undefined = node;
  while (curr) {
    if (!curr.list?.isListOpen || curr.hidden) return true;
    curr = curr.list?.parentNode;
  }
  return false;
}

function isDescendant(candidate: LNode, root: LNode): boolean {
  let curr: LNode | null | undefined = candidate.list.parentNode;
  const seen = new Set<LNode>();
  while (curr && !seen.has(curr)) {
    if (curr === root) return true;
    seen.add(curr);
    curr = curr.list.parentNode;
  }
  return false;
}

/**
 * @contract
 *   Предусловия: parent !== owner и parent не является потомком owner (защита от циклов).
 *   Постусловия: устанавливает parent в качестве родителя owner с индексом newIndex и табом по GRID.x,
 *                возвращает список узлов, требующих перерасчета геометрии.
 */
export function setParent(
  list: TList,
  owner: LNode,
  parent: LNode,
  newIndex: number,
): LNode[] {
  const willRefParent: LNode[] = [];
  if (owner.isOutGroupHeader || parent.isOutGroupHeader) {
    return willRefParent;
  }
  if (
    owner.type === NODE_TYPES.REROUTE.id ||
    parent.type === NODE_TYPES.REROUTE.id
  ) {
    return willRefParent;
  }
  if (parent === owner || isDescendant(parent, owner)) {
    return willRefParent;
  }
  if (parent.type === 4 && !owner.isLockedInOutFrame) {
    return willRefParent;
  }
  if (owner.isLockedInOutFrame) {
    if (parent.type !== 4 && parent.list.mainParent?.type !== 4) {
      return willRefParent;
    }
    if (parent.type !== 4 && parent.outFrameLID !== owner.outFrameLID) {
      return willRefParent;
    }
    if (parent.isLockedInOutFrame && !parent.lID) {
      return willRefParent;
    }
  }
  if (parent && !parent.lID && core.nodeManager && !owner.isLockedInOutFrame) {
    core.nodeManager.ensureLID(parent);
  }
  if ((owner as unknown as { frame?: { isFrame: boolean } }).frame?.isFrame) {
    return willRefParent;
  }
  let t = 0;
  // если родитель принадлежит списку

  if (parent.list.parentNode) {
    let pnode: LNode | null | undefined = parent;

    t = Math.round((owner.x - parent.x) / GRID.x);
    if (t <= 0) {
      let tt = 30;
      while (t <= 0) {
        if (!pnode?.list.parentNode) break;

        newIndex = (pnode.list.index ?? 0) + 0.5;
        pnode = pnode?.list.parentNode;

        t = Math.round((owner.x - pnode.x) / GRID.x);
        if (tt-- < 0) break;
      }

      if (!pnode) return willRefParent;

      parent = pnode;
    }
  }

  const tab = Math.round((owner.x - parent.x) / GRID.x);
  if (tab < 0) {
    if (owner.isLockedInOutFrame) {
      return willRefParent;
    }
    if (list.parentNode) {
      willRefParent.push(...list.clearParent());
    }
    return willRefParent;
  }

  // удаляем из списком прошлого родителя
  if (list.parentNode) {
    const oldParent = list.parentNode;
    oldParent.list.children?.delete(owner);
    oldParent.list.invalidateChildrenOrder();
    oldParent.list.invalidateRectCache();
    oldParent.vNode?.refreshListBtns?.();
    willRefParent.push(oldParent);
  }

  const oldParentNode = list.parentNode;
  list.parentNode = parent;
  const minTab = owner.isLockedInOutFrame && parent.type === 4 ? 1 : 0;
  list.tab = Math.min(2, Math.max(minTab, tab));
  // если изменился родитель
  if (oldParentNode != parent) {
    owner.refresh();
  }

  const isCollapsed = isNodeOrAncestorCollapsed(parent);

  if (!parent.list.children) parent.list.children = new Set();
  parent.list.children.add(owner);

  const siblings = [...parent.list.children]
    .filter((ch) => ch !== owner)
    .sort(
      (a, b) =>
        (a.list.index ?? 0) - (b.list.index ?? 0) ||
        ((a.lID ?? 0) - (b.lID ?? 0)),
    );

  const targetIdx = isCollapsed
    ? siblings.length
    : Math.max(0, Math.min(Math.round(newIndex), siblings.length));
  siblings.splice(targetIdx, 0, owner);

  let ownerSaved = false;
  siblings.forEach((node, index) => {
    if (node.list) {
      if (node.list.index !== index) {
        node.list.index = index;
        node.save();
        if (node === owner) ownerSaved = true;
      }
    }
  });
  if (!ownerSaved) {
    owner.save();
  }

  if (isCollapsed) {
    owner.hidden = true;
    owner.vNode?.hide();
    core.selectManager?.unselectNode(owner);
    if (owner.list.children?.size) {
      owner.list.forEachChildren((child) => {
        child.hidden = true;
        child.vNode?.hide();
        core.selectManager?.unselectNode(child);
      });
    }
  } else if (!owner.hiddenBD && owner.hidden) {
    owner.hidden = false;
    owner.vNode?.show();
    if (owner.list.children?.size && owner.list.isListOpen) {
      owner.list.forEachChildren((child) => {
        if (!child.hiddenBD) {
          child.hidden = false;
          child.vNode?.show();
        }
      });
    }
  }

  parent.list.invalidateChildrenOrder();
  parent.list.invalidateRectCache();
  parent.vNode?.refreshListBtns?.();

  willRefParent.push(owner);
  return willRefParent;
}

export { setPositionForChildren, syncChildrenCoordinates } from "./listLayout";

