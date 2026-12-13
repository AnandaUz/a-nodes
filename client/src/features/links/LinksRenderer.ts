import type { ILinkDB } from "@shared/types/INodeDB";
import { core, EVENTS } from "@/features/core/core";
import { createRerouteOnLink } from "@/features/core/commands/linkCommands";
import { DEFAULT_LINK_STYLE } from "@/features/core/LinksManager";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import {
  getEffectiveNodeCoords,
  isNodeVisibleInMode,
} from "@/features/desk/planVisibility";
import {
  computeLinkPathBetweenRects,
  type IBezierCurve,
  type IRect,
} from "./linkGeometry";

export const DEFAULT_LINK_COLOR = "#64748b";
const SVG_NS = "http://www.w3.org/2000/svg";

export interface IResolvedEndpoint {
  anchorNode: LNode;
  collapsedDot: boolean;
}

/**
 * Определяет видимую ноду-точку привязки для конца связи:
 * - удалённые или скрытые (в т.ч. отложенные задачи) ноды возвращают `null`;
 * - дети свёрнутого списка привязываются к верхнему свёрнутому предку с `collapsedDot: true`;
 * - ноды внутри фрейма привязываются к самим себе.
 */
export function resolveLinkEndpoint(node: LNode): IResolvedEndpoint | null {
  if (!node || node.inTrash) return null;

  const planMode = Boolean(core.mode?.planMode);
  if (planMode) {
    if (!isNodeVisibleInMode(node, true)) return null;
    return { anchorNode: node, collapsedDot: false };
  }

  if (node.type === NODE_TYPES.REROUTE.id && node.planReroute) {
    return null;
  }

  if (node.hiddenBD && !node.list.parentNode?.list.isHiddenOpen) {
    return null;
  }

  let topCollapsed: LNode | null = null;
  let curr: LNode | null | undefined = node.list.parentNode;
  const seen = new Set<LNode>([node]);

  while (curr && !seen.has(curr)) {
    seen.add(curr);
    if (!curr.list.isListOpen) {
      topCollapsed = curr;
    }
    curr = curr.list.parentNode;
  }

  if (topCollapsed) {
    if (topCollapsed.inTrash || topCollapsed.hidden) return null;
    return { anchorNode: topCollapsed, collapsedDot: true };
  }

  if (node.hidden) return null;
  return { anchorNode: node, collapsedDot: false };
}

export function getNodeBodyRect(node: LNode): IRect {
  const { x, y } = getEffectiveNodeCoords(node, Boolean(core.mode?.planMode));
  const bodyRect = node.vNode?.bodyRect;
  const width =
    bodyRect && bodyRect.width > 0
      ? bodyRect.width
      : node.vNode && node.vNode.width > 0
        ? node.vNode.width
        : 120;
  const height =
    bodyRect && bodyRect.height > 0
      ? bodyRect.height
      : node.vNode && node.vNode.height > 0
        ? node.vNode.height
        : 25;
  return { x, y, width, height };
}

function linkKey(sourceLID: number, index: number): string {
  return `${sourceLID}:${index}`;
}

interface IRenderedLinkItem {
  group: SVGGElement;
  path: SVGPathElement;
  hit: SVGPathElement;
  sourceLID: number;
  index: number;
  targetLID: number;
  curve: IBezierCurve;
}

/**
 * Рендерер универсальных связей на `DeskSVG.linksLayer`.
 * Поддерживает отсечение по вьюпорту и точечное обновление затронутых линий через обратный индекс.
 */
export class LinksRenderer {
  private items = new Map<string, IRenderedLinkItem>();
  private sourceKeys = new Map<number, Set<string>>();
  private pendingAll = false;
  private pendingNodeLIDs = new Set<number>();
  private rafId: number | null = null;
  private unsubscribers: (() => void)[] = [];
  private boundLayer: SVGGElement | null = null;
  private isDestroyed = false;
  private insertCandidateKey: string | null = null;
  private cutCandidateKeys = new Set<string>();

  init(): void {
    this.isDestroyed = false;
    if (!core.store) return;

    this.bindLayerEvents();

    this.unsubscribers.push(
      core.store.on(EVENTS.NodeManager.reInitAlnodes, () =>
        this.scheduleRenderAll(),
      ),
      core.store.on(EVENTS.renderer.refreshAllVNodes, () =>
        this.scheduleRenderAll(),
      ),
      core.store.on(EVENTS.mode.changed, ({ key }) => {
        if (key === "deskId" || key === "planMode") {
          this.scheduleRenderAll();
        }
      }),
      core.store.on(EVENTS.node.moving, (node) =>
        this.scheduleUpdateForNode(node),
      ),
      core.store.on(EVENTS.node.moved, (node) =>
        this.scheduleUpdateForNode(node),
      ),
      core.store.on(EVENTS.node.updated, (node) =>
        this.scheduleUpdateForNode(node),
      ),
      core.store.on(EVENTS.node.created, (node) =>
        this.scheduleUpdateForNode(node),
      ),
      core.store.on(EVENTS.node.deleted, (node) =>
        this.scheduleUpdateForNode(node),
      ),
      core.store.on(EVENTS.node.inTrash, (node) =>
        this.scheduleUpdateForNode(node),
      ),
      core.store.on(EVENTS.node.selectedMoved, (nodes) =>
        this.scheduleUpdateForNodes(nodes),
      ),
      core.store.on(EVENTS.node.selected, () => this.refreshHighlightClasses()),
      core.store.on(EVENTS.node.unselected, () => this.refreshHighlightClasses()),
      core.store.on(EVENTS.link.selectionChanged, () =>
        this.refreshHighlightClasses(),
      ),
    );

    this.scheduleRenderAll();
  }

  private bindLayerEvents(): void {
    const layer = core.desk?.svgLayer?.linksLayer;
    if (!layer || this.boundLayer === layer) return;
    this.unbindLayerEvents();
    this.boundLayer = layer;
    layer.addEventListener("pointerdown", this.onLayerPointerDown);
    layer.addEventListener("dblclick", this.onLayerDoubleClick);
  }

  private unbindLayerEvents(): void {
    if (this.boundLayer) {
      this.boundLayer.removeEventListener("pointerdown", this.onLayerPointerDown);
      this.boundLayer.removeEventListener("dblclick", this.onLayerDoubleClick);
      this.boundLayer = null;
    }
  }

  private onLayerPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    if (core.linkDraw?.isActive) return;

    const itemEl = (e.target as Element | null)?.closest(
      ".desk-link-item",
    ) as SVGGElement | null;
    if (!itemEl) return;

    e.stopPropagation();

    const sourceLID = Number(itemEl.dataset.sourceLid);
    const index = Number(itemEl.dataset.linkIndex);
    if (!Number.isFinite(sourceLID) || !Number.isFinite(index) || !core.links) {
      return;
    }

    if (!e.shiftKey) {
      if (core.selectManager && core.selectManager.selectedNodes.size > 0) {
        core.selectManager.clearSelection();
        core.store?.emit(EVENTS.node.unselected, null);
      }
      core.links.selectLink({ sourceLID, index }, false);
    } else if (core.links.isSelected(sourceLID, index)) {
      core.links.unselectLink({ sourceLID, index });
    } else {
      core.links.selectLink({ sourceLID, index }, true);
    }
  };

  private onLayerDoubleClick = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    if (core.linkDraw?.isActive) return;

    const itemEl = (e.target as Element | null)?.closest(
      ".desk-link-item",
    ) as SVGGElement | null;
    if (!itemEl) return;

    e.stopPropagation();
    e.preventDefault();

    const sourceLID = Number(itemEl.dataset.sourceLid);
    const index = Number(itemEl.dataset.linkIndex);
    if (
      !Number.isFinite(sourceLID) ||
      !Number.isFinite(index) ||
      !core.desk?.viewport
    ) {
      return;
    }

    const worldPt = core.desk.viewport.screenToWorld(e.clientX, e.clientY);
    createRerouteOnLink(sourceLID, index, worldPt.x, worldPt.y);
  };

  destroy(): void {
    this.isDestroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unbindLayerEvents();
    this.unsubscribers.forEach((fn) => fn());
    this.unsubscribers = [];
    this.clearDom();
  }

  clearDom(): void {
    for (const item of this.items.values()) {
      item.group.remove();
    }
    this.items.clear();
    this.sourceKeys.clear();
    this.insertCandidateKey = null;
    this.cutCandidateKeys.clear();
    core.desk?.svgLayer?.linksLayer?.classList.remove("has-node-selection");
  }

  getRenderedLinks(): Array<{
    sourceLID: number;
    index: number;
    targetLID: number;
    curve: IBezierCurve;
  }> {
    const result: Array<{
      sourceLID: number;
      index: number;
      targetLID: number;
      curve: IBezierCurve;
    }> = [];
    for (const item of this.items.values()) {
      result.push({
        sourceLID: item.sourceLID,
        index: item.index,
        targetLID: item.targetLID,
        curve: item.curve,
      });
    }
    return result;
  }

  setInsertCandidate(key: { sourceLID: number; index: number } | null): void {
    const nextKey = key ? linkKey(key.sourceLID, key.index) : null;
    if (this.insertCandidateKey === nextKey) return;
    if (this.insertCandidateKey) {
      this.items
        .get(this.insertCandidateKey)
        ?.group.classList.remove("is-insert-candidate");
    }
    this.insertCandidateKey = nextKey;
    if (nextKey) {
      this.items.get(nextKey)?.group.classList.add("is-insert-candidate");
    }
  }

  setCutCandidates(keys: ReadonlySet<string>): void {
    this.cutCandidateKeys = new Set(keys);
    for (const [k, item] of this.items) {
      item.group.classList.toggle(
        "is-cut-candidate",
        this.cutCandidateKeys.has(k),
      );
    }
  }

  scheduleRenderAll(): void {
    if (this.isDestroyed) return;
    this.pendingAll = true;
    this.scheduleFlush();
  }

  scheduleUpdateForNode(node?: LNode | null): void {
    if (this.isDestroyed || !node) return;
    this.collectNodeAndCollapsedChildren(node);
    this.scheduleFlush();
  }

  scheduleUpdateForNodes(nodes: Iterable<LNode>): void {
    if (this.isDestroyed) return;
    let added = false;
    for (const node of nodes) {
      if (this.collectNodeAndCollapsedChildren(node)) {
        added = true;
      }
    }
    if (added) {
      this.scheduleFlush();
    }
  }

  scheduleUpdateForSourceLID(sourceLID: number): void {
    if (this.isDestroyed || !sourceLID) return;
    this.pendingNodeLIDs.add(sourceLID);
    this.scheduleFlush();
  }

  private collectNodeAndCollapsedChildren(node: LNode): boolean {
    let added = false;
    if (node.lID) {
      this.pendingNodeLIDs.add(node.lID);
      added = true;
    }
    if (node.list?.children?.size) {
      node.list.forEachChildren((child) => {
        if (child.lID) {
          this.pendingNodeLIDs.add(child.lID);
          added = true;
        }
      });
    }
    return added;
  }

  private scheduleFlush(): void {
    if (this.rafId !== null || this.isDestroyed) return;
    if (typeof requestAnimationFrame === "undefined") {
      this.flush();
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.flush();
    });
  }

  flush(): void {
    if (this.isDestroyed) return;
    const layer = core.desk?.svgLayer?.linksLayer;
    const nodeManager = core.nodeManager;
    if (!layer || !nodeManager) return;

    this.bindLayerEvents();
    const visibleRect = core.viewportCuller?.getVisibleWorldRect() ?? null;

    if (this.pendingAll) {
      this.pendingAll = false;
      this.pendingNodeLIDs.clear();
      this.renderAll(layer, visibleRect);
      return;
    }

    if (this.pendingNodeLIDs.size === 0) return;

    const affectedSources = new Set<number>();
    for (const lID of this.pendingNodeLIDs) {
      affectedSources.add(lID);
      const incoming = core.links?.getIncoming(lID);
      if (incoming) {
        for (const ref of incoming) {
          affectedSources.add(ref.sourceLID);
        }
      }
    }
    this.pendingNodeLIDs.clear();

    for (const sourceLID of affectedSources) {
      this.renderSourceLinks(sourceLID, layer, visibleRect);
    }
  }

  private renderAll(layer: SVGGElement, visibleRect: IRect | null): void {
    const activeKeys = new Set<string>();
    const nodes = core.nodeManager?.nodes;
    if (!nodes) {
      this.clearDom();
      return;
    }

    for (const sourceNode of nodes) {
      const sourceLID = sourceNode.lID;
      if (!sourceLID || sourceNode.links.items.length === 0) continue;

      const items = sourceNode.links.items;
      for (let index = 0; index < items.length; index++) {
        const key = linkKey(sourceLID, index);
        if (
          this.renderSingleLink(
            key,
            sourceNode,
            sourceLID,
            index,
            items[index]!,
            layer,
            visibleRect,
          )
        ) {
          activeKeys.add(key);
        }
      }
    }

    for (const [key, item] of this.items) {
      if (!activeKeys.has(key)) {
        item.group.remove();
        this.items.delete(key);
      }
    }

    this.sourceKeys.clear();
    for (const key of activeKeys) {
      const sep = key.indexOf(":");
      const sourceLID = Number(key.slice(0, sep));
      let set = this.sourceKeys.get(sourceLID);
      if (!set) {
        set = new Set();
        this.sourceKeys.set(sourceLID, set);
      }
      set.add(key);
    }
  }

  private renderSourceLinks(
    sourceLID: number,
    layer: SVGGElement,
    visibleRect: IRect | null,
  ): void {
    const prevKeys = this.sourceKeys.get(sourceLID);
    const nextKeys = new Set<string>();
    const sourceNode = core.nodeManager?.getNodeByLID(sourceLID);

    if (sourceNode && sourceNode.links.items.length > 0) {
      const items = sourceNode.links.items;
      for (let index = 0; index < items.length; index++) {
        const key = linkKey(sourceLID, index);
        if (
          this.renderSingleLink(
            key,
            sourceNode,
            sourceLID,
            index,
            items[index]!,
            layer,
            visibleRect,
          )
        ) {
          nextKeys.add(key);
        }
      }
    }

    if (prevKeys) {
      for (const oldKey of prevKeys) {
        if (!nextKeys.has(oldKey)) {
          this.removePathByKey(oldKey);
        }
      }
    }

    if (nextKeys.size > 0) {
      this.sourceKeys.set(sourceLID, nextKeys);
    } else {
      this.sourceKeys.delete(sourceLID);
    }
  }

  private removePathByKey(key: string): void {
    const item = this.items.get(key);
    if (item) {
      item.group.remove();
      this.items.delete(key);
    }
  }

  private getSelectedNodeLIDs(): Set<number> {
    const set = new Set<number>();
    const selected = core.selectManager?.selectedNodes;
    if (!selected) return set;
    for (const node of selected) {
      if (node.lID) {
        set.add(node.lID);
      }
    }
    return set;
  }

  refreshHighlightClasses(): void {
    const selectedNodeLIDs = this.getSelectedNodeLIDs();
    const layer = core.desk?.svgLayer?.linksLayer;
    if (layer) {
      layer.classList.toggle("has-node-selection", selectedNodeLIDs.size > 0);
    }

    for (const item of this.items.values()) {
      const isSelected =
        core.links?.isSelected(item.sourceLID, item.index) ?? false;
      const isPathHighlighted =
        selectedNodeLIDs.has(item.sourceLID) ||
        selectedNodeLIDs.has(item.targetLID);
      item.group.classList.toggle("is-selected", isSelected);
      item.group.classList.toggle("is-path-highlighted", isPathHighlighted);
    }
  }

  private renderSingleLink(
    key: string,
    sourceNode: LNode,
    sourceLID: number,
    index: number,
    link: ILinkDB,
    layer: SVGGElement,
    visibleRect: IRect | null,
  ): boolean {
    const targetNode = core.nodeManager?.getNodeByLID(link.t);
    if (!targetNode) {
      this.removePathByKey(key);
      return false;
    }

    const fromEp = resolveLinkEndpoint(sourceNode);
    const toEp = resolveLinkEndpoint(targetNode);
    if (!fromEp || !toEp) {
      this.removePathByKey(key);
      return false;
    }

    if (
      fromEp.anchorNode === toEp.anchorNode &&
      fromEp.collapsedDot &&
      toEp.collapsedDot
    ) {
      this.removePathByKey(key);
      return false;
    }

    const fromRect = getNodeBodyRect(fromEp.anchorNode);
    const toRect = getNodeBodyRect(toEp.anchorNode);

    if (visibleRect) {
      const minX = Math.min(fromRect.x, toRect.x);
      const minY = Math.min(fromRect.y, toRect.y);
      const maxX = Math.max(fromRect.x + fromRect.width, toRect.x + toRect.width);
      const maxY = Math.max(
        fromRect.y + fromRect.height,
        toRect.y + toRect.height,
      );
      const intersects =
        minX < visibleRect.x + visibleRect.width &&
        maxX > visibleRect.x &&
        minY < visibleRect.y + visibleRect.height &&
        maxY > visibleRect.y;
      if (!intersects) {
        this.removePathByKey(key);
        return false;
      }
    }

    const strokeWidth = link.w ?? DEFAULT_LINK_STYLE.w ?? 2;
    const { d, curve } = computeLinkPathBetweenRects(fromRect, toRect, {
      arrow: link.a ?? DEFAULT_LINK_STYLE.a,
      direction: link.d ?? DEFAULT_LINK_STYLE.d,
      strokeWidth,
      dotAtStart: fromEp.collapsedDot,
      dotAtEnd: toEp.collapsedDot,
    });

    let item = this.items.get(key);
    if (!item) {
      const group = document.createElementNS(SVG_NS, "g");
      group.classList.add("desk-link-item");

      const path = document.createElementNS(SVG_NS, "path");
      path.classList.add("desk-link-path");

      const hit = document.createElementNS(SVG_NS, "path");
      hit.classList.add("desk-link-hit");

      group.appendChild(path);
      group.appendChild(hit);
      layer.appendChild(group);

      item = {
        group,
        path,
        hit,
        sourceLID,
        index,
        targetLID: link.t,
        curve,
      };
      this.items.set(key, item);
    }

    item.sourceLID = sourceLID;
    item.index = index;
    item.targetLID = link.t;
    item.curve = curve;

    item.path.setAttribute("d", d);
    item.path.setAttribute("stroke", link.c || DEFAULT_LINK_COLOR);
    item.path.setAttribute("stroke-width", String(strokeWidth));

    item.hit.setAttribute("d", d);
    item.hit.setAttribute("stroke-width", String(Math.max(strokeWidth + 12, 14)));

    item.group.dataset.sourceLid = String(sourceLID);
    item.group.dataset.linkIndex = String(index);

    const isSelected = core.links?.isSelected(sourceLID, index) ?? false;
    const selectedNodeLIDs = this.getSelectedNodeLIDs();
    const isPathHighlighted =
      selectedNodeLIDs.has(sourceLID) || selectedNodeLIDs.has(link.t);
    item.group.classList.toggle("is-selected", isSelected);
    item.group.classList.toggle("is-path-highlighted", isPathHighlighted);
    item.group.classList.toggle(
      "is-insert-candidate",
      this.insertCandidateKey === key,
    );
    item.group.classList.toggle(
      "is-cut-candidate",
      this.cutCandidateKeys.has(key),
    );
    layer.classList.toggle("has-node-selection", selectedNodeLIDs.size > 0);

    return true;
  }
}
