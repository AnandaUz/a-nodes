import { LNode } from "./LNode";
import { core } from "@/features/core/core";
import { createTitleHistoryCommand } from "@/features/core/commands/historyCommands";
import VTextEdit from "../VNode/VTextEdit";
import { TextEditStateMachine } from "../textEditState";
import {
  cacheNodeBodyIfLarge,
  ensureNodeBodyLoaded,
} from "../nodeBodyLoader";
import { isNodeBodyOverThreshold } from "@shared/utils/nodeBody";


import TFrame from "./TFrame";
import type { LNode_TEClone } from "./LNode_TEClone";

export class LNode_TextEdit extends LNode {
  isEditMode: boolean = false;
  /** Конечный автомат редактирования: idle → editing → committing → idle. `isEditMode` — его производное. */
  readonly editState = new TextEditStateMachine((phase) => {
    this.isEditMode = phase === "editing";
  });
  isCreatedByEnter: boolean = false;
  declare vNode?: VTextEdit;

  frame = new TFrame(this);

  get isFrameIn(): boolean {
    return this.frame.isFrameIn;
  }
  set isFrameIn(v: boolean) {
    this.frame.isFrameIn = v;
  }

  get isFrameOut(): boolean {
    return this.frame.isFrameOut;
  }
  set isFrameOut(v: boolean) {
    this.frame.isFrameOut = v;
  }
  getVNodeType() {
    return VTextEdit;
  }
  turnOf_edit_byEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      this.turnOff_EditTitleMode();
    }
  };

  refresh() {
    // this.vNode?.render();
    if (this.clones.nodes.size > 0) {
      const visited = new Set<LNode>([this]);
      const refreshCloneBreadcrumbs = (node: LNode) => {
        node.clones.nodes.forEach((cl) => {
          if (visited.has(cl)) return;
          visited.add(cl);
          (cl as LNode_TEClone).setLineOfParentsTitle?.();
          refreshCloneBreadcrumbs(cl);
        });
      };
      refreshCloneBreadcrumbs(this);
    }
    this.list.children?.forEach((childNode) => {
      childNode.refresh();
    });
  }
  startTitle: string | undefined;

  turnOn_EditTitleMode() {
    if (core.mode.selectedVNodeCount > 1) {
      return;
    }
    this.startTitle = this.title;
    const sourceNode = this.clones?.sourceNode as LNode_TextEdit | undefined;
    if (sourceNode && sourceNode !== this) {
      sourceNode.startTitle = sourceNode.title;
    }
    core.mode.textEditing = true; // = DESK_MODE.TEXT_EDIT
    core.mode.textNode = true;
    this.editState.transition("editing");
    // this.title = this.title; //так надо
    // this.elMove.turnOff()
    const vNode = this.vNode as VTextEdit;
    if (vNode) {
      vNode.body.classList.add("is-editing");
      vNode.titleEl.contentEditable = "true";
      vNode.titleEl.focus();
      document.addEventListener("keydown", this.turnOf_edit_byEsc);
    }
    if (this.hasBody && !this.isBodyLoaded) {
      const initialTitleAtEditStart = this.startTitle;
      void ensureNodeBodyLoaded(this).then((fullText) => {
        if (
          fullText !== undefined &&
          this.isEditMode &&
          this.title === initialTitleAtEditStart
        ) {
          this.startTitle = fullText;
          if (this.vNode) {
            (this.vNode as VTextEdit).titleEl.innerText = fullText;
          }
        }
      });
    }
  }
  turnOff_EditTitleMode() {
    if (!this.editState.transition("committing")) return;
    try {
      this.commitTitleEdit();
    } finally {
      this.editState.transition("idle");
    }
  }

  protected commitTitleEdit() {
    core.mode.textEditing = false;
    core.mode.textNode = false;
    document.removeEventListener("keydown", this.turnOf_edit_byEsc);

    const text = (this.title || "").trim();
    if (!text) {
      this.isCreatedByEnter = false;
      this.pendingRemoteUpdate = undefined;
      if (this.isLockedInOutFrame) {
        this.title = this.startTitle ?? "";
        const lockedVNode = this.vNode as VTextEdit | undefined;
        if (lockedVNode) {
          lockedVNode.body.classList.remove("is-editing");
          lockedVNode.titleEl.contentEditable = "false";
          lockedVNode.render(true);
        }
        this.startTitle = undefined;
        return;
      }
      core.nodeManager.hardDeleteNode(this);
      return;
    }
    this.isCreatedByEnter = false;

    const vNode = this.vNode as VTextEdit;
    if (vNode) {
      vNode.body.classList.remove("is-editing");
      vNode.titleEl.contentEditable = "false";
      const oldH = vNode.height;
      const oldW = vNode.width;
      vNode.render(false);
      vNode.refreshBodyRect();
      if (oldH !== vNode.height || oldW !== vNode.width) {
        const main = this.list.mainParent;
        if (main && (this.list.parentNode || this.list.children?.size)) {
          if (oldH !== vNode.height) {
            main.list.setPositionForChildren();
          } else {
            main.list.invalidateRectCache();
          }
          main.vNode?.renderSVG();
        }
      }
    }
    this.hasBody = isNodeBodyOverThreshold(this.title ?? "");
    this.isBodyLoaded = true;
    void cacheNodeBodyIfLarge(this._id, this.title, this.v);
    this.save();

    const oldTitle = this.startTitle;
    const newTitle = this.title;
    if (oldTitle !== undefined && oldTitle !== newTitle && core.history) {
      core.history.push(
        createTitleHistoryCommand(this, oldTitle, newTitle ?? ""),
      );
    }
    this.startTitle = undefined;
  }

  setTitleText(
    v: string | undefined,
    putInInnerHTML = false,
    initFromClone: any = null,
  ) {
    const vNode = this.vNode;
    if (vNode) {
      if (putInInnerHTML) vNode.titleEl.innerText = v || "";

      const startH = vNode.height;
      const startW = vNode.width;
      vNode.refreshBodyRect();
      const endH = vNode.height;

      if (startH !== endH || startW !== vNode.width) {
        const main = this.list.mainParent;
        if (main && (this.list.parentNode || this.list.children?.size)) {
          if (startH !== endH) main.list.setPositionForChildren();
          else main.list.invalidateRectCache();
          main.vNode?.renderSVG();
        }
      }
    }

    if (this.clones.nodes.size > 0) {
      this.clones.nodes.forEach((subNode) => {
        const f = subNode !== initFromClone;

        (subNode as LNode_TextEdit).setTitleText(v, f, initFromClone);
      });
    }
  }
  select() {
    super.select();
    this.selectPost();
  }
  selectPost() {
    if (this.clones.nodes.size > 0) {
      this.clones.doForAll((node) => (node as LNode_TEClone).highlight());
    }
  }
  unselect() {
    super.unselect();
    if (this.clones.nodes.size > 0)
      this.clones.doForAll((node) => (node as LNode_TEClone).unhighlight());
  }
  highlight() {
    this.vNode?.highlight?.();
  }
  unhighlight() {
    this.vNode?.unhighlight?.();
  }
  onInput() {
    const vNode = this.vNode as VTextEdit;
    if (!vNode) return;

    const rawText = vNode.titleEl.innerText;
    this.title = rawText.trim() === "" ? "" : rawText;
    this.setTitleText(this.title);
    if (this.title?.trim()) {
      this.hasBody = isNodeBodyOverThreshold(this.title ?? "");
    this.isBodyLoaded = true;
    void cacheNodeBodyIfLarge(this._id, this.title, this.v);
    this.save();
    }
  }
  moveTo(
    position: { x: number | undefined; y: number | undefined },
    save = true,
  ) {
    super.moveTo(position, save);
    if (!this.vNode) {
      this.frame.redrawPaths();
    }
  }
  onPointerMove() {
    this.frame.redrawPaths();
  }
}
