import { core } from "@/features/core/core";
import { BatchCommand } from "@/features/core/history";
import { RemoveLinksCommand } from "@/features/core/commands/linkCommands";
import type { IDissolveInputLink } from "./linkDissolve";
import { doesPolylineIntersectBezier, type IPoint } from "./linkGeometry";

const SVG_NS = "http://www.w3.org/2000/svg";
const MIN_POINT_STEP = 3;

/**
 * Контроллер жеста «Нож» (`Ctrl` + перетаскивание правой кнопкой мыши):
 * рисует линию-нож в мировых координатах, подсвечивает пересекаемые связи
 * и при отпускании удаляет их одним `BatchCommand` без замыкания обходом.
 */
export class LinkCutController {
  private active = false;
  private points: IPoint[] = [];
  private knifePath: SVGPathElement | null = null;
  private rafId: number | null = null;
  private suppressNextContextMenu = false;
  private suppressTimer: ReturnType<typeof setTimeout> | null = null;
  private initialized = false;

  get isActive(): boolean {
    return this.active;
  }

  init(): void {
    if (this.initialized || typeof window === "undefined") return;
    this.initialized = true;
    window.addEventListener("pointerdown", this.onGlobalPointerDown, true);
    window.addEventListener("contextmenu", this.onGlobalContextMenu, true);
  }

  destroy(): void {
    this.cancel();
    if (this.suppressTimer !== null) {
      clearTimeout(this.suppressTimer);
      this.suppressTimer = null;
    }
    this.suppressNextContextMenu = false;
    if (this.initialized && typeof window !== "undefined") {
      window.removeEventListener("pointerdown", this.onGlobalPointerDown, true);
      window.removeEventListener("contextmenu", this.onGlobalContextMenu, true);
      this.initialized = false;
    }
  }

  private onGlobalContextMenu = (e: MouseEvent): void => {
    if (!this.active && !this.suppressNextContextMenu) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    }
    this.suppressNextContextMenu = false;
  };

  private onGlobalPointerDown = (e: PointerEvent): void => {
    if (this.active) return;
    if (e.button !== 2 || e.pointerType === "touch") return;
    if (!e.ctrlKey && !e.metaKey) return;
    if (core.mode.textEditing || core.linkDraw?.isActive) return;

    const target = e.target as Element | null;
    if (!target || !target.closest(".desk-viewport")) return;

    const layer = core.desk?.svgLayer?.linksLayer;
    const viewport = core.desk?.viewport;
    if (!layer || !viewport) return;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    }

    this.suppressNextContextMenu = true;
    if (this.suppressTimer !== null) {
      clearTimeout(this.suppressTimer);
      this.suppressTimer = null;
    }

    const worldPt = viewport.screenToWorld(e.clientX, e.clientY);
    this.active = true;
    this.points = [worldPt];

    const path = document.createElementNS(SVG_NS, "path");
    path.classList.add("desk-link-knife");
    layer.appendChild(path);
    this.knifePath = path;

    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp, true);
    window.addEventListener("pointercancel", this.onPointerCancel, true);
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("blur", this.cancel);

    this.renderFrame();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.active || !core.desk?.viewport) return;
    const worldPt = core.desk.viewport.screenToWorld(e.clientX, e.clientY);
    const last = this.points[this.points.length - 1];
    if (
      !last ||
      Math.hypot(worldPt.x - last.x, worldPt.y - last.y) >= MIN_POINT_STEP
    ) {
      this.points.push(worldPt);
    } else {
      // Обновляем хвост линии для отзывчивости при мелких движениях
      this.points[this.points.length - 1] = worldPt;
    }

    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  };

  private renderFrame = (): void => {
    this.rafId = null;
    if (!this.active || !this.knifePath) return;

    if (this.points.length > 0) {
      const parts = this.points.map(
        (pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`,
      );
      this.knifePath.setAttribute("d", parts.join(" "));
    }

    const intersected = this.findIntersectedKeys();
    core.linksRenderer?.setCutCandidates(intersected);
  };

  private findIntersectedKeys(): Set<string> {
    const result = new Set<string>();
    const renderer = core.linksRenderer;
    if (!renderer || this.points.length < 2) return result;

    for (const item of renderer.getRenderedLinks()) {
      if (doesPolylineIntersectBezier(this.points, item.curve)) {
        result.add(`${item.sourceLID}:${item.index}`);
      }
    }
    return result;
  }

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.active) return;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    }

    if (core.desk?.viewport) {
      const worldPt = core.desk.viewport.screenToWorld(e.clientX, e.clientY);
      const last = this.points[this.points.length - 1];
      if (!last || last.x !== worldPt.x || last.y !== worldPt.y) {
        this.points.push(worldPt);
      }
    }

    const intersectedKeys = this.findIntersectedKeys();
    this.cleanupVisuals();
    this.scheduleSuppressReset();

    if (intersectedKeys.size === 0 || !core.nodeManager || !core.history) {
      return;
    }

    const entries: IDissolveInputLink[] = [];
    for (const key of intersectedKeys) {
      const sep = key.indexOf(":");
      const sourceLID = Number(key.slice(0, sep));
      const index = Number(key.slice(sep + 1));
      const sourceNode = core.nodeManager.getNodeByLID(sourceLID);
      const link = sourceNode?.links.items[index];
      if (sourceNode && link) {
        entries.push({ sourceLID, index, link });
      }
    }

    if (entries.length > 0) {
      core.history.execute(new BatchCommand([new RemoveLinksCommand(entries)]));
    }
  };

  private onPointerCancel = (): void => {
    this.cancel();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.active || e.code !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    }
    this.cancel();
  };

  private scheduleSuppressReset(): void {
    if (this.suppressTimer !== null) {
      clearTimeout(this.suppressTimer);
    }
    this.suppressTimer = setTimeout(() => {
      this.suppressTimer = null;
      this.suppressNextContextMenu = false;
    }, 50);
  }

  private cleanupVisuals(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp, true);
    window.removeEventListener("pointercancel", this.onPointerCancel, true);
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("blur", this.cancel);

    this.knifePath?.remove();
    this.knifePath = null;
    this.points = [];
    core.linksRenderer?.setCutCandidates(new Set());
  }

  cancel = (): void => {
    if (!this.active) return;
    this.cleanupVisuals();
    this.scheduleSuppressReset();
  };
}
