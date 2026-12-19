import { LNode } from "@/features/nodes/LNode/LNode";
import { core, EVENTS } from "../core/core";
import type { DeskSnapshot, Command } from "../core/interfaces";
import Tools from "../core/Tools";
import { getNodeDescriptor, NODE_REGISTRY, NODE_TYPES } from "./node-registry";
import type { LNode_TextEdit } from "@features/nodes/LNode/LNode_TextEdit";
import type { LNode_TEClone } from "@features/nodes/LNode/LNode_TEClone";
import type { LNode_Page } from "./LNode/LNode_Page";
import { getRectForNodes, findNodeByLID } from "./nodeTreeUtils";
import {
  handleSelectedNodesMoved,
  initCloneLinks,
  setPositionForAllLinkedChildNodes,
} from "./nodeHierarchy";
import { diffDeskSnapshot, loadDeskSnapshot } from "./nodeSerialization";
import { cloneExDataForCopy, type IExData } from "@shared/types/IExData";
import {
  addTextEditNodeByEnter,
  addTextEditNodeUnderSelected,
} from "./nodeTextCreation";
import { isNodeVisibleInMode } from "../desk/planVisibility";
import { planXToDate } from "../desk/planScale";
import { SpatialIndex } from "./spatial/SpatialIndex";
import {
  putNodeInTrash,
  restoreNodeFromTrash,
  createDeleteCommand,
  removeAllClones,
  hardDeleteNode,
} from "./nodeTrashManager";
import {
  calculateMaxLID,
  reassignNodeLID,
  allocateFreeLID,
  deduplicateLIDs,
} from "./nodeLIDManager";
import { DropSlotService } from "./DropSlotService";
import { fromDB, toDB, type INodeDB, type INodeSnapshot } from "@shared/types/INodeDB";
import type { BreadcrumbItem } from "./VNode/lineOfParentsTitle";

export class NodeManager {
  nodes = new Set<LNode>();
  virtualNodes = new Set<LNode>();
  planSubtreeNodes = new Set<LNode>();
  nodesByLID = new Map<number, LNode>();
  nodesById = new Map<string, LNode>();
  planSubtreeNodesById = new Map<string, LNode>();
  externalNodesById = new Map<string, LNode>();
  private maxLID = 1;
  pendingUpdatedNodes = new Set<LNode>();
  private isFlushScheduled = false;
  spatialIndex = new SpatialIndex<LNode>();
  pageNode: LNode_Page | undefined;
  isHydrating = false;
  private unsubscribers: (() => void)[] = [];

  registerVirtualNode(node: LNode): void {
    this.virtualNodes.add(node);
  }

  unregisterVirtualNode(node: LNode): void {
    this.virtualNodes.delete(node);
    this.pendingUpdatedNodes.delete(node);
    this.spatialIndex.remove(node);
    if (node.lID && this.nodesByLID.get(node.lID) === node) {
      this.nodesByLID.delete(node.lID);
    }
    if (node._id && this.nodesById.get(node._id) === node) {
      this.nodesById.delete(node._id);
    }
  }

  registerNode(node: LNode): void {
    this.nodes.add(node);
    if (node.lID) {
      this.nodesByLID.set(node.lID, node);
      if (node.lID > this.maxLID) {
        this.maxLID = node.lID;
      }
    }
    if (node._id) {
      this.nodesById.set(node._id, node);
    }
  }

  unregisterNode(node: LNode): void {
    this.nodes.delete(node);
    this.pendingUpdatedNodes.delete(node);
    if (node.lID && this.nodesByLID.get(node.lID) === node) {
      this.nodesByLID.delete(node.lID);
    }
    if (node._id && this.nodesById.get(node._id) === node) {
      this.nodesById.delete(node._id);
    }
  }

  scheduleNodeUpdate(node: LNode): void {
    this.pendingUpdatedNodes.add(node);
    this.scheduleFlushUpdates();
  }

  private scheduleFlushUpdates(): void {
    if (this.isFlushScheduled) return;
    this.isFlushScheduled = true;
    queueMicrotask(() => {
      this.flushPendingUpdates();
    });
  }

  flushPendingUpdates(): void {
    this.isFlushScheduled = false;
    if (this.pendingUpdatedNodes.size === 0) return;
    const batch = Array.from(this.pendingUpdatedNodes);
    this.pendingUpdatedNodes.clear();
    for (const node of batch) {
      if (
        this.nodes.has(node) ||
        this.virtualNodes.has(node) ||
        (core.mode?.planMode && this.planSubtreeNodes.has(node))
      ) {
        this.spatialIndex.update(node);
      }
    }
  }

  clear(): void {
    this.nodes.forEach((node) => {
      node.frame?.parents?.forEach((p: any) => p.path?.remove?.());
      node.vNode?.remove();
    });
    this.virtualNodes.forEach((node) => {
      node.vNode?.remove();
    });
    this.clearPlanSubtreeNodes();
    this.nodes.clear();
    this.virtualNodes.clear();
    this.nodesByLID.clear();
    this.nodesById.clear();
    this.externalNodesById.clear();
    this.maxLID = 1;
    this.pendingUpdatedNodes.clear();
    this.spatialIndex.clear();
    core.mode.textEditing = false;
    core.mode.textNode = false;
    DropSlotService.getInstance().clear();
    if (this.pageNode) {
      this.pageNode.remove();
      this.pageNode = undefined;
    }
  }

  unmount() {
    this.unsubscribers.forEach((fn) => fn());
    this.clear();
  }

  init() {
    this.unsubscribers.forEach((fn) => fn());
    this.unsubscribers = [];
    this.unsubscribers.push(
      core.store.on(EVENTS.node.selectedMoved, () => {
        this.onSelectedNodesMoved();
      }),
      core.store.on(EVENTS.node.updated, (node) => {
        if (!node) return;
        this.scheduleNodeUpdate(node);
      }),
      core.store.on(EVENTS.NodeManager.reInitAlnodes, () => {
        this.rebuildSpatialIndex();
      }),
    );
  }
  getRectForNodes(nodes: Set<LNode>) {
    return getRectForNodes(nodes);
  }

  onSelectedNodesMoved() {
    handleSelectedNodesMoved(this);
    const nodesToUpdate = new Set<LNode>();
    core.selectManager?.selectedNodes.forEach((node) => {
      nodesToUpdate.add(node);
      const root = node.list.mainParent || node;
      nodesToUpdate.add(root);
      root.list.forEachChildren((ch) => nodesToUpdate.add(ch));
    });
    nodesToUpdate.forEach((node) => {
      this.spatialIndex.update(node);
    });
  }

  loadSnapshot(snapshot: DeskSnapshot): void {
    loadDeskSnapshot(this, snapshot);
    this.rebuildSpatialIndex();
  }

  applyDeltaSnapshot(
    snapshot: DeskSnapshot,
    dirtyNodes?: Set<LNode>,
    dirtyNodeIds?: Set<string>,
  ): void {
    diffDeskSnapshot(this, snapshot, { isDelta: true, dirtyNodes, dirtyNodeIds });
    this.rebuildSpatialIndex();
  }

  getNodeByLID(lID: number): LNode | undefined {
    if (!lID) return undefined;
    const cached = this.nodesByLID.get(lID);
    if (
      cached &&
      cached.lID === lID &&
      (this.nodes.has(cached) || this.virtualNodes.has(cached))
    ) {
      return cached;
    }
    const found =
      findNodeByLID(this.nodes, lID) || findNodeByLID(this.virtualNodes, lID);
    if (found) {
      this.nodesByLID.set(lID, found);
      if (found.lID && found.lID > this.maxLID && !this.virtualNodes.has(found)) {
        this.maxLID = found.lID;
      }
    }
    return found;
  }

  getNodeById(id: string): LNode | undefined {
    if (!id) return undefined;
    const cached = this.nodesById.get(id);
    if (
      cached &&
      cached._id === id &&
      (this.nodes.has(cached) || this.virtualNodes.has(cached))
    ) {
      return cached;
    }
    for (const node of this.nodes) {
      if (node._id === id) {
        this.nodesById.set(id, node);
        return node;
      }
    }
    for (const node of this.virtualNodes) {
      if (
        node._id === id ||
        (node as any).remoteNodeId === id
      ) {
        this.nodesById.set(id, node);
        return node;
      }
    }
    return (
      this.externalNodesById.get(id) ?? this.planSubtreeNodesById.get(id)
    );
  }

  getNodeByPageAndLID(
    pageId: string | undefined,
    lID: number,
  ): LNode | undefined {
    if (!lID) return undefined;
    const currentDeskId = core.mode?.deskId;
    if (!pageId || pageId === currentDeskId) {
      return this.getNodeByLID(lID);
    }
    for (const node of this.planSubtreeNodes) {
      if (node.pageId === pageId && node.lID === lID) {
        return node;
      }
    }
    return undefined;
  }

  clearPlanSubtreeNodes(): void {
    this.planSubtreeNodes.forEach((node) => {
      this.spatialIndex.remove(node);
      this.pendingUpdatedNodes.delete(node);
      node.vNode?.remove();
    });
    this.planSubtreeNodes.clear();
    this.planSubtreeNodesById.clear();
  }

  setPlanSubtreeNodes(data: {
    nodes: INodeDB[];
    pageBreadcrumbs: Record<string, BreadcrumbItem[]>;
    listAncestorsByNodeId: Record<string, BreadcrumbItem[]>;
  }): void {
    this.clearPlanSubtreeNodes();
    if (!data?.nodes?.length) {
      this.rebuildSpatialIndex();
      return;
    }

    const prevHydrating = this.isHydrating;
    this.isHydrating = true;
    try {
      for (const dbNode of data.nodes) {
        const id = dbNode._id ? String(dbNode._id) : "";
        if (!id || this.nodesById.has(id)) continue;

        const rawType = dbNode.T ?? (dbNode as { type?: number }).type ?? 0;
        const lNode = this.addNode(rawType);
        if (!lNode) continue;

        fromDB(dbNode, lNode);
        lNode.isPlanSubtreeNode = true;

        const pageId = lNode.pageId || "";
        const pageCrumbs = data.pageBreadcrumbs[pageId] ?? [];
        const listCrumbs = data.listAncestorsByNodeId[id] ?? [];
        lNode.planSubtreeBreadcrumbs = [...pageCrumbs, ...listCrumbs];
        lNode.lastSyncedSnapshot = toDB(lNode);

        this.planSubtreeNodes.add(lNode);
        this.planSubtreeNodesById.set(id, lNode);

        const visible = isNodeVisibleInMode(lNode, Boolean(core.mode?.planMode));
        core.nodeRenderer?.createVNode(lNode);
        if (lNode.vNode) {
          lNode.vNode.setPlanHidden(!visible);
          if (visible) {
            lNode.vNode.applyPosition();
            lNode.vNode.render();
          }
          lNode.vNode.refreshDeadlineBadge?.();
          lNode.vNode.refreshDayCount?.();
        }
      }
    } finally {
      this.isHydrating = prevHydrating;
    }

    this.rebuildSpatialIndex();
  }

  upsertExternalCloneSource(nodeData: INodeSnapshot): void {
    const id = nodeData._id ? String(nodeData._id) : "";
    if (!id) return;
    let extNode = this.externalNodesById.get(id);
    if (!extNode) {
      const rawType = nodeData.T ?? (nodeData as { type?: number }).type;
      extNode = this.addNode(rawType || 0);
      if (!extNode) return;
      this.externalNodesById.set(id, extNode);
    }
    fromDB(nodeData, extNode);
  }

  initCloneLinks() {
    initCloneLinks(
      [...this.nodes, ...this.virtualNodes],
      (id) => this.getNodeByLID(id),
      (id) => this.getNodeById(id),
    );
  }

  setPositionForAllLinkedChildNodes() {
    setPositionForAllLinkedChildNodes(this.nodes);
  }

  copyNode(node: LNode, options?: Partial<LNode>) {
    const newNode = this.createNode({
      type: options?.type || node.type,
      x: options?.x ?? node.x,
      y: options?.y ?? node.y,
    });

    if (!newNode) return null;

    newNode.title = node.title;
    // то что нужно склонировать из родителя
    if (node.exData) {
      newNode.exData = cloneExDataForCopy(node.exData);
    }

    if (newNode.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
      const cloneNode = newNode as LNode_TEClone;
      const originalClone = node as LNode_TEClone;
      const main = originalClone.clones?.mainNode;
      if (main) {
        cloneNode.clones.mainNode = main;
        main.clones.nodes.add(cloneNode);
        cloneNode.clones.sourceNode = originalClone.clones?.sourceNode || main;
      }
    }

    for (const [key, value] of Object.entries(options || {})) {
      (newNode as any)[key] = value;
    }
    core.store?.emit(EVENTS.node.created, newNode);

    return newNode;
  }
  createNodeWithTypeAndPositionFromCursor(type: number) {
    const { x, y } = core.desk.viewport.screenToWorld(
      core.desk.pointer.x,
      core.desk.pointer.y,
    );
    const isPlanMode = Boolean(core.mode?.planMode);
    const newNode = isPlanMode
      ? this.createNode({
          x: 0,
          y: 0,
          type,
          deadline: planXToDate(x),
          planY: Math.round(y),
        })
      : this.createNode({
          x: Tools.getDiskPosition(x),
          y: Math.round(y),
          type,
        });
    if (newNode) {
      core.nodeRenderer.createVNode(newNode);
      newNode.select();
      core.selectManager.selectNode(newNode);
      newNode.turnOn_EditTitleMode?.();
    }
    this.onSelectedNodesMoved();
    return newNode;
  }
  addNode(type: number): LNode {
    const descriptor = getNodeDescriptor(type);
    const NodeClass = descriptor?.LNodeClass || NODE_REGISTRY[type] || LNode;
    const node: LNode = new NodeClass();
    node.type = type;
    return node;
  }
  createNode({
    x = 0,
    y = 0,
    type = 0,
    exData = null,
    deadline = undefined,
    planY = undefined,
    planReroute = undefined,
  }: {
    x?: number;
    y?: number;
    type: number;
    exData?: IExData | null;
    deadline?: string | null | undefined;
    planY?: number | undefined;
    planReroute?: boolean | undefined;
  }) {
    const node = this.addNode(type);
    node.x = Tools.getDiskPosition(x);
    node.y = Math.round(y);

    if (deadline !== undefined) node.deadline = deadline;
    if (planY !== undefined && Number.isFinite(planY)) {
      node.planY = Math.round(planY);
    }
    if (planReroute !== undefined) node.planReroute = Boolean(planReroute);

    if (exData) node.exData = exData;

    if (!node._id) {
      node._id = Tools.generateObjectId();
    }
    this.registerNode(node);
    this.spatialIndex.insert(node);

    if (core.serverPersistence) {
      core.serverPersistence.createNode(node, (newId: string) => {
        const oldId = node._id;
        if (newId && newId !== oldId) {
          if (oldId) this.nodesById.delete(oldId);
          node._id = newId;
          this.nodesById.set(newId, node);
        }
      });
    }
    core.store?.emit(EVENTS.node.created, node);
    return node;
  }
  getAllNodes(): LNode[] {
    return Array.from(this.nodes.values());
  }

  /**
   * @contract
   *   Предусловия: узел node зарегистрирован в менеджере.
   *   Постусловия: помечает узел удаленным (inTrash=true) или переводит в скрытый повтор.
   */
  putNodeInTrash(node: LNode, withClones: boolean = false): void {
    putNodeInTrash(this, node, withClones);
  }

  /**
   * @contract
   *   Предусловия: узел node находится в корзине.
   *   Постусловия: снимает флаг inTrash, возвращает в SpatialIndex и восстанавливает связи.
   */
  restoreNodeFromTrash(node: LNode, withClones: boolean = false): void {
    restoreNodeFromTrash(this, node, withClones);
  }

  createDeleteCommand(node: LNode, withClones: boolean = false): Command {
    return createDeleteCommand(this, node, withClones);
  }

  removeAllClones(node: LNode): void {
    removeAllClones(this, node);
  }

  hardDeleteNode(node: LNode): void {
    hardDeleteNode(this, node);
  }

  create_TextEditCloneNode(
    mainNode: LNode_TextEdit | LNode_TEClone,
    x?: number,
    y?: number,
  ) {
    const cloneNode = this.createNode({
      x: x || 0,
      y: y ?? 0,
      type: NODE_TYPES.TEXT_EDIT_CLONE.id,
    }) as LNode_TEClone;

    this.ensureLID(mainNode);

    cloneNode.clones.mainNode = mainNode;
    mainNode.clones.nodes.add(cloneNode);
    if (mainNode.type === NODE_TYPES.TEXT_EDIT_CLONE.id) {
      cloneNode.clones.sourceNode = (
        mainNode as LNode_TEClone
      ).clones.sourceNode;
    } else {
      mainNode.clones.sourceNode = mainNode;
      cloneNode.clones.sourceNode = mainNode;
    }
    const resolvedSource = cloneNode.clones.sourceNode || mainNode;
    const inheritedSourceId =
      mainNode.clones?.sourceNodeId || resolvedSource._id;
    if (inheritedSourceId) {
      cloneNode.clones.sourceNodeId = inheritedSourceId;
    }
    cloneNode.title = resolvedSource.title;
    if (resolvedSource.repeatMode) {
      cloneNode.repeatMode.mode = resolvedSource.repeatMode.mode;
      cloneNode.repeatMode.date = resolvedSource.repeatMode.date
        ? new Date(resolvedSource.repeatMode.date)
        : null;
    }

    core.nodeRenderer.createVNode(cloneNode);

    cloneNode.save();
    return cloneNode;
  }
  getMaxLID(): number {
    this.maxLID = calculateMaxLID(this.nodes, this.maxLID);
    return this.maxLID;
  }

  generateLID(): number {
    this.getMaxLID();
    const nextLID = allocateFreeLID(this.nodes, this.maxLID);
    if (nextLID > this.maxLID && nextLID <= 131071) {
      this.maxLID = nextLID;
    }
    return nextLID;
  }

  deduplicateLIDs(silent = false): boolean {
    const isSilent = silent || this.isHydrating;
    return deduplicateLIDs(
      this.nodes,
      this.nodesByLID,
      (node, newLID) => this.reassignNodeLID(node, newLID, isSilent),
      () => this.generateLID(),
    );
  }

  ensureLID(node: LNode, silent = false): number {
    if (node.isLockedInOutFrame) {
      return node.lID || 0;
    }
    if (!node.lID) {
      node.lID = this.generateLID();
      this.nodesByLID.set(node.lID, node);
      if (!silent && !this.isHydrating) {
        node.save();
      }
    } else {
      if (node.lID > this.maxLID) {
        this.maxLID = node.lID;
      }
      this.nodesByLID.set(node.lID, node);
    }
    return node.lID;
  }

  /**
   * @contract
   *   Предусловия: node существует в менеджере.
   *   Постусловия: каскадно переназначает lID узла, обновляет ссылки в дочерних узлах, фреймах и клонах.
   */
  reassignNodeLID(node: LNode, newLID: number, silent = false): void {
    reassignNodeLID(
      this.nodes,
      this.nodesByLID,
      node,
      newLID,
      () => this.getMaxLID(),
      silent || this.isHydrating,
    );
  }

  async addTextEditNode_byEnter(e: KeyboardEvent) {
    return addTextEditNodeByEnter(this, e);
  }

  addTextEditNode_underSelected(
    selectedNode: LNode_TextEdit,
  ): LNode_TextEdit | null {
    return addTextEditNodeUnderSelected(this, selectedNode);
  }

  rebuildSpatialIndex(): void {
    if (core.mode?.planMode) {
      this.spatialIndex.load([
        ...this.nodes,
        ...this.virtualNodes,
        ...this.planSubtreeNodes,
      ]);
    } else {
      this.spatialIndex.load([...this.nodes, ...this.virtualNodes]);
    }
  }

  ensureSpatialIndexSynced(): void {
    if (this.pendingUpdatedNodes.size > 0) {
      this.flushPendingUpdates();
    }
    const expectedSize =
      this.nodes.size +
      this.virtualNodes.size +
      (core.mode?.planMode ? this.planSubtreeNodes.size : 0);
    if (this.spatialIndex.size !== expectedSize) {
      this.rebuildSpatialIndex();
    }
  }

  searchInRect(
    rect: { x: number; y: number; width: number; height: number } | DOMRect,
    includeHidden = false,
  ): LNode[] {
    this.ensureSpatialIndexSynced();
    const result = this.spatialIndex.searchRect(rect);
    if (includeHidden) return result;
    const planMode = Boolean(core.mode?.planMode);
    return result.filter((n) => isNodeVisibleInMode(n, planMode));
  }

  searchAtPoint(x: number, y: number, includeHidden = false): LNode[] {
    this.ensureSpatialIndexSynced();
    const result = this.spatialIndex.searchPoint(x, y);
    if (includeHidden) return result;
    const planMode = Boolean(core.mode?.planMode);
    return result.filter((n) => isNodeVisibleInMode(n, planMode));
  }

  getNodeAtPoint(x: number, y: number): LNode | undefined {
    const candidates = this.searchAtPoint(x, y);
    return candidates.find((node) => node.vNode?.checkPointOver(x, y));
  }
}
