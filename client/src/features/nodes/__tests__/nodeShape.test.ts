import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestNodeEnv, type NodeTestEnv } from "./nodeTestFactory";
import { registerNodeTypeDescriptor, NODE_TYPES } from "../node-registry";
import { LNode_Shape } from "../LNode/LNode_Shape";
import VShape from "../VNode/VShape";
import {
  DEFAULT_SHAPE_ID,
  SHAPE_PRESETS,
  SHAPE_SIZE,
  getShapePreset,
} from "../shapeCatalog";
import { cloneExDataForCopy } from "@shared/types/IExData";
import { toDB, fromDB } from "@shared/types/INodeDB";
import { isShapeNode } from "../nodeGuards";
import { core } from "@/features/core/core";

describe("Шэйпы (LNode_Shape / VShape / shapeCatalog)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    registerNodeTypeDescriptor({
      type: NODE_TYPES.SHAPE.id,
      key: "shape",
      label: "Шэйп",
      shortcut: "4",
      LNodeClass: LNode_Shape,
      VNodeClass: VShape,
      capabilities: { canClone: false, canFrame: false, canList: false },
    });
    env = setupTestNodeEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("каталог содержит 5 уникальных SVG-пресетов с первым вариантом wave", () => {
    expect(SHAPE_PRESETS).toHaveLength(5);
    expect(SHAPE_PRESETS[0]!.id).toBe(DEFAULT_SHAPE_ID);
    const ids = new Set(SHAPE_PRESETS.map((p) => p.id));
    expect(ids.size).toBe(5);
    for (const preset of SHAPE_PRESETS) {
      expect(preset.svg).toContain("<svg");
      expect(preset.svg).toContain('viewBox="0 0 100 100"');
    }
    expect(getShapePreset("unknown").id).toBe(DEFAULT_SHAPE_ID);
  });

  it("создаёт LNode_Shape с дефолтным шэйпом и переключает вариант", () => {
    const node = core.nodeManager.createNode({
      type: NODE_TYPES.SHAPE.id,
      x: 100,
      y: 200,
    }) as LNode_Shape;

    expect(isShapeNode(node)).toBe(true);
    expect(node.getShapeId()).toBe(DEFAULT_SHAPE_ID);

    node.turnOn_EditTitleMode();
    node.turnOff_EditTitleMode();

    node.setShape("plane");
    expect(node.getShapeId()).toBe("plane");
    expect(node.exData?.shape).toBe("plane");
  });

  it("VShape рендерит .vNode-shape 100x100 и обновляет SVG при смене шэйпа", () => {
    const node = core.nodeManager.createNode({
      type: NODE_TYPES.SHAPE.id,
      x: 50,
      y: 60,
    }) as LNode_Shape;

    const vNode = new VShape(node, env.container);
    node.vNode = vNode;
    vNode.init();
    vNode.render(false);

    expect(vNode.width).toBe(SHAPE_SIZE);
    expect(vNode.height).toBe(SHAPE_SIZE);
    expect(vNode.body.classList.contains("vNode-shape")).toBe(true);

    const svgWrap = vNode.body.querySelector(".el-shape-svg") as HTMLElement;
    expect(svgWrap).not.toBeNull();
    expect(svgWrap.dataset.shape).toBe("wave");
    expect(svgWrap.innerHTML).toContain("paint0_linear_3183_5179");

    node.setShape("fire");
    expect(svgWrap.dataset.shape).toBe("fire");
    expect(svgWrap.innerHTML).toContain("shape-grad-fire");
  });

  it("cloneExDataForCopy сохраняет выбранный шэйп при копировании", () => {
    const copied = cloneExDataForCopy({ shape: "crystal", h: "h2" });
    expect(copied).toEqual({ shape: "crystal", h: "h2" });
  });

  it("toDB и fromDB сохраняют и восстанавливают exData.shape", () => {
    const node = core.nodeManager.createNode({
      type: NODE_TYPES.SHAPE.id,
      x: 10,
      y: 20,
    }) as LNode_Shape;
    node.setShape("star");

    const db = toDB(node);
    expect(db.exData?.shape).toBe("star");

    const restored = core.nodeManager.createNode({
      type: NODE_TYPES.SHAPE.id,
      x: 0,
      y: 0,
    }) as LNode_Shape;
    fromDB(db, restored);
    expect(restored.getShapeId()).toBe("star");
    expect(restored.exData?.shape).toBe("star");
  });
});
