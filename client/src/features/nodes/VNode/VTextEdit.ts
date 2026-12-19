import Tools from "@/features/core/Tools";
import { core } from "@/features/core/core";
import { applyPendingRemoteUpdate } from "../nodeSnapshotDiff";
import { escapeHtml } from "@/features/core/escapeHtml";
import type { LNode_TextEdit } from "../LNode/LNode_TextEdit";
import {
  mapOutAncestorsToBreadcrumbs,
  renderLineOfParentsTitle,
} from "./lineOfParentsTitle";
import { buildPlanListAncestorBreadcrumbs } from "@/features/desk/planVisibility";
import { NODE_TYPES } from "../node-registry";
import { VNode } from "./VNode";
import type { LNode } from "../LNode/LNode";
import { setCaretFromPoint } from "./textEditSelection";
import { ensureNodeBodyLoaded } from "../nodeBodyLoader";
import {
  addFramePowerBtn,
  removeFramePowerBtn,
  removeFramePowerBtnFor,
  removePowerIndicators,
  setBtnToActive,
  setRating,
  turnOff_frameMode,
  turnOn_frameMode,
} from "./textEditFrameControls";
import {
  refreshListBtns,
  toggleHiddenOpen,
  toggleListOpen,
} from "./textEditListVisibility";

export default class VTextEdit extends VNode {
  titleEl!: HTMLInputElement;
  isFrameMode: boolean = false;
  elListBtns?: HTMLElement | null;
  btnOpen?: HTMLElement | null;
  btnHidden?: HTMLElement | null;
  dividerEl: HTMLElement | null = null;

  constructor(node: LNode, container: HTMLElement) {
    super(node, container);
    this.body.classList.add("text-edit");
  }

  init(): void {
    super.init();
    this.titleEl = this.body.querySelector(".el-title") as HTMLInputElement;
    this.titleEl.addEventListener("touchstart", (e) => {
      e.stopPropagation();
    });
    this.titleEl.addEventListener("paste", (e: ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      document.execCommand("insertText", false, text);
    });
    this.titleEl.addEventListener("input", () => {
      (this.node as LNode_TextEdit).onInput();
    });

    this.titleEl.addEventListener("focus", () => {
      if (this.node.hasBody && !this.node.isBodyLoaded) {
        void ensureNodeBodyLoaded(this.node).then(() => {
          if (!(this.node as LNode_TextEdit).isEditMode) {
            this.render(true);
          }
        });
      }
    });

    this.titleEl.addEventListener("blur", () => {
      const textNode = this.node as LNode_TextEdit;
      if (textNode.isEditMode) {
        textNode.turnOff_EditTitleMode();
      } else if (this.node.pendingRemoteUpdate && core.nodeManager) {
        applyPendingRemoteUpdate(this.node, core.nodeManager, {
          preserveTitle: Boolean(this.node.title),
        });
      }
    });
  }

  ensureListBtns(): void {
    if (this.elListBtns) return;

    const el = document.createElement("div");
    el.className = "el-list-btns";
    el.innerHTML = `            
      <div class="bt btn-open" title="Показать/скрыть список"></div>
      <div class="bt btn-hidden" title="Спрятанные ноды"></div>             
    `;

    this.btnOpen = el.querySelector(".btn-open");
    this.btnHidden = el.querySelector(".btn-hidden");

    this.btnOpen?.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      Tools.stopEvent(e);
      this.toggleListOpen();
    });
    this.btnHidden?.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      Tools.stopEvent(e);
      this.toggleHiddenOpen();
    });

    this.body.appendChild(el);
    this.elListBtns = el;
  }

  removeListBtns(): void {
    if (!this.elListBtns) return;
    this.elListBtns.remove();
    this.elListBtns = null;
    this.btnOpen = null;
    this.btnHidden = null;
  }

  onDoubleClick(e: PointerEvent): void {
    if (this.node.isOutGroupHeader || this.node.isLockedInOutFrame) return;
    e.preventDefault();
    super.onDoubleClick(e);
    (this.node as LNode_TextEdit).turnOn_EditTitleMode();
    setCaretFromPoint(e.clientX, e.clientY);
  }

  bodyInit() {
    super.bodyInit();
    this.body.innerHTML += `            
            <div class="el-title"></div>                                   
`;
  }

  removePowerIndicators(subFrameLID: number) {
    removePowerIndicators(this, subFrameLID);
  }

  setRating(rating: number, subFrameLID: number) {
    setRating(this, rating, subFrameLID);
  }

  setBtnToActive(subFrameLID: number) {
    setBtnToActive(this, subFrameLID);
  }

  addFramePowerBtn(
    callbackOn: () => void,
    callbackOff: () => void,
    childLID: number,
  ) {
    addFramePowerBtn(this, callbackOn, callbackOff, childLID);
  }

  removeFramePowerBtn() {
    removeFramePowerBtn(this);
  }

  /** удаляет кнопку включения и линию рейтинга для одного подфрейма */
  removeFramePowerBtnFor(subFrameLID: number) {
    removeFramePowerBtnFor(this, subFrameLID);
  }

  turnOn_frameMode() {
    turnOn_frameMode(this);
  }

  turnOff_frameMode() {
    turnOff_frameMode(this);
  }

  set title(v: string | undefined) {
    this.node.title = v || "";
  }

  get title() {
    return this.node.title || "";
  }

  render(measure = true) {
    super.render(false);
    const title = this.title;
    const isEditing = (this.node as LNode_TextEdit).isEditMode;
    if (
      !isEditing &&
      title !== undefined &&
      title !== null
    ) {
      const str = escapeHtml(title).replace(/\n/g, "<br>");
      if (this.titleEl.innerHTML.replace(/<br\s*\/?>/gi, "<br>") !== str) {
        this.titleEl.innerHTML = str;
      }
    }
    this.refreshListBtns();
    const isDivider = Boolean(this.node.isDivider);
    this.body.classList.toggle("is-divider", isDivider);
    if (isDivider) {
      if (!this.dividerEl) {
        this.dividerEl = document.createElement("div");
        this.dividerEl.className = "el-divider";
        this.body.appendChild(this.dividerEl);
      }
    } else if (this.dividerEl) {
      this.dividerEl.remove();
      this.dividerEl = null;
    }
    this.body.classList.toggle("out-group-header", Boolean(this.node.isOutGroupHeader));
    const existingLineEl = this.body.querySelector(
      ".el-lineOfParentsTitle",
    ) as HTMLElement | null;

    if (
      this.node.isLockedInOutFrame &&
      this.node.outAncestors &&
      this.node.outAncestors.length > 0
    ) {
      let lineEl = existingLineEl;
      if (!lineEl) {
        lineEl = document.createElement("div");
        lineEl.className = "el-lineOfParentsTitle";
        this.body.appendChild(lineEl);
      }
      delete lineEl.dataset.planBreadcrumbs;
      renderLineOfParentsTitle(
        lineEl,
        mapOutAncestorsToBreadcrumbs(this.node.outAncestors),
      );
    } else if (
      core.mode?.planMode &&
      this.node.type !== NODE_TYPES.TEXT_EDIT_CLONE.id
    ) {
      const items =
        this.node.isPlanSubtreeNode && this.node.planSubtreeBreadcrumbs?.length
          ? this.node.planSubtreeBreadcrumbs
          : buildPlanListAncestorBreadcrumbs(this.node);
      if (items.length > 0) {
        let lineEl = existingLineEl;
        if (!lineEl) {
          lineEl = document.createElement("div");
          lineEl.className = "el-lineOfParentsTitle";
          this.body.appendChild(lineEl);
        }
        lineEl.dataset.planBreadcrumbs = "1";
        renderLineOfParentsTitle(lineEl, items);
      } else if (existingLineEl?.dataset.planBreadcrumbs === "1") {
        existingLineEl.remove();
      }
    } else if (existingLineEl?.dataset.planBreadcrumbs === "1") {
      existingLineEl.remove();
    }
    (this.node as LNode_TextEdit).frame?.updateIoClasses();
    if (measure) {
      this.refreshBodyRect();
    }
  }

  toggleListOpen() {
    if (this.node.hasBody && !this.node.isBodyLoaded) {
      void ensureNodeBodyLoaded(this.node).then(() => {
        if (!(this.node as LNode_TextEdit).isEditMode) {
          this.render(true);
        }
      });
    }
    toggleListOpen(this);
  }

  toggleHiddenOpen() {
    toggleHiddenOpen(this);
  }

  refreshListBtns() {
    refreshListBtns(this);
  }

  remove(): void {
    if ((this.node as LNode_TextEdit)?.isEditMode) {
      (this.node as LNode_TextEdit).turnOff_EditTitleMode();
    }
    if (this.dividerEl) {
      this.dividerEl.remove();
      this.dividerEl = null;
    }
    this.removeListBtns();
    removeFramePowerBtn(this);
    super.remove();
  }
}
