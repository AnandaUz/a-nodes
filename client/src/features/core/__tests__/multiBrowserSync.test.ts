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
import { PersistenceSSEClient } from "../persistenceSSE";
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
    if (typeof localStorage !== "undefined") {
      localStorage.clear();
    }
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

  it("сценарий 11: клиент B после конфликтного сохранения применяет mergedNodes и при втором сохранении НЕ затирает правки клиента A", async () => {
    const node = new LNode_TextEdit();
    node._id = "node-conflict-1";
    node.title = "Локальный текст B";
    node.v = 2;
    node.baseV = 2;
    core.nodeManager?.registerNode(node);

    // Сервер возвращает mergedNodes при первом сохранении (где сервер имел текст "Текст A" и v = 3)
    const mergedNodeData = {
      _id: "node-conflict-1",
      t: "Текст A",
      x: 100,
      y: 100,
      v: 4,
    };

    vi.spyOn(api, "saveNodes").mockResolvedValueOnce({
      ids: ["node-conflict-1"],
      versions: { "node-conflict-1": 4 },
      serverTime: "2026-11-26T16:00:00.000Z",
      mergedNodes: [mergedNodeData],
    });

    // Добавляем ноду в очередь на сохранение
    (sp as any).queue.dirtyNodes.add(node);
    await (sp as any).saver.saveDirtyNodes();

    // Проверяем, что клиент применил смерженные данные и обновил lastSyncedSnapshot
    expect(node.lastSyncedSnapshot).toBeDefined();
    expect(node.lastSyncedSnapshot?.v).toBe(4);
    expect(node.title).toBe("Текст A");

    // Второе сохранение: клиент меняет только координаты
    node.x = 250;
    (sp as any).queue.dirtyNodes.add(node);

    let secondSavePayload: any = null;
    vi.spyOn(api, "saveNodes").mockImplementationOnce(async (payload: any) => {
      secondSavePayload = payload;
      return {
        ids: ["node-conflict-1"],
        versions: { "node-conflict-1": 5 },
        serverTime: "2026-11-26T16:01:00.000Z",
      };
    });

    await (sp as any).saver.saveDirtyNodes();

    // Проверяем, что во втором сохранении baseV = 4, отправлен только патч pos и текст остался "Текст A" в снимке
    expect(secondSavePayload).toBeDefined();
    const secondNodeItem = secondSavePayload.find((n: any) => n._id === "node-conflict-1");
    expect(secondNodeItem.baseV).toBe(4);
    expect(secondNodeItem.dirtyFields).toEqual(["pos"]);
    expect(secondNodeItem.x).toBe(250);
    expect("t" in secondNodeItem).toBe(false);
    expect(node.lastSyncedSnapshot?.t).toBe("Текст A");
  });

  it("сценарий 12: клиент применяет reassignedLIDs из ответа saveNodes и обновляет nodesByLID", async () => {
    const node = new LNode_TextEdit();
    node._id = "node-reassign-1";
    node.v = 1;
    node.baseV = 1;
    node.lID = 42;
    core.nodeManager?.registerNode(node);
    const oldLID = node.lID;
    expect(oldLID).toBe(42);
    expect(manager.nodesByLID.get(oldLID)).toBe(node);

    const newLID = 99;
    const item = { node, db: { _id: "node-reassign-1", v: 1, s: oldLID } as any };

    (sp as any).queue.applyBatchSaveSuccess(
      [item],
      {
        ids: ["node-reassign-1"],
        versions: { "node-reassign-1": 2 },
        serverTime: "2026-11-26T16:05:00.000Z",
        reassignedLIDs: { "node-reassign-1": newLID },
      },
      false,
    );

    expect(node.lID).toBe(newLID);
    expect(manager.nodesByLID.get(newLID)).toBe(node);
    expect(manager.nodesByLID.get(oldLID!)).toBeUndefined();
    expect(node.lastSyncedSnapshot?.s).toBeDefined();
  });

  it("сценарий 13: кросс-десковые события через вкладку-лидер SSE — вкладка на деске B получает desk_mutation и обновляет граф без блокировки по senderId", async () => {
    const node = manager.addNode(1) as LNode_TextEdit;
    node._id = "node-clone-b";
    node.lID = 30;
    manager.registerNode(node);
    expect(manager.getNodeById("node-clone-b")).toBeDefined();

    const loadSpy = vi.spyOn(api, "loadNodes").mockResolvedValue({
      nodes: [],
      pageNode: null,
      serverTime: "2026-11-26T17:00:00.000Z",
    });

    // Вкладка-лидер на деске A сохраняет ноду, изменяющую клон на деске B
    // и рассылает desk_mutation для деска B c senderId отличным от api.clientId
    tabSyncChannel.dispatchMessage({
      type: "desk_mutation",
      deskId: "desk-test-1",
      senderId: "leader-tab-desk-a",
      serverTime: "2026-11-26T17:00:00.000Z",
      removedIds: ["node-clone-b"],
    });

    await vi.waitFor(() => {
      expect(loadSpy).toHaveBeenCalled();
      expect(manager.getNodeById("node-clone-b")).toBeUndefined();
    });
  });

  it("сценарий 14: передача лидерства Web Lock (handover) — закрытие лидера передает lock фолловеру, вызывая добор дельты и sse_reconnected", async () => {
    const postMessageSpy = vi.spyOn(tabSyncChannel, "postMessage");

    let lock1Resolve: (() => void) | null = null;
    let lock2Cb: (() => Promise<void>) | null = null;
    let lockCall = 0;

    const mockLocks = {
      request: vi.fn().mockImplementation((_name: string, options: any, callback?: any) => {
        const cb = typeof options === "function" ? options : callback;
        lockCall++;
        if (lockCall === 1) {
          // Первый клиент (лидер) сразу получает лок
          return new Promise<void>((resolve) => {
            lock1Resolve = () => {
              resolve();
              // После освобождения лока первым клиентом запускаем ожидающего фолловера
              if (lock2Cb) {
                const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
                void lock2Cb().finally(() => {
                  nowSpy.mockRestore();
                });
              }
            };
            void cb();
          });
        } else {
          // Второй клиент (фолловер) ждет освобождения
          return new Promise<void>((resolve) => {
            lock2Cb = async () => {
              await cb();
              resolve();
            };
          });
        }
      }),
    };
    vi.stubGlobal("navigator", { ...navigator, locks: mockLocks });

    try {
      const reconnect1Spy = vi.fn();
      const client1 = new PersistenceSSEClient({
        deskId: "desk-test-1",
        isActive: () => true,
        onNodesUpdated: vi.fn(),
        onReconnect: reconnect1Spy,
      });

      const reconnect2Spy = vi.fn();
      const client2 = new PersistenceSSEClient({
        deskId: "desk-test-1",
        isActive: () => true,
        onNodesUpdated: vi.fn(),
        onReconnect: reconnect2Spy,
      });

      // Лидер подключается и захватывает лок
      await client1.connect();
      expect(client1.isClosed()).toBe(false);

      // Фолловер подключается и встает в очередь
      void client2.connect();
      expect(reconnect2Spy).not.toHaveBeenCalled();

      // Закрытие лидера передает лок фолловеру (handover)
      client1.close();
      if (lock1Resolve) {
        (lock1Resolve as () => void)();
      }

      await vi.waitFor(() => {
        expect(reconnect2Spy).toHaveBeenCalled();
        expect(postMessageSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "sse_reconnected",
          }),
        );
      });

      client2.destroy();
      client1.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("сценарий 15: бесшовные inline-дельты — событие с inlineNodes <= 10 применяет изменения без вызова api.loadNodes", async () => {
    const node = manager.addNode(1) as LNode_TextEdit;
    node._id = "node-inline-1";
    node.lID = 50;
    node.title = "До обновления";
    node.x = 50;
    node.y = 50;
    manager.registerNode(node);

    const loadSpy = vi.spyOn(api, "loadNodes");

    const inlineNodeData = {
      _id: "node-inline-1",
      T: 1,
      s: 50,
      t: "Обновлено через inline delta",
      x: 180,
      y: 220,
      v: 2,
    };

    tabSyncChannel.dispatchMessage({
      type: "desk_mutation",
      deskId: "desk-test-1",
      senderId: "remote-client-peer",
      serverTime: "2026-11-26T17:30:00.000Z",
      inlineNodes: [inlineNodeData as any],
    });

    // HTTP-запрос loadNodes НЕ вызывается
    expect(loadSpy).not.toHaveBeenCalled();

    // Изменения применились синхронно в модель
    expect(node.title).toBe("Обновлено через inline delta");
    expect(node.x).toBe(180);
    expect(node.y).toBe(220);
  });

  it("сценарий 16: очистка призраков по манифесту — сверка с loadManifest удаляет ноды, отсутствующие на сервере", async () => {
    const activeNode = manager.addNode(1) as LNode_TextEdit;
    activeNode._id = "node-active-1";
    activeNode.lID = 60;
    activeNode.v = 1;
    manager.registerNode(activeNode);

    const ghostNode = manager.addNode(1) as LNode_TextEdit;
    ghostNode._id = "node-ghost-1";
    ghostNode.lID = 61;
    ghostNode.v = 1;
    manager.registerNode(ghostNode);

    expect(manager.getNodeById("node-active-1")).toBeDefined();
    expect(manager.getNodeById("node-ghost-1")).toBeDefined();

    vi.spyOn(api, "loadManifest").mockResolvedValueOnce({
      versions: {
        "node-active-1": 1,
      },
      serverTime: "2026-11-26T18:00:00.000Z",
    });

    await sp.reconcileWithManifest();

    expect(manager.getNodeById("node-active-1")).toBeDefined();
    expect(manager.getNodeById("node-ghost-1")).toBeUndefined();
  });

  it("сценарий 17: поштучный разбор 403/404 и карантин — валидные ноды сохраняются, битая изолируется, retryQuarantinedNodes возвращает в очередь", async () => {
    const validNode = manager.addNode(1) as LNode_TextEdit;
    validNode._id = "node-valid-1";
    validNode.lID = 70;
    validNode.title = "Валидная нода";
    manager.registerNode(validNode);

    const forbiddenNode = manager.addNode(1) as LNode_TextEdit;
    forbiddenNode._id = "node-forbidden-1";
    forbiddenNode.lID = 71;
    forbiddenNode.title = "Чужая нода 403";
    manager.registerNode(forbiddenNode);

    (sp as any).queue.dirtyNodes.add(validNode);
    (sp as any).queue.dirtyNodes.add(forbiddenNode);

    vi.spyOn(api, "saveNodes").mockImplementation(async (payload: any) => {
      // Первый вызов — общий батч из 2 нод, падает с 403
      if (payload.length > 1) {
        const err: any = new Error("Forbidden");
        err.status = 403;
        throw err;
      }
      // Поштучные повторы:
      const single = payload[0];
      if (single._id === "node-valid-1") {
        return {
          ids: ["node-valid-1"],
          versions: { "node-valid-1": 2 },
          serverTime: "2026-11-26T18:30:00.000Z",
        };
      }
      if (single._id === "node-forbidden-1") {
        const err: any = new Error("Forbidden 403");
        err.status = 403;
        throw err;
      }
      return { ids: [] };
    });

    await (sp as any).saver.saveDirtyNodes();

    // Валидная нода сохранена (lastSyncedSnapshot обновлен)
    expect(validNode.lastSyncedSnapshot).toBeDefined();

    // Битая нода изолирована в карантин
    expect(syncStatus.getStatus().quarantinedCount).toBe(1);

    // Вызов retryQuarantinedNodes возвращает ноду из карантина в очередь
    sp.retryQuarantinedNodes();
    expect((sp as any).queue.restoredDirtyNodes.has("node-forbidden-1")).toBe(true);
    vi.spyOn(api, "saveNodes").mockResolvedValue({ ids: [] } as any);
  });
});
