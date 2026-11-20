import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { setupTestNodeEnv, type NodeTestEnv } from "@/features/nodes/__tests__/nodeTestFactory";
import { registerNodeType, NODE_TYPES } from "@/features/nodes/node-registry";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { LNode_TEClone } from "@/features/nodes/LNode/LNode_TEClone";
import VTextEditClone from "@/features/nodes/VNode/VTextEditClone";

registerNodeType(NODE_TYPES.TEXT_EDIT.id, LNode_TextEdit);
registerNodeType(NODE_TYPES.TEXT_EDIT_CLONE.id, LNode_TEClone);

describe("VTextEditClone", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("отображает заглушку '$$$$$$' для ноды-клона без исходной ноды и собственного заголовка", () => {
    const cloneNode = new LNode_TEClone();
    cloneNode.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(cloneNode);

    const vNode = new VTextEditClone(cloneNode, env.container);
    cloneNode.vNode = vNode;
    vNode.init();
    vNode.render(false);

    expect(vNode.titleEl.innerHTML).toBe("$$$$$$");
  });

  it("отображает заголовок исходной ноды при наличии родителя", () => {
    const origNode = new LNode_TextEdit();
    origNode.lID = core.nodeManager.generateLID();
    origNode.title = "Оригинальный узел";
    core.nodeManager.registerNode(origNode);

    const cloneNode = core.nodeManager.create_TextEditCloneNode(origNode, 10, 10);
    const vNode = new VTextEditClone(cloneNode, env.container);
    cloneNode.vNode = vNode;
    vNode.init();
    vNode.render(false);

    expect(vNode.titleEl.innerHTML).toBe("Оригинальный узел");
  });
});
