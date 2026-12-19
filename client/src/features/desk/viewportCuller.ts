import { core } from "../core/core";
import type { LNode } from "../nodes/LNode/LNode";
import { isNodeVisibleInMode } from "./planVisibility";

export class ViewportCuller {
  private rafId: number | null = null;
  private isDestroyed = false;
  private readonly defaultMargin = 600;
  private readonly hysteresisMargin = 1200;

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onResize);
    }
  }

  private onResize = (): void => {
    this.scheduleUpdate();
  };

  getVisibleWorldRect(margin = this.defaultMargin): {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null {
    const viewport = core.desk?.viewport;
    if (!viewport) return null;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1920;
    const vh = typeof window !== "undefined" ? window.innerHeight : 1080;

    const min = viewport.screenToWorld(0, 0);
    const max = viewport.screenToWorld(vw, vh);

    const minX = Math.min(min.x, max.x) - margin;
    const maxX = Math.max(min.x, max.x) + margin;
    const minY = Math.min(min.y, max.y) - margin;
    const maxY = Math.max(min.y, max.y) + margin;

    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  scheduleUpdate(): void {
    if (this.rafId !== null || this.isDestroyed) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.update();
    });
  }

  update(): void {
    if (this.isDestroyed || !core.nodeManager || !core.desk?.viewport) return;
    const visibleRect = this.getVisibleWorldRect(this.defaultMargin);
    if (!visibleRect) return;

    const planMode = Boolean(core.mode?.planMode);
    const visibleNodes = new Set<LNode>(
      core.nodeManager.searchInRect(visibleRect, false),
    );

    if (!planMode) {
      // Если ребенок виден, гарантируем видимость всей цепочки предков до корневого узла списка (для фонов elSVG и линий)
      const rootsToKeep = new Set<LNode>();
      for (const node of visibleNodes) {
        let curr: LNode | null = node;
        while (curr) {
          rootsToKeep.add(curr);
          curr = curr.list?.parentNode ?? null;
        }
      }
      for (const root of rootsToKeep) {
        visibleNodes.add(root);
      }

      // Защищаем корневые узлы всех списков, чья геометрия (cachedRect) пересекает видимую область (для фонов elSVG)
      for (const node of core.nodeManager.nodes) {
        if (node.list?.children?.size && !node.list.parentNode && !node.hidden && !node.inTrash) {
          const rect = node.list._cachedRect ?? node.getNodeRect();
          if (
            rect.x < visibleRect.x + visibleRect.width &&
            rect.x + rect.width > visibleRect.x &&
            rect.y < visibleRect.y + visibleRect.height &&
            rect.y + rect.height > visibleRect.y
          ) {
            visibleNodes.add(node);
          }
        }
      }
    }

    const keepRect = this.getVisibleWorldRect(this.hysteresisMargin);
    const rootsToRelayout = !planMode ? new Set<LNode>() : null;

    const processNode = (node: LNode) => {
      if (!isNodeVisibleInMode(node, planMode)) {
        node.vNode?.setPlanHidden(true);
        return;
      }

      const isCandidateVisible = visibleNodes.has(node);

      if (isCandidateVisible) {
        if (!node.vNode && core.nodeRenderer) {
          core.nodeRenderer.createVNode(node, true);
        }
        node.vNode?.setPlanHidden(false);
        node.vNode?.setOffscreen(false);
        if (
          rootsToRelayout &&
          node.vNode &&
          (node.vNode.width === 0 || node.vNode.height === 0)
        ) {
          rootsToRelayout.add(node.list?.mainParent || node);
        }
      } else {
        if (node.vNode && !node.vNode.isOffscreen) {
          if (
            node.isSelected ||
            node.vNode.isDragging ||
            node.vNode.body.contains(document.activeElement)
          ) {
            return;
          }

          const r = node.vNode.bodyRect;
          const insideKeep =
            keepRect &&
            r.x < keepRect.x + keepRect.width &&
            r.x + r.width > keepRect.x &&
            r.y < keepRect.y + keepRect.height &&
            r.y + r.height > keepRect.y;

          if (!insideKeep) {
            node.vNode.setOffscreen(true);
          }
        }
      }
    };

    core.nodeManager.nodes.forEach(processNode);
    core.nodeManager.virtualNodes.forEach(processNode);
    if (planMode) {
      core.nodeManager.planSubtreeNodes.forEach(processNode);
    }
    if (rootsToRelayout?.size) {
      for (const root of rootsToRelayout) {
        if (root.hidden || root.inTrash || !root.vNode) continue;
        if (root.list?.children?.size) {
          root.list.setPositionForChildren();
        } else {
          root.vNode.refreshBodyRect();
          root.vNode.applyPosition();
          core.nodeManager.spatialIndex.update(root);
        }
      }
    }
    core.linksRenderer?.scheduleRenderAll();
  }

  destroy(): void {
    this.isDestroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", this.onResize);
    }
  }
}

