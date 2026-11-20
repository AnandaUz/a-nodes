import { describe, it, expect, vi } from "vitest";
import {
  allocateFreeLID,
  deduplicateLIDs,
} from "../nodeLIDManager";
import type { LNode } from "../LNode/LNode";

describe("nodeLIDManager (2.3)", () => {
  it("allocateFreeLID возвращает следующий LID если max < 131071", () => {
    const nodes: LNode[] = [];
    expect(allocateFreeLID(nodes, 10)).toBe(11);
  });

  it("allocateFreeLID переиспользует свободные дыры когда maxLID достигает лимита 131071", () => {
    // Ноды занимают ID 1, 2, 4 (ID 3 свободен)
    const mockNodes = [
      { lID: 1 } as LNode,
      { lID: 2 } as LNode,
      { lID: 4 } as LNode,
    ];
    const freeLID = allocateFreeLID(mockNodes, 131071);
    expect(freeLID).toBe(3);
  });

  it("deduplicateLIDs находит дублирующиеся lID и каскадно переназначает их", () => {
    const nodeA = { lID: 42, title: "A" } as LNode;
    const nodeB = { lID: 42, title: "B" } as LNode; // дубль
    const nodes = [nodeA, nodeB];
    const nodesByLID = new Map<number, LNode>();
    const reassignFn = vi.fn((node: LNode, newLID: number) => {
      node.lID = newLID;
    });
    const generateFn = vi.fn().mockReturnValue(43);

    deduplicateLIDs(nodes, nodesByLID, reassignFn, generateFn);

    expect(reassignFn).toHaveBeenCalledTimes(1);
    expect(reassignFn).toHaveBeenCalledWith(nodeB, 43);
    expect(nodeB.lID).toBe(43);
  });
});
