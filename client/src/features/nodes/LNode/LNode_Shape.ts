import { LNode } from "./LNode";
import VShape from "../VNode/VShape";
import { DEFAULT_SHAPE_ID } from "../shapeCatalog";

export class LNode_Shape extends LNode {
  constructor() {
    super();
    this.exData = { shape: DEFAULT_SHAPE_ID };
  }

  override getVNodeType() {
    return VShape;
  }

  override turnOn_EditTitleMode(): void {}

  override turnOff_EditTitleMode(): void {}

  getShapeId(): string {
    return this.exData?.shape || DEFAULT_SHAPE_ID;
  }

  setShape(shapeId: string): void {
    if (!this.exData) {
      this.exData = {};
    }
    if (this.exData.shape === shapeId) return;
    this.exData.shape = shapeId;
    this.vNode?.render(false);
    this.save();
  }
}
