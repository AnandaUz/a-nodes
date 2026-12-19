import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ILNode } from "@shared/types/ILNode";
import { toDB, fromDB } from "@shared/types/INodeDB";

const mocks = vi.hoisted(() => ({
  getNodeBody: vi.fn(),
}));

vi.mock("@/features/core/api", () => ({
  default: {
    getNodeBody: mocks.getNodeBody,
  },
}));

import { nodeBodyStore } from "@/services/storage/deskSnapshotStore";
import {
  clearInFlightBodyLoads,
  ensureNodeBodyLoaded,
} from "../nodeBodyLoader";
import { applyServerState } from "../applyServerState";
import { LNode } from "../LNode/LNode";

function createTestLNode(id: string, preview: string, v = 1): LNode {
  const node = new LNode();
  fromDB(
    {
      _id: id,
      T: 1,
      t: preview,
      hasBody: true,
      v,
    },
    node as unknown as ILNode,
  );
  return node;
}

describe("nodeBodyLoader: ленивая догрузка и кэширование в IndexedDB store node_bodies", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    clearInFlightBodyLoads();
    await nodeBodyStore.clear();
  });

  it("догружает полное тело с сервера, кэширует в nodeBodyStore и обновляет lastSyncedSnapshot", async () => {
    const fullText = "Полный текст заметки ".repeat(300);
    mocks.getNodeBody.mockResolvedValueOnce({
      nodeId: "node-1",
      fullText,
      hash: "sha256-1",
      byteLength: fullText.length,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const node = createTestLNode("node-1", "Полный текст заметки...", 2);
    expect(node.hasBody).toBe(true);
    expect(node.isBodyLoaded).toBe(false);

    const loaded = await ensureNodeBodyLoaded(node);
    expect(loaded).toBe(fullText);
    expect(node.title).toBe(fullText);
    expect(node.isBodyLoaded).toBe(true);
    expect(node.lastSyncedSnapshot?.t).toBe(fullText);
    expect(mocks.getNodeBody).toHaveBeenCalledTimes(1);

    const cached = await nodeBodyStore.get("node-1");
    expect(cached?.fullText).toBe(fullText);
    expect(cached?.v).toBe(2);
  });

  it("берёт полное тело из локального кэша node_bodies без сетевого запроса при совпадении версии v", async () => {
    const fullText = "Кэшированный лонгрид ".repeat(250);
    await nodeBodyStore.set({
      nodeId: "node-2",
      fullText,
      hash: "sha256-2",
      v: 5,
      updatedAt: Date.now(),
    });

    const node = createTestLNode("node-2", "Кэшированный лонгрид...", 5);
    const loaded = await ensureNodeBodyLoaded(node);

    expect(loaded).toBe(fullText);
    expect(node.title).toBe(fullText);
    expect(node.isBodyLoaded).toBe(true);
    expect(mocks.getNodeBody).not.toHaveBeenCalled();
  });

  it("дедуплицирует параллельные запросы догрузки для одной и той же ноды", async () => {
    const fullText = "Параллельный текст ".repeat(250);
    mocks.getNodeBody.mockResolvedValueOnce({
      nodeId: "node-3",
      fullText,
      hash: "sha256-3",
      byteLength: fullText.length,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const node = createTestLNode("node-3", "Параллельный...", 1);
    const [r1, r2] = await Promise.all([
      ensureNodeBodyLoaded(node),
      ensureNodeBodyLoaded(node),
    ]);

    expect(r1).toBe(fullText);
    expect(r2).toBe(fullText);
    expect(mocks.getNodeBody).toHaveBeenCalledTimes(1);
  });

  it("не затирает загруженное полное тело превьюшкой при дельте той же версии v", () => {
    const node = createTestLNode("node-4", "Превью...", 4);
    const fullText = "Полный текст заметки ".repeat(300);
    node.title = fullText;
    node.isBodyLoaded = true;

    applyServerState(node, {
      _id: "node-4",
      T: 1,
      t: "Превью...",
      hasBody: true,
      v: 4,
      x: 50,
      y: 60,
    });

    expect(node.title).toBe(fullText);
    expect(node.isBodyLoaded).toBe(true);
    expect(toDB(node).hasBody).toBe(true);
  });
});
