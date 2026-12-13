import { core } from "@/features/core/core";
import type { LNode } from "../LNode/LNode";
import type VTextEdit from "./VTextEdit";

export function restoreSubtreeVisibility(parent: LNode): void {
  if (!parent.list.children?.size) return;
  const parentList = parent.list;
  parentList.children?.forEach((child) => {
    let shouldShow = true;
    if (child.hiddenBD && !parentList.isHiddenOpen) {
      shouldShow = false;
    }

    if (shouldShow) {
      child.hidden = false;
      if (!child.vNode && core.nodeRenderer) {
        core.nodeRenderer.createVNode(child);
      } else {
        child.vNode?.show();
      }
      if (child.list.isListOpen) {
        restoreSubtreeVisibility(child);
      }
    } else {
      child.hidden = true;
      child.vNode?.hide();
    }
  });
}

function captureTreePositions(mainParent: LNode): {
  oldPositions: Map<LNode, { x: number; y: number }>;
  oldFrameRect: DOMRect | null;
} {
  const oldPositions = new Map<LNode, { x: number; y: number }>();
  mainParent.list.forEachChildren((ch) => {
    if (!ch.hidden) {
      oldPositions.set(ch, { x: ch.x, y: ch.y });
    }
  });
  const frameBgEl = mainParent.vNode?.elFrameBg;
  let oldFrameRect: DOMRect | null = null;
  const frameOwner = mainParent as unknown as { frame?: { isFrame: boolean } };
  if (frameOwner.frame?.isFrame && frameBgEl) {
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
  return { oldPositions, oldFrameRect };
}

function updateLayoutAfterVisibilityToggle(
  node: LNode,
  view: VTextEdit,
  oldPositions?: Map<LNode, { x: number; y: number }>,
  oldFrameRect?: DOMRect | null,
): void {
  const mainParent = node.list.mainParent || node;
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
  mainParent.vNode?.renderSVG(true, oldFrameRect);
  const frameNode = mainParent as unknown as {
    frame?: { isFrame: boolean; initBtns(): void; setBtnsState(): void; bringToFront(): void };
  };
  if (frameNode.frame?.isFrame) {
    frameNode.frame.initBtns();
    frameNode.frame.setBtnsState();
    frameNode.frame.bringToFront();
  }
  view.refreshListBtns();
  node.save();
  core.linksRenderer?.scheduleRenderAll();
}

export function toggleListOpen(view: VTextEdit): void {
  const mainParent = view.node.list.mainParent || view.node;
  const { oldPositions, oldFrameRect } = captureTreePositions(mainParent);
  const list = view.node.list;
  list.isListOpen = !list.isListOpen;
  if (!list.isListOpen) {
    let count = 0;
    list.forEachChildren(() => count++);
    const shouldUnmount = count > 50;
    list.forEachChildren((child) => {
      child.hidden = true;
      if (shouldUnmount && child.vNode && !child.isSelected) {
        child.vNode.remove();
        child.vNode = undefined;
      } else {
        child.vNode?.hide();
      }
    });
  } else {
    restoreSubtreeVisibility(view.node);
  }

  updateLayoutAfterVisibilityToggle(view.node, view, oldPositions, oldFrameRect);
}

export function toggleHiddenOpen(view: VTextEdit): void {
  const mainParent = view.node.list.mainParent || view.node;
  const { oldPositions, oldFrameRect } = captureTreePositions(mainParent);
  const list = view.node.list;
  list.isHiddenOpen = !list.isHiddenOpen;

  if (list.isHiddenOpen) {
    const wasClosed = !list.isListOpen;
    if (wasClosed) {
      list.isListOpen = true;
    }
    list.children?.forEach((child) => {
      if (child.hiddenBD || (wasClosed && !child.hiddenBD)) {
        child.hidden = false;
        if (!child.vNode && core.nodeRenderer) {
          core.nodeRenderer.createVNode(child);
        } else {
          child.vNode?.show();
        }
        if (child.list.isListOpen) {
          restoreSubtreeVisibility(child);
        }
      }
    });
  } else {
    list.children?.forEach((child) => {
      if (child.hiddenBD) {
        child.hidden = true;
        child.vNode?.hide();
        child.list.forEachChildren((grandChild) => {
          grandChild.hidden = true;
          grandChild.vNode?.hide();
        });
      }
    });
  }

  updateLayoutAfterVisibilityToggle(view.node, view, oldPositions, oldFrameRect);
}

export function refreshListBtns(view: VTextEdit): void {
  const list = view.node.list;
  const isDivider = Boolean(view.node.isDivider);

  if (!list.hasChildren || isDivider) {
    view.removeListBtns();
    return;
  }

  view.ensureListBtns();
  if (!view.elListBtns) return;

  view.elListBtns.style.display = "flex";

  // 1. Серый индикатор (btn-open)
  if (view.btnOpen) {
    const hasSimple = list.hasSimpleChildren();
    if (!hasSimple) {
      view.btnOpen.style.display = "none";
    } else {
      view.btnOpen.style.display = "";
      if (list.isListOpen) {
        view.btnOpen.classList.add("open");
      } else {
        view.btnOpen.classList.remove("open");
      }
    }
  }

  // 2. Синий индикатор (btn-hidden)
  if (view.btnHidden) {
    const hasHidden = list.hasHiddenChildren();
    if (!hasHidden) {
      view.btnHidden.style.display = "none";
    } else {
      view.btnHidden.style.display = "";
      if (list.isHiddenOpen) {
        view.btnHidden.classList.add("open");
      } else {
        view.btnHidden.classList.remove("open");
      }
    }
  }
}
