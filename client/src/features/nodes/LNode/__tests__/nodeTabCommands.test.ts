import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupNodeTestEnv, createTestTextNode, type NodeTestEnv } from "./testHelpers";
import { core } from "@/features/core/core";
import { initCommands, resetCommands } from "@/features/core/commands";

describe("Хоткеи Tab и Shift+Tab для иерархии нод", () => {
  let env: NodeTestEnv;
  let cleanupCommands: (() => void) | null = null;

  beforeEach(() => {
    env = setupNodeTestEnv();
    core.mode.textEditing = false;
    cleanupCommands = initCommands();
  });

  afterEach(() => {
    cleanupCommands?.();
    resetCommands();
    env.cleanup();
  });

  it("Tab в режиме редактирования текста перемещает узел под предыдущего соседа", () => {
    const parent = createTestTextNode({ lID: 10, x: 100, y: 100, container: env.container });
    const child1 = createTestTextNode({ lID: 11, x: 100, y: 130, container: env.container });
    const child2 = createTestTextNode({ lID: 12, x: 100, y: 160, container: env.container });

    child1.list.setParent(parent, 0);
    child2.list.setParent(parent, 1);

    core.selectManager.clearSelection();
    core.selectManager.selectNode(child2);

    child2.turnOn_EditTitleMode();
    expect(core.mode.textEditing).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(child2.list.parentNode).toBe(child1);
  });

  it("Tab для первого дочернего узла (myIdx === 0) сдвигает его вправо, увеличивая tab", () => {
    const parent = createTestTextNode({ lID: 60, x: 100, y: 100, container: env.container });
    const child = createTestTextNode({ lID: 61, x: 100, y: 130, container: env.container });

    child.list.setParent(parent, 0);
    expect(child.list.tab).toBe(0);
    expect(child.x).toBe(100);

    core.selectManager.clearSelection();
    core.selectManager.selectNode(child);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(child.list.tab).toBe(1);
    expect(child.x).toBe(150);
  });

  it("Shift+Tab для дочернего узла с tab > 0 уменьшает tab и сдвигает его влево", () => {
    const parent = createTestTextNode({ lID: 70, x: 100, y: 100, container: env.container });
    const child = createTestTextNode({ lID: 71, x: 100, y: 130, container: env.container });

    child.list.setParent(parent, 0);
    child.list.tab = 1;
    child.x = 150;

    core.selectManager.clearSelection();
    core.selectManager.selectNode(child);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(child.list.tab).toBe(0);
    expect(child.x).toBe(100);
    expect(child.list.parentNode).toBe(parent);
  });

  it("Tab для второй ноды, созданной через Enter (с нулевым отступом), сдвигает её вправо", () => {
    const node1 = createTestTextNode({ lID: 80, x: 100, y: 100, container: env.container });
    const node2 = createTestTextNode({ lID: 81, x: 100, y: 130, container: env.container });

    // Поведение addTextEditNodeByEnter: node2 прикрепляется к node1 с index = 0 и tab = 0
    node2.list.setParent(node1, 0);
    expect(node2.list.tab).toBe(0);
    expect(node2.x).toBe(100);

    core.selectManager.clearSelection();
    core.selectManager.selectNode(node2);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(node2.list.tab).toBe(1);
    expect(node2.x).toBe(150);
    expect(node2.list.parentNode).toBe(node1);
  });

  it("Tab для одиночной корневой ноды без соседей сверху сдвигает её вправо на GRID.x", () => {
    const root = createTestTextNode({ lID: 90, x: 100, y: 100, container: env.container });

    core.selectManager.clearSelection();
    core.selectManager.selectNode(root);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(root.x).toBe(150);
    expect(root.list.parentNode).toBeNull();
  });

  it("Shift+Tab для одиночной корневой ноды сдвигает её влево на GRID.x", () => {
    const root = createTestTextNode({ lID: 91, x: 150, y: 100, container: env.container });

    core.selectManager.clearSelection();
    core.selectManager.selectNode(root);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(root.x).toBe(100);
    expect(root.list.parentNode).toBeNull();
  });

  it("Tab для корневой ноды делает её ребёнком предыдущей корневой ноды сверху", () => {
    const root1 = createTestTextNode({ lID: 20, x: 100, y: 100, container: env.container });
    const root2 = createTestTextNode({ lID: 21, x: 100, y: 130, container: env.container });

    core.selectManager.clearSelection();
    core.selectManager.selectNode(root2);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(root2.list.parentNode).toBe(root1);
  });

  it("Shift+Tab для прямого ребёнка корневой ноды выносит его на верхний уровень", () => {
    const root = createTestTextNode({ lID: 30, x: 100, y: 100, container: env.container });
    const child = createTestTextNode({ lID: 31, x: 100, y: 130, container: env.container });

    child.list.setParent(root, 0);
    expect(child.list.parentNode).toBe(root);

    core.selectManager.clearSelection();
    core.selectManager.selectNode(child);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(child.list.parentNode).toBeNull();
  });

  it("Shift+Tab для узла с родителем и дедушкой поднимает его на уровень родителя", () => {
    const root = createTestTextNode({ lID: 40, x: 100, y: 100, container: env.container });
    const child = createTestTextNode({ lID: 41, x: 100, y: 130, container: env.container });
    const grandChild = createTestTextNode({ lID: 42, x: 130, y: 160, container: env.container });

    child.list.setParent(root, 0);
    grandChild.list.setParent(child, 0);
    expect(grandChild.list.parentNode).toBe(child);

    core.selectManager.clearSelection();
    core.selectManager.selectNode(grandChild);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(grandChild.list.parentNode).toBe(root);
  });

  it("Tab на холсте (без режима редактирования текста) сдвигает выделенный узел", () => {
    const parent = createTestTextNode({ lID: 50, x: 100, y: 100, container: env.container });
    const child1 = createTestTextNode({ lID: 51, x: 100, y: 130, container: env.container });
    const child2 = createTestTextNode({ lID: 52, x: 100, y: 160, container: env.container });

    child1.list.setParent(parent, 0);
    child2.list.setParent(parent, 1);

    core.selectManager.clearSelection();
    core.selectManager.selectNode(child2);
    expect(core.mode.textEditing).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Tab",
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(child2.list.parentNode).toBe(child1);
  });
});
