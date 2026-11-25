import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import {
  setupTestNodeEnv,
  type NodeTestEnv,
} from "@/features/nodes/__tests__/nodeTestFactory";
import { LNode_Page } from "@/features/nodes/LNode/LNode_Page";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { VPage } from "@/features/nodes/VNode/VPage";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import {
  NODE_TYPES,
  registerNodeTypeDescriptor,
} from "@/features/nodes/node-registry";
import { syncCurrentPageOutData } from "@/features/nodes/nodeOutSync";

describe("nodeOutSync: сборка слепка OUT с именем аут-ноды и цепочкой предков", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
    registerNodeTypeDescriptor({
      type: NODE_TYPES.TEXT_EDIT.id,
      key: "text",
      label: "Текстовая нода",
      shortcut: "1",
      LNodeClass: LNode_TextEdit,
      VNodeClass: VTextEdit,
      capabilities: { canClone: true, canFrame: true, canList: true },
    });
    registerNodeTypeDescriptor({
      type: NODE_TYPES.PAGE.id,
      key: "page",
      label: "Страничная нода",
      shortcut: "2",
      LNodeClass: LNode_Page,
      VNodeClass: VPage,
      capabilities: { canClone: false, canFrame: true, canList: false },
    });
    core.nodeRenderer.createVNode = (node: any) => {
      const VClass = node.getVNodeType ? node.getVNodeType() : VTextEdit;
      const vNode = new VClass(node, env.container);
      node.vNode = vNode;
      vNode.init();
      return vNode;
    };
  });

  afterEach(() => {
    env.cleanup();
  });

  it("syncCurrentPageOutData сохраняет имя аут-ноды и весь путь предков для элементов", () => {
    const pageNode = new LNode_Page();
    pageNode._id = "page-root";
    pageNode.type = NODE_TYPES.PAGE.id;
    pageNode.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(pageNode);
    core.nodeManager.pageNode = pageNode;

    // Внешний родительский узел (например, проект/доска)
    const projectNode = new LNode_TextEdit();
    projectNode.type = NODE_TYPES.TEXT_EDIT.id;
    projectNode.title = "Проект А";
    projectNode.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(projectNode);

    // Аут-фрейм (нода в режиме OUT), вложенный в проект
    const outFrame = new LNode_TextEdit();
    outFrame.type = NODE_TYPES.TEXT_EDIT.id;
    outFrame.title = "Спринт 1 (Исходящие)";
    outFrame.lID = core.nodeManager.generateLID();
    outFrame.frame.isFrame = true;
    outFrame.frame.isFrameOut = true;
    outFrame.list._parentNode = projectNode;
    core.nodeManager.registerNode(outFrame);

    // Дочерний узел аут-фрейма (группа)
    const groupNode = new LNode_TextEdit();
    groupNode.type = NODE_TYPES.TEXT_EDIT.id;
    groupNode.title = "Бэкенд";
    groupNode.lID = core.nodeManager.generateLID();
    groupNode.list._parentNode = outFrame;
    outFrame.list.children = new Set([groupNode]);
    core.nodeManager.registerNode(groupNode);

    // Подзадача внутри группы
    const taskNode = new LNode_TextEdit();
    taskNode.type = NODE_TYPES.TEXT_EDIT.id;
    taskNode.title = "Авторизация по токену";
    taskNode.lID = core.nodeManager.generateLID();
    taskNode.list._parentNode = groupNode;
    groupNode.list.children = new Set([taskNode]);
    core.nodeManager.registerNode(taskNode);

    syncCurrentPageOutData(core.nodeManager);

    expect(pageNode.out).toBeDefined();
    expect(pageNode.out?.length).toBe(1);

    const frameData = pageNode.out?.[0];
    expect(frameData).toBeDefined();
    if (!frameData) throw new Error("frameData is undefined");

    expect(frameData.t).toBe("Спринт 1 (Исходящие)");
    expect(frameData.ancestors).toEqual(["Проект А"]);

    // Проверяем элементы внутри слепка
    expect(frameData.items.length).toBe(2);

    const groupItem = frameData.items.find((i) => i.lID === groupNode.lID);
    expect(groupItem).toBeDefined();
    expect(groupItem?.outNodeTitle).toBe("Спринт 1 (Исходящие)");
    expect(groupItem?.ancestors).toEqual(["Проект А", "Спринт 1 (Исходящие)"]);

    const taskItem = frameData.items.find((i) => i.lID === taskNode.lID);
    expect(taskItem).toBeDefined();
    expect(taskItem?.outNodeTitle).toBe("Спринт 1 (Исходящие)");
    expect(taskItem?.ancestors).toEqual([
      "Проект А",
      "Спринт 1 (Исходящие)",
      "Бэкенд",
    ]);
  });
});
