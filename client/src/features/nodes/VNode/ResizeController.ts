import { core } from "@/features/core/core";
import { getEffectiveNodeCoords } from "@/features/desk/planVisibility";
import type { VNode } from "./VNode";
import { syncLineOfParentsOverflowFromBody } from "./lineOfParentsTitle";

export class ResizeController {
  private vNode: VNode;
  width: number = 0;
  height: number = 0;

  constructor(vNode: VNode) {
    this.vNode = vNode;
  }

  get bodyRect(): DOMRect {
    const { x, y } = getEffectiveNodeCoords(
      this.vNode.node,
      Boolean(core.mode?.planMode),
    );
    return {
      x,
      y,
      width: this.width,
      height: this.height,
    } as DOMRect;
  }

  prepareMeasure(): void {
    this.vNode.body.style.width = ""; // естественная ширина по тексту (заголовок фрейма растягивается в renderBgSVG)
  }

  readMeasure(): void {
    const prevW = this.width;
    const prevH = this.height;
    this.width = this.vNode.body.offsetWidth || this.width || 0;
    this.height = this.vNode.body.offsetHeight || this.height || 0;
    if (prevW !== this.width || prevH !== this.height) {
      this.vNode.node.list?.invalidateRectCache();
      core.linksRenderer?.scheduleUpdateForNode(this.vNode.node);
    }
    syncLineOfParentsOverflowFromBody(this.vNode.body);
  }

  refreshBodyRect(): void {
    this.prepareMeasure();
    this.readMeasure();
    this.restoreFrameHeaderWidth();
  }

  private restoreFrameHeaderWidth(): void {
    if (core.mode?.planMode) return;
    const frameBg = this.vNode.elFrameBg;
    if (!frameBg) return;
    const bgWidth = parseFloat(frameBg.style.width) || 0;
    const nextBodyWidth = `${Math.max(bgWidth, this.width)}px`;
    if (this.vNode.body.style.width !== nextBodyWidth) {
      this.vNode.body.style.width = nextBodyWidth;
    }
  }

  /** проверяем точка над нодой */
  checkPointOver(x: number, y: number): boolean {
    const rect = this.bodyRect; // Получаем координаты и размеры элемента
    // Проверяем, находится ли точка внутри границ элемента
    return (
      x >= rect.x &&
      x <= rect.x + rect.width &&
      y >= rect.y &&
      y <= rect.y + rect.height
    );
  }

  checkInRect(selectedArea: DOMRect): boolean {
    const x = selectedArea.x;
    const y = selectedArea.y;
    const w = selectedArea.width;
    const h = selectedArea.height;

    const rect = this.bodyRect;
    const b_x = rect.x;
    const b_w = rect.width;
    const b_y = rect.y;
    const b_h = rect.height;

    return x < b_x + b_w && x + w > b_x && y < b_y + b_h && y + h > b_y;
  }

  animateFrameBg(
    elFrameBg: HTMLElement | null | undefined,
    fromRect: DOMRect,
    toRect: DOMRect,
    duration = 200,
  ): void {
    if (!elFrameBg || typeof elFrameBg.animate !== "function") return;
    elFrameBg.animate(
      [
        {
          transform: `translate(${fromRect.x}px, ${fromRect.y}px)`,
          width: `${fromRect.width}px`,
          height: `${fromRect.height}px`,
        },
        {
          transform: `translate(${toRect.x}px, ${toRect.y}px)`,
          width: `${toRect.width}px`,
          height: `${toRect.height}px`,
        },
      ],
      { duration, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }
}
