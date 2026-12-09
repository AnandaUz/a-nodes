import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { History } from "@/features/core/history";
import { core } from "@/features/core/core";
import api from "@/features/core/api";
import { NODE_TYPES, registerNodeType } from "@/features/nodes/node-registry";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { LNode_TEClone } from "@/features/nodes/LNode/LNode_TEClone";
import { LNode_OutProxy } from "@/features/nodes/LNode/LNode_OutProxy";

registerNodeType(NODE_TYPES.TEXT_EDIT.id, LNode_TextEdit);
registerNodeType(NODE_TYPES.TEXT_EDIT_CLONE.id, LNode_TEClone);
import {
  deleteNodesFamilyWithHistory,
  putNodeInTrash,
} from "@/features/nodes/nodeTrashManager";
import { diffDeskSnapshot } from "@/features/nodes/nodeSnapshotDiff";
import { setupNodeTestEnv, type NodeTestEnv } from "../LNode/__tests__/testHelpers";
import { patchFlagInS } from "@shared/types/INodeDB";

describe("Клоны, !нодПайдж (LNode_OutProxy) и !репитМод", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupNodeTestEnv();
    core.history = new History();
    const origCreate = core.nodeRenderer.createVNode;
    core.nodeRenderer.createVNode = (node: any) => {
      const vNode = origCreate(node);
      if (vNode) {
        vNode.render = vi.fn();
        vNode.show = () => vNode.body?.classList.remove("hidden");
        vNode.hide = () => vNode.body?.classList.add("hidden");
      }
      return vNode;
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    env.cleanup();
  });

  it("putNodeInTrash с withClones=true на единственном клоне удаляет и оригинал", () => {
    const manager = core.nodeManager;
    const orig = manager.createNode({
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 0,
      y: 0,
    }) as LNode_TextEdit;
    orig.title = "Оригинал";
    const soleClone = manager.create_TextEditCloneNode(orig, 50, 50);

    putNodeInTrash(manager, soleClone, true);

    expect(soleClone.inTrash).toBe(true);
    expect(orig.inTrash).toBe(true);
  });

  it("create_TextEditCloneNode наследует repeatMode.mode и repeatMode.date от источника", () => {
    const manager = core.nodeManager;
    const orig = manager.createNode({
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 0,
      y: 0,
    }) as LNode_TextEdit;
    orig.repeatMode.mode = 4;
    orig.repeatMode.date = new Date(2030, 4, 15);

    const clone = manager.create_TextEditCloneNode(orig, 30, 30);

    expect(clone.repeatMode.mode).toBe(4);
    expect(clone.repeatMode.date?.getFullYear()).toBe(2030);
    expect(clone.repeatMode.date?.getMonth()).toBe(4);
    expect(clone.repeatMode.date?.getDate()).toBe(15);
  });

  it("diffDeskSnapshot заменяет клон (T=3) на оригинал (T=1) при промоуте и обратно при откате, сохраняя детей", () => {
    const manager = core.nodeManager;
    const clone = manager.createNode({
      type: NODE_TYPES.TEXT_EDIT_CLONE.id,
      x: 100,
      y: 200,
    }) as LNode_TEClone;
    clone._id = "6b18f7000000000000000101";
    clone.lID = 20;
    clone.clones.sourceNodeId = "6b18f7000000000000000100";

    const child = manager.createNode({
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 120,
      y: 230,
    }) as LNode_TextEdit;
    child._id = "6b18f7000000000000000102";
    child.list.setParent(clone, 0);

    diffDeskSnapshot(
      manager,
      {
        pageNode: null,
        nodes: [
          {
            _id: "6b18f7000000000000000101",
            T: NODE_TYPES.TEXT_EDIT.id,
            t: "Промоутнутый",
            x: 100,
            y: 200,
            s: 20,
          },
        ],
      },
      { isDelta: true },
    );

    const promoted = manager.getNodeById("6b18f7000000000000000101");
    expect(promoted).toBeInstanceOf(LNode_TextEdit);
    expect(promoted).not.toBeInstanceOf(LNode_TEClone);
    expect(promoted?.list.children?.has(child)).toBe(true);
    expect(child.list.parentNode).toBe(promoted);

    // Откат: сервер вернул T=3
    diffDeskSnapshot(
      manager,
      {
        pageNode: null,
        nodes: [
          {
            _id: "6b18f7000000000000000101",
            T: NODE_TYPES.TEXT_EDIT_CLONE.id,
            t: "Промоутнутый",
            c: "6b18f7000000000000000100",
            x: 100,
            y: 200,
            s: 20,
          },
        ],
      },
      { isDelta: true },
    );

    const reverted = manager.getNodeById("6b18f7000000000000000101");
    expect(reverted).toBeInstanceOf(LNode_TEClone);
    expect(reverted?.list.children?.has(child)).toBe(true);
  });

  it("diffDeskSnapshot скрывает и показывает корневую ноду в DOM при изменении hiddenBD через дельту", () => {
    const manager = core.nodeManager;
    const node = manager.createNode({
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 10,
      y: 20,
    }) as LNode_TextEdit;
    node._id = "6b18f7000000000000000201";
    node.title = "Задача";
    const body = document.createElement("div");
    node.vNode = {
      body,
      hide: () => body.classList.add("hidden"),
      show: () => body.classList.remove("hidden"),
      render: vi.fn(),
      applyPosition: vi.fn(),
      renderSVG: vi.fn(),
      refreshListBtns: vi.fn(),
    } as any;

    diffDeskSnapshot(
      manager,
      {
        pageNode: null,
        nodes: [
          {
            _id: "6b18f7000000000000000201",
            T: NODE_TYPES.TEXT_EDIT.id,
            t: "Задача",
            x: 10,
            y: 20,
            s: patchFlagInS(0, "hiddenBD", true),
          },
        ],
      },
      { isDelta: true },
    );

    expect(node.hiddenBD).toBe(true);
    expect(node.hidden).toBe(true);
    expect(body.classList.contains("hidden")).toBe(true);

    diffDeskSnapshot(
      manager,
      {
        pageNode: null,
        nodes: [
          {
            _id: "6b18f7000000000000000201",
            T: NODE_TYPES.TEXT_EDIT.id,
            t: "Задача",
            x: 10,
            y: 20,
            s: patchFlagInS(0, "hiddenBD", false),
          },
        ],
      },
      { isDelta: true },
    );

    expect(node.hiddenBD).toBe(false);
    expect(node.hidden).toBe(false);
    expect(body.classList.contains("hidden")).toBe(false);
  });

  it("deleteNodesFamilyWithHistory поддерживает LNode_OutProxy и регистрирует Ctrl+Z/Ctrl+Y", async () => {
    const manager = core.nodeManager;
    core.history = new History();
    const proxy = new LNode_OutProxy();
    proxy._id = "6b18f7079d24208436b941b2";
    proxy.remoteNodeId = "6b18f7079d24208436b941b2";

    const beforeSnaps = [
      { _id: "6b18f7079d24208436b941b2", inTrash: false, T: 3, t: "тест1" },
    ];
    const afterSnaps = [
      { _id: "6b18f7079d24208436b941b2", inTrash: true, T: 3, t: "тест1" },
    ];

    const deleteSpy = vi.spyOn(api, "deleteNodesFamily").mockResolvedValue({
      success: true,
      deletedIds: ["6b18f7079d24208436b941b2"],
      updatedIds: [],
      promotedIds: [],
      affectedPageIds: ["6a202840c694fa28ab705628"],
      beforeSnapshots: beforeSnaps,
      afterSnapshots: afterSnaps,
      serverTime: "2026-12-09T07:00:00.000Z",
    });
    const applySpy = vi.spyOn(api, "applyFamilySnapshots").mockResolvedValue({
      success: true,
      updatedIds: ["6b18f7079d24208436b941b2"],
      affectedPageIds: ["6a202840c694fa28ab705628"],
      serverTime: "2026-12-09T07:00:01.000Z",
    });
    const refreshDeltaMock = vi.fn().mockResolvedValue(undefined);
    core.serverPersistence = {
      refreshDelta: refreshDeltaMock,
      hasPendingDirtyNodes: () => false,
      flushNow: vi.fn(),
    } as any;

    await deleteNodesFamilyWithHistory(manager, [proxy], true);

    expect(deleteSpy).toHaveBeenCalledWith(["6b18f7079d24208436b941b2"], true);
    expect(refreshDeltaMock).toHaveBeenCalledWith("2026-12-09T07:00:00.000Z");

    core.history.undo();
    await Promise.resolve();
    expect(applySpy).toHaveBeenCalledWith(beforeSnaps);

    core.history.redo();
    await Promise.resolve();
    expect(applySpy).toHaveBeenCalledWith(afterSnaps);
  });

  it("deleteNodesFamilyWithHistory оптимистично удаляет ноду и клоны до ответа сервера", async () => {
    core.serverPersistence = undefined as any;
    const manager = core.nodeManager;
    const main = manager.createNode({
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 0,
      y: 0,
    }) as LNode_TextEdit;
    main._id = "main-opt";
    main.title = "Главная";

    const clone = manager.create_TextEditCloneNode(main, 50, 50);
    clone._id = "clone-opt";
    manager.registerNode(clone);

    let resolveDelete!: (val: any) => void;
    const deletePromise = new Promise((res) => {
      resolveDelete = res;
    });
    vi.spyOn(api, "deleteNodesFamily").mockReturnValue(deletePromise as any);

    core.serverPersistence = {
      refreshDelta: vi.fn().mockResolvedValue(undefined),
      hasPendingDirtyNodes: () => false,
      flushNow: vi.fn(),
    } as any;

    const actionPromise = deleteNodesFamilyWithHistory(manager, [main], true);

    expect(main.inTrash).toBe(true);
    expect(clone.inTrash).toBe(true);
    expect(manager.getNodeById("main-opt")).toBeUndefined();
    expect(manager.getNodeById("clone-opt")).toBeUndefined();

    resolveDelete({
      success: true,
      deletedIds: ["main-opt", "clone-opt"],
      updatedIds: [],
      promotedIds: [],
      affectedPageIds: [],
      beforeSnapshots: [],
      afterSnapshots: [],
      serverTime: "2026-12-09T07:05:00.000Z",
    });
    await actionPromise;
  });
});
