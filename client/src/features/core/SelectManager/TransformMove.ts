import { core, EVENTS } from "@/features/core/core";
import type { SelectManager } from "./SelectManager";
import Tools from "../Tools";
import {
  beginMoveHistoryTransaction,
  commitMoveHistoryTransaction,
  cancelMoveHistoryTransaction,
} from "../commands/historyCommands";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { DropSlotService } from "@/features/nodes/DropSlotService";
import { BatchCommand } from "../history";
import type { Command } from "../interfaces";
import type { ILinkKey } from "../LinksManager";
import {
  applyDropLinkGesture,
  clearDragLinkGesturePreview,
  updateDragLinkGesturePreview,
  updateSingleNodeLinkInsertCandidate,
} from "@/features/links/linkInsertGesture";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import { getEffectiveNodeCoords } from "@/features/desk/planVisibility";
import { snapPlanXToDate } from "@/features/desk/planScale";

export class TransformMove {
  private active = false;
  private selectManager: SelectManager;
  private rafId: number | null = null;
  private lastPointerEvent: PointerEvent | null = null;
  private startWorld = { x: 0, y: 0 };
  private startPositions = new Map<LNode, { x: number; y: number }>();
  private createdNodesForTransaction: LNode[] | null = null;
  private insertCandidate: ILinkKey | null = null;

  constructor(selectManager: SelectManager) {
    this.selectManager = selectManager;
  }

  start(e?: PointerEvent, initialWorld?: { x: number; y: number }, createdNodes?: LNode[]) {
    if (this.active) return;
    if (this.selectManager.selectedNodes.size === 0) return;
    this.active = true;
    this.createdNodesForTransaction = createdNodes ?? null;
    this.startPositions.clear();

    const clientX = e?.clientX ?? core.desk.pointer.x;
    const clientY = e?.clientY ?? core.desk.pointer.y;
    this.startWorld =
      initialWorld ?? core.desk.viewport.screenToWorld(clientX, clientY);

    const planMode = Boolean(core.mode?.planMode);
    this.selectManager.selectedNodes.forEach((node) => {
      this.startPositions.set(node, getEffectiveNodeCoords(node, planMode));
      if (node.vNode) {
        node.vNode.cancelDrag();
        node.vNode.isMoved = true;
        node.vNode.body.classList.add("is-dragging");
      }
    });
    beginMoveHistoryTransaction(this.selectManager.selectedNodes);

    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("pointercancel", this.onPointerUp);
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("keyup", this.onKeyUp, true);
    core.mode.selectMoving = true;

    if (e) {
      this.lastPointerEvent = e;
      this.applyMove(e);
    }
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.cancel();
      return;
    }
    if (e.key === "Alt") {
      this.updateLinkInsertCandidate(undefined, e.altKey);
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (!this.active || e.key !== "Alt") return;
    this.updateLinkInsertCandidate(undefined, e.altKey);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.active) return;

    core.mode.wasMoving = true;
    this.lastPointerEvent = e;

    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.renderMove);
    }
  };

  private applyMove(e: PointerEvent) {
    if (e.shiftKey || core.mode.mouseStatus.shift) {
      core.mode.isShiftDrag = true;
    }
    const currentWorld = core.desk.viewport.screenToWorld(e.clientX, e.clientY);
    const dx = currentWorld.x - this.startWorld.x;
    const dy = currentWorld.y - this.startWorld.y;
    const isShift = Boolean(
      e.shiftKey || core.mode.mouseStatus.shift || core.mode.isShiftDrag,
    );

    const planMode = Boolean(core.mode?.planMode);

    if (planMode) {
      this.selectManager.selectedNodes.forEach((node) => {
        const startPos = this.startPositions.get(node);
        if (!startPos || !node.vNode) return;
        const rawX = Math.round(startPos.x + dx);
        const isPlanReroute =
          node.type === NODE_TYPES.REROUTE.id && node.planReroute;
        node.vNode.planDragPos = {
          x: isPlanReroute ? rawX : snapPlanXToDate(rawX).x,
          y: Math.round(startPos.y + dy),
        };
        node.vNode.applyPosition(true);
        core.store.emit(EVENTS.node.moving, node);
      });
      this.updateLinkInsertCandidate(e);
      return;
    }

    const rootNodesToMove = new Set<LNode>();
    this.selectManager.selectedNodes.forEach((node) => {
      if (!isShift) {
        let p = node.list.parentNode;
        let hasSelectedAncestor = false;
        while (p) {
          if (this.selectManager.selectedNodes.has(p)) {
            hasSelectedAncestor = true;
            break;
          }
          p = p.list.parentNode;
        }
        if (hasSelectedAncestor) return;
      }
      rootNodesToMove.add(node);
    });

    rootNodesToMove.forEach((node) => {
      const startPos = this.startPositions.get(node);
      if (!startPos) return;
      node.x = Tools.getDiskPosition(Math.round(startPos.x + dx));
      node.y = Math.round(startPos.y + dy);

      const hasMovingChildren = Boolean(node.list.children?.size && !isShift);
      node.vNode?.applyPosition(hasMovingChildren);
      core.store.emit(EVENTS.node.moving, node);

      if (hasMovingChildren) {
        node.list.setPositionForChildren(undefined, 0, 0, true, true);
      }
    });

    DropSlotService.getInstance().update(
      this.selectManager.selectedNodes,
      isShift,
    );

    this.updateLinkInsertCandidate(e);
  }

  updateInsertCandidateForNode(
    node: LNode | undefined,
    isAlt: boolean,
  ): ILinkKey | null {
    return updateSingleNodeLinkInsertCandidate(node, isAlt);
  }

  updateDragLinkPreview(
    nodes: Iterable<LNode>,
    isAlt: boolean,
    wasMoving: boolean,
  ): ILinkKey | null {
    return updateDragLinkGesturePreview({ nodes, isAlt, wasMoving });
  }

  clearDragLinkPreview(): void {
    clearDragLinkGesturePreview();
  }

  applyDropLinkGesture(params: {
    movedNodes: LNode[];
    isAlt: boolean;
    wasMoving: boolean;
    pendingInsert: ILinkKey | null;
  }): Command[] {
    return applyDropLinkGesture(params);
  }

  private updateLinkInsertCandidate(
    e?: PointerEvent,
    altOverride?: boolean,
  ): void {
    const isAlt =
      altOverride ?? Boolean(e?.altKey || core.mode.mouseStatus.alt);
    this.insertCandidate = updateDragLinkGesturePreview({
      nodes: this.selectManager.selectedNodes,
      isAlt,
      wasMoving: core.mode.wasMoving,
    });
  }

  private renderMove = () => {
    this.rafId = null;
    if (!this.active || !this.lastPointerEvent) return;
    this.applyMove(this.lastPointerEvent);
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.active) return;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.lastPointerEvent) {
      const lastEvent = this.lastPointerEvent;
      this.lastPointerEvent = null;
      this.applyMove(lastEvent);
    }

    Tools.stopEvent(e);
    DropSlotService.getInstance().hideIndicator();

    const planMode = Boolean(core.mode?.planMode);
    const movedList: LNode[] = [];
    this.startPositions.forEach((startPos, node) => {
      node.vNode?.body.classList.remove("is-dragging");
      if (planMode) {
        const finalPos = node.vNode?.planDragPos ?? startPos;
        if (node.vNode) {
          node.vNode.planDragPos = null;
        }
        if (node.type === NODE_TYPES.REROUTE.id && node.planReroute) {
          node.x = Math.round(finalPos.x);
          node.setPlanY(Math.round(finalPos.y), true);
          node.save();
        } else {
          const snapped = snapPlanXToDate(finalPos.x);
          node.setPlanCoords(snapped.date, Math.round(finalPos.y), true);
        }
        node.vNode?.applyPosition();
      } else {
        node.moveTo({ x: node.x, y: node.y });
      }
      core.store.emit(EVENTS.node.moved, node);
      node.vNode?.onStop();
      movedList.push(node);
    });
    this.startPositions.clear();

    const wasMoving = core.mode.wasMoving;
    const isAlt = Boolean(e.altKey || core.mode.mouseStatus.alt);
    const pendingInsert = this.insertCandidate;
    this.insertCandidate = null;
    clearDragLinkGesturePreview();

    this.active = false;
    core.mode.selectMoving = false;
    core.mode.wasMoving = false;
    core.mode.isShiftDrag = false;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("keyup", this.onKeyUp, true);

    if (movedList.length > 0) {
      core.store.emit(EVENTS.node.selectedMoved, movedList);
    }
    const moveCmd = commitMoveHistoryTransaction(movedList, false);

    const extraCommands = applyDropLinkGesture({
      movedNodes: movedList,
      isAlt,
      wasMoving,
      pendingInsert,
    });

    const createdNodes = this.createdNodesForTransaction;
    this.createdNodesForTransaction = null;
    if (createdNodes && createdNodes.length > 0) {
      core.history.push({
        execute: () => {
          createdNodes.forEach((node) =>
            core.nodeManager.restoreNodeFromTrash(node),
          );
          moveCmd?.execute();
          extraCommands.forEach((cmd) => cmd.execute());
        },
        undo: () => {
          for (let i = extraCommands.length - 1; i >= 0; i--) {
            extraCommands[i]!.undo();
          }
          moveCmd?.undo();
          createdNodes.forEach((node) =>
            core.nodeManager.putNodeInTrash(node),
          );
        },
      });
    } else if (extraCommands.length > 0) {
      const batch = moveCmd
        ? new BatchCommand([moveCmd, ...extraCommands])
        : new BatchCommand(extraCommands);
      core.history.push(batch);
    } else if (moveCmd) {
      core.history.push(moveCmd);
    }
  };

  cancel() {
    if (!this.active) return;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.lastPointerEvent = null;
    this.insertCandidate = null;
    clearDragLinkGesturePreview();
    DropSlotService.getInstance().hideIndicator();
    const planMode = Boolean(core.mode?.planMode);
    const affectedParents = new Set<LNode>();
    this.startPositions.forEach((startPos, node) => {
      node.vNode?.body.classList.remove("is-dragging");
      if (planMode) {
        if (node.vNode) {
          node.vNode.planDragPos = null;
        }
        node.vNode?.applyPosition(false);
        node.vNode?.onStop();
        return;
      }
      node.x = startPos.x;
      node.y = startPos.y;
      node.vNode?.applyPosition(false);
      node.vNode?.onStop();
      const parent = node.list.mainParent || node.list.parentNode;
      if (parent) affectedParents.add(parent);
    });
    affectedParents.forEach((p) => {
      p.list.setPositionForChildren();
      p.vNode?.renderSVG();
    });
    this.startPositions.clear();
    cancelMoveHistoryTransaction();

    if (this.createdNodesForTransaction) {
      this.createdNodesForTransaction.forEach((node) =>
        core.nodeManager.putNodeInTrash(node),
      );
      this.createdNodesForTransaction = null;
    }

    this.active = false;
    core.mode.selectMoving = false;
    core.mode.wasMoving = false;
    core.mode.isShiftDrag = false;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("keyup", this.onKeyUp, true);
  }
}
