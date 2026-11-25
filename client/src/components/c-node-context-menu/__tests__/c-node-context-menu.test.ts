import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import { setupTestNodeEnv, type NodeTestEnv } from "@/features/nodes/__tests__/nodeTestFactory";
import { registerNodeType, NODE_TYPES } from "@/features/nodes/node-registry";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import { CNodeContextMenu } from "../c-node-context-menu";

registerNodeType(NODE_TYPES.TEXT_EDIT.id, LNode_TextEdit);

describe("CNodeContextMenu", () => {
  let env: NodeTestEnv;
  let menu: CNodeContextMenu;

  beforeEach(() => {
    env = setupTestNodeEnv();
    menu = new CNodeContextMenu();
    document.body.appendChild(menu);
  });

  afterEach(() => {
    menu.remove();
    env.cleanup();
    vi.restoreAllMocks();
  });

  it("отображает пункт 'id ноды' при монтировании", () => {
    const copyBtn = menu.querySelector(".action-copy-id");
    expect(copyBtn).toBeTruthy();
    expect(copyBtn?.textContent?.trim()).toBe("id ноды");
  });

  it("открывает меню и копирует id ноды в буфер обмена по клику", async () => {
    const node = new LNode_TextEdit();
    node._id = "test-node-id-123";
    node.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(node);

    let copiedText = "";
    const writeTextMock = vi.fn(async (text: string) => {
      copiedText = text;
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    menu.show(node, 100, 150);
    expect(menu.hasAttribute("open")).toBe(true);

    const copyBtn = menu.querySelector(".action-copy-id") as HTMLElement;
    copyBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(writeTextMock).toHaveBeenCalledWith("test-node-id-123");
    expect(copiedText).toBe("test-node-id-123");
    expect(menu.hasAttribute("open")).toBe(false);
  });

  it("генерирует id если у ноды он отсутствует и копирует его", async () => {
    const node = new LNode_TextEdit();
    node._id = undefined;
    node.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(node);

    let copiedText = "";
    const writeTextMock = vi.fn(async (text: string) => {
      copiedText = text;
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    menu.show(node, 50, 50);
    const copyBtn = menu.querySelector(".action-copy-id") as HTMLElement;
    copyBtn.click();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(copiedText).toBeTruthy();
    expect(node._id).toBe(copiedText);
    expect(menu.hasAttribute("open")).toBe(false);
  });

  it("вызывает контекстное меню при правом клике (contextmenu) на VNode", () => {
    const node = new LNode_TextEdit();
    node._id = "node-ctx-test";
    node.lID = core.nodeManager.generateLID();
    core.nodeManager.registerNode(node);

    const vNode = new VTextEdit(node, env.container);
    node.vNode = vNode;
    vNode.init();

    const showSpy = vi.spyOn(core.nodeContextMenu, "show");

    const ctxEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 200,
      clientY: 300,
    });
    vNode.body.dispatchEvent(ctxEvent);

    expect(ctxEvent.defaultPrevented).toBe(true);
    expect(showSpy).toHaveBeenCalledWith(node, 200, 300);
    expect(node.isSelected).toBe(true);

    vNode.remove();
  });
});
