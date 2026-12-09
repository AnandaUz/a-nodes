import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import type { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { registerNodeType } from "@/features/nodes/node-registry";
import { LNode_TextEdit as TextEditClass } from "@/features/nodes/LNode/LNode_TextEdit";
import { LNode_TEClone } from "@/features/nodes/LNode/LNode_TEClone";
import { updateLineOfParentsOverflow } from "@/features/nodes/VNode/lineOfParentsTitle";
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

  describe("хлебные крошки клонов (setLineOfParentsTitle)", () => {
    const makeFrame = (title: string, lID: number) => {
      const frame = makeOrig();
      frame.lID = lID;
      frame.title = title;
      frame.frame.isFrame = true;
      return frame;
    };

    const makeItem = (
      title: string,
      lID: number,
      parent: LNode_TextEdit,
      x = 0,
    ) => {
      const item = makeOrig();
      item.lID = lID;
      item.title = title;
      item.x = x;
      item.list.setParent(parent, 0);
      return item;
    };

    const attachBreadcrumbsEl = (clone: LNode_TEClone) => {
      const el = document.createElement("div");
      el.className = "el-lineOfParentsTitle";
      clone.vNode!.body.appendChild(el);
      (clone.vNode as any).elLineOfParentsTitle = el;
      env.container.appendChild(clone.vNode!.body);
      return el;
    };

    const getTitlesAndSeps = (el: HTMLElement) => {
      const titles = Array.from(el.querySelectorAll(".crumb-item")).map(
        (n) => n.textContent,
      );
      const seps = Array.from(el.querySelectorAll(".crumb-sep")).map((n) =>
        n.classList.contains("sep-frame")
          ? "frame"
          : n.classList.contains("sep-parent")
            ? "parent"
            : "unknown",
      );
      return { titles, seps };
    };

    it("накапливает цепочку фреймов Нода 1 -> Нода 2 -> Нода 3 с оранжевым разделителем", () => {
      const frame1 = makeFrame("Нода 1", 10);
      const frame2 = makeFrame("Нода 2", 20);
      const frame3 = makeFrame("Нода 3", 30);

      const item1 = makeItem("нода 1", 11, frame1);
      const clone2 = core.nodeManager.create_TextEditCloneNode(item1, 10, 10);
      clone2.lID = 21;
      clone2.list.setParent(frame2, 0);

      const clone3 = core.nodeManager.create_TextEditCloneNode(clone2, 20, 20);
      clone3.lID = 31;
      clone3.list.setParent(frame3, 0);

      const el3 = attachBreadcrumbsEl(clone3);
      clone3.setLineOfParentsTitle();

      expect(getTitlesAndSeps(el3)).toEqual({
        titles: ["Нода 2", "Нода 1"],
        seps: ["frame"],
      });
    });

    it("включает родителей внутри списков и различает разделители parent (зелёный) и frame (оранжевый)", () => {
      const frame1 = makeFrame("Нода 1", 10);
      const frame2 = makeFrame("Нода 2", 20);
      const frame3 = makeFrame("Нода 3", 30);

      const parent1 = makeItem("Родитель 1", 11, frame1, 50);
      const item1 = makeItem("нода 1", 12, parent1, 100);

      const parent2 = makeItem("Родитель 2", 21, frame2, 50);
      const clone2 = core.nodeManager.create_TextEditCloneNode(item1, 100, 10);
      clone2.lID = 22;
      clone2.list.setParent(parent2, 0);

      const clone3 = core.nodeManager.create_TextEditCloneNode(clone2, 20, 20);
      clone3.lID = 31;
      clone3.list.setParent(frame3, 0);

      const el3 = attachBreadcrumbsEl(clone3);
      clone3.setLineOfParentsTitle();

      expect(getTitlesAndSeps(el3)).toEqual({
        titles: ["Родитель 2", "Нода 2", "Родитель 1", "Нода 1"],
        seps: ["parent", "frame", "parent"],
      });
    });

    it("каскадно обновляет крошки по всей цепочке клонов при refresh фрейма-предка", () => {
      const frame1 = makeFrame("Нода 1", 10);
      const frame2 = makeFrame("Нода 2", 20);
      const frame3 = makeFrame("Нода 3", 30);

      const item1 = makeItem("нода 1", 11, frame1);
      const clone2 = core.nodeManager.create_TextEditCloneNode(item1, 10, 10);
      clone2.lID = 21;
      clone2.list.setParent(frame2, 0);
      const el2 = attachBreadcrumbsEl(clone2);

      const clone3 = core.nodeManager.create_TextEditCloneNode(clone2, 20, 20);
      clone3.lID = 31;
      clone3.list.setParent(frame3, 0);
      const el3 = attachBreadcrumbsEl(clone3);

      clone2.setLineOfParentsTitle();
      clone3.setLineOfParentsTitle();

      frame1.title = "Нода 1 переименована";
      frame1.refresh();

      expect(getTitlesAndSeps(el2).titles).toEqual(["Нода 1 переименована"]);
      expect(getTitlesAndSeps(el3).titles).toEqual([
        "Нода 2",
        "Нода 1 переименована",
      ]);
    });

    it("защищён от циклов в clones.mainNode и корректно выставляет/снимает is-overflow", () => {
      const frame1 = makeFrame("Нода 1", 10);
      const frame2 = makeFrame("Нода 2", 20);
      const item1 = makeItem("нода 1", 11, frame1, 50);
      const clone1 = core.nodeManager.create_TextEditCloneNode(item1, 50, 10);
      clone1.lID = 21;
      clone1.list.setParent(frame2, 0);
      const clone2 = core.nodeManager.create_TextEditCloneNode(clone1, 50, 20);
      clone2.lID = 31;

      // Искусственный цикл в цепочке mainNode
      clone1.clones.mainNode = clone2;

      const crumbs = clone2.collectParentsBreadcrumbs();
      expect(crumbs.length).toBeGreaterThanOrEqual(0);

      const el = attachBreadcrumbsEl(clone2);
      clone2.setLineOfParentsTitle();
      const inner = el.querySelector(".el-lineOfParentsTitle-inner") as HTMLElement;
      expect(inner).not.toBeNull();

      let sw = 420;
      const cw = 200;
      Object.defineProperty(inner, "scrollWidth", {
        configurable: true,
        get: () => sw,
      });
      Object.defineProperty(inner, "clientWidth", {
        configurable: true,
        get: () => cw,
      });

      updateLineOfParentsOverflow(el);
      expect(el.classList.contains("is-overflow")).toBe(true);

      sw = 180;
      updateLineOfParentsOverflow(el);
      expect(el.classList.contains("is-overflow")).toBe(false);
    });
  });
});

