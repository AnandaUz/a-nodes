import {
  toDB,
  type IOutFrameData,
  type IOutNodeItem,
} from "@shared/types/INodeDB";
import type { LNode } from "./LNode/LNode";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import type { NodeManager } from "./NodeManager";

function getNodeAncestors(node: LNode): string[] {
  const titles: string[] = [];
  let cur: LNode | null = node.list.parentNode;
  const seen = new Set<LNode>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const title = cur.title?.trim();
    if (title) titles.push(title);
    cur = cur.list.parentNode;
  }
  return titles.reverse();
}

function getItemAncestors(
  ch: LNode,
  frame: LNode,
  frameAncestors: string[],
  frameTitle: string,
): string[] {
  const titles: string[] = [];
  let cur: LNode | null = ch.list.parentNode;
  const seen = new Set<LNode>();
  while (cur && cur !== frame && !seen.has(cur)) {
    seen.add(cur);
    const title = cur.title?.trim();
    if (title) titles.push(title);
    cur = cur.list.parentNode;
  }
  const itemParents = titles.reverse();
  const base = [...frameAncestors, ...(frameTitle ? [frameTitle] : [])];
  return [...base, ...itemParents];
}

/**
 * @contract
 *   Предусловия: manager.pageNode инициализирована на канвасе.
 *   Постусловия: синхронизирует слепок данных out-фреймов (out[]) на странице с текущим графом.
 */
let isSyncingOut = false;

export function syncCurrentPageOutData(manager: NodeManager): void {
  if (isSyncingOut) return;
  if (!manager.pageNode) return;
  isSyncingOut = true;
  try {
    const outFrames = [...manager.nodes.values()]
      .filter(
        (n) =>
          !n.inTrash &&
          !n.isLockedInOutFrame &&
          (n as LNode_TextEdit).frame?.isFrame &&
          (n as LNode_TextEdit).frame?.isFrameOut,
      )
      .sort((a, b) => a.y - b.y || a.x - b.x);

    const nextOut: IOutFrameData[] = [];
    for (const frame of outFrames) {
      manager.ensureLID(frame);
      if (!frame.lID) continue;
      const frameAncestors = getNodeAncestors(frame);
      const frameTitle = (frame.title || "").trim();
      const items: IOutNodeItem[] = [];
      frame.list.forEachChildren((ch) => {
        if (ch.inTrash || ch.hiddenBD) return;

        let p = ch.list.parentNode;
        let isAncestorHidden = false;
        while (p && p !== frame) {
          if (p.hiddenBD || p.inTrash) {
            isAncestorHidden = true;
            break;
          }
          p = p.list.parentNode;
        }
        if (isAncestorHidden) return;

        manager.ensureLID(ch);
        const dbCh = toDB(ch);
        const ancestors = getItemAncestors(
          ch,
          frame,
          frameAncestors,
          frameTitle,
        );
        items.push({
          _id: ch._id || undefined,
          lID: ch.lID || 0,
          parentLID: ch.list.parentNode?.lID || frame.lID || 0,
          t: ch.title || "",
          tab: ch.list.tab ?? 0,
          index: ch.list.index || 0,
          c: dbCh.c,
          s: dbCh.s,
          D: dbCh.D,
          ancestors: ancestors.length > 0 ? ancestors : undefined,
          outNodeTitle: frameTitle || undefined,
        });
      });
      nextOut.push({
        _id: frame._id || undefined,
        lID: frame.lID,
        t: frame.title || "",
        ancestors: frameAncestors.length > 0 ? frameAncestors : undefined,
        items,
      });
    }

    if (JSON.stringify(manager.pageNode.out ?? []) !== JSON.stringify(nextOut)) {
      manager.pageNode.out = nextOut;
      manager.pageNode.save();
    }
  } finally {
    isSyncingOut = false;
  }
}

