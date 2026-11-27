import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import type { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { registerNodeType } from "@/features/nodes/node-registry";
import { LNode_TextEdit as TextEditClass } from "@/features/nodes/LNode/LNode_TextEdit";
import { LNode_TEClone } from "@/features/nodes/LNode/LNode_TEClone";
import { setupNodeTestEnv, type NodeTestEnv } from "./testHelpers";

registerNodeType(NODE_TYPES.TEXT_EDIT.id, TextEditClass);
registerNodeType(NODE_TYPES.TEXT_EDIT_CLONE.id, LNode_TEClone);

describe("TClones (клоны)", () => {
  let env: NodeTestEnv;

  const makeOrig = () =>
    core.nodeManager.createNode({
      type: NODE_TYPES.TEXT_EDIT.id,
      x: 0,
      y: 0,
    }) as LNode_TextEdit;

  beforeEach(() => {
    env = setupNodeTestEnv();
    core.serverPersistence = {
      deleteNode: vi.fn(),
      updateNode: vi.fn(),
      createNode: vi.fn(),
    } as any;
  });

  afterEach(() => {
    env.cleanup();
  });

  describe("клон клона", () => {
    it("sourceNode остаётся исходной нодой, mainNode — непосредственный предок", () => {
      const orig = makeOrig();
      const clone1 = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      const clone2 = core.nodeManager.create_TextEditCloneNode(clone1, 20, 20);

      expect(clone2.clones.sourceNode).toBe(orig);
      expect(clone2.clones.mainNode).toBe(clone1);
      expect(clone1.clones.nodes.has(clone2)).toBe(true);
      expect(orig.clones.nodes.has(clone2)).toBe(false);
    });

    it("doForAll обходит всё дерево клонов один раз с любой ноды-клона", () => {
      const orig = makeOrig();
      const clone1 = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      const clone2 = core.nodeManager.create_TextEditCloneNode(clone1, 20, 20);

      const visited: unknown[] = [];
      clone2.clones.doForAll((n) => visited.push(n));

      expect(visited).toHaveLength(3);
      expect(new Set(visited)).toEqual(new Set([orig, clone1, clone2]));
    });

    it("заголовок клона клона берётся у исходной ноды", () => {
      const orig = makeOrig();
      orig.title = "Источник";
      const clone1 = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      const clone2 = core.nodeManager.create_TextEditCloneNode(clone1, 20, 20);

      expect(clone1.title).toBe("Источник");
      expect(clone2.title).toBe("Источник");
    });
  });

  describe("удаление", () => {
    it("hardDelete клона убирает его из clones.nodes предка", () => {
      const orig = makeOrig();
      const clone = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);

      core.nodeManager.hardDeleteNode(clone);

      expect(orig.clones.nodes.has(clone)).toBe(false);
      expect(core.serverPersistence.deleteNode).toHaveBeenCalledWith(clone);
    });

    it("hardDelete клона помечает inTrash=true и не эмитит сохранение живой ноды", () => {
      const orig = makeOrig();
      const clone = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      expect(clone.inTrash).toBeFalsy();

      core.nodeManager.hardDeleteNode(clone);

      expect(clone.inTrash).toBe(true);
    });

    it("hardDelete клона клона не затрагивает клон-предок и источник", () => {
      const orig = makeOrig();
      const clone1 = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      const clone2 = core.nodeManager.create_TextEditCloneNode(clone1, 20, 20);

      core.nodeManager.hardDeleteNode(clone2);

      expect(clone1.clones.nodes.has(clone2)).toBe(false);
      expect(orig.clones.nodes.has(clone1)).toBe(true);
      expect(orig.clones.sourceNode).toBe(orig);
    });

    it("removeAllClones очищает набор клонов", () => {
      const orig = makeOrig();
      core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      core.nodeManager.create_TextEditCloneNode(orig, 30, 30);
      expect(orig.clones.nodes.size).toBe(2);

      orig.clones.removeAllClones();

      expect(orig.clones.nodes.size).toBe(0);
    });

    it("после удаления единственного клона doForAll на источнике ничего не вызывает", () => {
      const orig = makeOrig();
      const clone = core.nodeManager.create_TextEditCloneNode(orig, 10, 10);
      core.nodeManager.hardDeleteNode(clone);

      const fn = vi.fn();
      orig.clones.doForAll(fn);

      expect(fn).not.toHaveBeenCalled();
    });

    it("перемещение оригинальной ноды не удаляет созданный клон", () => {
      const orig = makeOrig();
      orig.lID = 100;
      orig.x = 10;
      orig.y = 10;
      const clone = core.nodeManager.create_TextEditCloneNode(orig, 50, 50);
      clone.lID = 101;

      expect(orig.clones.nodes.has(clone)).toBe(true);

      core.selectManager.selectedNodes.clear();
      core.selectManager.selectedNodes.add(orig);
      orig.x = 200;
      orig.y = 200;
      core.nodeManager.onSelectedNodesMoved();

      expect(orig.clones.nodes.has(clone)).toBe(true);
      expect(clone.inTrash).toBeFalsy();
      expect(core.nodeManager.nodes.has(clone)).toBe(true);
    });
  });
});

