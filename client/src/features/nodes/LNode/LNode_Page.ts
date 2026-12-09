import { VPage } from "@/features/nodes/VNode/VPage";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { LNode_OutProxy } from "@/features/nodes/LNode/LNode_OutProxy";
import { core } from "@/features/core/core";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import {
  blockS,
  blockD,
  type IOutFrameData,
  type IOutNodeItem,
} from "@shared/types/INodeDB";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { applyTreeVisibility } from "@/features/nodes/nodeTreeUtils";
import Tools from "@/features/core/Tools";
import { router } from "@/router";
import api from "@/features/core/api";

function selectItemsWithTreeIntegrity(
  rawItems: IOutNodeItem[],
  frameLID: number,
  limit: number,
): IOutNodeItem[] {
  if (limit <= 0) return [];
  if (rawItems.length <= limit) return rawItems;

  const includedLIDs = new Set<number>();
  const selected: IOutNodeItem[] = [];

  for (const it of rawItems) {
    if (selected.length >= limit) break;
    const isRoot = !it.parentLID || it.parentLID === frameLID;
    if (isRoot) {
      selected.push(it);
      if (it.lID) includedLIDs.add(it.lID);
    } else if (it.parentLID && includedLIDs.has(it.parentLID)) {
      selected.push(it);
      if (it.lID) includedLIDs.add(it.lID);
    }
  }
  return selected;
}

export class LNode_Page extends LNode_TextEdit {
  override selectedOutLID: number = 0;
  override outLimit: number = 10;
  private renderedOutNodes = new Map<string, LNode>();

  constructor() {
    super();
    this.frame.isFrame = true;
  }

  getVNodeType() {
    return VPage;
  }

  setSelectedOutFrame(lID: number) {
    const next = Math.max(0, lID || 0);
    if ((this.selectedOutLID || 0) === next) return;
    this.selectedOutLID = next;
    this.checkOutNodesMode();
    this.vNode?.render();
    this.save();
  }

  setOutLimit(limit: number) {
    const next = Math.max(0, Math.min(254, Math.round(limit ?? 10)));
    if ((this.outLimit ?? 10) === next) return;
    this.outLimit = next;
    this.checkOutNodesMode();
    this.vNode?.render();
    this.save();
  }

  clearRenderedOutNodes() {
    for (const [, outNode] of this.renderedOutNodes) {
      core.selectManager?.unselectNode(outNode);
      this.list.children?.delete(outNode);
      outNode.list._parentNode = null;
      outNode.list.children?.clear();
      outNode.vNode?.remove();
      core.nodeManager?.unregisterVirtualNode(outNode);
    }
    this.renderedOutNodes.clear();
  }

  override remove() {
    this.clearRenderedOutNodes();
    super.remove();
  }

  checkOutNodesMode() {
    if (!this.vNode || core.nodeManager?.pageNode === this) return;

    const rawFrames = Array.isArray(this.out) ? this.out.filter(Boolean) : [];
    const hasSpecific =
      (this.selectedOutLID || 0) > 0 &&
      rawFrames.some((f) => f.lID === this.selectedOutLID);
    const activeFrames = hasSpecific
      ? rawFrames.filter((f) => f.lID === this.selectedOutLID)
      : rawFrames;

    const usedKeys = new Set<string>();
    if (!this.list.children) {
      this.list.children = new Set<LNode>();
    } else {
      for (const [, outNode] of this.renderedOutNodes) {
        this.list.children.delete(outNode);
        core.selectManager?.unselectNode(outNode);
      }
    }

    let rootIndex = 0;
    const limit = this.outLimit ?? 10;

    for (const frameData of activeFrames) {
      const rawItems = Array.isArray(frameData.items) ? frameData.items : [];
      const items = selectItemsWithTreeIntegrity(rawItems, frameData.lID, limit);
      if (items.length === 0) continue;

      if (activeFrames.length > 1 && items.length > 0) {
        const hdrKey = `hdr_${frameData.lID}`;
        usedKeys.add(hdrKey);

        let hdrNode = this.renderedOutNodes.get(hdrKey) as LNode_OutProxy | undefined;
        if (!hdrNode) {
          hdrNode = new LNode_OutProxy();
          hdrNode._id = "";
          hdrNode.isOutGroupHeader = true;
          hdrNode.outFrameLID = frameData.lID;
          core.nodeManager.registerVirtualNode(hdrNode);
          core.nodeRenderer.createVNode(hdrNode);
          this.renderedOutNodes.set(hdrKey, hdrNode);
        }

        if (hdrNode) {
          hdrNode.title =
            frameData.t ||
            (frameData as IOutFrameData & { title?: string }).title ||
            "Исходящие";
          hdrNode.isOutGroupHeader = true;
          hdrNode.outFrameLID = frameData.lID;
          hdrNode.list._parentNode = this;
          hdrNode.list.parentLID = this.lID;
          hdrNode.list._tab = 0;
          hdrNode.list.index = rootIndex++;
          hdrNode.list.children?.clear();
          this.list.children.add(hdrNode);
          hdrNode.vNode?.render();
        }
      }

      const groupNodesByLID = new Map<number, LNode>();

      for (const item of items) {
        const itemKey = `item_${frameData.lID}_${item._id || item.lID}`;
        usedKeys.add(itemKey);
        const isClone = Boolean(item.c);

        let childNode = this.renderedOutNodes.get(itemKey) as LNode_OutProxy | undefined;
        const isExisting = Boolean(childNode);
        const prevIsListOpen = childNode ? childNode.list.isListOpen : undefined;
        const prevIsHiddenOpen = childNode ? childNode.list.isHiddenOpen : undefined;
        if (childNode && Boolean(childNode.cloneSourceId) !== isClone) {
          childNode.vNode?.remove();
          core.nodeManager.unregisterVirtualNode(childNode);
          this.renderedOutNodes.delete(itemKey);
          childNode = undefined;
        }

        if (!childNode) {
          childNode = new LNode_OutProxy();
          childNode._id = item._id ? String(item._id) : "";
          childNode.targetPageId = this._id;
          childNode.remoteNodeId = item._id ? String(item._id) : undefined;
          childNode.cloneSourceId = item.c;
          if (isClone) {
            childNode.type = NODE_TYPES.TEXT_EDIT_CLONE.id;
          }
          core.nodeManager.registerVirtualNode(childNode);
          core.nodeRenderer.createVNode(childNode);
          this.renderedOutNodes.set(itemKey, childNode);
        }

        childNode.title =
          item.t ?? (item as IOutNodeItem & { title?: string }).title ?? "";
        childNode.outAncestors = item.ancestors;
        childNode.outFrameTitle = item.outNodeTitle ?? frameData.t;
        childNode.outOrigParentLID = item.parentLID || frameData.lID;
        childNode.outFrameLID = frameData.lID;
        if (childNode.cloneSourceId || childNode.remoteNodeId) {
          const srcId = childNode.cloneSourceId || childNode.remoteNodeId;
          if (srcId) {
            childNode.clones.sourceNodeId = srcId;
          }
        }
        if (item.s !== undefined && item.s !== null) {
          blockS.unpack(childNode, item.s);
          if (isExisting) {
            if (prevIsListOpen !== undefined) {
              childNode.list.isListOpen = prevIsListOpen;
            }
            if (prevIsHiddenOpen !== undefined) {
              childNode.list.isHiddenOpen = prevIsHiddenOpen;
            }
          }
        }
        if (item.D !== undefined && item.D !== null) {
          blockD.unpack(childNode, item.D);
        }
        if (item.lID && !childNode.lID) {
          childNode.lID = item.lID;
        }
        childNode.list.children?.clear();

        const parentInGroup =
          item.parentLID &&
          item.parentLID !== frameData.lID &&
          groupNodesByLID.get(item.parentLID);

        if (parentInGroup) {
          if (!parentInGroup.list.children) {
            parentInGroup.list.children = new Set<LNode>();
          }
          childNode.list._parentNode = parentInGroup;
          childNode.list.parentLID = parentInGroup.lID;
          childNode.list._tab = Math.max(1, item.tab || 1);
          childNode.list.index = parentInGroup.list.children.size;
          parentInGroup.list.children.add(childNode);
        } else {
          childNode.list._parentNode = this;
          childNode.list.parentLID = this.lID;
          childNode.list._tab = Math.max(1, item.tab || 1);
          childNode.list.index = rootIndex++;
          this.list.children.add(childNode);
        }

        if (item.lID) {
          groupNodesByLID.set(item.lID, childNode);
        }

        childNode.vNode?.render();
        childNode.repeatMode.refreshIndicator();
      }

      const totalItems = frameData.totalItems ?? rawItems.length;
      const hiddenCount = Math.max(0, totalItems - items.length);

      if (hiddenCount > 0) {
        const moreKey = `more_${frameData.lID}`;
        usedKeys.add(moreKey);
        let moreNode = this.renderedOutNodes.get(moreKey) as LNode_OutProxy | undefined;
        if (!moreNode) {
          moreNode = new LNode_OutProxy();
          moreNode._id = "";
          moreNode.isOutGroupHeader = true;
          moreNode.outFrameLID = frameData.lID;
          core.nodeManager.registerVirtualNode(moreNode);
          core.nodeRenderer.createVNode(moreNode);
          this.renderedOutNodes.set(moreKey, moreNode);
        }
        if (moreNode) {
          moreNode.title = `Ещё ${hiddenCount}…`;
          moreNode.isOutGroupHeader = true;
          moreNode.outFrameLID = frameData.lID;
          moreNode.list._parentNode = this;
          moreNode.list.parentLID = this.lID;
          moreNode.list._tab = 0;
          moreNode.list.index = rootIndex++;
          moreNode.list.children?.clear();
          this.list.children.add(moreNode);
          moreNode.vNode?.render();
          if (moreNode.vNode?.body) {
            moreNode.vNode.body.classList.add("out-more-items");
            moreNode.vNode.body.onclick = (e: MouseEvent) => {
              Tools.stopEvent(e);
              router.navigate(`/desk/${this._id}?frameLID=${frameData.lID}`);
            };
          }
        }
      }
    }

    for (const [key, oldNode] of this.renderedOutNodes) {
      if (!usedKeys.has(key)) {
        oldNode.list._parentNode = null;
        oldNode.list.children?.clear();
        oldNode.vNode?.remove();
        core.nodeManager.unregisterVirtualNode(oldNode);
        this.renderedOutNodes.delete(key);
      }
    }

    if (!this.frame.isFrame) {
      this.frame.isFrame = true;
    }

    const hasChildren = Boolean(this.list?.children && this.list.children.size > 0);
    if (hasChildren) {
      if (!this.vNode?.isFrameMode) {
        this.vNode?.turnOn_frameMode();
      }
      applyTreeVisibility(this);
      this.frame.initBtns();
      this.frame.setBtnsState();
      this.frame.children.forEach((chFrame) => {
        chFrame.frame?.setBtnsState();
      });
      this.list.setPositionForChildren();
      for (const [, outNode] of this.renderedOutNodes) {
        if (core.nodeManager.virtualNodes.has(outNode)) {
          core.nodeManager.spatialIndex.update(outNode);
        }
      }
    } else {
      if (this.vNode?.isFrameMode) {
        this.vNode.turnOff_frameMode();
      }
    }
    this.vNode?.renderSVG();
    this.frame.redrawPaths();
    (this.vNode as VPage | undefined)?.refreshListBtns();
  }

  syncOutFrameOrder(outFrameLID: number): void {
    const targetPageId = this._id;
    if (!targetPageId || !outFrameLID || !this.list?.children) return;

    const updates: Array<{
      nodeId: string;
      parentLID: number;
      tab: number;
      index: number;
    }> = [];
    const orderedItems: IOutNodeItem[] = [];
    const existingItemById = new Map<string, IOutNodeItem>();

    const frameData = Array.isArray(this.out)
      ? this.out.find((f) => f && f.lID === outFrameLID)
      : undefined;
    if (frameData && Array.isArray(frameData.items)) {
      for (const it of frameData.items) {
        if (it._id) existingItemById.set(String(it._id), it);
      }
    }

    const collectSubtree = (parentNode: LNode, parentLID: number) => {
      const sorted = parentNode.list
        .getSortedChildren()
        .filter(
          (ch) =>
            !ch.isOutGroupHeader &&
            ch.isLockedInOutFrame &&
            ch.outFrameLID === outFrameLID,
        );

      sorted.forEach((ch, idx) => {
        const proxy = ch as LNode_OutProxy;
        const remoteId = proxy.remoteNodeId || proxy._id;
        const tab = Math.max(1, Math.min(2, proxy.list?.tab || 1));

        if (remoteId) {
          updates.push({
            nodeId: remoteId,
            parentLID,
            tab,
            index: idx,
          });
          proxy.outOrigParentLID = parentLID;

          const origItem = existingItemById.get(remoteId);
          if (origItem) {
            orderedItems.push({
              ...origItem,
              parentLID,
              tab,
              index: idx,
            });
          }
        }

        if (proxy.lID && proxy.lID > 0 && proxy.list?.children?.size) {
          collectSubtree(proxy, proxy.lID);
        }
      });
    };

    collectSubtree(this, outFrameLID);

    if (frameData && orderedItems.length > 0) {
      const seenIds = new Set(orderedItems.map((it) => String(it._id)));
      for (const it of frameData.items) {
        if (!it._id || !seenIds.has(String(it._id))) {
          orderedItems.push(it);
        }
      }
      frameData.items = orderedItems;
    }

    if (updates.length > 0) {
      api.reorderOutNodes(targetPageId, updates).catch((err) => {
        console.warn("[LNode_Page.syncOutFrameOrder] Ошибка сохранения порядка:", err);
      });
    }
  }
}
