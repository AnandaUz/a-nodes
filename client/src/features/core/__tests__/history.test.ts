import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupNodeTestEnv, type NodeTestEnv } from "../../nodes/LNode/__tests__/testHelpers";
import { core } from "@/features/core/core";
import { History } from "@/features/core/history";
import { SnapshotDiffCommand } from "@/features/core/commands/historyCommands";
import { NODE_TYPES } from "@/features/nodes/node-registry";
import { toDB } from "@shared/types/INodeDB";
import type { LNode } from "@/features/nodes/LNode/LNode";

describe("History + SnapshotDiffCommand (5.4)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupNodeTestEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("Undo/Redo возвращает координаты корневой ноды", () => {
    const manager = core.nodeManager;
    const node = manager.createNode({ type: NODE_TYPES.TEXT_EDIT.id, x: 10, y: 20 }) as LNode;
    node.x = 10;
    node.y = 20;

    const before = new Map<LNode, ReturnType<typeof toDB>>([[node, toDB(node)]]);
    node.x = 100;
    node.y = 200;
    const after = new Map<LNode, ReturnType<typeof toDB>>([[node, toDB(node)]]);

    const cmd = new SnapshotDiffCommand(before, after);
    expect(cmd.hasChanges).toBe(true);

    const history = new History();
    history.push(cmd);

    history.undo();
    expect(node.x).toBe(10);
    expect(node.y).toBe(20);

    history.redo();
    expect(node.x).toBe(100);
    expect(node.y).toBe(200);
  });

  it("без изменений hasChanges === false", () => {
    const node = core.nodeManager.createNode({ type: NODE_TYPES.TEXT_EDIT.id, x: 1, y: 2 }) as LNode;
    const snap = new Map<LNode, ReturnType<typeof toDB>>([[node, toDB(node)]]);
    const cmd = new SnapshotDiffCommand(snap, new Map(snap));
    expect(cmd.hasChanges).toBe(false);
  });

  it("push после undo сбрасывает redo-ветку", () => {
    const history = new History();
    const calls: string[] = [];
    const mk = (n: string) => ({ execute: () => calls.push("do" + n), undo: () => calls.push("undo" + n) });
    history.push(mk("A"));
    history.undo();
    history.push(mk("B"));
    history.redo();
    expect(calls).toEqual(["undoA"]);
  });
});
