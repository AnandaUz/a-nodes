import { describe, it, expect } from "vitest";
import { RTree } from "../RTree";
import { SpatialIndex } from "../SpatialIndex";

describe("RTree & SpatialIndex (3.1)", () => {
  it("STR bulk load строит дерево и корректно ищет элементы", () => {
    const rtree = new RTree<string>(4);
    const entries = [
      { item: "A", minX: 0, minY: 0, maxX: 10, maxY: 10 },
      { item: "B", minX: 20, minY: 20, maxX: 30, maxY: 30 },
      { item: "C", minX: 40, minY: 40, maxX: 50, maxY: 50 },
      { item: "D", minX: 60, minY: 60, maxX: 70, maxY: 70 },
      { item: "E", minX: 80, minY: 80, maxX: 90, maxY: 90 },
      { item: "F", minX: 100, minY: 100, maxX: 110, maxY: 110 },
    ];

    rtree.load(entries);

    // Должен найти элементы в диапазоне
    const found1 = rtree.search({ minX: 0, minY: 0, maxX: 25, maxY: 25 });
    expect(found1).toContain("A");
    expect(found1).toContain("B");
    expect(found1).not.toContain("C");

    const all = rtree.all();
    expect(all).toHaveLength(6);
  });

  it("RTree.remove удаляет опустевшие листья и сжимает корень", () => {
    const rtree = new RTree<number>(4);
    // Добавим достаточно элементов чтобы дерево выросло
    for (let i = 0; i < 20; i++) {
      rtree.insert(i, { minX: i * 10, minY: 0, maxX: i * 10 + 5, maxY: 5 });
    }

    expect(rtree.all()).toHaveLength(20);

    // Удалим 19 элементов
    for (let i = 0; i < 19; i++) {
      const removed = rtree.remove(i, { minX: i * 10, minY: 0, maxX: i * 10 + 5, maxY: 5 });
      expect(removed).toBe(true);
    }

    expect(rtree.all()).toEqual([19]);

    // Удалим последний
    const lastRemoved = rtree.remove(19, { minX: 190, minY: 0, maxX: 195, maxY: 5 });
    expect(lastRemoved).toBe(true);
    expect(rtree.all()).toHaveLength(0);
    expect(rtree.root.leaf).toBe(true);
    expect(rtree.root.children).toHaveLength(0);
  });

  it("SpatialIndex.load выполняет STR bulk load", () => {
    interface Item {
      id: string;
      x: number;
      y: number;
      w: number;
      h: number;
    }
    const spatial = new SpatialIndex<Item>((item) => ({
      minX: item.x,
      minY: item.y,
      maxX: item.x + item.w,
      maxY: item.y + item.h,
    }), 4);

    const items: Item[] = [
      { id: "1", x: 10, y: 10, w: 20, h: 20 },
      { id: "2", x: 15, y: 15, w: 10, h: 10 },
      { id: "3", x: 100, y: 100, w: 20, h: 20 },
    ];

    spatial.load(items);
    expect(spatial.size).toBe(3);

    const res = spatial.searchRect({ x: 0, y: 0, width: 50, height: 50 });
    expect(res.map((i) => i.id)).toEqual(expect.arrayContaining(["1", "2"]));
    expect(res.map((i) => i.id)).not.toContain("3");
  });
});
