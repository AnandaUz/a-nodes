import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@services/auth.service", () => ({
  getToken: () => "mock-token",
  getUser: () => ({ id: "user-1", email: "user@test.local" }),
}));

vi.mock("@services/storage", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const store = new Map<string, any>();
  return {
    ...actual,
    deskSnapshotStore: {
      getSnapshot: vi.fn().mockImplementation(async (id: string) => store.get(id) ?? null),
      setSnapshot: vi.fn().mockImplementation(async (id: string, val: any) => {
        store.set(id, val);
      }),
      deleteSnapshot: vi.fn().mockResolvedValue(undefined),
      clearSnapshots: vi.fn().mockImplementation(async () => {
        store.clear();
      }),
    },
    getPendingMutations: vi.fn().mockResolvedValue(null),
    savePendingMutations: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@/features/breadcrumbs/breadcrumbsService", () => ({
  breadcrumbsService: { getItems: () => [] },
}));

import api from "@/features/core/api";
import { core } from "../core";
import { Store } from "../store";
import { ServerPersistence } from "../serverPersistence";
import { NodeManager } from "@/features/nodes/NodeManager";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import { tabSyncChannel } from "@/services/storage/tabSyncChannel";
import { syncStatus } from "../syncStatus";
import { diffDeskSnapshot } from "@/features/nodes/nodeSnapshotDiff";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  url: string;
  addEventListener(_event: string, _handler: (e: any) => void) {}
  removeEventListener(_event: string, _handler: (e: any) => void) {}
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

describe("multiBrowserSync: Комплексные сценарии синхронизации клиентов", () => {
  let manager: NodeManager;
  let sp: ServerPersistence;
  const originalEventSource = globalThis.EventSource;

  beforeEach(() => {
    vi.clearAllMocks();
    FakeEventSource.instances = [];
    (globalThis as any).EventSource = FakeEventSource;

    vi.spyOn(api, "post").mockImplementation(async (url: string) => {
      if (url === "/nodes/sse-ticket") return { ticket: "ticket-123" };
      return {};
    });
    vi.spyOn(api, "saveNodes").mockResolvedValue({
      ids: ["mock-id"],
      serverTime: new Date().toISOString(),
    } as any);
    vi.spyOn(api, "deleteNodesBatch").mockResolvedValue(undefined as any);

    core.store = new Store();
    manager = new NodeManager();
    core.nodeManager = manager;

    sp = new ServerPersistence({
      apiUrl: "/nodes",
      deskId: "desk-test-1",
      token: "mock-token",
    });
    core.serverPersistence = sp;
  });

  afterEach(() => {
    sp.unmount();
    (globalThis as any).EventSource = originalEventSource;
    core.nodeManager = undefined as any;
    core.serverPersistence = undefined as any;
  });

  it("сценарий 1: параллельное редактирование — входящая дельта обновляет свойства ноды", async () => {
    const node = manager.addNode(1) as LNode_TextEdit;
    node._id = "node-sync-1";
    node.lID = 10;
    node.title = "Локальный текст";
    node.x = 100;
    node.y = 100;
    manager.registerNode(node);

    // Удалённый браузер сдвинул ноду
    diffDeskSnapshot(
      manager,
      {
        nodes: [
          {
            _id: "node-sync-1",
            T: 1,
            s: 10,
            t: "Серверный текст",
            x: 250,
            y: 350,
            v: 2,
          },
        ],
        pageNode: null,
      },
      { isDelta: true },
    );

    expect(node.title).toBe("Серверный текст");
    expect(node.x).toBe(250);
    expect(node.y).toBe(350);
  });

  it("сценарий 2: удаление в Браузере A vs правка в Браузере B — удаление удаляет ноду без воскрешения", async () => {
    const node = manager.addNode(1) as LNode_TextEdit;
    node._id = "node-to-delete";
    node.lID = 20;
    manager.registerNode(node);

    expect(manager.getNodeById("node-to-delete")).toBeDefined();

    // Браузер A удалил ноду
    diffDeskSnapshot(
      manager,
      {
        nodes: [],
        pageNode: null,
        removedIds: ["node-to-delete"],
      },
      { isDelta: true },
    );

    expect(manager.getNodeById("node-to-delete")).toBeUndefined();
    expect(node.inTrash).toBe(true);
  });

  it("сценарий 3: конкурентное создание нод с одинаковым lID — детерминированный выбор", async () => {
    const nodeA = manager.addNode(1) as LNode_TextEdit;
    nodeA._id = "000000000000000000000001";
    nodeA.lID = 99;
    manager.registerNode(nodeA);

    const nodeB = manager.addNode(1) as LNode_TextEdit;
    nodeB._id = "000000000000000000000002";
    nodeB.lID = 99;
    manager.registerNode(nodeB);

    diffDeskSnapshot(manager, { nodes: [], pageNode: null }, { isDelta: true });

    expect(nodeA.lID).toBe(99);
    expect(nodeB.lID).not.toBe(99);
    expect(manager.getNodeByLID(99)).toBe(nodeA);
  });

  it("сценарий 4: реконнект SSE запрашивает пропущенную дельту через loadNodes", async () => {
    const loadNodesSpy = vi.spyOn(api, "loadNodes").mockResolvedValue({
      nodes: [],
      pageNode: null,
      serverTime: "2026-11-26T14:00:00.000Z",
    });

    await (sp as any).initSSE();
    const es = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    expect(es).toBeDefined();

    // Имитируем успешный initial connect
    es?.onopen?.();

    // Имитируем обрыв и повторный open (реконнект)
    es?.onopen?.();

    expect(loadNodesSpy).toHaveBeenCalled();
  });

  it("сценарий 5: межвкладочная синхронизация — TabSyncChannel уведомляет соседнюю вкладку", async () => {
    const loadSpy = vi.spyOn(api, "loadNodes").mockResolvedValue({
      nodes: [],
      pageNode: null,
      serverTime: "2026-11-26T14:30:00.000Z",
    });

    tabSyncChannel.dispatchMessage({
      type: "desk_mutation",
      deskId: "desk-test-1",
      senderId: "other-tab-client-id",
      serverTime: "2026-11-26T14:30:00.000Z",
      removedIds: ["node-x"],
    });

    // Проверяем, что текущая вкладка при получении desk_mutation запросила дельту
    expect(loadSpy).toHaveBeenCalled();
  });

  it("сценарий 6: конечный автомат SyncState отражает текущее состояние", async () => {
    expect(syncStatus.getStatus().state).toBe("synced");

    const node = manager.addNode(1) as LNode_TextEdit;
    node._id = "dirty-node-1";
    sp.updateNode(node);

    expect(syncStatus.getStatus().pendingCount).toBeGreaterThan(0);
  });

  it("сценарий 7: Web Locks лидер-выборка держит ровно 1 EventSource на пользователя между вкладками разных десков", async () => {
    let releaseLeader: (() => void) | null = null;
    const mockLocks = {
      request: vi.fn().mockImplementation(async (_name: string, _opts: any, callback: () => Promise<void>) => {
        if (!releaseLeader) {
          const lockPromise = new Promise<void>((resolve) => {
            releaseLeader = resolve;
          });
          await callback();
          await lockPromise;
        }
      }),
    };
    vi.stubGlobal("navigator", { locks: mockLocks });

    await (sp as any).initSSE();
    expect(FakeEventSource.instances.length).toBe(1);
    expect(mockLocks.request).toHaveBeenCalledWith(
      "anodes_sse_user_user-1",
      expect.any(Object),
      expect.any(Function),
    );

    const sp2 = new ServerPersistence({
      apiUrl: "/nodes",
      deskId: "desk-test-2",
      token: "mock-token",
    });
    await (sp2 as any).initSSE();

    // Второй клиент ждёт блокировку и не открывает сетевой сокет, даже будучи на другом деске
    expect(FakeEventSource.instances.length).toBe(1);

    sp2.unmount();
    if (releaseLeader) (releaseLeader as () => void)();
    vi.unstubAllGlobals();
    (globalThis as any).EventSource = FakeEventSource;
  });

  it("сценарий 8: при уходе вкладки в фон таймер сна закрывает EventSource для экономии сокетов", async () => {
    vi.useFakeTimers();
    try {
      await (sp as any).initSSE();
      const es = FakeEventSource.instances[FakeEventSource.instances.length - 1];
      expect(es?.closed).toBe(false);

      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));

      // До 15с сокет удерживается для быстрого переключения
      await vi.advanceTimersByTimeAsync(5000);
      expect(es?.closed).toBe(false);

      // Спустя 15с сокет освобождается для пула
      await vi.advanceTimersByTimeAsync(11000);
      expect(es?.closed).toBe(true);
    } finally {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      vi.useRealTimers();
    }
  });

  it("сценарий 9: фоновая вкладка откладывает fetch дельты до активации", async () => {
    const loadSpy = vi.spyOn(api, "loadNodes").mockResolvedValue({
      nodes: [],
      pageNode: null,
      serverTime: "2026-11-26T15:00:00.000Z",
    });

    try {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });

      // Приходит сообщение от другой вкладки о мутации
      tabSyncChannel.dispatchMessage({
        type: "desk_mutation",
        deskId: "desk-test-1",
        senderId: "other-tab",
        serverTime: "2026-11-26T15:00:00.000Z",
      });

      // В скрытом состоянии сеть не тревожится
      expect(loadSpy).not.toHaveBeenCalled();

      // Вкладка становится активной
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));

      // Дельта подгружается немедленно
      expect(loadSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    }
  });

  it("сценарий 10: sse_reconnected через TabSyncChannel инициирует сверку видимой вкладки", async () => {
    const loadSpy = vi.spyOn(api, "loadNodes").mockResolvedValue({
      nodes: [],
      pageNode: null,
      serverTime: "2026-11-26T15:30:00.000Z",
    });

    tabSyncChannel.dispatchMessage({
      type: "sse_reconnected",
      senderId: "leader-tab",
      userId: "user-1",
    });

    expect(loadSpy).toHaveBeenCalled();
  });
});
