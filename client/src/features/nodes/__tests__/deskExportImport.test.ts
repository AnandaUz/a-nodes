import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  exportNodesToMarkdown,
  importNodesFromMarkdown,
  exportNodesToJSON,
  importNodesFromJSON,
} from "../deskExportImport";
import { registerNodeType, NODE_TYPES } from "../node-registry";
import { LNode_TextEdit } from "../LNode/LNode_TextEdit";
import { setupTestNodeEnv as setupNodeTestEnv, type NodeTestEnv } from "./nodeTestFactory";

registerNodeType(NODE_TYPES.TEXT_EDIT.id, LNode_TextEdit);

describe("deskExportImport (экспорт/импорт)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupNodeTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  const NESTED_MD = [
    "# Корень",
    "  - Уровень 1",
    "    - Уровень 2",
    "      - Уровень 3",
    "        - Уровень 4",
  ].join("\n");

  describe("Markdown", () => {
    it("импортирует вложенность >= 3 в цепочку родитель-потомок", () => {
      const nodes = importNodesFromMarkdown(NESTED_MD, { x: 0, y: 0 });

      expect(nodes).toHaveLength(5);
      expect(nodes.map((n) => n.title)).toEqual([
        "Корень",
        "Уровень 1",
        "Уровень 2",
        "Уровень 3",
        "Уровень 4",
      ]);
      expect(nodes[0]?.frame?.isFrame).toBe(true);
      for (let i = 1; i < nodes.length; i++) {
        expect(nodes[i]!.list.parentNode).toBe(nodes[i - 1]);
      }
    });

    it("после возврата на меньший уровень берёт правильного родителя", () => {
      const md = ["- A", "  - A1", "    - A11", "      - A111", "  - A2", "- B"].join("\n");
      const nodes = importNodesFromMarkdown(md, { x: 0, y: 0 });
      const byTitle = new Map(nodes.map((n) => [n.title, n]));

      expect(byTitle.get("A111")!.list.parentNode).toBe(byTitle.get("A11"));
      expect(byTitle.get("A2")!.list.parentNode).toBe(byTitle.get("A"));
      expect(byTitle.get("B")!.list.parentNode).toBeFalsy();
    });

    it("круговой экспорт -> импорт сохраняет структуру глубиной >= 3", () => {
      const imported = importNodesFromMarkdown(NESTED_MD, { x: 0, y: 0 });
      const md = exportNodesToMarkdown(imported);

      expect(md).toBe(NESTED_MD);
    });

    it("игнорирует пустые строки и разные маркеры списков", () => {
      const md = ["* a", "", "  + b", "    1. c", "      - d"].join("\n");
      const nodes = importNodesFromMarkdown(md, { x: 0, y: 0 });

      expect(nodes.map((n) => n.title)).toEqual(["a", "b", "c", "d"]);
      expect(nodes[3]!.list.parentNode).toBe(nodes[2]);
    });

    it("пустой ввод возвращает пустой результат", () => {
      expect(importNodesFromMarkdown("  \n ", { x: 0, y: 0 })).toEqual([]);
      expect(exportNodesToMarkdown([])).toBe("");
    });
  });

  describe("JSON", () => {
    it("круговой экспорт -> импорт сохраняет вложенность >= 3", () => {
      const nodes = importNodesFromMarkdown(NESTED_MD, { x: 0, y: 0 });
      const json = exportNodesToJSON(nodes);
      expect(JSON.parse(json)).toHaveLength(5);

      const restored = importNodesFromJSON(json, { x: 500, y: 500 });

      expect(restored).toHaveLength(5);
      const byTitle = new Map(restored.map((n) => [n.title, n]));
      expect(byTitle.get("Уровень 4")!.list.parentNode).toBe(byTitle.get("Уровень 3"));
      expect(byTitle.get("Уровень 3")!.list.parentNode).toBe(byTitle.get("Уровень 2"));
      expect(byTitle.get("Уровень 2")!.list.parentNode).toBe(byTitle.get("Уровень 1"));
    });

    it("невалидный JSON возвращает пустой массив без исключения", () => {
      const spy = (console.error = () => {});
      expect(importNodesFromJSON("{не json", { x: 0, y: 0 })).toEqual([]);
      expect(importNodesFromJSON("[]")).toEqual([]);
      void spy;
    });
  });
});

