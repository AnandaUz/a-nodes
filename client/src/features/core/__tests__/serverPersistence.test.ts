import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  api: {
    clientId: "me",
    loadNodes: vi.fn(),
    saveNodes: vi.fn(),
    deleteNodesBatch: vi.fn(),
    post: vi.fn(),
  },
  getSnapshot: vi.fn(),
  setSnapshot: vi.fn(),
  getPendingMutations: vi.fn(),
  savePendingMutations: vi.fn(),
}));

vi.mock("@/features/core/api", () => ({ default: mocks.api }));
vi.mock("@services/storage", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deskSnapshotStore: {
    getSnapshot: mocks.getSnapshot,
    setSnapshot: mocks.setSnapshot,
  },
  getPendingMutations: mocks.getPendingMutations,
  savePendingMutations: mocks.savePendingMutations,
}));
vi.mock("@services/auth.service", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getToken: () => "test-token",
}));
vi.mock("@/features/breadcrumbs/breadcrumbsService", () => ({
  breadcrumbsService: { getItems: () => [] },
}));

import { core, EVENTS } from "../core";
import { Store } from "../store";
import { ServerPersistence } from "../serverPersistence";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import {
  diffDeskSnapshot,
  applyPendingRemoteUpdate,
} from "@/features/nodes/nodeSnapshotDiff";
import { hardDeleteNode } from "@/features/nodes/nodeTrashManager";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeNode(id: string): LNode_TextEdit {
  const node = new LNode_TextEdit();
  node._id = id;
  return node;
}

/** Сбрасывает микрозадачи и таймеры, не завися от числа await внутри кода */
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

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

describe("ServerPersistence", () => {
  let sp: ServerPersistence;
  let applyDeltaSnapshot: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    fetchMock = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchMock);

    mocks.api.saveNodes.mockResolvedValue([]);
    mocks.api.deleteNodesBatch.mockResolvedValue(undefined);
    mocks.api.loadNodes.mockResolvedValue({ nodes: [], serverTime: "t0" });
    mocks.api.post.mockResolvedValue({ ticket: "tk" });
    mocks.getSnapshot.mockResolvedValue(null);
    mocks.getPendingMutations.mockResolvedValue(null);

    applyDeltaSnapshot = vi.fn();
    core.store = new Store();
    core.nodeManager = {
      nodes: new Set(),
      pageNode: null,
      applyDeltaSnapshot,
    } as any;

    sp = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root" });
    core.serverPersistence = sp;
  });

  afterEach(() => {
    sp.unmount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("сохранение в полёте (in-flight)", () => {
    it("защищает in-flight ноду от перезаписи дельтой с сервера", async () => {
      const nodeA = makeNode("a");
      const saving = deferred<string[]>();
      mocks.api.saveNodes.mockReturnValueOnce(saving.promise);
      mocks.api.loadNodes.mockResolvedValue({
        nodes: [{ _id: "a" }, { _id: "z" }],
        serverTime: "t1",
      });

      void sp.updateNode(nodeA);
      void (sp as any).save();
      await flush();
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);

      await (sp as any).applyDelta();

      expect(applyDeltaSnapshot).toHaveBeenCalledTimes(1);
      const [, protectedNodes, protectedIds] = applyDeltaSnapshot.mock.calls[0]!;
      expect(protectedNodes.has(nodeA)).toBe(true);
      expect(protectedIds.has("a")).toBe(true);

      saving.resolve(["a"]);
      await flush();
    });

    it("правка во время сохранения не теряется и уходит повторным save", async () => {
      const nodeA = makeNode("a");
      const saving = deferred<string[]>();
      mocks.api.saveNodes.mockReturnValueOnce(saving.promise);

      void sp.updateNode(nodeA);
      void (sp as any).save();
      await flush();

      void sp.updateNode(nodeA);
      saving.resolve(["a"]);
      await flush();

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(2);
    });

    it("при ошибке сохранения возвращает ноду в очередь", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const nodeA = makeNode("a");
      mocks.api.saveNodes.mockRejectedValueOnce(new Error("offline"));

      void sp.updateNode(nodeA);
      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(2);
    });
  });

  describe("SSE-дельта", () => {
    async function openSSE() {
      await (sp as any).initSSE();
      return FakeEventSource.instances[0]!;
    }
    const msg = (es: FakeEventSource, payload: object) =>
      es.onmessage?.({ data: JSON.stringify(payload) });

    it("запрашивает дельту по событию чужого клиента и запоминает serverTime", async () => {
      const es = await openSSE();
      expect(es.url).toContain("ticket=tk");
      expect(es.url).toContain("clientId=me");

      msg(es, { type: "nodes_updated", senderId: "other", serverTime: "t5" });
      await flush();
      expect(mocks.api.loadNodes).toHaveBeenCalledTimes(1);
      expect(mocks.api.loadNodes).toHaveBeenLastCalledWith(
        "root",
        undefined,
        expect.any(Object),
      );

      msg(es, { type: "nodes_updated", senderId: "other" });
      await flush();
      expect(mocks.api.loadNodes).toHaveBeenLastCalledWith(
        "root",
        "t0",
        expect.any(Object),
      );
    });

    it("игнорирует собственные события и служебные сообщения", async () => {
      const es = await openSSE();
      msg(es, { type: "nodes_updated", senderId: "me" });
      es.onmessage?.({ data: ": ping" });
      await flush();
      expect(mocks.api.loadNodes).not.toHaveBeenCalled();
    });

    it("схлопывает пачку событий во время загрузки в один повторный запрос", async () => {
      const first = deferred<{ nodes: never[]; serverTime: string }>();
      mocks.api.loadNodes.mockReturnValueOnce(first.promise);
      const es = await openSSE();

      msg(es, { type: "nodes_updated", senderId: "o" });
      msg(es, { type: "nodes_updated", senderId: "o" });
      msg(es, { type: "nodes_updated", senderId: "o" });
      await flush();
      expect(mocks.api.loadNodes).toHaveBeenCalledTimes(1);

      first.resolve({ nodes: [], serverTime: "t9" });
      await flush();
      expect(mocks.api.loadNodes).toHaveBeenCalledTimes(2);
    });

    it("планирует переподключение при ошибке соединения", async () => {
      const es = await openSSE();
      es.onerror?.();
      expect(es.closed).toBe(true);

      await vi.advanceTimersByTimeAsync(1100);
      expect(FakeEventSource.instances.length).toBe(2);
    });
  });

  describe("гонка удаления", () => {
    it("удалённая нода отфильтровывается из дельты сервера", async () => {
      const nodeD = makeNode("d");
      sp.deleteNode(nodeD);
      mocks.api.loadNodes.mockResolvedValue({
        nodes: [{ _id: "d" }, { _id: "keep" }],
        serverTime: "t2",
      });

      await (sp as any).applyDelta();

      const [snapshot] = applyDeltaSnapshot.mock.calls[0]!;
      expect(snapshot.nodes.map((n: { _id: string }) => n._id)).toEqual(["keep"]);
    });

    it("удаление во время in-flight сохранения уходит отдельным батчем", async () => {
      const nodeD = makeNode("d");
      const saving = deferred<string[]>();
      mocks.api.saveNodes.mockReturnValueOnce(saving.promise);

      void sp.updateNode(nodeD);
      void (sp as any).save();
      await flush();

      sp.deleteNode(nodeD);
      saving.resolve(["d"]);
      await flush();

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).toHaveBeenCalledWith(["d"]);
    });

    it("повторное обновление удалённой ноды отменяет удаление", async () => {
      const nodeD = makeNode("d");
      sp.deleteNode(nodeD);
      void sp.updateNode(nodeD);

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).not.toHaveBeenCalled();
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);
    });

    it("событие EVENTS.node.inTrash отправляет ноду в пакетное удаление", async () => {
      const nodeD = makeNode("d");
      core.store.emit(EVENTS.node.inTrash, nodeD);

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).toHaveBeenCalledWith(["d"]);
    });

    it("updateNode для ноды с флагом inTrash делегирует в deleteNode", async () => {
      const nodeD = makeNode("d");
      nodeD.inTrash = true;
      void sp.updateNode(nodeD);

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).toHaveBeenCalledWith(["d"]);
    });

    it("при ошибке 404 в deleteNodesBatch не возвращает id в очередь повторной отправки", async () => {
      mocks.api.deleteNodesBatch.mockRejectedValueOnce(
        new Error("Ошибка пакетного удаления нод: HTTP 404"),
      );
      const nodeD = makeNode("d");
      sp.deleteNode(nodeD);

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).toHaveBeenCalledWith(["d"]);

      mocks.api.deleteNodesBatch.mockClear();
      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).not.toHaveBeenCalled();
    });

    it("hardDeleteNode помечает ноду inTrash и не отменяет её удаление из-за save при очистке связей", async () => {
      core.nodeManager = {
        nodes: new Set(),
        pageNode: null,
        applyDeltaSnapshot,
        unregisterNode: vi.fn(),
        spatialIndex: { remove: vi.fn() },
      } as any;
      const clone = makeNode("clone_to_delete");

      hardDeleteNode(core.nodeManager, clone);

      expect(clone.inTrash).toBe(true);
      expect(sp.pendingDeleteIds.has("clone_to_delete")).toBe(true);
      expect(sp.dirtyNodes.has(clone)).toBe(false);

      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.deleteNodesBatch).toHaveBeenCalledWith(["clone_to_delete"]);
      expect(mocks.api.saveNodes).not.toHaveBeenCalled();
    });
  });

  describe("unmount", () => {
    it("при unmount сбрасывает грязные ноды через save(true) без дублирующего keepalive", async () => {
      const nodeA = makeNode("a");
      void sp.updateNode(nodeA);

      sp.unmount();
      await flush();

      // Обычный unmount не должен спамить keepalive fetch
      expect(fetchMock).not.toHaveBeenCalledWith(
        expect.stringContaining("/nodes/saveNodes"),
        expect.objectContaining({ keepalive: true }),
      );
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);
      expect(mocks.savePendingMutations).toHaveBeenCalled();
    });

    it("при beforeunload отправляет keepalive запрос", async () => {
      const nodeA = makeNode("a");
      void sp.updateNode(nodeA);

      (sp as any).onBeforeUnload();
      await flush();

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/nodes/saveNodes"),
        expect.objectContaining({ method: "PUT", keepalive: true }),
      );
    });

    it("отписывается от событий и закрывает SSE", async () => {
      await (sp as any).initSSE();
      const es = FakeEventSource.instances[0]!;

      sp.unmount();
      expect(es.closed).toBe(true);

      core.store.emit(EVENTS.node.updated, makeNode("late"));
      await vi.advanceTimersByTimeAsync(1100);
      expect(mocks.api.saveNodes).not.toHaveBeenCalled();
    });

    it("после unmount scheduleSave и applyDelta ничего не делают", async () => {
      sp.unmount();
      sp.scheduleSave();
      await (sp as any).applyDelta();
      await vi.advanceTimersByTimeAsync(1100);

      expect(mocks.api.saveNodes).not.toHaveBeenCalled();
      expect(mocks.api.loadNodes).not.toHaveBeenCalled();
    });

    it("unmount во время in-flight save дожимает очередь после его завершения", async () => {
      const nodeA = makeNode("a");
      const nodeB = makeNode("b");
      const saving = deferred<string[]>();
      mocks.api.saveNodes.mockReturnValueOnce(saving.promise);

      void sp.updateNode(nodeA);
      void (sp as any).save();
      await flush();

      void sp.updateNode(nodeB);
      sp.unmount();
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);

      saving.resolve(["a"]);
      await flush();
      expect(mocks.api.saveNodes).toHaveBeenCalledTimes(2);
    });
  });

  describe("маппинг ID и фоновая загрузка", () => {
    it("сохраняет точный 1:1 маппинг ID нод без смещения индексов", async () => {
      const node1 = makeNode("n1");
      const node2 = makeNode("n2");
      // Имитируем наличие записи в restoredDirtyNodes
      (sp as any).restoredDirtyNodes.set("oldKey", { _id: "oldKey", s: 10 });

      mocks.api.saveNodes.mockImplementation(async (snapshot: any[]) => {
        // Сервер возвращает массив IDs той же длины, что и snapshot
        return snapshot.map((item) => (item._id ? `${item._id}_saved` : "gen_id"));
      });

      void sp.updateNode(node1);
      void sp.updateNode(node2);
      await (sp as any).save();

      expect(node1._id).toBe("n1_saved");
      expect(node2._id).toBe("n2_saved");
    });

    it("кэширует pageNode вместе с полем out", async () => {
      const pNode = makeNode("p1");
      (pNode as any).out = "preview_test";
      core.nodeManager = {
        nodes: new Set(),
        pageNode: pNode as any,
        applyDeltaSnapshot,
      } as any;

      (sp as any).cacheCurrentNodes(true);

      expect(mocks.setSnapshot).toHaveBeenCalledWith(
        "root",
        expect.objectContaining({
          pageNode: expect.objectContaining({
            _id: "p1",
            out: "preview_test",
          }),
        }),
      );
    });

    it("фоновая загрузка при зависании сети завершается по таймауту и скрывает мини-лоадер", async () => {
      mocks.getSnapshot.mockResolvedValueOnce({
        nodes: [{ _id: "cached1" }],
        pageNode: null,
      });
      // Бесконечно висящий запрос loadNodes
      mocks.api.loadNodes.mockReturnValueOnce(new Promise(() => {}));

      const hideListener = vi.fn();
      window.addEventListener("loader:mini:hide", hideListener);

      const sp2 = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root" });
      core.serverPersistence = sp2;
      await sp2.init();

      await vi.advanceTimersByTimeAsync(16000);
      expect(hideListener).toHaveBeenCalled();

      window.removeEventListener("loader:mini:hide", hideListener);
      sp2.unmount();
    });

    it("таймаут фоновой загрузки планирует backoff-повторы (5с -> 15с) и отменяет таймеры при unmount", async () => {
      mocks.getSnapshot.mockResolvedValueOnce({
        nodes: [{ _id: "cached1" }],
        pageNode: null,
      });
      mocks.api.loadNodes.mockReturnValue(new Promise(() => {}));

      const sp2 = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root" });
      core.serverPersistence = sp2;
      await sp2.init();

      // До первого таймаута (8000мс)
      await vi.advanceTimersByTimeAsync(8100);
      expect(sp2.bgRetryAttempts).toBe(1);
      expect(sp2.bgRetryTimer).not.toBeNull();

      // Через 5000мс срабатывает первая попытка ретрая
      await vi.advanceTimersByTimeAsync(5100);
      // Она снова зависает и через 8000мс планирует 2-ю попытку (15с)
      await vi.advanceTimersByTimeAsync(8100);
      expect(sp2.bgRetryAttempts).toBe(2);
      expect(sp2.bgRetryTimer).not.toBeNull();

      // unmount очищает таймер
      sp2.unmount();
      expect(sp2.bgRetryTimer).toBeNull();
    });

    it("синхронизирует серверное время и обновляет node.lastUpdate после сохранения", async () => {
      const node1 = makeNode("n1");
      const sTime = "2026-11-26T12:00:00.000Z";
      mocks.api.saveNodes.mockResolvedValueOnce({
        ids: ["n1"],
        serverTime: sTime,
      });

      void sp.updateNode(node1);
      await (sp as any).save();

      expect(node1.lastUpdate).toEqual(new Date(sTime));
      expect((sp as any).lastServerTime).toBe(sTime);
    });

    it("при 5xx ошибке выполняет retry с backoff, а при терминальной 400 не зацикливает", async () => {
      const node1 = makeNode("n1");
      mocks.api.saveNodes.mockRejectedValueOnce(new Error("HTTP 500"));

      void sp.updateNode(node1);
      await (sp as any).save();

      // Должен увеличиться retryCount
      expect((sp as any).retryCount).toBe(1);

      // Теперь терминальная ошибка 400
      mocks.api.saveNodes.mockRejectedValueOnce(new Error("HTTP 400 Bad Request"));
      await (sp as any).save();
      expect((sp as any).retryCount).toBe(0);
    });

    it("отбрасывает устаревшие pending_mutations, если на сервере нода новее", async () => {
      mocks.getSnapshot.mockResolvedValueOnce(null);
      mocks.getPendingMutations.mockResolvedValueOnce({
        nodes: [{ _id: "stale_node", t: "old" } as any],
        deletedIds: [],
        updatedAt: 1000,
      });

      mocks.api.loadNodes.mockResolvedValueOnce({
        nodes: [{ _id: "stale_node", t: "fresh", lU: new Date(5000).toISOString() }],
        serverTime: "t5",
      });

      const sp2 = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root" });
      core.serverPersistence = sp2;
      await sp2.init();

      // Устаревшая нода должна быть удалена из restoredDirtyNodes
      expect((sp2 as any).restoredDirtyNodes.has("stale_node")).toBe(false);
      sp2.unmount();
    });

    it("правка в фокусе + входящая дельта буферизует обновление до blur", () => {
      const node = makeNode("focused1");
      node.title = "Мой локальный текст";
      const dirtyNodes = new Set([node]);

      const manager = {
        nodes: new Set([node]),
        nodesByLID: new Map(),
        registerNode: vi.fn(),
        unregisterNode: vi.fn(),
        spatialIndex: { remove: vi.fn(), insert: vi.fn(), update: vi.fn() },
        initCloneLinks: vi.fn(),
        setPositionForAllLinkedChildNodes: vi.fn(),
      } as any;

      const incomingSnapshot = {
        nodes: [{ _id: "focused1", t: "Серверный текст", x: 300, y: 400 }],
        pageNode: null,
      };

      diffDeskSnapshot(manager, incomingSnapshot as any, {
        isDelta: true,
        dirtyNodes,
      });

      // Локальный текст не перетёрт, дельта сохранена в pendingRemoteUpdate
      expect(node.title).toBe("Мой локальный текст");
      expect(node.pendingRemoteUpdate).toBeDefined();
      expect(node.pendingRemoteUpdate?.x).toBe(300);

      // При вызове applyPendingRemoteUpdate (при blur) изменения применяются
      applyPendingRemoteUpdate(node, manager);
      expect(node.pendingRemoteUpdate).toBeUndefined();
      expect(node.x).toBe(300);
      expect(node.y).toBe(400);
    });

    it("restoredDirtyNodes применяет mergedNodes к живой ноде и пересчитывает позиции детей списка", async () => {
      const parent = makeNode("parent_list");
      const setPositionForChildren = vi.fn();
      parent.list = { setPositionForChildren } as any;

      const child = makeNode("restored_h2");
      child.v = 4;
      child.list = { parentNode: parent, mainParent: parent } as any;
      child.vNode = {
        body: { contains: () => false },
        applyPosition: vi.fn(),
        render: vi.fn(),
        renderSVG: vi.fn(),
      } as any;

      const prevManager = core.nodeManager;
      core.nodeManager = {
        getNodeById: vi.fn((id: string) => (id === "restored_h2" ? child : undefined)),
        spatialIndex: { update: vi.fn() },
      } as any;

      try {
        mocks.getPendingMutations.mockResolvedValueOnce({
          nodes: [
            {
              _id: "restored_h2",
              T: 1,
              t: "Заголовок",
              v: 4,
              baseV: 4,
              dirtyFields: ["text"],
            },
          ],
          deletedIds: [],
          updatedAt: Date.now(),
        });

        mocks.api.saveNodes.mockResolvedValueOnce({
          ids: ["restored_h2"],
          versions: { restored_h2: 37 },
          mergedNodes: [
            {
              _id: "restored_h2",
              T: 1,
              t: "Заголовок",
              v: 37,
              exData: { h: "h2" },
            },
          ],
          serverTime: new Date().toISOString(),
        });

        const sp2 = new ServerPersistence({ apiUrl: "/api/desks", deskId: "root" });
        core.serverPersistence = sp2;
        await sp2.init();
        await (sp2 as any).save();

        expect(child.exData?.h).toBe("h2");
        expect(child.v).toBe(37);
        expect(child.vNode?.render).toHaveBeenCalled();
        expect(setPositionForChildren).toHaveBeenCalledTimes(1);
        sp2.unmount();
      } finally {
        core.nodeManager = prevManager;
      }
    });
  });
});
