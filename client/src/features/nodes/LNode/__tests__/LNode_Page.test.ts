import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { setupTestNodeEnv, type NodeTestEnv } from "@/features/nodes/__tests__/nodeTestFactory";
import { LNode_Page } from "@/features/nodes/LNode/LNode_Page";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { VPage } from "@/features/nodes/VNode/VPage";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import { NODE_TYPES, registerNodeTypeDescriptor } from "@/features/nodes/node-registry";
import { FrameLinkDrag } from "@/features/desk/FrameLinkDrag";
import { toDB } from "@shared/types/INodeDB";
import { loadDeskSnapshot } from "@/features/nodes/nodeSerialization";
import { reInitAllNodes } from "@/features/nodes/nodeLifecycle";
import { EVENTS } from "@/features/core/store";

describe("LNode_Page (!нодаПайдж) и режим фрейма", () => {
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
      vNode.width = 120;
      vNode.height = 35;
      return vNode;
    };
    core.nodeRenderer.renderAll = () => {
      core.nodeManager.nodes.forEach((n) => {
        if (!n.vNode) {
          core.nodeRenderer.createVNode(n);
        }
      });
    };
    core.store.on(EVENTS.NodeManager.reInitAlnodes, () => {
      reInitAllNodes(core.nodeManager);
    });
  });

  afterEach(() => {
    env.cleanup();
  });

  function createTestPageNode(): LNode_Page {
    const pageNode = new LNode_Page();
    pageNode.type = NODE_TYPES.PAGE.id;
    pageNode.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(pageNode);
    core.nodeManager.spatialIndex.insert(pageNode);

    const vPage = new VPage(pageNode, env.container);
    pageNode.vNode = vPage;
    vPage.init();
    vPage.width = 150;
    vPage.height = 40;
    return pageNode;
  }

  function createSubframe(): LNode_TextEdit {
    const node = new LNode_TextEdit();
    node.type = NODE_TYPES.TEXT_EDIT.id;
    node.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(node);
    core.nodeManager.spatialIndex.insert(node);

    const vNode = new (node.getVNodeType())(node, env.container);
    node.vNode = vNode;
    vNode.init();
    vNode.width = 120;
    vNode.height = 35;
    node.frame.turnOn_frameMode();
    return node;
  }

  it("нода-страница отображает плюсик, но не отображается как фрейм при отсутствии OUT-нод", () => {
    const pageNode = createTestPageNode();
    pageNode.frame.turnOn_frameMode();

    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();

    // Запускаем пересчёт OUT-режима без элементов аута
    pageNode.checkOutNodesMode();

    // Логический флаг фрейма и плюсик на месте, но визуальный режим фрейма выключен
    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.classList.contains("frame")).toBe(false);
  });

  it("нода-страница не разрывает связи с подфреймами при checkOutNodesMode", () => {
    const pageNode = createTestPageNode();
    pageNode.frame.turnOn_frameMode();

    const subframe = createSubframe();
    subframe.frame.linkToParent(pageNode);

    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(subframe.frame.parents.size).toBe(1);

    pageNode.checkOutNodesMode();

    // Связь с подфреймом должна сохраниться, даже если визуальный фрейм выключен
    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(subframe.frame.parents.size).toBe(1);
    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();
  });

  it("нода-страница восстанавливает isFrame и плюсик, если была десериализована с isFrame: false", () => {
    const pageNode = createTestPageNode();
    pageNode.frame.isFrame = false;

    pageNode.checkOutNodesMode();

    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();
  });

  it("нода-страница включает режим фрейма только при наличии аут-нод и выключает без них, сохраняя связи", () => {
    const pageNode = createTestPageNode();
    const subframe = createSubframe();
    subframe.frame.linkToParent(pageNode);

    // Добавляем слепок OUT-фрейма
    pageNode.out = [
      {
        _id: "out-1",
        lID: 100,
        t: "Группа 1",
        items: [
          { _id: "item-1", lID: 101, parentLID: 100, t: "Задача 1", tab: 1, index: 0, c: null, s: null, D: null },
        ],
      },
    ];
    pageNode.checkOutNodesMode();

    // С аут-нодами узел выглядит как фрейм
    expect(pageNode.vNode?.isFrameMode).toBe(true);
    expect(pageNode.vNode?.body.classList.contains("frame")).toBe(true);
    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();

    // Очищаем аут-ноды
    pageNode.out = [];
    pageNode.checkOutNodesMode();

    // Визуальный режим фрейма снимается, но связь с подфреймом и плюсик остаются
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.classList.contains("frame")).toBe(false);
    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();
  });

  it("к ноде-странице можно подключить сабфрейм через FrameLinkDrag", () => {
    const pageNode = createTestPageNode();
    pageNode.x = 200;
    pageNode.y = 100;
    pageNode.checkOutNodesMode();

    const subframe = createSubframe();
    subframe.x = 0;
    subframe.y = 100;

    const drag = new FrameLinkDrag();
    drag.start(subframe, { clientX: 0, clientY: 100 } as any);

    // Имитируем наведение на ноду-страницу и отпускание мыши
    const w = { clientX: 220, clientY: 110 };
    (drag as any).pendingPointer = w;
    (drag as any).onUp();

    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(subframe.frame.parents.size).toBe(1);
  });

  it("связь между сабфреймом и нодой-страницей сохраняется при обновлении снимка с сервера", () => {
    const pageNode = createTestPageNode();
    pageNode._id = "page-123";
    pageNode.x = 200;
    pageNode.y = 100;

    const subframe = createSubframe();
    subframe._id = "subframe-456";
    subframe.x = 0;
    subframe.y = 100;

    pageNode.frame.turnOn_frameMode();
    subframe.frame.linkToParent(pageNode);

    expect(subframe.frame.parentsLID).toContain(pageNode.lID);
    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(subframe.frame.parents.size).toBe(1);

    // Снимок с сервера, где нода-страница ещё не имела сохранённого флага isFrame в s
    const pageDB = toDB(pageNode);
    // Сбрасываем флаг isFrame (бит 17) у ноды-страницы, имитируя данные из БД сервера
    pageDB.s = pageDB.s !== null && pageDB.s !== undefined ? (pageDB.s & ~(1 << 17)) : null;
    const subframeDB = toDB(subframe);

    const freshSnapshot = {
      nodes: [subframeDB, pageDB],
      pageNode: null,
    };

    // Очищаем менеджер нод и перезагружаем с нуля, как при перезагрузке страницы
    core.nodeManager.clear();
    loadDeskSnapshot(core.nodeManager, freshSnapshot);

    const reloadedSubframe = core.nodeManager.getNodeById("subframe-456") as LNode_TextEdit;
    const reloadedPage = core.nodeManager.getNodeById("page-123") as LNode_Page;

    expect(reloadedSubframe).toBeDefined();
    expect(reloadedPage).toBeDefined();
    expect(reloadedSubframe.frame.parentsLID).toContain(reloadedPage.lID);
    expect(reloadedSubframe.frame.parents.size).toBe(1);
    expect(reloadedPage.frame.children.has(reloadedSubframe)).toBe(true);
  });
});
