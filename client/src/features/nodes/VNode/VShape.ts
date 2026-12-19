import { VNode } from "./VNode";
import { getShapePreset, SHAPE_SIZE } from "../shapeCatalog";

export default class VShape extends VNode {
  private elShapeSvg: HTMLElement | null = null;
  private renderedShapeId: string | null = null;

  override bodyInit(): void {
    this.body.classList.add("vNode-shape");
    this.width = SHAPE_SIZE;
    this.height = SHAPE_SIZE;

    const svgWrap = document.createElement("div");
    svgWrap.className = "el-shape-svg";
    this.body.appendChild(svgWrap);
    this.elShapeSvg = svgWrap;

    this.syncShapeSvg();
  }

  private syncShapeSvg(): void {
    if (!this.elShapeSvg) return;
    const preset = getShapePreset(this.node.exData?.shape);
    if (this.renderedShapeId === preset.id) return;
    this.renderedShapeId = preset.id;
    this.elShapeSvg.innerHTML = preset.svg;
    this.elShapeSvg.dataset.shape = preset.id;
  }

  override render(measure = true): void {
    if (this.hidden) return;
    this.syncShapeSvg();
    this.syncDataAttrs();
    this.refreshIndicators();
    if (measure) {
      this.refreshBodyRect();
    }
    if (!this.width) this.width = SHAPE_SIZE;
    if (!this.height) this.height = SHAPE_SIZE;
  }
}
