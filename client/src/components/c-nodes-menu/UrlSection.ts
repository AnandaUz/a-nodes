import { core } from "@/features/core/core";
import { OptionsBlock } from "./MenuControls";
import type { LNode } from "@/features/nodes/LNode/LNode";

export class UrlSection {
  block: OptionsBlock;

  constructor(container: HTMLElement) {
    const urlBlock = container.querySelector(".url-block") as HTMLElement;
    this.block = new OptionsBlock(urlBlock);

    const url = container.querySelector(".url") as HTMLDivElement;
    let activeNodes: LNode[] = [];
    let initialUrlValue = "";

    this.block.setRender(() => {
      let isVisible = true;
      let urlValue: string = "-";

      core.selectManager.selectedNodes.forEach((node) => {
        if (!node.vNode) {
          isVisible = false;
        } else {
          const u = node.exData?.url ?? "";
          if (urlValue === "-") {
            urlValue = u;
          } else if (urlValue !== u) {
            urlValue = "--";
          }
        }
      });

      if (isVisible && core.selectManager.selectedNodes.size > 0) {
        this.block.show();
        if (document.activeElement !== url) {
          url.textContent = urlValue !== "--" && urlValue !== "-" ? urlValue : "";
          initialUrlValue = url.textContent;
        }
      } else {
        this.block.hide();
      }
    });

    url.addEventListener("paste", (e: ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      document.execCommand("insertText", false, text);
    });

    url.addEventListener("focus", () => {
      core.mode.textEditing = true;
      activeNodes = Array.from(core.selectManager.selectedNodes.values());
      initialUrlValue = url.textContent || "";
    });

    url.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        url.blur();
      }
    });

    url.addEventListener("blur", () => {
      core.mode.textEditing = false;
      const targetNodes =
        activeNodes.length > 0
          ? activeNodes
          : Array.from(core.selectManager.selectedNodes.values());
      const rawText = (url.textContent || "").trim();

      if (initialUrlValue === "" && rawText === "" && targetNodes.length > 1) {
        activeNodes = [];
        return;
      }

      let safeUrl = rawText;
      if (safeUrl) {
        const lower = safeUrl.toLowerCase();
        if (
          lower.startsWith("javascript:") ||
          lower.startsWith("data:") ||
          lower.startsWith("vbscript:")
        ) {
          safeUrl = "";
        }
      }

      for (const node of targetNodes) {
        if (!node.exData) node.exData = {};
        if (node.exData.url !== safeUrl) {
          node.exData.url = safeUrl;
          node.save();
        }
      }
      activeNodes = [];
    });
  }

  render() {
    this.block.render();
  }

  hide() {
    this.block.hide();
  }
}
