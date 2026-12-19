import { core } from "@/features/core/core";
import { OptionsBlock } from "./MenuControls";
import { SHAPE_PRESETS, DEFAULT_SHAPE_ID } from "@/features/nodes/shapeCatalog";
import { isShapeNode } from "@/features/nodes/nodeGuards";
import type { LNode } from "@/features/nodes/LNode/LNode";

export class ShapeSection {
  block: OptionsBlock;
  private listEl: HTMLElement;
  private buttons = new Map<string, HTMLButtonElement>();

  constructor(container: HTMLElement) {
    const shapeBlock = container.querySelector(".shape-block") as HTMLElement;
    this.block = new OptionsBlock(shapeBlock);
    this.listEl = shapeBlock.querySelector(".shape-variants") as HTMLElement;

    for (const preset of SHAPE_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "shape-variant-btn";
      btn.title = preset.label;
      btn.dataset.shape = preset.id;
      btn.innerHTML = preset.svg;
      btn.addEventListener("click", () => {
        const selected = Array.from(core.selectManager.selectedNodes.values());
        for (const node of selected) {
          if (isShapeNode(node)) {
            node.setShape(preset.id);
          }
        }
        this.setActive(preset.id);
      });
      this.listEl.appendChild(btn);
      this.buttons.set(preset.id, btn);
    }

    this.block.setRender(() => {
      this.render();
    });
  }

  private setActive(shapeId: string): void {
    for (const [id, btn] of this.buttons) {
      btn.classList.toggle("active", id === shapeId);
    }
  }

  render(targetNode?: LNode): void {
    const node =
      targetNode ?? core.selectManager.selectedNodes.values().next().value;
    if (!isShapeNode(node)) {
      this.block.hide();
      return;
    }
    this.block.show();
    this.setActive(node.getShapeId() || DEFAULT_SHAPE_ID);
  }

  hide(): void {
    this.block.hide();
  }
}
