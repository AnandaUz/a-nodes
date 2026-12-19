import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  api: {
    clientId: "client-patch-test",
    loadNodes: vi.fn(),
    saveNodes: vi.fn(),
    deleteNodesBatch: vi.fn(),
    post: vi.fn(),
    fetchWithAuth: vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))),
  },
  getSnapshot: vi.fn(),
  setSnapshot: vi.fn(),
  getPendingMutations: vi.fn(),
  savePendingMutations: vi.fn(),
  removePendingMutationEntry: vi.fn(),
}));

vi.mock("@/router", () => ({
  router: { navigate: vi.fn(), gotoPage_welcome: vi.fn(), gotoPage_home: vi.fn() },
}));
vi.mock("@/features/core/api", () => ({ default: mocks.api }));
vi.mock("@services/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@services/storage")>();
  return {
    ...actual,
    deskSnapshotStore: {
      getSnapshot: mocks.getSnapshot,
      setSnapshot: mocks.setSnapshot,
    },
    getPendingMutations: mocks.getPendingMutations,
    savePendingMutations: mocks.savePendingMutations,
    removePendingMutationEntry: mocks.removePendingMutationEntry,
  };
});
vi.mock("@services/auth.service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getToken: () => "test-token",
  getUser: () => ({ id: "user-1", email: "user@test.local" }),
}));
vi.mock("@/features/breadcrumbs/breadcrumbsService", () => ({
  breadcrumbsService: { getItems: () => [] },
}));

import { core } from "../core";
import { Store } from "../store";
import { ServerPersistence } from "../serverPersistence";
import { NodeManager } from "@/features/nodes/NodeManager";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { fromDB, toDB } from "@shared/types/INodeDB";

describe("Блок 5: компактный Patch-протокол сохранения на клиенте", () => {
  let manager: NodeManager;
  let sp: ServerPersistence;

  beforeEach(() => {
    vi.clearAllMocks();
    core.store = new Store();
    manager = new NodeManager();
    core.nodeManager = manager;
    sp = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root", token: "tok" });
    core.serverPersistence = sp;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sp?.unmount();
  });

  it("перемещение ноды с текстом 50 КБ и связями K отправляет в saveNodes только pos (x, y) и сохраняет lastSyncedSnapshot", async () => {
    const bigText = "Т".repeat(50 * 1024);
    const links = [{ t: 42, c: "#00ff00" }];
    const node = new LNode_TextEdit();
    fromDB(
      {
        _id: "65f1a2b3c4d5e6f7a8b9c0d1",
        T: 1,
        t: bigText,
        x: 10,
        y: 20,
        v: 4,
        baseV: 4,
        s: 5,
        K: links,
      },
      node,
    );
    node.lastSyncedSnapshot = toDB(node);

    node.x = 500;
    node.y = 600;
    (sp as any).queue.enqueueUpdate(node);

    mocks.api.saveNodes.mockResolvedValueOnce({
      ids: ["65f1a2b3c4d5e6f7a8b9c0d1"],
      versions: { "65f1a2b3c4d5e6f7a8b9c0d1": 5 },
      serverTime: "2026-12-19T13:10:00.000Z",
    });

    await (sp as any).saver.saveDirtyNodes();

    expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);
    const sentNodes = mocks.api.saveNodes.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(sentNodes).toHaveLength(1);
    const sentPatch = sentNodes[0]!;
    expect(sentPatch.dirtyFields).toEqual(["pos"]);
    expect(sentPatch.x).toBe(500);
    expect(sentPatch.y).toBe(600);
    expect("t" in sentPatch).toBe(false);
    expect("K" in sentPatch).toBe(false);

    // Проверяем, что lastSyncedSnapshot сохранил неизменённые t и K и обновил x, y, v
    expect(node.v).toBe(5);
    expect(node.baseV).toBe(5);
    expect(node.lastSyncedSnapshot?.t).toBe(bigText);
    expect(node.lastSyncedSnapshot?.K).toEqual(links);
    expect(node.lastSyncedSnapshot?.x).toBe(500);
    expect(node.lastSyncedSnapshot?.y).toBe(600);
    expect(node.lastSyncedSnapshot?.v).toBe(5);
  });
});
