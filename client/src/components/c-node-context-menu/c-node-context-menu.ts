import { CPopup } from "@/components/c-popup/c-popup";
import "./c-node-context-menu.scss";
import html from "./c-node-context-menu.html?raw";
import type { LNode } from "@/features/nodes/LNode/LNode";
import type { LNode_OutProxy } from "@/features/nodes/LNode/LNode_OutProxy";
import Tools from "@/features/core/Tools";
import { router } from "@/router";
import { openNodeRevisionsModal } from "@/components/c-node-revisions-modal";

export class CNodeContextMenu extends CPopup {
  targetNode: LNode | null = null;

  connectedCallback() {
    super.connectedCallback();
    this.classList.add("c-node-context-menu");
    if (!this.querySelector(".c-node-context-menu-list")) {
      this.innerHTML = html;
      this.listen(this, "pointerdown", (e) => e.stopPropagation());
      this.querySelector(".action-copy-id")?.addEventListener("click", () => {
        this.copyNodeId();
      });
      this.querySelector(".action-history")?.addEventListener("click", () => {
        this.openHistory();
      });
    }
  }

  show(node: LNode, x: number, y: number) {
    this.targetNode = node;
    this.renderMenuItems();
    this.open({ x, y });
  }

  private renderMenuItems() {
    if (this.targetNode?.isLockedInOutFrame) {
      const proxy = this.targetNode as LNode_OutProxy;
      this.innerHTML = `
        <div class="c-node-context-menu-list">
          <div class="menu-item action-goto" role="button" tabindex="0">
            <span class="menu-item-text">Перейти к оригиналу</span>
          </div>
          <div class="menu-item action-copy-text" role="button" tabindex="0">
            <span class="menu-item-text">Скопировать текст</span>
          </div>
          <div class="menu-item action-copy-id" role="button" tabindex="0">
            <span class="menu-item-text">id ноды</span>
          </div>
        </div>
      `;
      this.querySelector(".action-goto")?.addEventListener("click", () => {
        if (proxy.targetPageId) {
          const focusId = proxy.remoteNodeId || proxy._id;
          router.navigate(`/desk/${proxy.targetPageId}?focusNode=${focusId}`);
        }
        this.close();
      });
      this.querySelector(".action-copy-text")?.addEventListener("click", async () => {
        if (proxy.title && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(proxy.title).catch(() => {});
        }
        this.close();
      });
      this.querySelector(".action-copy-id")?.addEventListener("click", () => {
        this.copyNodeId();
      });
      this.querySelector(".action-history")?.addEventListener("click", () => {
        this.openHistory();
      });
    } else {
      this.innerHTML = html;
      this.querySelector(".action-copy-id")?.addEventListener("click", () => {
        this.copyNodeId();
      });
      this.querySelector(".action-history")?.addEventListener("click", () => {
        this.openHistory();
      });
    }
  }

  private openHistory() {
    const node = this.targetNode;
    this.close();
    if (node) {
      openNodeRevisionsModal(node);
    }
  }

  private async copyNodeId() {
    if (!this.targetNode) {
      this.close();
      return;
    }
    const node = this.targetNode;
    if (!node._id) {
      node._id = Tools.generateObjectId();
    }
    const id = node._id || (node.lID !== undefined ? String(node.lID) : "");
    if (id) {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(id).catch(() => {});
      } else if (typeof document !== "undefined") {
        const textarea = document.createElement("textarea");
        textarea.value = id;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        try {
          document.execCommand("copy");
        } finally {
          textarea.remove();
        }
      }
    }
    this.close();
  }
}

if (!customElements.get("c-node-context-menu")) {
  customElements.define("c-node-context-menu", CNodeContextMenu);
}
