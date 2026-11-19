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

    this.block.setRender(() => {
      let isVisible = true;
      let urlValue: string = "-";

      core.selectManager.selectedNodes.forEach((node) => {
        if (!node.vNode) {
          isVisible = false;
        } else {
          if (urlValue === "-") {
            urlValue = node.exData?.url || "";
          } else if (urlValue !== node.exData?.url) {
            urlValue = "--";
          }
        }
      });

      if (isVisible) {
        this.block.show();
        if (document.activeElement !== url) {
          url.textContent = urlValue !== "--" ? urlValue : "";
        }
      } else {
        this.block.hide();
      }
    });

    url.addEventListener("focus", () => {
      core.mode.textEditing = true;
      activeNodes = Array.from(core.selectManager.selectedNodes.values());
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
        core.selectManager.selectedNodes.size > 0
          ? Array.from(core.selectManager.selectedNodes.values())
          : activeNodes;
      for (const node of targetNodes) {
        if (!node.exData) node.exData = {};
        node.exData.url = url.textContent || "";
        node.save();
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
