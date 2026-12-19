import { core, EVENTS } from "@/features/core/core";
import type { VNode } from "@/features/nodes/VNode/VNode";
import TList from "./TList";
import type { ILNode } from "@shared/types/ILNode";
import type { IExData } from "@shared/types/IExData";
import type { IOutFrameData, OutAncestorEntry } from "@shared/types/INodeDB";

import TRepeatMode from "./TRepeatMode";
import TClones from "./TClones";
import TLinks from "./TLinks";
import type TFrame from "./TFrame";

export class LNode implements ILNode {
  private __id: string | undefined = "";
  get _id(): string | undefined {
    return this.__id;
  }
  set _id(v: string | undefined) {
    this.__id = v;
    if (typeof this.vNode?.syncDataAttrs === "function") {
      this.vNode.syncDataAttrs();
    }
  }
  userId: string | undefined;
  pageId: string | undefined;
  inTrash: boolean | undefined;
  lastUpdate: Date | undefined;
  type: number = 0;
  repeatMode = new TRepeatMode(this);
  clones = new TClones(this);
  links = new TLinks(this);
  deadline: string | null = null;
  dayCount: number = 0;
  planY: number = 0;
  planReroute: boolean = false;
  isPlanSubtreeNode?: boolean | undefined;
  planSubtreeBreadcrumbs?: import("../VNode/lineOfParentsTitle").BreadcrumbItem[] | undefined;
  private _title: string | undefined;
  get title(): string | undefined {
    return this._title;
  }
  set title(v: string | undefined) {
    this._title = v;
  }
  get isDivider(): boolean {
    const t = this._title?.trim();
    return t === "-" || t === "---" || t === "—";
  }
  isSelected = false;
  list = new TList(this);
  v?: number | undefined;
  baseV?: number | undefined;
  pendingRestore?: boolean | undefined;
  pendingRemoteUpdate?: import("@shared/types/INodeDB").INodeSnapshot | undefined;
  lastSyncedSnapshot?: import("@shared/types/INodeDB").INodeSnapshot | undefined;
  hasBody?: boolean | undefined;
  isBodyLoaded?: boolean | undefined;

  private _x: number = 0;
  private _y: number = 0;
  get x(): number {
    return this._x;
  }
  set x(v: number) {
    if (this._x === v) return;
    this._x = v;
    this.list?.invalidateRectCache();
  }
  get y(): number {
    return this._y;
  }
  set y(v: number) {
    if (this._y === v) return;
    this._y = v;
    this.list?.invalidateRectCache();
  }

  setRawX(v: number): void {
    this._x = v;
  }
  setRawY(v: number): void {
    this._y = v;
  }
  setRawCoord(x: number, y: number): void {
    this._x = x;
    this._y = y;
  }

  private syncAfterPlanChange(): void {
    if (!core.mode?.planMode) return;
    this.vNode?.syncPlanVisibility?.();
    this.vNode?.applyPosition?.();
    core.nodeManager?.scheduleNodeUpdate(this);
    core.linksRenderer?.scheduleUpdateForNode(this);
    core.viewportCuller?.scheduleUpdate();
  }

  setDeadline(deadline: string | null, save = true): void {
    const normalized =
      typeof deadline === "string" && /^\d{4}-\d{2}-\d{2}$/.test(deadline.trim())
        ? deadline.trim()
        : null;
    if (this.deadline === normalized) return;
    this.deadline = normalized;
    this.vNode?.refreshDeadlineBadge?.();
    this.syncAfterPlanChange();
    if (save) this.save();
  }

  clearDeadline(save = true): void {
    if (this.deadline === null && this.dayCount === 0) return;
    const deadlineChanged = this.deadline !== null;
    const dayCountChanged = this.dayCount !== 0;
    this.deadline = null;
    this.dayCount = 0;
    if (deadlineChanged) {
      this.vNode?.refreshDeadlineBadge?.();
      this.syncAfterPlanChange();
    }
    if (dayCountChanged) {
      this.vNode?.refreshDayCount?.();
    }
    if (save) this.save();
  }

  setDayCount(dayCount: number, save = true): void {
    const next =
      typeof dayCount === "number" && Number.isFinite(dayCount) && dayCount > 0
        ? Math.floor(dayCount)
        : 0;
    if (this.dayCount === next) return;
    this.dayCount = next;
    this.vNode?.refreshDayCount?.();
    if (save) this.save();
  }

  setPlanY(y: number, save = true): void {
    const nextY = Number.isFinite(y) ? Math.round(y) : 0;
    if (this.planY === nextY) return;
    this.planY = nextY;
    this.syncAfterPlanChange();
    if (save) this.save();
  }

  setPlanCoords(deadline: string | null, planY: number, save = true): void {
    const normalized =
      typeof deadline === "string" && /^\d{4}-\d{2}-\d{2}$/.test(deadline.trim())
        ? deadline.trim()
        : null;
    const nextY = Number.isFinite(planY) ? Math.round(planY) : 0;
    if (this.deadline === normalized && this.planY === nextY) return;
    const deadlineChanged = this.deadline !== normalized;
    this.deadline = normalized;
    this.planY = nextY;
    if (deadlineChanged) {
      this.vNode?.refreshDeadlineBadge?.();
    }
    this.syncAfterPlanChange();
    if (save) this.save();
  }

  exData?: IExData | undefined;

  private _lID?: number | undefined;
  get lID(): number | undefined {
    return this._lID;
  }
  set lID(v: number | undefined) {
    this._lID = v;
    if (typeof this.vNode?.syncDataAttrs === "function") {
      this.vNode.syncDataAttrs();
    }
  }
  vNode?: VNode | undefined;
  frame?: TFrame | undefined;
  isEditMode?: boolean | undefined;
  isCreatedByEnter?: boolean | undefined;
  turnOff_EditTitleMode(): void {}
  turnOn_EditTitleMode(): void {}
  checkOutNodesMode(): void {}
  /** поле которое я сохраняю в базе */
  hiddenBD: boolean = false;
  /** поле которое показывает видна нода или нет */
  private _hidden: boolean = false;
  get hidden(): boolean {
    return this._hidden;
  }
  set hidden(v: boolean) {
    if (this._hidden === v) return;
    this._hidden = v;
    this.list?.invalidateRectCache();
  }
  isLockedInOutFrame?: boolean;
  outFrameLID?: number | undefined;
  outFrameTitle?: string | undefined;
  outAncestors?: OutAncestorEntry[] | undefined;
  outOrigParentLID?: number | undefined;
  isOutGroupHeader?: boolean;
  selectedOutLID?: number | undefined;
  outLimit?: number | undefined;
  out?: IOutFrameData[] | null | undefined;

  constructor() {}
  forCompatibility(silent = false): boolean {
    let changed = false;
    // конвертация старой версии repeatMode
    if (this.exData) {
      if (this.exData.repeatMode || this.exData.repeatDay) {
        if (this.exData.repeatDay) {
          this.repeatMode.date = new Date(this.exData.repeatDay);
          this.exData.repeatDay = undefined;
          if (this.inTrash) this.inTrash = false;
          changed = true;
        }
        if (this.exData.repeatMode) {
          this.repeatMode.mode = Number(this.exData.repeatMode);
          this.exData.repeatMode = undefined;
          if (this.inTrash) this.inTrash = false;
          changed = true;
        }
        if (changed && !silent) {
          this.save();
        }
      }
    }
    return changed;
  }
  /** всё что необходимо чтобы обновить ноду */
  refresh() {}
  init() {}
  /** удаляет ноду */
  remove() {
    if (this.list.children?.size) {
      const children = Array.from(this.list.children);
      if (!this.list.isListOpen) {
        this.list.isListOpen = true;
        this.list.children.forEach((c) => {
          if (!c.hiddenBD) {
            c.hidden = false;
            if (!c.vNode && core.nodeRenderer) {
              core.nodeRenderer.createVNode(c);
            } else {
              c.vNode?.show();
            }
          }
        });
        this.list.setPositionForChildren();
      }
      children.forEach((child) => {
        if (!child.inTrash) {
          child.list.clearParent();
          child.vNode?.applyPosition();
          child.vNode?.renderSVG();
        }
      });
    }

    (this as any).frame?.destroyConnections?.();
    this.vNode?.remove?.();
    if (this.list.parentNode) {
      const parentNode = this.list.parentNode;
      parentNode.list.children?.delete(this);
      parentNode.list.invalidateChildrenOrder();
      parentNode.list.invalidateRectCache();
      parentNode.vNode?.refreshListBtns?.();
      const mainParent = this.list.mainParent;
      if (mainParent) {
        mainParent.list.setPositionForChildren();
        mainParent.vNode?.renderSVG();
      }
    }
  }
  hide(withChildren: boolean = true, isSelf: boolean = true) {
    this.hidden = true;
    if (isSelf) {
      this.hiddenBD = true;
      this.save();
    }
    this.vNode?.hide();
    core.selectManager?.unselectNode(this);

    if (withChildren && this.list.children?.size) {
      this.list.children.forEach((child) => {
        child.hide(true, false);
      });
    }

    if (this.list.parentNode) {
      const mainParent = this.list.mainParent;
      if (mainParent) {
        mainParent.list.setPositionForChildren();
        mainParent.vNode?.renderSVG();
      }
      this.list.parentNode.vNode?.refreshListBtns?.();
    } else {
      this.vNode?.renderSVG();
    }
  }
  show(withChildren: boolean = true, isSelf: boolean = true) {
    this.hidden = false;
    if (isSelf) {
      this.hiddenBD = false;
      this.save();
    }
    if (!this.vNode && core.nodeRenderer) {
      core.nodeRenderer.createVNode(this);
    } else {
      this.vNode?.show();
    }

    if (withChildren && this.list.children?.size && this.list.isListOpen) {
      this.list.children.forEach((child) => {
        if (!child.hiddenBD) {
          child.show(true, false);
        }
      });
    }

    if (this.list.parentNode) {
      const mainParent = this.list.mainParent;
      if (mainParent) {
        mainParent.list.setPositionForChildren();
        mainParent.vNode?.renderSVG();
      }
      this.list.parentNode.vNode?.refreshListBtns?.();
    } else {
      this.vNode?.renderSVG();
    }
    this.vNode?.refreshListBtns?.();
  }
  /** возращает тип для VNode */
  getVNodeType(): typeof VNode | undefined {
    return undefined;
  }

  /** возращает прямоугольник в который входит и родитель и все его дети */
  getNodeRect(withChildren = true): DOMRect {
    if (withChildren && this.list._cachedRect) {
      return this.list._cachedRect;
    }
    let x0 = this.x,
      y0 = this.y,
      x1 = this.x + (this.vNode?.width ?? 0),
      y1 = this.y + (this.vNode?.height ?? 0);

    if (withChildren && this.list.children?.size && this.list.isListOpen) {
      for (const child of this.list.children) {
        if (child.hidden) continue;
        const childRect = child.getNodeRect(true);
        x0 = Math.min(x0, childRect.x);
        y0 = Math.min(y0, childRect.y);
        x1 = child.isOutGroupHeader
          ? x1
          : Math.max(x1, childRect.x + childRect.width);
        y1 = Math.max(y1, childRect.y + childRect.height);
      }
    }
    const rect = {
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
    } as DOMRect;
    if (withChildren) {
      this.list._cachedRect = rect;
    }
    return rect;
  }
  /** выделить ноду */
  select() {
    this.isSelected = true;
    this.vNode?.select();
  }
  /** снять выделение с ноды */
  unselect() {
    this.isSelected = false;
    this.vNode?.unselect();
  }
  onPointerMove() {}
  moveTo(
    position: { x: number | undefined; y: number | undefined },
    save = true,
  ) {
    if (position.x !== undefined) this.x = Math.round(position.x);
    if (position.y !== undefined) this.y = Math.round(position.y);
    this.vNode?.applyPosition();
    if (save) this.save();
  }

  save() {
    if (core.nodeManager?.isHydrating) return;
    core.store?.emit(EVENTS.node.updated, this);
  }
}
