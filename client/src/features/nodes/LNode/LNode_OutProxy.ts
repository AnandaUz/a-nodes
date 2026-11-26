import { LNode_TextEdit } from "./LNode_TextEdit";
import { escapeHtml } from "@/features/core/escapeHtml";
import Tools from "@/features/core/Tools";
import api from "@/features/core/api";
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

  ensureCheckbox(): void {
    if (this.isOutGroupHeader) return;
    const vNode = this.vNode as VTextEdit | undefined;
    if (!vNode?.body) return;
    if (vNode.body.querySelector(".el-out-checkbox")) return;

    const cb = document.createElement("div");
    cb.className = "el-out-checkbox";
    cb.title = "Отметить выполненным";
    cb.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      Tools.stopEvent(e);
    });
    cb.addEventListener("click", async (e) => {
      Tools.stopEvent(e);
      const targetId = this.remoteNodeId || this._id;
      if (!targetId) return;

      vNode.body.classList.toggle("is-done", true);
      try {
        await api.toggleNodeOk(targetId);
      } catch (err) {
        vNode.body.classList.toggle("is-done", false);
        console.error("[OutProxy toggleOk Error]:", err);
      }
    });

    const titleEl = vNode.titleEl;
    if (titleEl && titleEl.parentNode) {
      titleEl.parentNode.insertBefore(cb, titleEl);
    } else {
      vNode.body.prepend(cb);
    }
  }
}
