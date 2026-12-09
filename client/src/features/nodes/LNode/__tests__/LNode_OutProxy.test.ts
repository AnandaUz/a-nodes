import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import {
  setupTestNodeEnv,
  type NodeTestEnv,
} from "@/features/nodes/__tests__/nodeTestFactory";
import { LNode_Page } from "../LNode_Page";
import { LNode_OutProxy } from "../LNode_OutProxy";
import { LNode_TEClone } from "../LNode_TEClone";
import { LNode_TextEdit } from "../LNode_TextEdit";
import { NODE_TYPES } from "../../node-registry";
import { CNodeContextMenu } from "@/components/c-node-context-menu";
import { ServerPersistence } from "@/features/core/serverPersistence";

describe("LNode_OutProxy: изоляция прокси-нод (Этап 5)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("LNode_OutProxy создаётся с isLockedInOutFrame = true, а save() и turnOn_EditTitleMode являются no-op", () => {
    const proxy = new LNode_OutProxy();
    expect(proxy.isLockedInOutFrame).toBe(true);

    const emitSpy = vi.spyOn(core.store, "emit");
    proxy.save();
    expect(emitSpy).not.toHaveBeenCalled();

    proxy.turnOn_EditTitleMode();
    expect(proxy.isEditMode).toBe(false);
    expect(core.mode.textEditing).toBe(false);
  });

  it("hide() и show() на LNode_OutProxy не мутируют hiddenBD и не вызывают save()", () => {
    const proxy = new LNode_OutProxy();
    proxy.hiddenBD = false;

    const saveSpy = vi.spyOn(proxy, "save");
    proxy.hide(true, true);
    expect(proxy.hidden).toBe(true);
    expect(proxy.hiddenBD).toBe(false);
    expect(saveSpy).not.toHaveBeenCalled();

    proxy.show(true, true);
    expect(proxy.hidden).toBe(false);
    expect(proxy.hiddenBD).toBe(false);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("hdrNode и дочерние прокси регистрируются в virtualNodes и не утекают в manager.nodes", () => {
    const pageNode = new LNode_Page();
    pageNode._id = "page-100";
    pageNode.type = NODE_TYPES.PAGE.id;
    core.nodeManager.nodes.add(pageNode);
    core.nodeRenderer.createVNode(pageNode);

    pageNode.out = [
      {
        lID: 1,
        t: "Группа 1",
        items: [{ _id: "node-1", lID: 10, parentLID: 1, t: "Задача 1", tab: 0, index: 0 }],
      },
      {
        lID: 2,
        t: "Группа 2",
        items: [{ _id: "node-2", lID: 20, parentLID: 2, t: "Задача 2", tab: 0, index: 0 }],
      },
    ];

    const initialNodesCount = core.nodeManager.nodes.size;
    const initialVirtualCount = core.nodeManager.virtualNodes.size;

    pageNode.checkOutNodesMode();

    // 2 заголовка + 2 задачи = 4 виртуальных ноды
    expect(core.nodeManager.virtualNodes.size).toBe(initialVirtualCount + 4);
    // В nodes осталась только pageNode!
    expect(core.nodeManager.nodes.size).toBe(initialNodesCount);

    const hdrNode = [...pageNode.list.children!].find((ch) => ch.isOutGroupHeader);
    expect(hdrNode).toBeInstanceOf(LNode_OutProxy);
    expect(core.nodeManager.virtualNodes.has(hdrNode!)).toBe(true);
    expect(core.nodeManager.nodes.has(hdrNode!)).toBe(false);
  });

  it("сохраняет состояние свёрнутости isListOpen при повторном checkOutNodesMode", () => {
    const pageNode = new LNode_Page();
    pageNode._id = "page-200";
    pageNode.type = NODE_TYPES.PAGE.id;
    core.nodeManager.nodes.add(pageNode);
    core.nodeRenderer.createVNode(pageNode);

    pageNode.out = [
      {
        lID: 1,
        t: "Группа",
        items: [
          { _id: "node-1", lID: 10, parentLID: 1, t: "Родительская задача", tab: 0, index: 0 },
          { _id: "node-2", lID: 11, parentLID: 10, t: "Подзадача", tab: 1, index: 0 },
        ],
      },
    ];

    pageNode.checkOutNodesMode();

    const parentTask = [...pageNode.list.children!].find((ch) => ch._id === "node-1");
    expect(parentTask).toBeDefined();

    // Пользователь сворачивает список подзадач
    parentTask!.list.isListOpen = false;

    // Прилетает дельта / обновление проекции
    pageNode.checkOutNodesMode();

    const refreshedParent = [...pageNode.list.children!].find((ch) => ch._id === "node-1");
    expect(refreshedParent).toBe(parentTask);
    // isListOpen остаётся false!
    expect(refreshedParent!.list.isListOpen).toBe(false);
  });

  it("TFrame.canLinkTo возвращает false для LNode_OutProxy", () => {
    const regularFrame = new LNode_TextEdit();
    regularFrame.frame.isFrame = true;

    const proxy = new LNode_OutProxy();
    proxy.frame.isFrame = true;

    expect(regularFrame.frame.canLinkTo(proxy)).toBe(false);
    expect(proxy.frame.canLinkTo(regularFrame)).toBe(false);
  });

  it("LNode_Page выполняет умную обрезку outLimit с сохранением целостности дерева и выводит Ещё N...", () => {
    const pageNode = new LNode_Page();
    pageNode._id = "page-300";
    pageNode.type = NODE_TYPES.PAGE.id;
    core.nodeManager.nodes.add(pageNode);
    core.nodeRenderer.createVNode(pageNode);

    pageNode.setOutLimit(2);
    pageNode.out = [
      {
        lID: 1,
        t: "Группа",
        totalItems: 5,
        items: [
          { _id: "node-1", lID: 10, parentLID: 1, t: "Задача 1", tab: 0, index: 0 },
          { _id: "node-2", lID: 11, parentLID: 10, t: "Подзадача 1-1", tab: 1, index: 0 },
          { _id: "node-3", lID: 12, parentLID: 1, t: "Задача 2", tab: 0, index: 1 },
          { _id: "node-4", lID: 13, parentLID: 1, t: "Задача 3", tab: 0, index: 2 },
          { _id: "node-5", lID: 14, parentLID: 1, t: "Задача 4", tab: 0, index: 3 },
        ],
      },
    ];

    pageNode.checkOutNodesMode();

    const children = Array.from(pageNode.list.children || []);
    // Отображено 2 задачи (Задача 1 и Подзадача 1-1) + плашка "Ещё 3…"
    const moreItem = children.find((ch) => ch.vNode?.body.classList.contains("out-more-items"));
    expect(moreItem).toBeDefined();
    expect(moreItem!.title).toContain("Ещё 3…");
  });

  it("контекстное меню для LNode_OutProxy отображает урезанное меню", () => {
    const menu = new CNodeContextMenu();
    document.body.appendChild(menu);

    const proxy = new LNode_OutProxy();
    proxy._id = "task-999";
    proxy.targetPageId = "page-target-123";

    menu.show(proxy, 100, 100);

    expect(menu.querySelector(".action-goto")).not.toBeNull();
    expect(menu.querySelector(".action-copy-text")).not.toBeNull();
    expect(menu.querySelector(".action-copy-id")).not.toBeNull();

    menu.remove();
  });

  it("клоны в LNode_OutProxy не ищут оригинал на родительском холсте и берут title из item.t", () => {
    // Создаем на холсте ноду с id = "canvas-node-orig", но другим title
    const canvasNode = new LNode_TextEdit();
    canvasNode._id = "canvas-node-orig";
    canvasNode.title = "Оригинал на холсте";
    core.nodeManager.nodes.add(canvasNode);

    const proxyClone = new LNode_OutProxy();
    proxyClone._id = "proxy-clone-1";
    proxyClone.remoteNodeId = "proxy-clone-1";
    proxyClone.cloneSourceId = "canvas-node-orig";
    proxyClone.type = NODE_TYPES.TEXT_EDIT_CLONE.id;
    proxyClone.title = "Заголовок из item.t";
    proxyClone.outAncestors = ["Проект", "Этап"];

    core.nodeRenderer.createVNode(proxyClone);
    proxyClone.vNode?.render();

    // sourceNode возвращает undefined (не ищет оригинал на холсте)
    expect(proxyClone.clones.sourceNode).toBeUndefined();

    // Рендер отображает именно title из item.t, а не из canvasNode
    expect(proxyClone.vNode?.titleEl.textContent).toBe("Заголовок из item.t");

    // Рендер отображает outAncestors
    expect(proxyClone.vNode?.body.querySelector(".el-lineOfParentsTitle")?.textContent).toContain("Проект");
  });

  it("defense-in-depth: serverPersistence игнорирует узлы с isLockedInOutFrame", async () => {
    const sp = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root" });
    const proxy = new LNode_OutProxy();
    proxy._id = "virtual-proxy-save-test";

    // Прямой вызов updateNode / deleteNode / createNode
    await sp.updateNode(proxy);
    expect((sp as any).dirtyNodes.has(proxy)).toBe(false);

    sp.createNode(proxy);
    expect((sp as any).dirtyNodes.has(proxy)).toBe(false);

    sp.deleteNode(proxy);
    expect((sp as any).pendingDeleteIds.has(proxy._id)).toBe(false);
  });

  it("defense-in-depth: запрет включения режима фрейма для LNode_OutProxy", () => {
    const proxy = new LNode_OutProxy();
    core.nodeRenderer.createVNode(proxy);

    proxy.frame.turnOn_frameMode();
    expect(proxy.frame.isFrame).toBe(false);
    expect(proxy.vNode?.isFrameMode).toBe(false);
  });

  it("checkOutNodesMode сохраняет isHiddenOpen при повторном вызове и не допускает коллизий lID", () => {
    // На основном холсте создаем ноду с lID = 10
    const localNode = new LNode_TextEdit();
    localNode.lID = 10;
    localNode.title = "Локальная нода 10";
    core.nodeManager.nodes.add(localNode);
    core.nodeManager.nodesByLID.set(10, localNode);

    const pageNode = new LNode_Page();
    pageNode._id = "page-test-coll";
    pageNode.type = NODE_TYPES.PAGE.id;
    core.nodeManager.nodes.add(pageNode);
    core.nodeRenderer.createVNode(pageNode);

    // Удаленная нода тоже имеет lID = 10
    pageNode.out = [
      {
        lID: 1,
        t: "Группа",
        items: [
          { _id: "remote-node-10", lID: 10, parentLID: 1, t: "Удалённая 10", tab: 0, index: 0, s: 0 },
        ],
      },
    ];

    pageNode.checkOutNodesMode();

    // Проверяем, что локальная нода с lID = 10 в nodesByLID НЕ перезаписана
    expect(core.nodeManager.nodesByLID.get(10)).toBe(localNode);

    const proxyChild = [...pageNode.list.children!].find((ch) => ch._id === "remote-node-10");
    expect(proxyChild).toBeDefined();

    // Задаем isHiddenOpen = true
    proxyChild!.list.isHiddenOpen = true;

    // Повторный вызов checkOutNodesMode (симуляция дельты с сервера)
    pageNode.checkOutNodesMode();

    const refreshedChild = [...pageNode.list.children!].find((ch) => ch._id === "remote-node-10");
    expect(refreshedChild!.list.isHiddenOpen).toBe(true);
  });

  it("рендерит цветные разделители из IOutAncestorItem и не вешает клик-ссылки на хлебные крошки", () => {
    const proxy = new LNode_OutProxy();
    proxy._id = "proxy-no-click";
    proxy.targetPageId = "target-desk";
    proxy.title = "Задача";
    proxy.outAncestors = [
      { title: "Проекты" },
      { title: "А-нодс", sep: "frame" },
      { title: "Этап 1", sep: "parent" },
    ];

    core.nodeRenderer.createVNode(proxy);
    proxy.vNode?.render();

    const lineEl = proxy.vNode?.body.querySelector(".el-lineOfParentsTitle");
    expect(lineEl).not.toBeNull();
    expect(lineEl?.querySelectorAll(".out-ancestor-link").length).toBe(0);
    expect(lineEl?.querySelectorAll(".crumb-sep.sep-frame").length).toBe(1);
    expect(lineEl?.querySelectorAll(".crumb-sep.sep-parent").length).toBe(1);
  });

  it("клон от LNode_OutProxy включает имя !нодаСтраница перед outAncestors", () => {
    const pageNode = new LNode_Page();
    pageNode._id = "polygon-1";
    pageNode.lID = 10;
    pageNode.title = "полигон 1";
    core.nodeManager.nodes.add(pageNode);
    core.nodeManager.nodesByLID.set(10, pageNode);

    const outProxy = new LNode_OutProxy();
    outProxy._id = "test-1-proxy";
    outProxy.title = "тест1";
    outProxy.outAncestors = [{ title: "4 вавава" }];
    outProxy.list._parentNode = pageNode;
    core.nodeManager.registerVirtualNode(outProxy);

    const externalClone = new LNode_TEClone();
    externalClone._id = "test-1-clone-in-p2";
    externalClone.type = NODE_TYPES.TEXT_EDIT_CLONE.id;
    externalClone.clones.mainNode = outProxy;

    const crumbs = externalClone.collectParentsBreadcrumbs();
    expect(crumbs).toEqual([
      { title: "полигон 1", sepBefore: undefined },
      { title: "4 вавава", sepBefore: "frame" },
    ]);
  });
});
