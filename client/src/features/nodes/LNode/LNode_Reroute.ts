import { LNode } from "./LNode";
import VReroute from "../VNode/VReroute";

export class LNode_Reroute extends LNode {
  override getVNodeType() {
    return VReroute;
  }

  override turnOn_EditTitleMode(): void {}

  override turnOff_EditTitleMode(): void {}
}
