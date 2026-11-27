import { LNode_TextEdit } from "./LNode_TextEdit";
import { escapeHtml } from "@/features/core/escapeHtml";
import Tools from "@/features/core/Tools";
import { router } from "@/router";
import VTextEdit from "../VNode/VTextEdit";
import VTextEditClone from "../VNode/VTextEditClone";

export class LNode_OutProxy extends LNode_TextEdit {
  targetPageId?: string | undefined;
  remoteNodeId?: string | undefined;
  cloneSourceId?: string | null | undefined;

  constructor() {
    super();
    this.isLockedInOutFrame = true;
  }

  override getVNodeType() {
    return this.cloneSourceId ? VTextEditClone : VTextEdit;
  }

  override save(): void {
    // no-op: read-only virtual proxy never persists
  }

  override turnOn_EditTitleMode(): void {
    // no-op: virtual proxy title is read-only
  }

  override turnOff_EditTitleMode(): void {
    // no-op
  }

  override hide(withChildren: boolean = true, _isSelf: boolean = true): void {
    this.hidden = true;
    this.vNode?.hide();
    if (withChildren && this.list.children?.size) {
      this.list.children.forEach((child) => child.hide(true, false));
    }
  }

  override show(withChildren: boolean = true, _isSelf: boolean = true): void {
    this.hidden = false;
    this.vNode?.show();
    if (withChildren && this.list.children?.size && this.list.isListOpen) {
      this.list.children.forEach((child) => child.show(true, false));
    }
  }

  setLineOfParentsTitle(): void {
    const vNode = this.vNode as VTextEditClone | undefined;
    if (!vNode || !vNode.elLineOfParentsTitle) return;
    vNode.elLineOfParentsTitle.innerHTML = "";

    if (this.outAncestors && this.outAncestors.length > 0) {
      vNode.elLineOfParentsTitle.innerHTML = this.outAncestors
        .map((s: string) => `<span class="out-ancestor-link">${escapeHtml(s)}</span>`)
        .join("");

      vNode.elLineOfParentsTitle.querySelectorAll(".out-ancestor-link").forEach((el) => {
        el.addEventListener("click", (e) => {
          Tools.stopEvent(e);
          if (this.targetPageId) {
            const focusId = this.remoteNodeId || this._id;
            router.navigate(`/desk/${this.targetPageId}?focusNode=${focusId}`);
          }
        });
      });
    }
  }
}
