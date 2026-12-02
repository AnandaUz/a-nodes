import { core } from "../core/core";
import { GRID } from "../core/CONST";
import Tools from "../core/Tools";
import {
  beginMoveHistoryTransaction,
  commitMoveHistoryTransaction,
} from "../core/commands/historyCommands";
import { NODE_TYPES } from "./node-registry";
import type { NodeManager } from "./NodeManager";
import type { LNode } from "./LNode/LNode";
import type { LNode_TextEdit } from "./LNode/LNode_TextEdit";
import type VTextEdit from "./VNode/VTextEdit";
import { restoreSubtreeVisibility } from "./VNode/textEditListVisibility";
import { logTextEdit } from "./textEditDebugLogger";

export async function addTextEditNodeByEnter(
  manager: NodeManager,
  e: KeyboardEvent,
): Promise<void> {
  Tools.stopEvent(e);

  const selectedCount = core.mode.selectedVNodeCount;
  const isTextEditing = core.mode.textEditing;
  const selectedNode = core.selectManager?.selectedNodes?.values()?.next()?.value as LNode_TextEdit | undefined;

  if (selectedCount !== 1 || !isTextEditing || !selectedNode) {
    logTextEdit("enter:aborted_early", selectedNode, {
      reason: selectedCount !== 1 ? "selectedCount !== 1" : !isTextEditing ? "!core.mode.textEditing" : "!selectedNode",
      selectedCount,
      isTextEditing,
    });
    return;
  }

  const node = selectedNode;
  if (node.isLockedInOutFrame || node.isOutGroupHeader) {
    logTextEdit("enter:aborted_locked_or_header", node, {
      isLockedInOutFrame: node.isLockedInOutFrame,
      isOutGroupHeader: node.isOutGroupHeader,
    });
    return;
  }
  const rawTitle = node.title || "";
  const title = rawTitle.trim();
  const vNode = node.vNode as VTextEdit;

  logTextEdit("enter:start", node, {
    rawTitle,
    title,
    domText: vNode?.titleEl?.innerText,
    innerHTML: vNode?.titleEl?.innerHTML,
    isEditMode: node.isEditMode,
    pendingRemoteUpdate: Boolean(node.pendingRemoteUpdate),
  });

  if (!title) {
    if (rawTitle) {
      node.title = "";
      if (vNode) {
        vNode.title = "";
        vNode.refreshBodyRect();
        vNode.render();
      }
    }

    const oldParent = node.list?.parentNode;
    const mainParent = node.list?.mainParent;
    const rowHeight = vNode?.height || 25;

    const trackingNodes: LNode[] = [node];
    if (mainParent) trackingNodes.push(mainParent);
    else if (oldParent) trackingNodes.push(oldParent);
    beginMoveHistoryTransaction(trackingNodes);

    if (oldParent) {
      node.list.clearParent();
      if (node.vNode?.body?.classList.contains("in-frame")) {
        node.vNode.body.classList.remove("in-frame");
      }
      vNode?.removeFramePowerBtn?.();

      const root =
        mainParent && mainParent !== node
          ? mainParent
          : oldParent !== node
            ? oldParent
            : null;
      if (root) {
        root.list.setPositionForChildren(undefined, 0, 0, true, false, true);
        root.vNode?.renderSVG();
        root.vNode?.refreshListBtns?.();
      } else if (oldParent) {
        oldParent.vNode?.refreshListBtns?.();
      }

      const parentRect = root ? root.getNodeRect(true) : null;
      const bottomY = parentRect
        ? parentRect.y + parentRect.height
        : (node.y ?? 0);
      const targetY = Math.max((node.y ?? 0) + rowHeight, bottomY + rowHeight);
      const targetX = root ? root.x : node.x;

      const fromX = node.x;
      const fromY = node.y;
      node.moveTo({ x: targetX, y: targetY });
      if (typeof vNode?.animateMove === "function") {
        vNode.animateMove(fromX, fromY, targetX, targetY);
      }
    } else {
      const fromX = node.x;
      const fromY = node.y;
      const targetY = (node.y ?? 0) + rowHeight;
      node.moveTo({ x: node.x, y: targetY });
      if (typeof vNode?.animateMove === "function") {
        vNode.animateMove(fromX, fromY, node.x, targetY);
      }
    }

    if (node.list?.children?.size) {
      node.list.setPositionForChildren();
    }

    commitMoveHistoryTransaction(trackingNodes);
    return;
  }

  const isDividerInput = title === "-" || title === "---" || title === "—";
  let leftText: string;
  let rightText: string;

  if (isDividerInput) {
    leftText = "-";
    rightText = "";
  } else {
    const selection = window.getSelection();
    if (!selection?.rangeCount) {
      logTextEdit("enter:aborted_no_selection", node, {
        rangeCount: selection?.rangeCount,
      });
      return;
    }

    const range = selection.getRangeAt(0);
    if (!node.isEditMode || !vNode?.titleEl?.contains(range.startContainer)) {
      logTextEdit("enter:aborted_range_outside_titleEl", node, {
        isEditMode: node.isEditMode,
        containsContainer: Boolean(vNode?.titleEl?.contains(range.startContainer)),
        startContainer: range.startContainer?.nodeName,
      });
      return;
    }

    const cursorIndex = Tools.getCursorIndex(vNode.titleEl, range);

    leftText = rawTitle.slice(0, cursorIndex).trimEnd();
    rightText = rawTitle.slice(cursorIndex).trimStart();

    if (!leftText.trim()) {
      leftText = rawTitle;
      rightText = "";
    }
    logTextEdit("enter:split", node, {
      rawTitle,
      cursorIndex,
      leftText,
      rightText,
      domText: vNode.titleEl.innerText,
    });
  }

  const sourceNode = (node as any).clones?.sourceNode as LNode_TextEdit | undefined;
  const targetNode = sourceNode || node;
  targetNode.title = leftText;
  if (targetNode !== node) {
    node.title = leftText;
  }
  vNode.title = leftText;
  vNode.render();
  vNode.refreshBodyRect();
  manager.ensureLID(node);

  logTextEdit("enter:beforeTurnOffOld", node, {
    targetTitle: targetNode.title,
    leftText,
    rightText,
    pendingRemoteUpdate: Boolean(node.pendingRemoteUpdate),
  });

  node.startTitle = undefined;
  if (sourceNode) sourceNode.startTitle = undefined;
  node.turnOff_EditTitleMode();
  core.selectManager.clearSelection();

  logTextEdit("enter:afterTurnOffOld", node, {
    nodeTitle: node.title,
    domText: vNode?.titleEl?.innerText,
    pendingRemoteUpdate: Boolean(node.pendingRemoteUpdate),
  });

  const options = {
    x: node.x,
    y: node.y + vNode.height,
    title: rightText,
  } as Partial<LNode>;
  if (node.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
    options.type = NODE_TYPES.TEXT_EDIT.id;
  }

  const newNode = manager.copyNode(node, options) as LNode_TextEdit;
  if (!newNode) {
    logTextEdit("enter:aborted_copyNode_failed", node, {
      options,
    });
    return;
  }
  if (newNode) {
    if (!node.list.isListOpen) {
      node.list.isListOpen = true;
      restoreSubtreeVisibility(node);
    }

    core.nodeRenderer.createVNode(newNode);

    newNode.list.setParent(node, 0);

    const mainNode = node.list.mainParent as LNode_TextEdit;
    if (mainNode?.frame?.isFrame) {
      newNode.vNode?.body.classList.add("in-frame");
      newNode.frame.addPowerBtns();
      mainNode.list.setPositionForChildren();
      mainNode.vNode?.renderSVG();
      mainNode.frame.bringToFront();
    } else if (mainNode) {
      mainNode.list.setPositionForChildren();
      mainNode.vNode?.renderSVG();
    }
    node.vNode?.refreshListBtns?.();

    core.selectManager.selectNode(newNode);
    newNode.isCreatedByEnter = true;
    logTextEdit("enter:beforeNewNodeEditOn", newNode, {
      newNodeTitle: newNode.title,
      rightText,
    });
    newNode.turnOn_EditTitleMode?.();
    logTextEdit("enter:afterNewNodeEditOn", newNode, {
      newNodeTitle: newNode.title,
      startTitle: newNode.startTitle,
      domText: newNode.vNode?.titleEl?.innerText,
    });

    if (core.history) {
      core.history.push({
        execute: () => {
          targetNode.title = leftText;
          if (targetNode !== node) node.title = leftText;
          vNode.title = leftText;
          vNode.refreshBodyRect();
          vNode.render();
          targetNode.save();
          if (targetNode !== node) node.save();
          manager.restoreNodeFromTrash(newNode);
        },
        undo: () => {
          targetNode.title = rawTitle;
          if (targetNode !== node) node.title = rawTitle;
          vNode.title = rawTitle;
          vNode.refreshBodyRect();
          vNode.render();
          targetNode.save();
          if (targetNode !== node) node.save();
          manager.putNodeInTrash(newNode);
        },
      });
    }
  }
}

export function addTextEditNodeUnderSelected(
  manager: NodeManager,
  selectedNode: LNode_TextEdit,
): LNode_TextEdit | null {
  if (selectedNode.isLockedInOutFrame || selectedNode.isOutGroupHeader) return null;
  let parent: LNode;
  let targetIndex: number;

  if (selectedNode.list?.parentNode) {
    parent = selectedNode.list.parentNode;
    targetIndex = (selectedNode.list.index ?? 0) + 1.1;
  } else {
    parent = selectedNode;
    targetIndex = (selectedNode.list?.children?.size ?? 0) + 0.6;
  }

  const newX = selectedNode.list?.parentNode
    ? selectedNode.x
    : selectedNode.x + GRID.x;
  const newY =
    (selectedNode.y ?? 0) + (selectedNode.vNode?.height || 25);

  manager.ensureLID(parent);

  const newNode = manager.createNode({
    x: newX,
    y: newY,
    type: NODE_TYPES.TEXT_EDIT.id,
  }) as LNode_TextEdit;

  if (newNode) {
    if (!parent.list.isListOpen) {
      parent.list.isListOpen = true;
      restoreSubtreeVisibility(parent);
    }

    if (core.nodeRenderer) {
      core.nodeRenderer.createVNode(newNode);
    }

    newNode.list.setParent(parent, targetIndex);
    newNode.save();

    const mainNode = (selectedNode.list?.mainParent ||
      parent.list?.mainParent ||
      parent) as LNode_TextEdit;
    if (mainNode?.frame?.isFrame) {
      newNode.vNode?.body?.classList.add("in-frame");
      newNode.frame?.addPowerBtns();
      mainNode.list.setPositionForChildren();
      mainNode.vNode?.renderSVG();
      mainNode.frame?.bringToFront();
    } else if (mainNode) {
      mainNode.list.setPositionForChildren();
      mainNode.vNode?.renderSVG();
    }

    selectedNode.vNode?.refreshListBtns?.();
    parent.vNode?.refreshListBtns?.();

    core.selectManager.clearSelection();
    core.selectManager.selectNode(newNode);
    newNode.turnOn_EditTitleMode?.();

    if (core.history) {
      core.history.push({
        execute: () => {
          manager.restoreNodeFromTrash(newNode);
        },
        undo: () => {
          manager.putNodeInTrash(newNode);
        },
      });
    }
    return newNode;
  }

  return null;
}

