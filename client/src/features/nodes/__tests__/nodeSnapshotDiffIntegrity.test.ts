import { describe, it, expect, beforeEach, vi } from "vitest";
import { NodeManager } from "../NodeManager";
import { diffDeskSnapshot, applyPendingRemoteUpdate } from "../nodeSnapshotDiff";
import { NODE_TYPES } from "../node-registry";
import type { LNode_TextEdit } from "../LNode/LNode_TextEdit";

describe("Целостность графа при diffDeskSnapshot (Этап 6)", () => {
  let manager: NodeManager;

  beforeEach(() => {
    manager = new NodeManager();
  });

  it("детерминированно разрешает коллизию lID: побеждает узел с большим числом связей", () => {
    // Узел 1 с дочерним элементом
    const node1 = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    node1._id = "id-bbb";
    node1.lID = 42;
    manager.registerNode(node1);

    const child = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    child._id = "id-child";
    child.lID = 43;
    child.list.parentLID = 42;
    child.list.parentNode = node1;
    if (!node1.list.children) node1.list.children = new Set();
    node1.list.children.add(child);
    manager.registerNode(child);

    // Узел 2 без связей, но с тем же lID = 42
    const node2 = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    node2._id = "id-aaa";
    node2.lID = 42;
    manager.registerNode(node2);

    diffDeskSnapshot(manager, { nodes: [], pageNode: null }, { isDelta: true });

    // node1 имел связи -> он должен сохранить lID = 42
    expect(node1.lID).toBe(42);
    // node2 без связей -> ему должен быть назначен новый свободный lID != 42
    expect(node2.lID).not.toBe(42);
    expect(manager.getNodeByLID(42)).toBe(node1);
  });

  it("детерминированно разрешает коллизию lID при равных связях: побеждает меньший _id", () => {
    const nodeA = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    nodeA._id = "000000000000000000000001";
    nodeA.lID = 77;
    manager.registerNode(nodeA);

    const nodeB = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    nodeB._id = "000000000000000000000002";
    nodeB.lID = 77;
    manager.registerNode(nodeB);

    diffDeskSnapshot(manager, { nodes: [], pageNode: null }, { isDelta: true });

    // Меньший _id побеждает
    expect(nodeA.lID).toBe(77);
    expect(nodeB.lID).not.toBe(77);
    expect(manager.getNodeByLID(77)).toBe(nodeA);
  });

  it("санитирует связи списка при удалении родительской ноды в дельте", () => {
    const parent = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    parent._id = "parent-id";
    parent.lID = 10;
    manager.registerNode(parent);

    const child = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    child._id = "child-id";
    child.lID = 11;
    child.list.parentLID = 10;
    child.list.parentNode = parent;
    child.list.tab = 1;
    child.list.index = 0;
    if (!parent.list.children) parent.list.children = new Set();
    parent.list.children.add(child);
    manager.registerNode(child);

    // Удаляем родительский узел через дельту
    diffDeskSnapshot(
      manager,
      { nodes: [], pageNode: null, removedIds: ["parent-id"] },
      { isDelta: true },
    );

    expect(manager.getNodeById("parent-id")).toBeUndefined();
    expect(child.list.parentNode).toBeNull();
    expect(child.list.parentLID).toBe(0);
    expect(child.list.tab).toBe(0);
  });

  it("applyPendingRemoteUpdate сохраняет lID и координаты дочерней ноды списка при пустых x/y в снимке", () => {
    const parent = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    parent._id = "parent-id";
    parent.lID = 100;
    parent.x = 500;
    parent.y = 200;
    manager.registerNode(parent);

    const child = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    child._id = "child-id";
    child.lID = 2771;
    child.x = 500;
    child.y = 225;
    child.title = "локальный текст";
    child.list.parentLID = 100;
    child.list.parentNode = parent;
    child.list.index = 0;
    if (!parent.list.children) parent.list.children = new Set();
    parent.list.children.add(child);
    manager.registerNode(child);

    child.pendingRemoteUpdate = {
      _id: "child-id",
      T: NODE_TYPES.TEXT_EDIT.id,
      t: "",
      x: null,
      y: null,
      v: 1,
    };

    applyPendingRemoteUpdate(child, manager, { preserveTitle: true });

    expect(child.lID).toBe(2771);
    expect(manager.getNodeByLID(2771)).toBe(child);
    expect(child.x).toBe(500);
    expect(child.y).toBe(200);
    expect(child.title).toBe("локальный текст");
  });

  it("diffDeskSnapshot при обновлении snapshot.pageNode не регистрирует manager.pageNode в manager.nodes", () => {
    diffDeskSnapshot(
      manager,
      {
        nodes: [],
        pageNode: {
          _id: "6af196eecd99b1a7ccf76eeb",
          T: NODE_TYPES.PAGE.id,
          t: "Тестовая страница",
          x: 100,
          y: 179,
          v: 1,
        },
      },
      { isDelta: false },
    );

    expect(manager.pageNode).toBeDefined();
    expect(manager.pageNode?._id).toBe("6af196eecd99b1a7ccf76eeb");
    expect(manager.pageNode?.title).toBe("Тестовая страница");
    expect(manager.nodes.has(manager.pageNode!)).toBe(false);
    expect(manager.nodesById.has("6af196eecd99b1a7ccf76eeb")).toBe(false);
  });

  it("пересчитывает позиции группы без пробелов при удалении дочерней ноды в дельте", () => {
    const parent = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    parent._id = "group-parent";
    parent.x = 100;
    parent.y = 100;
    parent.lID = 10;
    parent.list.isListOpen = true;
    manager.registerNode(parent);

    const child1 = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    child1._id = "group-child-1";
    child1.lID = 11;
    child1.list.parentLID = 10;
    child1.list.parentNode = parent;
    if (!parent.list.children) parent.list.children = new Set();
    parent.list.children.add(child1);
    manager.registerNode(child1);

    const child2 = manager.addNode(NODE_TYPES.TEXT_EDIT.id) as LNode_TextEdit;
    child2._id = "group-child-2";
    child2.lID = 12;
    child2.list.parentLID = 10;
    child2.list.parentNode = parent;
    parent.list.children.add(child2);
    manager.registerNode(child2);

    const setPosSpy = vi.spyOn(parent.list, "setPositionForChildren");

    diffDeskSnapshot(
      manager,
      { nodes: [], pageNode: null, removedIds: ["group-child-1"] },
      { isDelta: true },
    );

    expect(Boolean(parent.list.children?.has(child1))).toBe(false);
    expect(setPosSpy).toHaveBeenCalledTimes(1);
  });
});
