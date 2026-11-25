import { CPopup } from "@/components/c-popup/c-popup";
import "./c-node-context-menu.scss";
import html from "./c-node-context-menu.html?raw";
import type { LNode } from "@/features/nodes/LNode/LNode";
import Tools from "@/features/core/Tools";

export class CNodeContextMenu extends CPopup {
  targetNode: LNode | null = null;
  private copyIdBtn: HTMLElement | null = null;

  connectedCallback() {
    super.connectedCallback();
    this.classList.add("c-node-context-menu");
    if (!this.copyIdBtn) {
      this.innerHTML = html;
      this.listen(this, "pointerdown", (e) => e.stopPropagation());
      this.copyIdBtn = this.querySelector(".action-copy-id");
      this.copyIdBtn?.addEventListener("click", () => {
        this.copyNodeId();
      });
    }
  }

  show(node: LNode, x: number, y: number) {
    this.targetNode = node;
    this.open({ x, y });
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
