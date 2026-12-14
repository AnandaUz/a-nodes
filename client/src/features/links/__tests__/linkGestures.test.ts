import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { Store } from "@/features/core/store";
import { History, BatchCommand } from "@/features/core/history";
import { LinksManager } from "@/features/core/LinksManager";
import { LinksRenderer } from "@/features/links/LinksRenderer";
import { LinkCutController } from "@/features/links/LinkCutController";
import { NodeManager } from "@/features/nodes/NodeManager";
import { SelectManager } from "@/features/core/SelectManager/SelectManager";
import { LNode } from "@/features/nodes/LNode/LNode";
import {
  createDetachNodesLinksCommand,
  createSplitLinkCommands,
} from "@/features/core/commands/linkCommands";
import {
  applyDropLinkGesture,
  clearDragLinkGesturePreview,
  updateDragLinkGesturePreview,
} from "@/features/links/linkInsertGesture";

function makeNode(lid: number, x = 0, y = 0): LNode {
  const node = core.nodeManager.addNode(0);
  node._id = `id_${lid}`;
  node.lID = lid;
  node.x = x;
  node.y = y;
  core.nodeManager.registerNode(node);
  return node;
}

describe("Жесты со связями и их откат (Блок Г)", () => {
  let linksLayer: SVGGElement;
  let viewportEl: HTMLDivElement;

  beforeEach(() => {
    core.store = new Store();
    core.history = new History();
    core.nodeManager = new NodeManager();
    core.nodeManager.init();
    core.selectManager = new SelectManager();
    core.links = new LinksManager();

    linksLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    viewportEl = document.createElement("div");
    viewportEl.className = "desk-viewport";
    document.body.appendChild(viewportEl);

    core.desk = {
      nodesEl: document.createElement("div"),
      disconnectNodesEl: () => {},
      connectNodesEl: () => {},
      svgLayer: {
        svg: document.createElementNS("http://www.w3.org/2000/svg", "svg"),
        linksLayer,
      },
      viewport: {
        screenToWorld: (x: number, y: number) => ({ x, y }),
        state: { x: 0, y: 0, scale: 1 },
      },
      pointer: { x: 0, y: 0 },
    } as any;
    core.nodeRenderer = {
      renderAll: () => {},
      createVNode: () => undefined,
    } as any;

    core.linksRenderer = new LinksRenderer();
    core.linksRenderer.init();
    core.linkCut = new LinkCutController();
    core.linkCut.init();
  });

  afterEach(() => {
    core.linkCut?.destroy();
    core.linksRenderer?.destroy();
    core.links?.unmount();
    core.nodeManager?.unmount();
    core.history?.clear();
    viewportEl.remove();
  });

  it("вставка ноды в связь A->B создаёт A->N и N->B с наследованием стиля и откатывается через undo", () => {
    const nodeA = makeNode(1, 0, 0);
    const nodeB = makeNode(2, 300, 0);
    const nodeN = makeNode(3, 150, 0);

    core.links.add(nodeA, { t: 2, c: "#16a34a", w: 4, a: 1, d: 2 });

    // Попытка вставить конец связи (A или B) должна возвращать пустой список команд
    expect(
      createSplitLinkCommands(
        { sourceLID: 1, index: 0, link: nodeA.links.items[0]! },
        nodeA,
      ),
    ).toEqual([]);
    expect(
      createSplitLinkCommands(
        { sourceLID: 1, index: 0, link: nodeA.links.items[0]! },
        nodeB,
      ),
    ).toEqual([]);

    const cmds = createSplitLinkCommands(
      { sourceLID: 1, index: 0, link: nodeA.links.items[0]! },
      nodeN,
    );
    expect(cmds).toHaveLength(3);

    core.history.execute(new BatchCommand(cmds));

    expect(nodeA.links.items).toEqual([{ t: 3, c: "#16a34a", w: 4, a: 1, d: 2 }]);
    expect(nodeN.links.items).toEqual([{ t: 2, c: "#16a34a", w: 4, a: 1, d: 2 }]);
    expect(core.links.getIncoming(2).map((r) => r.sourceLID)).toEqual([3]);
    expect(core.links.getIncoming(3).map((r) => r.sourceLID)).toEqual([1]);

    core.history.undo();

    expect(nodeA.links.items).toEqual([{ t: 2, c: "#16a34a", w: 4, a: 1, d: 2 }]);
    expect(nodeN.links.items).toEqual([]);
    expect(core.links.getIncoming(2).map((r) => r.sourceLID)).toEqual([1]);
    expect(core.links.getIncoming(3)).toEqual([]);

    core.history.redo();

    expect(nodeA.links.items).toEqual([{ t: 3, c: "#16a34a", w: 4, a: 1, d: 2 }]);
    expect(nodeN.links.items).toEqual([{ t: 2, c: "#16a34a", w: 4, a: 1, d: 2 }]);
  });

  it("вынос ноды (Alt) удаляет все её входящие и исходящие связи без обхода A->B и откатывается", () => {
    const nodeA = makeNode(1, 0, 0);
    const nodeN = makeNode(2, 150, 0);
    makeNode(3, 300, 0);

    core.links.add(nodeA, { t: 2, a: 1, d: 0 });
    core.links.add(nodeN, { t: 3, a: 1, d: 0 });

    const detachCmd = createDetachNodesLinksCommand([nodeN]);
    expect(detachCmd).not.toBeNull();
    core.history.execute(detachCmd!);

    expect(nodeA.links.items).toEqual([]);
    expect(nodeN.links.items).toEqual([]);
    // Обход A -> B не создаётся
    expect(core.links.getIncoming(3)).toEqual([]);

    core.history.undo();

    expect(nodeA.links.items).toEqual([{ t: 2, a: 1, d: 0 }]);
    expect(nodeN.links.items).toEqual([{ t: 3, a: 1, d: 0 }]);
    expect(core.links.getIncoming(2).map((r) => r.sourceLID)).toEqual([1]);
    expect(core.links.getIncoming(3).map((r) => r.sourceLID)).toEqual([2]);
  });

  it("нож (Ctrl+ПКМ) удаляет пересечённые связи одним BatchCommand, отменяется по Esc и откатывается по undo", () => {
    const nodeA = makeNode(1, 0, 0);
    makeNode(2, 300, 0);
    const nodeC = makeNode(3, 0, 300);
    makeNode(4, 300, 300);

    core.links.add(nodeA, { t: 2, a: 1, d: 0 });
    core.links.add(nodeC, { t: 4, a: 1, d: 0 });
    core.linksRenderer.flush();

    // Сначала проверяем отмену по Esc: связи не удаляются
    viewportEl.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 2,
        ctrlKey: true,
        clientX: 200,
        clientY: -20,
      }),
    );
    expect(core.linkCut.isActive).toBe(true);

    window.dispatchEvent(
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 200,
        clientY: 100,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        code: "Escape",
      }),
    );
    expect(core.linkCut.isActive).toBe(false);
    expect(nodeA.links.items).toHaveLength(1);
    expect(nodeC.links.items).toHaveLength(1);

    // Теперь режем только верхнюю связь A -> B (y=0..100), нижняя C -> D (y=300) остаётся
    viewportEl.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        button: 2,
        ctrlKey: true,
        clientX: 200,
        clientY: -20,
      }),
    );
    window.dispatchEvent(
      new MouseEvent("pointermove", {
        bubbles: true,
        clientX: 200,
        clientY: 60,
      }),
    );
    window.dispatchEvent(
      new MouseEvent("pointerup", {
        bubbles: true,
        button: 2,
        clientX: 200,
        clientY: 60,
      }),
    );

    expect(core.linkCut.isActive).toBe(false);
    expect(nodeA.links.items).toEqual([]);
    expect(nodeC.links.items).toEqual([{ t: 4, a: 1, d: 0 }]);

    core.history.undo();
    expect(nodeA.links.items).toEqual([{ t: 2, a: 1, d: 0 }]);
    expect(nodeC.links.items).toEqual([{ t: 4, a: 1, d: 0 }]);
  });

  it("перетаскивание C в цепочке A->C->B с Alt сразу показывает отрыв и связь A->B, а при отпускании замыкает A->B", () => {
    const nodeA = makeNode(1, 0, 0);
    const nodeC = makeNode(2, 150, 0);
    makeNode(3, 300, 0);

    core.links.add(nodeA, { t: 2, c: "#64748b", a: 1, d: 0 });
    core.links.add(nodeC, { t: 3, c: "#16a34a", w: 4, a: 1, d: 2 });
    core.linksRenderer.flush();

    expect(linksLayer.querySelectorAll(".desk-link-item")).toHaveLength(2);

    // Во время движения с Alt сразу скрываются A->C и C->B и рисуется preview A->B
    updateDragLinkGesturePreview({
      nodes: [nodeC],
      isAlt: true,
      wasMoving: true,
    });
    core.linksRenderer.flush();

    const previewItems = Array.from(
      linksLayer.querySelectorAll(".desk-link-item"),
    ) as SVGGElement[];
    expect(previewItems).toHaveLength(1);
    expect(previewItems[0]!.classList.contains("is-detach-preview")).toBe(true);
    expect(previewItems[0]!.dataset.sourceLid).toBe("1");
    expect(
      previewItems[0]!.querySelector(".desk-link-path")?.getAttribute("stroke"),
    ).toBe("#16a34a");
    // В модели связи ещё не изменены до отпускания
    expect(nodeA.links.items).toEqual([{ t: 2, c: "#64748b", a: 1, d: 0 }]);
    expect(nodeC.links.items).toEqual([{ t: 3, c: "#16a34a", w: 4, a: 1, d: 2 }]);

    // При отпускании Alt до отпускания мыши превью сбрасывается и возвращаются A->C и C->B
    updateDragLinkGesturePreview({
      nodes: [nodeC],
      isAlt: false,
      wasMoving: true,
    });
    core.linksRenderer.flush();
    expect(linksLayer.querySelectorAll(".desk-link-item")).toHaveLength(2);
    expect(linksLayer.querySelectorAll(".is-detach-preview")).toHaveLength(0);

    // Снова зажимаем Alt и отпускаем перетаскивание -> фиксируется замыкание A->B
    clearDragLinkGesturePreview();
    const cmds = applyDropLinkGesture({
      movedNodes: [nodeC],
      isAlt: true,
      wasMoving: true,
      pendingInsert: null,
    });
    expect(cmds.length).toBeGreaterThan(0);
    core.history.push(new BatchCommand(cmds));
    core.linksRenderer.flush();

    expect(nodeA.links.items).toEqual([{ t: 3, c: "#16a34a", w: 4, a: 1, d: 2 }]);
    expect(nodeC.links.items).toEqual([]);
    expect(core.links.getIncoming(2)).toEqual([]);
    expect(core.links.getIncoming(3).map((r) => r.sourceLID)).toEqual([1]);

    core.history.undo();
    expect(nodeA.links.items).toEqual([{ t: 2, c: "#64748b", a: 1, d: 0 }]);
    expect(nodeC.links.items).toEqual([{ t: 3, c: "#16a34a", w: 4, a: 1, d: 2 }]);
  });
});
