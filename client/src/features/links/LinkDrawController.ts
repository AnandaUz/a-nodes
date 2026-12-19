import type { ILinkDB } from "@shared/types/INodeDB";
import { core } from "@/features/core/core";
import { BatchCommand } from "@/features/core/history";
import { AddLinkCommand } from "@/features/core/commands/linkCommands";
import type { LNode } from "@/features/nodes/LNode/LNode";
import {
  buildLinkSvgPath,
  computeBezierToPoint,
  findClosestAnchorToPoint,
  type IPoint,
} from "./linkGeometry";
import { DEFAULT_LINK_COLOR, getNodeBodyRect } from "./LinksRenderer";
import { DEFAULT_LINK_STYLE } from "@/features/core/LinksManager";

const SVG_NS = "http://www.w3.org/2000/svg";

function isNodeInsideCollapsedList(node: LNode): boolean {
  let curr = node.list.parentNode;
  const seen = new Set<LNode>([node]);
  while (curr && !seen.has(curr)) {
    seen.add(curr);
    if (!curr.list.isListOpen) return true;
    curr = curr.list.parentNode;
  }
  return false;
}

/**
 * Контроллер режима рисования связей по горячей клавише `Q`:
 * тянет временные кривые Безье от всех выделенных нод к курсору,
 * подсвечивает цель при наведении и создаёт связи одним `BatchCommand`.
 */
export class LinkDrawController {
  private active = false;
  private sources: LNode[] = [];
  private previews: SVGPathElement[] = [];
  private hoveredTarget: LNode | null = null;
  private rafId: number | null = null;
  private lastClientPointer: IPoint | null = null;

  get isActive(): boolean {
    return this.active;
  }

  start(): boolean {
    if (this.active) return false;
    const layer = core.desk?.svgLayer?.linksLayer;
    if (!layer || !core.selectManager || !core.links) return false;

    const candidates = Array.from(core.selectManager.selectedNodes.values()).filter(
      (node) => !node.inTrash && !node.hidden && !isNodeInsideCollapsedList(node),
    );
    if (candidates.length === 0) return false;

    this.active = true;
    this.sources = candidates;
    this.hoveredTarget = null;
    this.lastClientPointer = {
      x: core.desk.pointer.x,
      y: core.desk.pointer.y,
    };

    const style = core.links.getDefaultStyle();
    const stroke = style.c || DEFAULT_LINK_COLOR;
    const strokeWidth = String(style.w ?? DEFAULT_LINK_STYLE.w ?? 1);

    this.previews = this.sources.map(() => {
      const path = document.createElementNS(SVG_NS, "path");
      path.classList.add("desk-link-preview");
      path.setAttribute("stroke", stroke);
      path.setAttribute("stroke-width", strokeWidth);
      layer.appendChild(path);
      return path;
    });

    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerdown", this.onPointerDown, true);
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("blur", this.cancel);

    this.renderFrame();
    return true;
  }

  cancel = (): void => {
    if (!this.active) return;
    this.active = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerdown", this.onPointerDown, true);
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("blur", this.cancel);

    this.setHoveredTarget(null);
    for (const path of this.previews) {
      path.remove();
    }
    this.previews = [];
    this.sources = [];
    this.lastClientPointer = null;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.active) return;
    this.lastClientPointer = { x: e.clientX, y: e.clientY };
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  };

  private renderFrame = (): void => {
    this.rafId = null;
    if (!this.active || !this.lastClientPointer || !core.desk?.viewport) return;

    const worldPt = core.desk.viewport.screenToWorld(
      this.lastClientPointer.x,
      this.lastClientPointer.y,
    );

    const target = this.findTargetNodeAt(worldPt.x, worldPt.y);
    this.setHoveredTarget(target);

    const style = core.links.getDefaultStyle();
    const strokeWidth = style.w ?? DEFAULT_LINK_STYLE.w ?? 1;

    for (let i = 0; i < this.sources.length; i++) {
      const src = this.sources[i]!;
      const path = this.previews[i];
      if (!path) continue;

      const srcRect = getNodeBodyRect(src);
      const anchor = findClosestAnchorToPoint(srcRect, worldPt);
      const curve = computeBezierToPoint(anchor, worldPt);
      const d = buildLinkSvgPath(curve, {
        arrow: style.a,
        direction: style.d,
        strokeWidth,
      });
      path.setAttribute("d", d);
    }
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.active) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") {
      e.stopImmediatePropagation();
    }

    if (e.button !== 0) {
      this.cancel();
      return;
    }

    const worldPt = core.desk.viewport.screenToWorld(e.clientX, e.clientY);
    const target = this.findTargetNodeAt(worldPt.x, worldPt.y);
    const sourcesSnapshot = [...this.sources];
    this.cancel();

    if (target) {
      this.commitLinks(sourcesSnapshot, target);
    }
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

  private findTargetNodeAt(worldX: number, worldY: number): LNode | null {
    if (!core.nodeManager) return null;

    const candidates = core.nodeManager.searchInRect(
      { x: worldX - 2, y: worldY - 2, width: 4, height: 4 },
      false,
    );

    let best: LNode | null = null;
    for (const node of candidates) {
      if (node.inTrash || node.hidden || isNodeInsideCollapsedList(node)) {
        continue;
      }
      const r = getNodeBodyRect(node);
      if (
        worldX >= r.x &&
        worldX <= r.x + r.width &&
        worldY >= r.y &&
        worldY <= r.y + r.height
      ) {
        best = node;
      }
    }
    return best;
  }

  private setHoveredTarget(next: LNode | null): void {
    if (this.hoveredTarget === next) return;
    this.hoveredTarget?.vNode?.body.classList.remove("is-link-target");
    this.hoveredTarget = next;
    this.hoveredTarget?.vNode?.body.classList.add("is-link-target");
  }

  private commitLinks(sources: LNode[], target: LNode): void {
    if (!core.nodeManager || !core.links || !core.history) return;

    const targetLID = core.nodeManager.ensureLID(target);
    if (!targetLID) return;

    const style = core.links.getDefaultStyle();
    const commands: AddLinkCommand[] = [];

    for (const src of sources) {
      if (src === target) continue;
      const sourceLID = core.nodeManager.ensureLID(src);
      if (!sourceLID) continue;

      const isCrossPage =
        (src.pageId || core.mode?.deskId) !== (target.pageId || core.mode?.deskId);
      const link: ILinkDB = {
        t: targetLID,
        ...(isCrossPage && target._id ? { tId: target._id } : {}),
        ...(style.c && style.c !== DEFAULT_LINK_COLOR ? { c: style.c } : {}),
        ...(style.w !== undefined && style.w !== DEFAULT_LINK_STYLE.w
          ? { w: style.w }
          : {}),
        ...(style.a !== DEFAULT_LINK_STYLE.a ? { a: style.a } : {}),
        ...(style.d !== DEFAULT_LINK_STYLE.d ? { d: style.d } : {}),
      };
      commands.push(new AddLinkCommand(sourceLID, link, undefined, src._id));
    }

    if (commands.length === 0) return;
    core.history.execute(new BatchCommand(commands));
    core.linksRenderer?.scheduleUpdateForNodes([...sources, target]);
  }
}
