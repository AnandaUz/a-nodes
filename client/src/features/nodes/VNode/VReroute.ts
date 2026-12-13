import { VNode } from "./VNode";

export const REROUTE_SIZE = 16;

export default class VReroute extends VNode {
  override bodyInit(): void {
    this.body.classList.add("vNode-reroute");
    this.width = REROUTE_SIZE;
    this.height = REROUTE_SIZE;
  }

  override refreshIndicators(): void {}

  override renderSVG(): void {}

  override render(measure = true): void {
    if (this.hidden) return;
    this.syncDataAttrs();
    if (measure) {
      this.refreshBodyRect();
    }
    if (!this.width) this.width = REROUTE_SIZE;
    if (!this.height) this.height = REROUTE_SIZE;
  }
}
