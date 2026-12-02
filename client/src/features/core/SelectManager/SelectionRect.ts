import { core } from "../core";
import { logTextEdit } from "@/features/nodes/textEditDebugLogger";

export default class SelectionRect {
  private el: HTMLDivElement;
  private p1 = { x: 0, y: 0 };
  private onComplete: (rect: DOMRect, event: PointerEvent) => void;
  private container: HTMLElement;

  constructor(
    container: HTMLElement,
    onComplete: (rect: DOMRect, event: PointerEvent) => void,
  ) {
    this.container = container;
    this.onComplete = onComplete;
    this.el = document.createElement("div");
    this.el.classList.add("selectBox");
    container.appendChild(this.el);
    container.addEventListener("pointerdown", this.onPointerDown);
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.buttons !== 1) return;
    if (e.pointerType === "touch") return;
    if (
      core.mode.isPinching ||
      Date.now() - core.mode.lastPinchEndTime < 300
    ) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (document.querySelector(".desk-scene") && !target?.closest(".desk-scene")) return;
    if (target?.closest(".vNode, .frame-bg, c-nodes-menu, c-mobi-submenu, .c-popup, .page-title, .desk-hint-popup")) return;

    if (core.mode.textEditing) {
      logTextEdit("desk:pointerdown:blurEditing", null, {
        targetTag: target?.tagName,
        targetClass: target?.className,
        selectedNodesCount: core.selectManager.selectedNodes.size,
      });
      (document.activeElement as HTMLElement)?.blur();
      core.selectManager.selectedNodes.forEach((node) => {
        if (node.isEditMode) {
          logTextEdit("desk:pointerdown:turnOffNode", node);
          node.turnOff_EditTitleMode?.();
        }
      });
      core.selectManager.clearSelection();
    }

    this.p1 = { x: e.clientX, y: e.clientY };
    this.el.style.display = "block";
    this.update(e.clientX, e.clientY);

    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerCancel);
    window.addEventListener("keydown", this.onKeyDown, true);
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.onPointerCancel();
  };

  private onPointerMove = (e: PointerEvent) => {
    if (core.mode.isPinching) {
      this.el.style.display = "none";
      window.removeEventListener("pointermove", this.onPointerMove);
      window.removeEventListener("pointerup", this.onPointerUp);
      window.removeEventListener("pointercancel", this.onPointerCancel);
    window.removeEventListener("keydown", this.onKeyDown, true);
      return;
    }
    this.update(e.clientX, e.clientY);
  };

  private onPointerCancel = () => {
    this.el.style.display = "none";
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    window.removeEventListener("keydown", this.onKeyDown, true);
  };

  private onPointerUp = (e: PointerEvent) => {
    this.el.style.display = "none";

    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    window.removeEventListener("keydown", this.onKeyDown, true);

    if (
      core.mode.isPinching ||
      Date.now() - core.mode.lastPinchEndTime < 300
    ) {
      return;
    }

    const rect = this.getRect(e.clientX, e.clientY);
    this.onComplete(rect, e);
  };

  private update(x2: number, y2: number) {
    const rect = this.getRect(x2, y2);
    const s = this.el.style;
    s.left = rect.x + "px";
    s.top = rect.y + "px";
    s.width = rect.width + "px";
    s.height = rect.height + "px";
  }

  private getRect(x2: number, y2: number) {
    return {
      x: Math.min(this.p1.x, x2),
      y: Math.min(this.p1.y, y2),
      width: Math.abs(this.p1.x - x2),
      height: Math.abs(this.p1.y - y2),
    } as DOMRect;
  }

  destroy() {
    this.el.remove();
    this.container.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerCancel);
    window.removeEventListener("keydown", this.onKeyDown, true);
  }
}
