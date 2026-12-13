import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { Store } from "@/features/core/store";
import { History } from "@/features/core/history";
import { LinksManager } from "@/features/core/LinksManager";
import { LinksRenderer } from "@/features/links/LinksRenderer";
import { NodeManager } from "@/features/nodes/NodeManager";
import { SelectManager } from "@/features/core/SelectManager/SelectManager";
import {
  NODE_TYPES,
  registerNodeTypeDescriptor,
} from "@/features/nodes/node-registry";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { LNode_Reroute } from "@/features/nodes/LNode/LNode_Reroute";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import VReroute, { REROUTE_SIZE } from "@/features/nodes/VNode/VReroute";
import { createRerouteOnLink } from "@/features/core/commands/linkCommands";
import { deleteNodesFamilyWithHistory } from "@/features/nodes/nodeTrashManager";
import { DropSlotService } from "@/features/nodes/DropSlotService";
import { exportNodesToMarkdown } from "@/features/nodes/deskExportImport";
import { fromDB, toDB } from "@shared/types/INodeDB";

function createTextNode(lid: number, x: number, y: number, title = ""): LNode_TextEdit {
  const node = core.nodeManager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
  node._id = `id_${lid}`;
  node.lID = lid;
  node.x = x;
  node.y = y;
  node.title = title;
  core.nodeManager.registerNode(node);
  return node;
}

describe("Re-route нода (Блок Д)", () => {
  let linksLayer: SVGGElement;
  let nodesEl: HTMLDivElement;

  beforeEach(() => {
    registerNodeTypeDescriptor({
      type: NODE_TYPES.TEXT_EDIT.id,
      key: "text_edit",
      label: "Текстовая нода",
      LNodeClass: LNode_TextEdit,
      VNodeClass: VTextEdit,
      capabilities: { canClone: true, canFrame: true, canList: true },
    });
    registerNodeTypeDescriptor({
      type: NODE_TYPES.REROUTE.id,
      key: "reroute",
      label: "Точка связи",
      LNodeClass: LNode_Reroute,
      VNodeClass: VReroute,
      capabilities: { canClone: false, canFrame: false, canList: false },
    });

    core.store = new Store();
    core.history = new History();
    core.nodeManager = new NodeManager();
    core.nodeManager.init();
    core.selectManager = new SelectManager();
    core.links = new LinksManager();

    linksLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    nodesEl = document.createElement("div");

    core.desk = {
      nodesEl,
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
      createVNode: (node: any) => {
        const VCls = node.getVNodeType?.();
        if (!VCls) return null;
        const vNode = new VCls(node, nodesEl);
        node.vNode = vNode;
        vNode.init();
        vNode.render(false);
        return vNode;
      },
    } as any;

    core.linksRenderer = new LinksRenderer();
    core.linksRenderer.init();
  });

  afterEach(() => {
    core.linksRenderer?.destroy();
    core.links?.unmount();
    core.nodeManager?.unmount();
    core.history?.clear();
    DropSlotService.getInstance().clear();
  });

  it("createRerouteOnLink создаёт REROUTE по центру клика, разбивает связь A->B и откатывается через undo/redo", () => {
    const nodeA = createTextNode(1, 0, 0, "A");
    createTextNode(2, 300, 0, "B");
    core.links.add(nodeA, { t: 2, c: "#ef4444", w: 3, a: 1, d: 2 });

    const reroute = createRerouteOnLink(1, 0, 150, 100);
    expect(reroute).not.toBeNull();
    expect(reroute!.type).toBe(NODE_TYPES.REROUTE.id);
    expect(reroute!.frame).toBeUndefined();
    expect(reroute!.x).toBe(150 - REROUTE_SIZE / 2);
    expect(reroute!.y).toBe(100 - REROUTE_SIZE / 2);
    expect(reroute!.vNode?.width).toBe(REROUTE_SIZE);
    expect(reroute!.vNode?.height).toBe(REROUTE_SIZE);

    expect(nodeA.links.items).toEqual([
      { t: reroute!.lID!, c: "#ef4444", w: 3, a: 1, d: 2 },
    ]);
    expect(reroute!.links.items).toEqual([
      { t: 2, c: "#ef4444", w: 3, a: 1, d: 2 },
    ]);

    core.history.undo();
    expect(reroute!.inTrash).toBe(true);
    expect(nodeA.links.items).toEqual([
      { t: 2, c: "#ef4444", w: 3, a: 1, d: 2 },
    ]);
    expect(reroute!.links.items).toEqual([]);

    core.history.redo();
    expect(reroute!.inTrash).toBe(false);
    expect(nodeA.links.items).toEqual([
      { t: reroute!.lID!, c: "#ef4444", w: 3, a: 1, d: 2 },
    ]);
    expect(reroute!.links.items).toEqual([
      { t: 2, c: "#ef4444", w: 3, a: 1, d: 2 },
    ]);
  });

  it("двойной клик по линии в LinksRenderer создаёт reroute-ноду", () => {
    const nodeA = createTextNode(1, 0, 0, "A");
    createTextNode(2, 300, 0, "B");
    core.links.add(nodeA, { t: 2, c: "#3b82f6", w: 2, a: 1, d: 0 });
    core.linksRenderer.scheduleRenderAll();
    core.linksRenderer.flush();

    const itemEl = linksLayer.querySelector(".desk-link-item") as SVGGElement | null;
    expect(itemEl).not.toBeNull();

    const dblEvent = new MouseEvent("dblclick", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 160,
      clientY: 20,
    });
    itemEl!.dispatchEvent(dblEvent);

    const reroutes = Array.from(core.nodeManager.nodes.values()).filter(
      (n) => n.type === NODE_TYPES.REROUTE.id,
    );
    expect(reroutes).toHaveLength(1);
    expect(nodeA.links.items[0]?.t).toBe(reroutes[0]!.lID);
    expect(reroutes[0]!.links.items[0]?.t).toBe(2);
  });

  it("исключает reroute из списков, DropSlotService и текстового экспорта Markdown", () => {
    const nodeA = createTextNode(1, 0, 0, "Первая");
    const nodeB = createTextNode(2, 0, 40, "Вторая");
    const reroute = core.nodeManager.createNode({
      x: 100,
      y: 20,
      type: NODE_TYPES.REROUTE.id,
    });
    core.nodeManager.ensureLID(reroute);

    expect(reroute.list.setParent(nodeA, 0)).toEqual([]);
    expect(reroute.list.parentNode).toBeNull();

    expect(nodeB.list.setParent(reroute, 0)).toEqual([]);
    expect(nodeB.list.parentNode).toBeNull();

    expect(
      DropSlotService.getInstance().calculateSlot(new Set([reroute]), false),
    ).toBeNull();

    const md = exportNodesToMarkdown([nodeA, reroute, nodeB]);
    expect(md).toBe("- Первая\n- Вторая");
  });

  it("удаление reroute замыкает цепочку A->R->B в A->B и откатывается через undo", async () => {
    const nodeA = createTextNode(1, 0, 0, "A");
    createTextNode(2, 300, 0, "B");
    core.links.add(nodeA, { t: 2, c: "#10b981", w: 3, a: 1, d: 1 });

    const reroute = createRerouteOnLink(1, 0, 150, 0)!;
    expect(reroute).not.toBeNull();

    await deleteNodesFamilyWithHistory(core.nodeManager, [reroute], false);
    expect(reroute.inTrash).toBe(true);
    expect(nodeA.links.items).toEqual([
      { t: 2, c: "#10b981", w: 3, a: 1, d: 1 },
    ]);

    core.history.undo();
    expect(reroute.inTrash).toBe(false);
    expect(nodeA.links.items).toEqual([
      { t: reroute.lID!, c: "#10b981", w: 3, a: 1, d: 1 },
    ]);
    expect(reroute.links.items).toEqual([
      { t: 2, c: "#10b981", w: 3, a: 1, d: 1 },
    ]);
  });

  it("сериализует reroute и его связи K через toDB/fromDB", () => {
    const reroute = core.nodeManager.createNode({
      x: 40,
      y: 80,
      type: NODE_TYPES.REROUTE.id,
    }) as LNode_Reroute;
    reroute.lID = 10;
    reroute.links.add({ t: 20, c: "#f59e0b", w: 2, a: 1, d: 0 });

    const db = toDB(reroute);
    expect(db.T).toBe(NODE_TYPES.REROUTE.id);
    expect(db.K).toEqual([{ t: 20, c: "#f59e0b", w: 2, a: 1, d: 0 }]);

    const restored = new LNode_Reroute();
    fromDB(db, restored);
    expect(restored.type).toBe(NODE_TYPES.REROUTE.id);
    expect(restored.links.items).toEqual([
      { t: 20, c: "#f59e0b", w: 2, a: 1, d: 0 },
    ]);
  });
});
