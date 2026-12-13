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
  createDetachNodesLinksCommand,
  createSplitLinkCommands,
} from "../commands/linkCommands";
import { hitTestRectToBezier } from "@/features/links/linkGeometry";
import { getNodeBodyRect } from "@/features/links/LinksRenderer";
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
    core.mode.selectMoving = true;

    if (e) {
      this.lastPointerEvent = e;
      this.applyMove(e);
    }
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active || e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    this.cancel();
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
        node.vNode.planDragPos = {
          x: Math.round(startPos.x + dx),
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

  private updateLinkInsertCandidate(e: PointerEvent): void {
    const renderer = core.linksRenderer;
    const linksManager = core.links;
    if (!renderer || !linksManager) {
      this.insertCandidate = null;
      return;
    }

    const isAlt = Boolean(e.altKey || core.mode.mouseStatus.alt);
    if (isAlt || this.selectManager.selectedNodes.size !== 1) {
      this.insertCandidate = null;
      renderer.setInsertCandidate(null);
      return;
    }

    const node = this.selectManager.selectedNodes.values().next().value as
      | LNode
      | undefined;
    if (!node || node.links.items.length > 0) {
      this.insertCandidate = null;
      renderer.setInsertCandidate(null);
      return;
    }
    if (node.lID && linksManager.getIncoming(node.lID).length > 0) {
      this.insertCandidate = null;
      renderer.setInsertCandidate(null);
      return;
    }

    const rect = getNodeBodyRect(node);
    let best: ILinkKey | null = null;
    let bestRectDistSq = Infinity;
    let bestCenterDistSq = Infinity;

    for (const item of renderer.getRenderedLinks()) {
      if (
        node.lID &&
        (item.sourceLID === node.lID || item.targetLID === node.lID)
      ) {
        continue;
      }
      const res = hitTestRectToBezier(rect, item.curve, 6);
      if (!res.hit) continue;
      if (
        res.distSqToRect < bestRectDistSq ||
        (res.distSqToRect === bestRectDistSq &&
          res.distSqToCenter < bestCenterDistSq)
      ) {
        bestRectDistSq = res.distSqToRect;
        bestCenterDistSq = res.distSqToCenter;
        best = { sourceLID: item.sourceLID, index: item.index };
      }
    }

    this.insertCandidate = best;
    renderer.setInsertCandidate(best);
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
    core.linksRenderer?.setInsertCandidate(null);

    this.active = false;
    core.mode.selectMoving = false;
    core.mode.wasMoving = false;
    core.mode.isShiftDrag = false;
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown, true);

    if (movedList.length > 0) {
      core.store.emit(EVENTS.node.selectedMoved, movedList);
    }
    const moveCmd = commitMoveHistoryTransaction(movedList, false);

    const extraCommands: Command[] = [];
    if (isAlt && wasMoving && movedList.length > 0) {
      const detachCmd = createDetachNodesLinksCommand(movedList);
      if (detachCmd) {
        detachCmd.execute();
        extraCommands.push(detachCmd);
      }
    } else if (pendingInsert && movedList.length === 1) {
      const middleNode = movedList[0]!;
      const sourceNode = core.nodeManager?.getNodeByLID(pendingInsert.sourceLID);
      const targetLink = sourceNode?.links.items[pendingInsert.index];
      if (targetLink) {
        const splitCmds = createSplitLinkCommands(
          {
            sourceLID: pendingInsert.sourceLID,
            index: pendingInsert.index,
            link: targetLink,
          },
          middleNode,
        );
        if (splitCmds.length > 0) {
          for (const cmd of splitCmds) {
            cmd.execute();
          }
          extraCommands.push(...splitCmds);
        }
      }
    }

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
    core.linksRenderer?.setInsertCandidate(null);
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
  }
}
