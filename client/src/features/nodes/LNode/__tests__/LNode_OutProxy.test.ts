import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import {
  setupTestNodeEnv,
  type NodeTestEnv,
} from "@/features/nodes/__tests__/nodeTestFactory";
import { LNode_Page } from "../LNode_Page";
import { LNode_OutProxy } from "../LNode_OutProxy";
import { LNode_TextEdit } from "../LNode_TextEdit";
import { NODE_TYPES } from "../../node-registry";
import { CNodeContextMenu } from "@/components/c-node-context-menu";
import api from "@/features/core/api";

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

  it("LNode_OutProxy клик по чекбоксу вызывает api.toggleNodeOk", async () => {
    const proxy = new LNode_OutProxy();
    proxy._id = "task-remote-1";
    proxy.remoteNodeId = "task-remote-1";
    core.nodeRenderer.createVNode(proxy);
    proxy.ensureCheckbox();

    const toggleSpy = vi.spyOn(api, "toggleNodeOk").mockResolvedValue({
      success: true,
      id: "task-remote-1",
      ok: true,
    });

    const checkbox = proxy.vNode?.body.querySelector(".el-out-checkbox") as HTMLElement;
    expect(checkbox).not.toBeNull();

    checkbox.click();
    expect(toggleSpy).toHaveBeenCalledWith("task-remote-1");
  });

  it("контекстное меню для LNode_OutProxy отображает урезанное меню", () => {
    const menu = new CNodeContextMenu();
    document.body.appendChild(menu);

    const proxy = new LNode_OutProxy();
    proxy._id = "task-999";
    proxy.targetPageId = "page-target-123";

    menu.show(proxy, 100, 100);

    expect(menu.querySelector(".action-goto")).not.toBeNull();
    expect(menu.querySelector(".action-toggle-ok")).not.toBeNull();
    expect(menu.querySelector(".action-copy-text")).not.toBeNull();
    expect(menu.querySelector(".action-copy-id")).not.toBeNull();

    menu.remove();
  });
});
