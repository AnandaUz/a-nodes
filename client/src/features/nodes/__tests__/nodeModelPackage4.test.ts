import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupNodeTestEnv, type NodeTestEnv } from "../LNode/__tests__/testHelpers";
import { core } from "@/features/core/core";
import { NODE_TYPES } from "../node-registry";
import { LNode_TextEdit } from "../LNode/LNode_TextEdit";
import { putNodeInTrash, restoreNodeFromTrash, createDeleteCommand } from "../nodeTrashManager";
import { processNodeLinksAndCompatibility } from "../nodeInstantiate";
import { clearParent } from "../LNode/listHierarchy";
import { areNodesEqual } from "../snapshotUtils";
import type { INodeDB } from "@shared/types/INodeDB";

describe("Пакет 4: Клиентская модель (LNode, клоны, корзина)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupNodeTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("№28: copyNode обычной ноды от клона сохраняет правильный тип", () => {
    const manager = core.nodeManager;
    const orig = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id, x: 0, y: 0 }) as LNode_TextEdit;
    orig.title = "Оригинал";

    const clone = manager.create_TextEditCloneNode(orig, 10, 10);
    expect(clone.type).toBe(NODE_TYPES.TEXT_EDIT_CLONE.id);

    const normalCopy = manager.copyNode(clone, {
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 20,
      y: 20,
    });

    expect(normalCopy).not.toBeNull();
    expect(normalCopy?.type).toBe(NODE_TYPES.TEXT_EDIT.id);
    expect((normalCopy as any).clones?.mainNode).toBeUndefined();
  });

  it("№29 & №30: клон корректно связывается с sourceNode и удаляется из mainNode.clones.nodes", () => {
    const manager = core.nodeManager;
    const orig = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id, x: 0, y: 0 }) as LNode_TextEdit;
    orig.title = "Главный узел";

    const clone = manager.create_TextEditCloneNode(orig, 10, 10);
    expect(orig.clones.sourceNode).toBe(orig);
    expect(clone.clones.sourceNode).toBe(orig);
    expect(orig.clones.nodes.has(clone)).toBe(true);

    putNodeInTrash(manager, clone, false);
    expect(orig.clones.nodes.has(clone)).toBe(false);

    restoreNodeFromTrash(manager, clone, false);
    expect(orig.clones.nodes.has(clone)).toBe(true);
  });

  it("№68: doForAll защищен от бесконечных циклов в дереве клонов", () => {
    const manager = core.nodeManager;
    const nodeA = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id }) as LNode_TextEdit;
    const nodeB = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id }) as LNode_TextEdit;

    nodeA.clones.sourceNode = nodeA;
    nodeA.clones.nodes.add(nodeB);
    nodeB.clones.nodes.add(nodeA);

    let count = 0;
    expect(() => {
      nodeA.clones.doForAll(() => {
        count++;
      });
    }).not.toThrow();
    expect(count).toBe(2);
  });

  it("№67: areNodesEqual сравнивает поле c клонов", () => {
    const nodeA: INodeDB = { _id: "1", T: 2, c: "orig_1" };
    const nodeB: INodeDB = { _id: "1", T: 2, c: "orig_2" };
    const nodeC: INodeDB = { _id: "1", T: 2, c: "orig_1" };

    expect(areNodesEqual(nodeA, nodeB)).toBe(false);
    expect(areNodesEqual(nodeA, nodeC)).toBe(true);
  });

  it("№65: createDeleteCommand.undo восстанавливает детей в прямом порядке", () => {
    const manager = core.nodeManager;
    const parent = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id }) as LNode_TextEdit;
    const child1 = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id }) as LNode_TextEdit;
    const child2 = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id }) as LNode_TextEdit;

    child1.list.setParent(parent, 0);
    child1.list.tab = 1;
    child2.list.setParent(parent, 1);
    child2.list.tab = 2;

    const cmd = createDeleteCommand(manager, parent, false);
    cmd.execute();
    expect(parent.inTrash).toBe(true);

    cmd.undo();
    expect(parent.inTrash).toBe(false);
    expect(child1.list.tab).toBe(1);
    expect(child2.list.tab).toBe(2);
  });

  it("processNodeLinksAndCompatibility сохраняет parentLID, если родитель временно не найден", () => {
    const manager = core.nodeManager;
    const node = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id }) as LNode_TextEdit;
    node.list.parentLID = 9999; // Родителю присвоен LID, но в manager он еще не зарегистрирован

    processNodeLinksAndCompatibility(node, manager);

    // parentLID не должен сбрасываться в undefined, чтобы связь не потерялась при автосохранении
    expect(node.list.parentLID).toBe(9999);
    expect(node.list.parentNode).toBeNull();
  });

  it("clearParent фиксирует координаты ноды относительно родителя, если у ноды были нули", () => {
    const manager = core.nodeManager;
    const parent = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id, x: 500, y: 300 }) as LNode_TextEdit;
    const child = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id, x: 0, y: 0 }) as LNode_TextEdit;

    child.list.initParent(parent);
    child.list.tab = 1;
    // Сбрасываем сырые x и y в 0 (как после fromDB до вызова clearParent)
    child.setRawX(0);
    child.setRawY(0);

    clearParent(child.list, child);

    expect(child.list.parentNode).toBeNull();
    expect(child.list.parentLID).toBeUndefined();
    // Координаты должны быть вычислены относительно родителя, а не остаться в (0, 0)
    expect(child.x).toBeGreaterThan(0);
    expect(child.y).toBeGreaterThan(0);
  });
});
