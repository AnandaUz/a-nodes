import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import {
  setupTestNodeEnv,
  type NodeTestEnv,
} from "@/features/nodes/__tests__/nodeTestFactory";
import { LNode_Page } from "@/features/nodes/LNode/LNode_Page";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { VPage } from "@/features/nodes/VNode/VPage";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import VTextEditClone from "@/features/nodes/VNode/VTextEditClone";
import { LNode_TEClone } from "@/features/nodes/LNode/LNode_TEClone";
import {
  NODE_TYPES,
  registerNodeTypeDescriptor,
} from "@/features/nodes/node-registry";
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
      type: NODE_TYPES.TEXT_EDIT_CLONE.id,
      key: "text_clone",
      label: "Клон текстовой ноды",
      LNodeClass: LNode_TEClone,
      VNodeClass: VTextEditClone,
      capabilities: { canClone: false, canFrame: true, canList: true },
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

  it("нода-страница скрывает плюсик и не отображается как фрейм при отсутствии OUT-нод", () => {
    const pageNode = createTestPageNode();
    pageNode.frame.turnOn_frameMode();

    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).not.toBeNull();

    // Запускаем пересчёт OUT-режима без элементов аута
    pageNode.checkOutNodesMode();

    // Логический флаг фрейма на месте, но визуальный режим фрейма и плюсик выключены
    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).toBeNull();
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

    // Связь с подфреймом должна сохраниться, даже если визуальный фрейм и плюсик выключены
    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(subframe.frame.parents.size).toBe(1);
    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).toBeNull();
  });

  it("нода-страница восстанавливает isFrame, но отображает плюсик только в режиме фрейма", () => {
    const pageNode = createTestPageNode();
    pageNode.frame.isFrame = false;

    pageNode.checkOutNodesMode();

    expect(pageNode.frame.isFrame).toBe(true);
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).toBeNull();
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
          {
            _id: "item-1",
            lID: 101,
            parentLID: 100,
            t: "Задача 1",
            tab: 1,
            index: 0,
            c: null,
            s: null,
            D: null,
          },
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

    // Визуальный режим фрейма и плюсик снимаются, но связь с подфреймом остаётся
    expect(pageNode.vNode?.isFrameMode).toBe(false);
    expect(pageNode.vNode?.body.classList.contains("frame")).toBe(false);
    expect(pageNode.frame.children.has(subframe)).toBe(true);
    expect(pageNode.vNode?.body.querySelector(".el-frame-btn")).toBeNull();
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
    pageDB.s =
      pageDB.s !== null && pageDB.s !== undefined
        ? pageDB.s & ~(1 << 17)
        : null;
    const subframeDB = toDB(subframe);

    const freshSnapshot = {
      nodes: [subframeDB, pageDB],
      pageNode: null,
    };

    // Очищаем менеджер нод и перезагружаем с нуля, как при перезагрузке страницы
    core.nodeManager.clear();
    loadDeskSnapshot(core.nodeManager, freshSnapshot);

    const reloadedSubframe = core.nodeManager.getNodeById(
      "subframe-456",
    ) as LNode_TextEdit;
    const reloadedPage = core.nodeManager.getNodeById("page-123") as LNode_Page;

    expect(reloadedSubframe).toBeDefined();
    expect(reloadedPage).toBeDefined();
    expect(reloadedSubframe.frame.parentsLID).toContain(reloadedPage.lID);
    expect(reloadedSubframe.frame.parents.size).toBe(1);
    expect(reloadedPage.frame.children.has(reloadedSubframe)).toBe(true);
  });

  it("клик средней кнопкой мыши по кнопке входа открывает ссылку в новой вкладке через элемент a", () => {
    const pageNode = createTestPageNode();
    pageNode._id = "page-test-123";
    const btnPageIn = pageNode.vNode?.body.querySelector(
      ".btn-page-in",
    ) as HTMLElement;
    expect(btnPageIn).not.toBeNull();

    let clickedAnchor: HTMLAnchorElement | null = null;
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedAnchor = this;
      });

    btnPageIn.dispatchEvent(
      new MouseEvent("auxclick", {
        button: 1,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(clickSpy).toHaveBeenCalled();
    expect(clickedAnchor).not.toBeNull();
    expect(clickedAnchor!.getAttribute("href")).toBe("/desk/page-test-123");
    expect(clickedAnchor!.getAttribute("target")).toBe("_blank");

    clickSpy.mockRestore();
  });

  it("checkOutNodesMode проставляет outAncestors и outFrameTitle виртуальным нодам", () => {
    const pageNode = createTestPageNode();
    pageNode._id = "page-test-out";
    pageNode.out = [
      {
        lID: 10,
        t: "Аут-фрейм 1",
        ancestors: ["Главная доска"],
        items: [
          {
            _id: "item-1",
            lID: 11,
            parentLID: 10,
            t: "Задача со строкой предков",
            tab: 1,
            index: 0,
            outNodeTitle: "Аут-фрейм 1",
            ancestors: ["Главная доска", "Аут-фрейм 1"],
          },
        ],
      },
    ];

    pageNode.checkOutNodesMode();

    expect(pageNode.list.children?.size).toBe(1);
    const childNode = [...pageNode.list.children!][0] as LNode_TextEdit;
    expect(childNode.outFrameTitle).toBe("Аут-фрейм 1");
    expect(childNode.outAncestors).toEqual(["Главная доска", "Аут-фрейм 1"]);

    const lineOfParentsEl = childNode.vNode?.body.querySelector(
      ".el-lineOfParentsTitle",
    );
    expect(lineOfParentsEl).not.toBeNull();
    expect(lineOfParentsEl?.innerHTML).toContain("Главная доска");
    expect(lineOfParentsEl?.innerHTML).toContain("Аут-фрейм 1");
  });

  it("воспроизведение клика по паур-кнопке для ноды 6a853fd36e47a98e5f93cc0f", () => {
    const snapshot: any = {
      deskId: "6a202840c694fa28ab705628",
      pageNode: {
        _id: "6a202840c694fa28ab705628",
        T: 4,
        t: "🔥Программирование",
      },
      nodes: [
        {
          _id: "6a853fd36e47a98e5f93cc0f",
          x: -650,
          y: -1773,
          s: 131329,
          T: 4,
          t: "полигон",
          out: [
            {
              _id: "6ae8311cf2df6217eba22698",
              lID: 87,
              t: "s1234567",
              items: [
                {
                  _id: "6b068fdb6f2d2f1be76df991",
                  lID: 281,
                  parentLID: 87,
                  t: "2 авава",
                  tab: 1,
                  index: 0,
                  c: "6af40c459e23213ce653971a",
                  s: 281,
                  ancestors: ["s1234567"],
                  outNodeTitle: "s1234567",
                },
              ],
            },
          ],
        },
        {
          _id: "6b052652a53cc40286267703",
          T: 1,
          s: 131358,
          t: "полигон",
          x: -350,
          y: -1847,
          f: [257],
        },
        {
          _id: "6af3fec4a52662491503a7f9",
          t: "не коректно отобржаение скрытых задач, нет значков и т.п.",
          s: 281,
          T: 1,
          x: -100,
          y: -100,
        },
      ],
    };

    loadDeskSnapshot(core.nodeManager, snapshot);

    const pageNode = core.nodeManager.getNodeById("6a853fd36e47a98e5f93cc0f") as LNode_Page;
    expect(pageNode).toBeDefined();
    expect(pageNode.list.children?.size).toBe(1);

    const childNode = [...pageNode.list.children!][0] as LNode_TextEdit;
    expect(childNode).toBeDefined();

    const subframe = core.nodeManager.getNodeById("6b052652a53cc40286267703") as LNode_TextEdit;
    expect(subframe).toBeDefined();
    expect(pageNode.frame.children.has(subframe)).toBe(true);

    const btn = childNode.vNode?.body.querySelector(
      `.el-frame-power-btns .sub .btn-${subframe.lID}`,
    ) as HTMLElement;
    expect(btn).not.toBeNull();

    btn.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));

    expect(subframe.list.children?.size).toBe(1);
    const clone = [...subframe.list.children!][0] as LNode_TEClone;
    expect(clone.type).toBe(NODE_TYPES.TEXT_EDIT_CLONE.id);
    expect(clone.title).toBe("2 авава");
    expect(clone.clones.sourceNodeId).toBe("6af40c459e23213ce653971a");
    expect(clone.clones.mainNode).toBe(childNode);
    expect(btn.classList.contains("active")).toBe(true);

    // Повторный клик выключает паур-кнопку и удаляет клон из сабфрейма
    btn.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
    expect(subframe.list.children?.size).toBe(0);
    expect(btn.classList.contains("active")).toBe(false);
  });

  it("после перезагрузки страницы паур-кнопка остаётся активной для ноды в сабфрейме", () => {
    const snapshot: any = {
      pageNode: null,
      nodes: [
        {
          _id: "6a853fd36e47a98e5f93cc0f",
          x: -650,
          y: -1773,
          s: 131329,
          T: 4,
          t: "полигон",
          out: [
            {
              _id: "6ae8311cf2df6217eba22698",
              lID: 87,
              t: "s1234567",
              items: [
                {
                  _id: "6b068fdb6f2d2f1be76df991",
                  lID: 281,
                  parentLID: 87,
                  t: "2 авава",
                  tab: 1,
                  index: 0,
                  c: "6af40c459e23213ce653971a",
                  s: 281,
                  ancestors: ["s1234567"],
                  outNodeTitle: "s1234567",
                },
              ],
            },
          ],
        },
        {
          _id: "6b052652a53cc40286267703",
          T: 1,
          s: 131358,
          t: "полигон",
          x: -350,
          y: -1847,
          f: [257],
        },
      ],
    };

    loadDeskSnapshot(core.nodeManager, snapshot);

    const pageNode = core.nodeManager.getNodeById("6a853fd36e47a98e5f93cc0f") as LNode_Page;
    const childNode = [...pageNode.list.children!][0] as LNode_TextEdit;
    const subframe = core.nodeManager.getNodeById("6b052652a53cc40286267703") as LNode_TextEdit;
    const btn = childNode.vNode?.body.querySelector(
      `.el-frame-power-btns .sub .btn-${subframe.lID}`,
    ) as HTMLElement;

    btn.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));

    const clone = [...subframe.list.children!][0] as LNode_TEClone;
    expect(btn.classList.contains("active")).toBe(true);

    const pageNodeDB = { ...toDB(pageNode), out: pageNode.out };
    const cloneDB = toDB(clone);
    const deskSnapshot: any = {
      pageNode: null,
      nodes: [pageNodeDB, toDB(subframe), cloneDB],
    };

    // Перезагрузка страницы (полная очистка памяти, как при F5 в браузере)
    core.nodeManager.clear();
    loadDeskSnapshot(core.nodeManager, deskSnapshot);

    const reloadedPage = core.nodeManager.getNodeById("6a853fd36e47a98e5f93cc0f") as LNode_Page;
    const reloadedChild = [...reloadedPage.list.children!][0] as LNode_TextEdit;
    const reloadedSubframe = core.nodeManager.getNodeById("6b052652a53cc40286267703") as LNode_TextEdit;
    const reloadedBtn = reloadedChild.vNode?.body.querySelector(
      `.el-frame-power-btns .sub .btn-${reloadedSubframe.lID}`,
    ) as HTMLElement;

    expect(reloadedBtn).not.toBeNull();
    const reloadedClone = [...reloadedSubframe.list.children!][0] as LNode_TEClone;
    expect(reloadedClone.clones.mainNode).toBe(reloadedChild);
    expect(reloadedBtn.classList.contains("active")).toBe(true);
  });

  it("при наличии нескольких OUT-фреймов рендерит заголовки групп isOutGroupHeader", () => {
    const pageNode = createTestPageNode();
    pageNode.out = [
      {
        lID: 101,
        t: "Фрейм Задач 1",
        items: [{ _id: "item-1", lID: 1, parentLID: 101, t: "Задача 1", tab: 0, index: 0 }],
      },
      {
        lID: 102,
        t: "Фрейм Задач 2",
        items: [{ _id: "item-2", lID: 2, parentLID: 102, t: "Задача 2", tab: 0, index: 0 }],
      },
    ];

    pageNode.checkOutNodesMode();

    // 2 заголовка группы + 2 элемента = 4 дочерних узла
    expect(pageNode.list.children?.size).toBe(4);
    const children = Array.from(pageNode.list.children || []);
    const headers = children.filter((ch) => ch.isOutGroupHeader);
    expect(headers).toHaveLength(2);
    expect(headers[0]?.title).toBe("Фрейм Задач 1");
    expect(headers[1]?.title).toBe("Фрейм Задач 2");
  });

  it("откатывается к показу всех фреймов, если selectedOutLID указывает на удалённый фрейм", () => {
    const pageNode = createTestPageNode();
    pageNode.out = [
      {
        lID: 101,
        t: "Фрейм 1",
        items: [{ _id: "item-1", lID: 1, parentLID: 101, t: "Задача 1", tab: 0, index: 0 }],
      },
      {
        lID: 102,
        t: "Фрейм 2",
        items: [{ _id: "item-2", lID: 2, parentLID: 102, t: "Задача 2", tab: 0, index: 0 }],
      },
    ];

    // Выбран несуществующий/удалённый фрейм
    pageNode.setSelectedOutFrame(999);
    expect(pageNode.selectedOutLID).toBe(999);

    pageNode.checkOutNodesMode();

    // Fallback: отображаются оба фрейма с заголовками
    const children = Array.from(pageNode.list.children || []);
    const headers = children.filter((ch) => ch.isOutGroupHeader);
    expect(headers).toHaveLength(2);
  });

  it("применяет и сбрасывает класс цвета текста (has-text-color) при изменении exData.tColor", () => {
    const pageNode = createTestPageNode();

    expect(pageNode.vNode?.body.classList.contains("has-text-color")).toBe(false);

    pageNode.exData = { tColor: "36" };
    pageNode.vNode?.render();

    expect(pageNode.vNode?.body.style.getPropertyValue("--color")).toBe("36");
    expect(pageNode.vNode?.body.classList.contains("has-text-color")).toBe(true);

    pageNode.exData.tColor = "";
    pageNode.vNode?.render();

    expect(pageNode.vNode?.body.style.getPropertyValue("--color")).toBe("");
    expect(pageNode.vNode?.body.classList.contains("has-text-color")).toBe(false);
  });
});
