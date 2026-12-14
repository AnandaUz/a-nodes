import { core, EVENTS } from "../../core/core";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { NODE_TYPES } from "../node-registry";
import { DndController } from "./DndController";
import { ResizeController } from "./ResizeController";
import { layoutAnimator } from "./LayoutAnimator";
import { formatDeadlineShort, getDeadlineStatus } from "../deadlineUtils";
import {
  getEffectiveNodeCoords,
  isNodeVisibleInMode,
} from "../../desk/planVisibility";
import { PLAN_DAY_WIDTH } from "../../desk/planScale";

export { DndController } from "./DndController";
export { ResizeController } from "./ResizeController";

export class VNode {
  private container: HTMLElement;
  body: HTMLElement;
  node!: LNode;
  hidden: boolean = false;
  isOffscreen: boolean = false;
  isPlanHidden: boolean = false;
  planDragPos: { x: number; y: number } | null = null;

  movingElement!: HTMLElement;
  protected unsubscribers: Array<() => void> = [];

  elSVG?: SVGRectElement | null = null;
  elFrameBg?: HTMLElement | null = null;
  isFrameMode?: boolean;
  _tabChanged?: boolean;

  refreshListBtns(): void {}

  readonly dndController: DndController;
  readonly resizeController: ResizeController;
  private redrawPathsTimer: any = null;

  constructor(node: LNode, container: HTMLElement) {
    this.node = node;
    this.container = container;
    this.dndController = new DndController(this);
    this.resizeController = new ResizeController(this);
    this.body = document.createElement("div");
    this.body.className = "vNode";
    this.syncDataAttrs();
    this.syncPlanVisibility();
    this.applyPosition(true);
    this.container.appendChild(this.body);
  }

  setPlanHidden(hidden: boolean): void {
    if (this.isPlanHidden === hidden) return;
    this.isPlanHidden = hidden;
    this.body.classList.toggle("is-plan-hidden", hidden);
    if (hidden) {
      if (this.elSVG) {
        core.desk?.svgLayer?.removeRect(this.elSVG);
        this.elSVG = null;
      }
      if (this.elFrameBg) {
        this.elFrameBg.remove();
        this.elFrameBg = null;
      }
    }
  }

  syncPlanVisibility(): void {
    const planMode = Boolean(core.mode?.planMode);
    this.setPlanHidden(!isNodeVisibleInMode(this.node, planMode));
  }

  get width(): number {
    return this.resizeController.width;
  }
  set width(val: number) {
    this.resizeController.width = val;
  }

  get height(): number {
    return this.resizeController.height;
  }
  set height(val: number) {
    this.resizeController.height = val;
  }

  get bodyRect(): DOMRect {
    return this.resizeController.bodyRect;
  }

  prepareMeasure(): void {
    this.resizeController.prepareMeasure();
  }

  readMeasure(): void {
    this.resizeController.readMeasure();
  }

  refreshBodyRect(): void {
    this.resizeController.refreshBodyRect();
  }

  checkPointOver(x: number, y: number): boolean {
    return this.resizeController.checkPointOver(x, y);
  }

  checkInRect(selectedArea: DOMRect): boolean {
    return this.resizeController.checkInRect(selectedArea);
  }

  get isDragging(): boolean {
    return this.dndController.isDragging;
  }
  set isDragging(val: boolean) {
    this.dndController.isDragging = val;
  }

  get isMoved(): boolean {
    return this.dndController.isMoved;
  }
  set isMoved(val: boolean) {
    this.dndController.isMoved = val;
  }
  init() {
    this.bodyInit();
    this.initMovingElement();
    this.movingElement?.classList.add("moving-element");
    this.bind();
  }
  refreshDeadlineBadge() {
    const existing = this.body.querySelector(".el-deadline-badge");
    if (this.hidden || core.mode?.planMode || this.node.isOutGroupHeader) {
      existing?.remove();
      return;
    }
    const deadline = this.node.deadline;
    const status = getDeadlineStatus(deadline);
    const label = formatDeadlineShort(deadline);
    if (!status || !label) {
      existing?.remove();
      return;
    }
    let badge = existing as HTMLElement | null;
    if (!badge) {
      badge = document.createElement("div");
      this.body.appendChild(badge);
    }
    badge.className = `el-deadline-badge status-${status}`;
    if (badge.textContent !== label) {
      badge.textContent = label;
    }
  }
  refreshDayCount() {
    const existing = this.body.querySelector(".day-count") as HTMLElement | null;
    if (this.hidden || this.node.isOutGroupHeader) {
      existing?.remove();
      return;
    }
    const rawCount = this.node.dayCount;
    const dayCount =
      typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount > 0
        ? Math.floor(rawCount)
        : 0;
    if (dayCount <= 0) {
      existing?.remove();
      return;
    }
    let container = existing;
    if (!container) {
      container = document.createElement("div");
      container.className = "day-count";
      this.body.appendChild(container);
    }
    container.classList.toggle("is-plan-mode", Boolean(core.mode?.planMode));
    container.style.setProperty("--plan-day-width", `${PLAN_DAY_WIDTH}px`);
    if (container.childElementCount !== dayCount) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < dayCount; i++) {
        const item = document.createElement("div");
        item.className = "day-count-item";
        frag.appendChild(item);
      }
      container.replaceChildren(frag);
    }
  }
  refreshIndicators() {
    this.refreshDeadlineBadge();
    this.refreshDayCount();
    let elIndBlock = this.body.querySelector(".el-indicators") as HTMLElement;
    const needRepeat =
      (this.node.repeatMode.mode > 0 || !!this.node.repeatMode.date) &&
      !this.hidden;
    const needHidden = Boolean(this.node.hiddenBD) && !this.hidden;

    if (!needRepeat && !needHidden) {
      if (elIndBlock) elIndBlock.remove();
      return;
    }

    if (!elIndBlock) {
      elIndBlock = document.createElement("div");
      elIndBlock.className = "el-indicators";
      this.body.appendChild(elIndBlock);
    }

    let elRepeat = elIndBlock.querySelector(".ind-repeat");
    if (needRepeat) {
      if (!elRepeat) {
        elRepeat = document.createElement("div");
        elRepeat.className = "ind-repeat";
        elIndBlock.appendChild(elRepeat);
      }
    } else {
      elRepeat?.remove();
    }

    let elHidden = elIndBlock.querySelector(".ind-hidden");
    if (needHidden) {
      if (!elHidden) {
        elHidden = document.createElement("div");
        elHidden.className = "ind-hidden";
        elIndBlock.appendChild(elHidden);
      } else {
        elIndBlock.appendChild(elHidden);
      }
    } else {
      elHidden?.remove();
    }
  }
  repeatMode = {
    showIndicator: () => {
      this.refreshIndicators();
    },
    hideIndicator: () => {
      this.refreshIndicators();
    },
  };
  hide() {
    this.hidden = true;
    this.body.style.display = "none";
    if (this.elSVG) {
      core.desk.svgLayer.removeRect(this.elSVG);
      this.elSVG = null;
    }
  }
  show() {
    this.hidden = false;
    this.body.style.display = "";
    this.render();
  }
  setOffscreen(offscreen: boolean): void {
    if (this.isOffscreen === offscreen) return;
    if (offscreen) {
      if (
        this.node.isSelected ||
        this.isDragging ||
        (typeof document !== "undefined" &&
          document.activeElement &&
          this.body.contains(document.activeElement))
      ) {
        return;
      }
    }
    this.isOffscreen = offscreen;
    this.body.classList.toggle("is-offscreen", offscreen);
    if (this.elFrameBg) {
      this.elFrameBg.classList.toggle("is-offscreen", offscreen);
    }
    if (this.elSVG) {
      this.elSVG.style.display = offscreen ? "none" : "";
    }
  }
  initMovingElement() {
    this.movingElement = this.body;
  }
  applyPosition(skipSVG = false) {
    const planMode = Boolean(core.mode?.planMode);
    const { x, y } = getEffectiveNodeCoords(this.node, planMode);
    const nextTransform = `translate(${x}px, ${y}px)`;
    if (this.body.style.transform !== nextTransform) {
      this.body.style.transform = nextTransform;
    }
    if (!skipSVG) {
      this.renderSVG();
    }
  }
  bodyInit() {
    // this.body.innerHTML += `
    //            <div class="el-debugging"></div>
    // `;
  }

  updatePosition() {
    this.applyPosition();
  }
  remove() {
    if (this.redrawPathsTimer) {
      clearTimeout(this.redrawPathsTimer);
      this.redrawPathsTimer = null;
    }
    layoutAnimator.cancel(this);
    this.body.remove();
    this.unsubscribers.forEach((unsub) => unsub());
    this.unbind();
    if (this.elSVG) core.desk.svgLayer.removeRect(this.elSVG);
    if (this.elFrameBg) {
      this.elFrameBg.remove();
      this.elFrameBg = null;
    }
  }
  bind() {
    this.dndController.bind(this.movingElement);
    this.body.addEventListener("contextmenu", this.onContextMenu);
  }

  unbind() {
    this.body.removeEventListener("contextmenu", this.onContextMenu);
    this.dndController.unbind();
  }

  onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!this.node.isSelected) {
      core.selectManager.selectNode(this.node, { ctrlKey: false });
    }
    core.nodeContextMenu?.show(this.node, e.clientX, e.clientY);
  };

  cancelDrag() {
    this.dndController.cancelDrag();
  }

  onPointerDown = (e: PointerEvent) => {
    this.dndController.onPointerDown(e);
  };

  onDoubleClick(_e: PointerEvent) {}

  flushDragMove() {
    this.dndController.flushDragMove();
  }

  onPointerMove = (e: PointerEvent, fromTransform = false) => {
    this.dndController.onPointerMove(e, fromTransform);
  };

  select() {
    this.node.isSelected = true;
    this.body.classList.add("is-selected");
  }

  unselect() {
    this.node.isSelected = false;
    this.body.classList.remove("is-selected");
    core.store.emit(EVENTS.node.unselected, this.node);
  }

  toggleSelect() {
    this.node.isSelected = !this.node.isSelected;
    this.body.classList.toggle("is-selected", this.node.isSelected);
    if (this.node.isSelected) {
      core.store.emit(EVENTS.node.selected, this.node);
    } else {
      core.store.emit(EVENTS.node.unselected, this.node);
    }
  }

  onPointerUp = (e: PointerEvent) => {
    this.dndController.onPointerUp(e);
  };
  syncDataAttrs(): void {
    if (this.node?._id) {
      this.body.dataset.id = this.node._id;
    } else {
      delete this.body.dataset.id;
    }
    if (this.node?.lID !== undefined) {
      this.body.dataset.lid = String(this.node.lID);
    } else {
      delete this.body.dataset.lid;
    }
  }

  render(measure = true) {
    if (this.hidden) return;
    this.syncDataAttrs();
    const idx = parseInt(this.node.exData?.repeatMode || "");
    const iconBlock = this.body.querySelector(".repeat-icon");
    if (!isNaN(idx) || this.node.exData?.repeatDay) {
      this.body.classList.add("repeat-day");
      if (!iconBlock) {
        const el = document.createElement("div");
        el.classList.add("repeat-icon");
        this.body.appendChild(el);
      }
    } else {
      this.body.classList.remove("repeat-day");
      if (iconBlock) {
        iconBlock.remove();
      }
    }
    const tColor = this.node.exData?.tColor;
    if (tColor) {
      let c = tColor;
      if (/^\d{1,3}$/g.test(tColor)) {
        c = tColor;
      } else {
      }
      this.body.style.setProperty("--color", c);
      this.body.classList.add("has-text-color");
    } else {
      this.body.style.removeProperty("--color");
      this.body.classList.remove("has-text-color");
    }
    const bgColor = this.node.exData?.bgColor;
    if (bgColor) {
      let c = bgColor;
      if (/^\d{1,3}$/g.test(bgColor)) {
        c = bgColor;
      } else {
      }
      this.body.style.setProperty("--bg-color", c);
    } else {
      this.body.style.removeProperty("--bg-color");
    }
    this.body.classList.remove("h1", "h2", "h3", "h4");
    const h = this.node.exData?.h;
    if (h && (h === "h1" || h === "h2" || h === "h3" || h === "h4")) {
      this.body.classList.add(h);
    }
    this.refreshIndicators();
    if (measure) {
      this.refreshBodyRect();
    }

    // для атладки
    /*if (this.node.list) {
      const elTools = this.body.querySelector(".el-tools");
      if (elTools) {
        elTools.innerHTML =
          this.node.list.parentNode?.title +
          ` i -  ${this.node.list.index}
          t -  ${this.node.list.tab}`;
      }
    }  */
  }

  animateMove(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    duration = 200,
  ) {
    if (typeof this.body?.animate !== "function") return;
    this.body.animate(
      [
        { transform: `translate(${fromX}px, ${fromY}px)` },
        { transform: `translate(${toX}px, ${toY}px)` },
      ],
      { duration, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }

  animateFrameBg(fromRect: DOMRect, toRect: DOMRect, duration = 200) {
    this.resizeController.animateFrameBg(
      this.elFrameBg,
      fromRect,
      toRect,
      duration,
    );
  }

  renderSVG(animate = false, oldFrameRect: DOMRect | null = null) {
    this.renderBgSVG(animate, oldFrameRect);
    // фон мог измениться — перерисовываем связи фрейма
    (
      this.node as unknown as { frame?: { redrawPaths(): void } }
    ).frame?.redrawPaths();
    if (animate) {
      if (this.redrawPathsTimer) clearTimeout(this.redrawPathsTimer);
      this.redrawPathsTimer = setTimeout(() => {
        this.redrawPathsTimer = null;
        (
          this.node as unknown as { frame?: { redrawPaths(): void } }
        ).frame?.redrawPaths();
      }, 210);
    }
  }
  private renderBgSVG(animate = false, oldFrameRect: DOMRect | null = null) {
    // только у топовых родителей (и не на !стрПлан)
    if (
      core.mode?.planMode ||
      this.isPlanHidden ||
      this.node.list.parentNode ||
      this.hidden ||
      this.node.hidden
    ) {
      if (core.mode?.planMode && this.body.style.width !== "") {
        this.body.style.width = "";
      }
      if (this.elSVG) {
        core.desk.svgLayer.removeRect(this.elSVG);
        this.elSVG = null;
      }
      if (this.elFrameBg) {
        this.elFrameBg.remove();
        this.elFrameBg = null;
      }
      return;
    }
    const isFrame = !!(this.node as unknown as { frame?: { isFrame: boolean } })
      .frame?.isFrame;
    const children = this.node.list.children;
    const hasVisibleChildren = children && [...children].some((c) => !c.hidden);

    if (isFrame) {
      if (this.elSVG) {
        core.desk.svgLayer.removeRect(this.elSVG);
        this.elSVG = null;
      }
      if (hasVisibleChildren) {
        // Фаза чтения геометрии
        const lRect = this.node.getNodeRect();
        const nextBodyWidth = `${Math.max(lRect.width, this.width)}px`;
        const nextTransform = `translate(${lRect.x}px, ${lRect.y}px)`;
        const nextW = `${lRect.width}px`;
        const nextH = `${lRect.height}px`;

        // Фаза записи стилей
        if (this.body.style.width !== nextBodyWidth) {
          this.body.style.width = nextBodyWidth;
        }
        if (!this.elFrameBg) {
          this.elFrameBg = document.createElement("div");
          this.elFrameBg.className = "frame-bg";
          this.elFrameBg.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            (
              this.node as unknown as { frame?: { bringToFront(): void } }
            ).frame?.bringToFront();
          });
          this.elFrameBg.addEventListener("contextmenu", this.onContextMenu);
          this.container.appendChild(this.elFrameBg);
        }
        const frame = (
          this.node as unknown as {
            frame?: { isFrameIn?: boolean; isFrameOut?: boolean };
          }
        ).frame;
        this.elFrameBg.classList.toggle("frame-in", Boolean(frame?.isFrameIn));
        this.elFrameBg.classList.toggle(
          "frame-out",
          Boolean(frame?.isFrameOut),
        );
        this.elFrameBg.classList.toggle(
          "frame-page",
          this.node.type === NODE_TYPES.PAGE.id ||
            this.node.type === NODE_TYPES.TEXT_EDIT_CLONE.id,
        );
        if (children) {
          for (const ch of children) {
            if (ch.isOutGroupHeader && ch.vNode?.body) {
              ch.vNode.body.style.setProperty("--frame-w", nextW);
            }
          }
        }
        if (
          animate &&
          oldFrameRect &&
          (oldFrameRect.x !== lRect.x ||
            oldFrameRect.y !== lRect.y ||
            oldFrameRect.width !== lRect.width ||
            oldFrameRect.height !== lRect.height)
        ) {
          this.animateFrameBg(oldFrameRect, lRect);
        }
        if (this.elFrameBg.style.transform !== nextTransform) {
          this.elFrameBg.style.transform = nextTransform;
        }
        if (this.elFrameBg.style.width !== nextW) {
          this.elFrameBg.style.width = nextW;
        }
        if (this.elFrameBg.style.height !== nextH) {
          this.elFrameBg.style.height = nextH;
        }
      } else {
        if (this.body.style.width !== "") {
          this.body.style.width = "";
        }
        if (this.elFrameBg) {
          this.elFrameBg.remove();
          this.elFrameBg = null;
        }
      }
      return;
    }

    // обычная группа (не фрейм)
    if (this.elFrameBg) {
      this.elFrameBg.remove();
      this.elFrameBg = null;
    }
    if (hasVisibleChildren) {
      const lRect = this.node.getNodeRect();
      if (this.body.style.width !== "") {
        this.body.style.width = "";
      }
      if (!this.elSVG) {
        this.elSVG = core.desk.svgLayer.drawRect(
          lRect.x,
          lRect.y,
          lRect.width,
          lRect.height,
          "#dce4e946",
        );
      } else {
        core.desk.svgLayer.moveRect(
          this.elSVG,
          lRect.x,
          lRect.y,
          lRect.width,
          lRect.height,
        );
      }
    } else {
      if (this.body.style.width !== "") {
        this.body.style.width = "";
      }
      if (this.elSVG) {
        core.desk.svgLayer.removeRect(this.elSVG);
        this.elSVG = null;
      }
    }
  }
  highlight() {
    this.body.classList.add("highlight");
  }
  unhighlight() {
    this.body.classList.remove("highlight");
  }

  moveAniTo(x: number | null = null, y: number | null = null, delay = 0) {
    layoutAnimator.animate(this, x, y, delay);
  }
  onStop() {}
}
