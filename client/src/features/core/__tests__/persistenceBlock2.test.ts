import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  api: {
    clientId: "client-block2",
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
import { fromDB, toDB, toDBWithDirtyFields } from "@shared/types/INodeDB";
import { applyPendingRemoteUpdate } from "@/features/nodes/nodeSnapshotDiff";
import {
  flushPendingViaKeepalive,
  MAX_KEEPALIVE_BYTES,
} from "../persistenceKeepalive";

function makeSyncedNode(id: string, title: string, x: number, y: number, v: number) {
  const node = new LNode_TextEdit();
  fromDB({ _id: id, T: 1, t: title, x, y, v, baseV: v, s: 1 }, node);
  node.lastSyncedSnapshot = toDB(node);
  return node;
}

describe("Блок 2: буфер редактирования и лимит keepalive", () => {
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

  it("2.1. редактирование текста во время in-flight сейва не откатывает чужое поле pos из mergedNodes", () => {
    const node = makeSyncedNode("node-edit-1", "A", 100, 100, 1);
    manager.registerNode(node);

    // 1. Клиент отправил текст "AB" (x: 100)
    node.title = "AB";
    const sentDb = toDBWithDirtyFields(node);
    expect(sentDb.dirtyFields).toEqual(["text"]);

    // 2. В полёте пользователь продолжает ввод -> "ABC" и нода в режиме редактирования
    node.title = "ABC";
    node.isEditMode = true;
    (sp as any).queue.dirtyNodes.add(node);

    // 3. Сервер отвечает mergedNodes с новой координатой x: 500 от другого клиента (v: 3)
    const mergedDoc = {
      _id: "node-edit-1",
      T: 1,
      t: "AB",
      x: 500,
      y: 100,
      v: 3,
      s: 1,
    };
    (sp as any).queue.applyBatchSaveSuccess(
      [{ node, db: sentDb }],
      {
        ids: ["node-edit-1"],
        versions: { "node-edit-1": 3 },
        mergedNodes: [mergedDoc],
        serverTime: "2026-12-19T12:00:00.000Z",
      },
      false,
    );

    // Чужое изменение отложено в pendingRemoteUpdate, модель сохраняет локальный текст "ABC"
    expect(node.title).toBe("ABC");
    expect(node.x).toBe(100);
    expect(node.pendingRemoteUpdate?.x).toBe(500);

    // 4. Следующий дебаунс-сейв во время набора текста не должен помечать "pos" грязным
    const nextSnap = toDBWithDirtyFields(node);
    expect(nextSnap.t).toBe("ABC");
    expect(nextSnap.dirtyFields).toEqual(["text"]);
    expect(nextSnap.dirtyFields).not.toContain("pos");
    // baseV остаётся меньше версии сервера, чтобы сервер выполнил полевой merge и не затёр x: 500
    expect(nextSnap.baseV).toBeLessThan(3);

    // 5. После blur (preserveTitle: true) чужая координата x: 500 применяется, а "ABC" сохраняется
    node.isEditMode = false;
    applyPendingRemoteUpdate(node, manager, { preserveTitle: true });
    expect(node.x).toBe(500);
    expect(node.title).toBe("ABC");
    expect(node.pendingRemoteUpdate).toBeUndefined();
  });

  it("2.3. flushPendingViaKeepalive соблюдает суммарный лимит DELETE + PUT и не шлёт тяжёлые ноды серией чанков", () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("{}", { status: 200 }));

    const smallNode1 = { _id: "s1", T: 1, t: "Короткий текст 1", x: 10, y: 20 };
    const hugeNode = { _id: "huge", T: 1, t: "X".repeat(60 * 1024), x: 0, y: 0 };
    const smallNode2 = { _id: "s2", T: 1, t: "Короткий текст 2", x: 30, y: 40 };
    const deleteIds = ["del-1", "del-2", "del-3"];

    flushPendingViaKeepalive([smallNode1, hugeNode, smallNode2], deleteIds, "tok");

    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const putCall = fetchSpy.mock.calls.find(
      ([url, init]) => String(url).includes("/nodes/saveNodes") && init?.method === "PUT",
    );
    const deleteCall = fetchSpy.mock.calls.find(
      ([url, init]) => String(url).endsWith("/nodes") && init?.method === "DELETE",
    );

    expect(putCall).toBeDefined();
    expect(deleteCall).toBeDefined();

    const putBodyStr = String(putCall![1]?.body ?? "");
    const deleteBodyStr = String(deleteCall![1]?.body ?? "");
    const encoder = new TextEncoder();
    const totalBytes =
      encoder.encode(putBodyStr).length + encoder.encode(deleteBodyStr).length;

    expect(totalBytes).toBeLessThanOrEqual(MAX_KEEPALIVE_BYTES);

    const parsedPut = JSON.parse(putBodyStr) as { nodes: Array<{ _id: string }> };
    const sentIds = parsedPut.nodes.map((n) => n._id);
    expect(sentIds).toContain("s1");
    expect(sentIds).toContain("s2");
    expect(sentIds).not.toContain("huge");

    const parsedDel = JSON.parse(deleteBodyStr) as { ids: string[] };
    expect(parsedDel.ids).toEqual(deleteIds);
  });
});
