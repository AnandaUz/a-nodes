import { core } from "@/features/core/core";

export default class GElement {
  element: SVGElement;

  constructor(targetLayer?: SVGElement) {
    this.element = this.createElement();
    const parent = targetLayer ?? core.desk?.svgLayer?.svg;
    parent?.appendChild(this.element);
  }
  createElement(): SVGElement {
    return document.createElementNS(
      "http://www.w3.org/2000/svg",
      "g",
    ) as SVGElement;
  }
  reDraw() {}
  remove() {
    this.element.remove();
  }
}
