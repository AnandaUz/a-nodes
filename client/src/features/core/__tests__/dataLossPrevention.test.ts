import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  api: {
    clientId: "client-a",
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

import { core, EVENTS } from "../core";
import { Store } from "../store";
import { ServerPersistence } from "../serverPersistence";
import { syncStatus, type SyncStatus } from "../syncStatus";
import { NodeManager } from "@/features/nodes/NodeManager";
import { LNode_TextEdit } from "@/features/nodes/LNode/LNode_TextEdit";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import { fromDB } from "@shared/types/INodeDB";
import {
  diffDeskSnapshot,
  applyPendingRemoteUpdate,
} from "@/features/nodes/nodeSnapshotDiff";
import { loadDeskSnapshot } from "@/features/nodes/nodeSerialization";
import {
  clearPendingMutationsSyncBackup,
  getPendingMutationsSyncBackup,
  getQuarantinedNodes,
  clearQuarantinedNodes,
} from "@services/storage";
import { CLoading } from "@/components/loading/loading";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

function makeSyncedNode(
  id: string,
  title: string,
  x: number,
  y: number,
  v = 1,
): LNode_TextEdit {
  const node = new LNode_TextEdit();
  fromDB(
    {
      _id: id,
      T: 1,
      t: title,
      x,
      y,
      v,
    },
    node,
  );
  return node;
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

describe("Anti-Data-Loss Suite: гарантии сохранности данных и тихая гидрация", () => {
  let manager: NodeManager;
  let sp: ServerPersistence;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    clearPendingMutationsSyncBackup("desk-1");
    clearQuarantinedNodes("desk-1");
    syncStatus.reset();

    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    fetchMock = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchMock);

    mocks.api.saveNodes.mockResolvedValue({
      ids: [],
      versions: {},
      serverTime: new Date().toISOString(),
    });
    mocks.api.deleteNodesBatch.mockResolvedValue(undefined);
    mocks.api.loadNodes.mockResolvedValue({
      nodes: [],
      pageNode: null,
      serverTime: "2026-11-26T10:00:00.000Z",
    });
    mocks.api.post.mockResolvedValue({ ticket: "tk-1" });
    mocks.api.fetchWithAuth.mockResolvedValue(new Response("{}", { status: 200 }));
    mocks.getSnapshot.mockResolvedValue(null);
    mocks.getPendingMutations.mockResolvedValue(null);

    core.store = new Store();
    manager = new NodeManager();
    core.nodeManager = manager;
    core.nodeRenderer = {
      createVNode: vi.fn(),
      renderAll: vi.fn(),
    } as any;
    core.desk = {
      disconnectNodesEl: vi.fn(),
      connectNodesEl: vi.fn(),
      updateTitle: vi.fn(),
    } as any;

    sp = new ServerPersistence({ apiUrl: "/api/desks", deskId: "desk-1", token: "tok" });
    core.serverPersistence = sp;
  });

  afterEach(() => {
    sp?.unmount();
    clearPendingMutationsSyncBackup("desk-1");
    clearQuarantinedNodes("desk-1");
    localStorage.clear();
    syncStatus.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("1. Правка во время летящего save() гарантированно запускает второй цикл с актуальными данными и ревизиями", async () => {
    const node = makeSyncedNode("n-flight", "Версия 1", 10, 20, 1);
    manager.registerNode(node);

    const firstReq = deferred<{
      ids: string[];
      versions: Record<string, number>;
      serverTime: string;
    }>();
    const secondReq = deferred<{
      ids: string[];
      versions: Record<string, number>;
      serverTime: string;
    }>();

    mocks.api.saveNodes
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);

    // Первая правка — уходит в полёт
    node.title = "Версия 2";
    void sp.updateNode(node);
    void (sp as any).save();
    await flush();

    expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);
    expect(mocks.api.saveNodes.mock.calls[0]![0][0].t).toBe("Версия 2");
    expect(mocks.api.saveNodes.mock.calls[0]![0][0].dirtyFields).toEqual(["text"]);

    // Вторая правка прямо во время летящего первого saveNodes
    node.title = "Версия 3";
    node.x = 500;
    void sp.updateNode(node);

    // Первый запрос отвечает с v = 2 и более старым serverTime
    firstReq.resolve({
      ids: ["n-flight"],
      versions: { "n-flight": 2 },
      serverTime: "2026-11-26T10:00:05.000Z",
    });
    await flush();

    // Локальные новые правки НЕ затёрты ответом первого запроса
    expect(node.title).toBe("Версия 3");
    expect(node.x).toBe(500);
    expect(node.v).toBe(2);

    // Дебаунс запускает второй цикл сохранения с новыми данными и baseV = 2
    await vi.advanceTimersByTimeAsync(1100);
    expect(mocks.api.saveNodes).toHaveBeenCalledTimes(2);
    const secondPayload = mocks.api.saveNodes.mock.calls[1]![0][0];
    expect(secondPayload.t).toBe("Версия 3");
    expect(secondPayload.x).toBe(500);
    expect(secondPayload.baseV).toBe(2);
    expect(secondPayload.dirtyFields).toEqual(expect.arrayContaining(["text", "pos"]));

    secondReq.resolve({
      ids: ["n-flight"],
      versions: { "n-flight": 3 },
      serverTime: "2026-11-26T10:00:06.000Z",
    });
    await flush();

    expect(node.v).toBe(3);
    expect(node.baseV).toBe(3);
    expect((sp as any).lastServerTime).toBe("2026-11-26T10:00:06.000Z");
  });

  it("2. Защита редактируемой в фокусе (VTextEdit) и грязной ноды от входящей дельты с объединением после blur", () => {
    const node = makeSyncedNode("n-edit", "Локальный черновик", 100, 100, 2);
    manager.registerNode(node);

    // Имитируем DOM-фокус внутри VTextEdit.body (activeElement)
    const bodyEl = document.createElement("div");
    const titleEl = document.createElement("div");
    titleEl.tabIndex = 0;
    bodyEl.appendChild(titleEl);
    document.body.appendChild(bodyEl);
    titleEl.focus();

    node.vNode = {
      body: bodyEl,
      applyPosition: vi.fn(),
      refreshIndicators: vi.fn(),
      render: vi.fn(),
      renderSVG: vi.fn(),
    } as any;

    try {
      // Приходит SSE-дельта с сервера с чужим текстом и новыми координатами
      diffDeskSnapshot(
        manager,
        {
          nodes: [
            {
              _id: "n-edit",
              T: 1,
              t: "Чужой текст с сервера",
              x: 450,
              y: 320,
              v: 3,
            },
          ],
          pageNode: null,
        },
        { isDelta: true },
      );

      // Текст пользователя НЕ перетёрт, пока нода в фокусе
      expect(node.title).toBe("Локальный черновик");
      expect(node.x).toBe(100);
      expect(node.pendingRemoteUpdate).toBeDefined();
      expect(node.pendingRemoteUpdate?.x).toBe(450);

      // Пользователь завершает редактирование (blur) -> применяем буферизованное обновление
      titleEl.blur();
      applyPendingRemoteUpdate(node, manager);
      expect(node.pendingRemoteUpdate).toBeUndefined();
      expect(node.x).toBe(450);
      expect(node.y).toBe(320);
      expect(node.v).toBe(3);
    } finally {
      bodyEl.remove();
    }
  });

  it("3. Закрытие вкладки до дебаунса сохраняет синхронный бэкап, предупреждает пользователя и восстанавливает мутации в новом экземпляре", async () => {
    const node = makeSyncedNode("n-close", "Несохранённая заметка", 70, 80, 1);
    manager.registerNode(node);

    // Правка, дебаунс (1000 мс) ещё НЕ сработал
    node.title = "Срочная правка перед закрытием";
    void sp.updateNode(node);
    expect(mocks.api.saveNodes).not.toHaveBeenCalled();

    // Симулируем beforeunload прямо до дебаунса
    const beforeUnloadEvent = new Event("beforeunload", { cancelable: true });
    (sp as any).onBeforeUnload(beforeUnloadEvent);

    // Должно сработать стандартное предупреждение браузера
    expect(beforeUnloadEvent.defaultPrevented).toBe(true);

    // В синхронном localStorage-бэкапе зафиксирована несохранённая нода
    const backup = getPendingMutationsSyncBackup("desk-1");
    expect(backup).not.toBeNull();
    expect(backup?.nodes).toHaveLength(1);
    expect(backup?.nodes[0]?._id).toBe("n-close");
    expect(backup?.nodes[0]?.t).toBe("Срочная правка перед закрытием");

    // Прерываем старый экземпляр при оборванной сети (save(true) на unmount падает) и создаём новый
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.api.saveNodes.mockRejectedValueOnce(new Error("Network error"));
    sp.unmount();
    await flush();

    // Бэкап в localStorage сохранился после неудачного unmount
    expect(getPendingMutationsSyncBackup("desk-1")?.nodes[0]?._id).toBe("n-close");

    mocks.api.saveNodes.mockClear();
    mocks.api.saveNodes.mockResolvedValue({
      ids: ["n-close"],
      versions: { "n-close": 2 },
      serverTime: "2026-11-26T10:05:00.000Z",
    });
    // IndexedDB пустой (не успел коммититься), но sync-бэкап в localStorage есть!
    mocks.getPendingMutations.mockResolvedValue(null);
    mocks.api.loadNodes.mockResolvedValue({
      nodes: [{ _id: "n-close", T: 1, t: "Несохранённая заметка", x: 70, y: 80, v: 1 }],
      pageNode: null,
      serverTime: "2026-11-26T10:04:00.000Z",
    });

    const sp2 = new ServerPersistence({ apiUrl: "/api/desks", deskId: "desk-1", token: "tok" });
    core.serverPersistence = sp2;
    await sp2.init();
    await vi.advanceTimersByTimeAsync(1100);
    await flush();

    // Новый экземпляр поднял мутацию из синхронного бэкапа и доотправил её на сервер
    expect(mocks.api.saveNodes).toHaveBeenCalledTimes(1);
    expect(mocks.api.saveNodes.mock.calls[0]![0][0]._id).toBe("n-close");
    expect(mocks.api.saveNodes.mock.calls[0]![0][0].t).toBe("Срочная правка перед закрытием");

    // После успешной отправки синхронный бэкап очищен
    expect(getPendingMutationsSyncBackup("desk-1")).toBeNull();

    sp2.unmount();
    sp = sp2;
  });

  it("4. Устойчивость к 500/offline, 401 (сохранение очереди до входа) и 1 битой ноде 400 (карантин без потери батча)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    // 4a. 500 + переход в offline -> сохраняется после события online
    const nNet = makeSyncedNode("n-net", "Офлайн-правка", 10, 10, 1);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    mocks.api.saveNodes.mockRejectedValueOnce(new Error("HTTP 500 Internal Server Error"));

    void sp.updateNode(nNet);
    await (sp as any).save();
    await flush();

    expect(syncStatus.getStatus().state).toBe("offline");
    expect(syncStatus.getStatus().pendingCount).toBe(1);

    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    mocks.api.saveNodes.mockResolvedValueOnce({
      ids: ["n-net"],
      versions: { "n-net": 2 },
      serverTime: "2026-11-26T10:10:00.000Z",
    });
    window.dispatchEvent(new Event("online"));
    await flush();

    expect(mocks.api.saveNodes).toHaveBeenCalledTimes(2);
    expect(nNet.v).toBe(2);

    // 4b. 401 (истёкшая сессия) НЕ сбрасывает dirtyNodes и сохраняет их в pending_mutations,
    // а при повторном входе (auth:login) автоматически доотправляет
    const nAuth = makeSyncedNode("n-auth", "Правка при 401", 20, 20, 1);
    const err401 = Object.assign(new Error("Сессия истекла (HTTP 401)"), { status: 401 });
    mocks.api.saveNodes.mockRejectedValueOnce(err401);

    void sp.updateNode(nAuth);
    await (sp as any).save();
    await flush();

    expect(syncStatus.getStatus().state).toBe("error");
    expect(syncStatus.getStatus().pendingCount).toBe(1);
    expect((sp as any).dirtyNodes.has(nAuth)).toBe(true);
    expect(getPendingMutationsSyncBackup("desk-1")?.nodes[0]?._id).toBe("n-auth");

    mocks.api.saveNodes.mockResolvedValueOnce({
      ids: ["n-auth"],
      versions: { "n-auth": 2 },
      serverTime: "2026-11-26T10:11:00.000Z",
    });
    window.dispatchEvent(new CustomEvent("auth:login"));
    await vi.advanceTimersByTimeAsync(100);
    await flush();

    expect(nAuth.v).toBe(2);
    expect((sp as any).dirtyNodes.size).toBe(0);

    // 4c. 400 на 1 битой ноде в батче из 3 нод: 2 валидные сохраняются, 1 битая уходит в карантин
    const nGood1 = makeSyncedNode("n-good-1", "Валидная 1", 1, 1, 1);
    const nBad = makeSyncedNode("n-bad", "Битая нода", 2, 2, 1);
    const nGood2 = makeSyncedNode("n-good-2", "Валидная 2", 3, 3, 1);

    mocks.api.saveNodes.mockImplementation(async (batch: any[]) => {
      if (batch.some((item) => item._id === "n-bad")) {
        throw Object.assign(new Error("HTTP 400 Invalid node payload"), { status: 400 });
      }
      return {
        ids: batch.map((b) => b._id),
        versions: Object.fromEntries(batch.map((b) => [b._id, 2])),
        serverTime: "2026-11-26T10:12:00.000Z",
      };
    });

    void sp.updateNode(nGood1);
    void sp.updateNode(nBad);
    void sp.updateNode(nGood2);
    await (sp as any).save();
    await flush();

    // Обе валидные ноды успешно сохранены на сервер
    expect(nGood1.v).toBe(2);
    expect(nGood2.v).toBe(2);
    // Битая нода изолирована в локальный карантин
    const quarantined = getQuarantinedNodes("desk-1");
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]?.node._id).toBe("n-bad");
    // Очередь очищена (нет бесконечного цикла 400)
    expect((sp as any).dirtyNodes.size).toBe(0);
  });

  it("5. Рассинхрон часов клиента (Clock Skew ±1 час) не удаляет свежие несохранённые правки при старте", async () => {
    // 5a. Клиент отстаёт на 1 час от сервера (проверка по ревизиям baseV === sNode.v)
    const realServerNow = new Date("2026-11-26T12:00:00.000Z").getTime();
    const laggingClientNow = realServerNow - 3600_000; // -1 час
    vi.setSystemTime(laggingClientNow);

    mocks.getPendingMutations.mockResolvedValueOnce({
      nodes: [
        { _id: "skew-rev", T: 1, t: "Локальная правка при -1ч", baseV: 3, v: 3 } as any,
        { _id: "skew-offset", T: 1, t: "Локальная правка без v при -1ч" } as any,
      ],
      deletedIds: [],
      // Правка сделана 1 минуту назад по отстающим часам клиента (10:59 по клиенту = 11:59 реально)
      updatedAt: laggingClientNow - 60_000,
    });

    mocks.api.loadNodes.mockResolvedValueOnce({
      nodes: [
        // Серверная нода была обновлена 5 минут назад (11:55 реально), т.е. старше локальной правки (11:59)
        { _id: "skew-rev", T: 1, t: "Старая версия", v: 3, lU: new Date(realServerNow - 300_000).toISOString() },
        { _id: "skew-offset", T: 1, t: "Старая без v", lU: new Date(realServerNow - 300_000).toISOString() },
      ],
      pageNode: null,
      serverTime: new Date(realServerNow).toISOString(),
    });

    const spLag = new ServerPersistence({ apiUrl: "/api/desks", deskId: "desk-1", token: "tok" });
    core.serverPersistence = spLag;
    await spLag.init();

    // Ни одна из свежих несохранённых правок НЕ удалена несмотря на отставание часов на -1 час
    expect((spLag as any).restoredDirtyNodes.has("skew-rev")).toBe(true);
    expect((spLag as any).restoredDirtyNodes.has("skew-offset")).toBe(true);
    spLag.unmount();

    // 5b. Клиент спешит на +1 час (проверка по serverClockOffset)
    const fastClientNow = realServerNow + 3600_000; // +1 час
    vi.setSystemTime(fastClientNow);

    mocks.getPendingMutations.mockResolvedValueOnce({
      nodes: [
        { _id: "skew-fast", T: 1, t: "Правка при +1ч", baseV: 4, v: 4 } as any,
      ],
      deletedIds: [],
      updatedAt: fastClientNow - 60_000,
    });
    mocks.api.loadNodes.mockResolvedValueOnce({
      nodes: [
        { _id: "skew-fast", T: 1, t: "Серверная база", v: 4, lU: new Date(realServerNow - 300_000).toISOString() },
      ],
      pageNode: null,
      serverTime: new Date(realServerNow).toISOString(),
    });

    const spFast = new ServerPersistence({ apiUrl: "/api/desks", deskId: "desk-1", token: "tok" });
    core.serverPersistence = spFast;
    await spFast.init();
    expect((spFast as any).restoredDirtyNodes.has("skew-fast")).toBe(true);
    spFast.unmount();
    sp = spFast;
  });

  it("6. Тихая гидрация с коллизиями lID не вызывает saveNodes, мини-лоадер не мигает, а focus при живом SSE не дёргает сервер", async () => {
    const statusHistory: SyncStatus["state"][] = [];
    const unsub = syncStatus.subscribe((st) => statusHistory.push(st.state));

    // Монтируем <c-loading mini> и проверяем debounce показа (180 мс)
    const miniLoader = document.createElement("c-loading") as CLoading;
    miniLoader.setAttribute("mini", "");
    // Подменяем getContext для jsdom
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      scale: vi.fn(),
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
    })) as any;
    document.body.appendChild(miniLoader);

    try {
      // Кэшированный снимок с коллизией lID (обе ноды имеют lID=7), legacy frame (T=21) и serverTime
      const cachedSnap = {
        nodes: [
          { _id: "dup-1", T: 1, s: 7, t: "Первая", x: 10, y: 10, v: 1 },
          { _id: "dup-2", T: 21, s: 7, t: "Вторая (legacy frame)", x: 20, y: 20, v: 1, exData: { repeatMode: 1 } },
        ],
        pageNode: null,
        serverTime: "2026-11-26T09:50:00.000Z",
      };
      mocks.getSnapshot.mockResolvedValueOnce(cachedSnap);

      // Подписываемся на server.loaded как в Core
      core.store.on(EVENTS.server.loaded, (snap) => {
        loadDeskSnapshot(manager, snap);
      });

      const bgLoadDeferred = deferred<any>();
      mocks.api.loadNodes.mockReturnValueOnce(bgLoadDeferred.promise);

      const spCached = new ServerPersistence({ apiUrl: "/api/desks", deskId: "desk-1", token: "tok" });
      core.serverPersistence = spCached;
      await spCached.init();
      await flush();

      // Коллизия lID и legacy-адаптация НЕ должны вызвать PUT /nodes/saveNodes!
      await vi.advanceTimersByTimeAsync(120);
      expect(mocks.api.saveNodes).not.toHaveBeenCalled();

      // До истечения 180 мс debounce мини-лоадер ещё не показан визуально (нет мерцания при быстром ответе)
      expect(miniLoader.classList.contains("show")).toBe(false);

      // Завершаем фоновую сверку быстро (< 180 мс)
      bgLoadDeferred.resolve({
        nodes: cachedSnap.nodes,
        pageNode: null,
        serverTime: "2026-11-26T10:00:00.000Z",
      });
      await flush();

      expect(miniLoader.classList.contains("show")).toBe(false);
      expect(syncStatus.getStatus().state).toBe("synced");

      // Проверяем один чистый переход syncing -> synced без повторного мигания
      const syncingCount = statusHistory.filter((s) => s === "syncing").length;
      expect(syncingCount).toBe(1);

      // После initSSE соединение активно -> событие focus в пределах 30с НЕ запускает applyDelta и НЕ взводит лоадер
      mocks.api.loadNodes.mockClear();
      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
      window.dispatchEvent(new Event("focus"));
      await flush();

      expect(mocks.api.loadNodes).not.toHaveBeenCalled();
      expect(syncStatus.getStatus().state).toBe("synced");

      // Проверяем, что ранний applyDelta использует сохранённый serverTime из кэша/ответа, а не undefined
      mocks.api.loadNodes.mockResolvedValueOnce({
        nodes: [],
        pageNode: null,
        serverTime: "2026-11-26T10:01:00.000Z",
      });
      await (spCached as any).applyDelta();
      expect(mocks.api.loadNodes).toHaveBeenCalledWith(
        "desk-1",
        "2026-11-26T10:00:00.000Z",
        expect.any(Object),
      );

      // Проверяем таймаут фоновой сверки (3.5 с) и реальную отмену через AbortController
      spCached.unmount();
      mocks.getSnapshot.mockResolvedValueOnce(cachedSnap);
      let capturedSignal: AbortSignal | undefined;
      mocks.api.loadNodes.mockImplementationOnce(
        (_deskId: string, _since: any, signal?: AbortSignal) => {
          capturedSignal = signal;
          return new Promise(() => {});
        },
      );

      const spTimeout = new ServerPersistence({ apiUrl: "/api/desks", deskId: "desk-1", token: "tok" });
      core.serverPersistence = spTimeout;
      await spTimeout.init();
      await flush();

      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);

      // После 8.1 с запрос реально отменяется через AbortController, а статус возвращается в synced
      await vi.advanceTimersByTimeAsync(8100);
      await flush();

      expect(capturedSignal?.aborted).toBe(true);
      expect(syncStatus.getStatus().state).toBe("synced");

      spTimeout.unmount();
      sp = spTimeout;
    } finally {
      unsub();
      miniLoader.remove();
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("7. Устойчивая ошибка сервера 500 не оставляет syncStatus и мини-лоадер навсегда в saving, а переводит в error и досохраняет после восстановления", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });

    const node = makeSyncedNode("n-500", "Правка при 500", 10, 20, 1);
    const err500 = Object.assign(new Error("Ошибка сохранения нод: HTTP 500: Ошибка сохранения нод"), {
      status: 500,
    });
    mocks.api.saveNodes.mockRejectedValue(err500);

    void sp.updateNode(node);

    // 1-я попытка + 2-я попытка ретрая -> статус переходит в error, но нода остаётся в очереди
    await vi.advanceTimersByTimeAsync(1100);
    await flush();
    await vi.advanceTimersByTimeAsync(1200);
    await flush();

    expect(syncStatus.getStatus().state).toBe("error");
    expect(syncStatus.getStatus().pendingCount).toBe(1);
    expect((sp as any).dirtyNodes.has(node)).toBe(true);

    // После восстановления сервера следующий retry успешно сохраняет и возвращает synced
    mocks.api.saveNodes.mockResolvedValueOnce({
      ids: ["n-500"],
      versions: { "n-500": 2 },
      serverTime: "2026-11-26T10:20:00.000Z",
    });

    await vi.advanceTimersByTimeAsync(2200);
    await flush();

    expect(syncStatus.getStatus().state).toBe("synced");
    expect(syncStatus.getStatus().pendingCount).toBe(0);
    expect(node.v).toBe(2);
  });

  it("8. Нода с isEditMode = true (даже без фокуса DOM) защищена от перезаписи входящей дельтой", () => {
    const node = makeSyncedNode("n-edit-mode", "Набираемый текст", 50, 60, 1);
    node.isEditMode = true;
    manager.registerNode(node);

    diffDeskSnapshot(
      manager,
      {
        nodes: [
          {
            _id: "n-edit-mode",
            T: 1,
            t: "",
            x: 150,
            y: 160,
            v: 2,
          },
        ],
        pageNode: null,
      },
      { isDelta: true },
    );

    expect(node.title).toBe("Набираемый текст");
    expect(node.x).toBe(50);
    expect(node.pendingRemoteUpdate).toBeDefined();
    expect(node.pendingRemoteUpdate?.t).toBe("");
    expect(node.pendingRemoteUpdate?.x).toBe(150);
  });

  it("9. При applyPendingRemoteUpdate с preserveTitle: true не-текстовые поля применяются, а локальный title сохраняется", () => {
    const node = makeSyncedNode("n-preserve-title", "Новый локальный текст", 10, 20, 1);
    manager.registerNode(node);
    node.pendingRemoteUpdate = {
      _id: "n-preserve-title",
      T: 1,
      t: "",
      x: 420,
      y: 330,
      v: 4,
    };

    applyPendingRemoteUpdate(node, manager, { preserveTitle: true });

    expect(node.pendingRemoteUpdate).toBeUndefined();
    expect(node.title).toBe("Новый локальный текст");
    expect(node.x).toBe(420);
    expect(node.y).toBe(330);
    expect(node.v).toBe(4);
  });

  it("10. VTextEdit.render() не перезаписывает titleEl.innerHTML во время активного редактирования (isEditMode === true)", () => {
    const node = makeSyncedNode("n-render-edit", "Исходный текст", 0, 0, 1);
    manager.registerNode(node);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const vNode = new VTextEdit(node, container);
    node.vNode = vNode;
    vNode.init();
    vNode.render(false);

    try {
      expect(vNode.titleEl.innerHTML).toBe("Исходный текст");

      node.isEditMode = true;
      vNode.titleEl.innerHTML = "Текст в процессе ввода";
      node.title = "Устаревшее значение";

      vNode.render(false);
      expect(vNode.titleEl.innerHTML).toBe("Текст в процессе ввода");

      node.isEditMode = false;
      vNode.render(false);
      expect(vNode.titleEl.innerHTML).toBe("Устаревшее значение");
    } finally {
      vNode.unbind();
      container.remove();
    }
  });

  it("11. 401 на refreshAccessToken не стирает pending_mutations (вызывает только clearAuthTokensOnly, не clearAllAppData)", async () => {
    const { refreshAccessToken } = await import("@services/auth.service");
    const storageCleanup = await import("@services/storage/storageCleanup");
    const clearAllSpy = vi.spyOn(storageCleanup, "clearAllAppData");

    localStorage.setItem("anodes:auth:token", "old-token");
    localStorage.setItem("anodes:auth:refreshToken", "invalid-refresh-token");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }),
    );

    let logoutDispatched = false;
    const onLogout = () => {
      logoutDispatched = true;
    };
    window.addEventListener("auth:logout", onLogout, { once: true });

    const token = await refreshAccessToken();
    expect(token).toBeNull();
    // Токены удалены через clearAuthTokensOnly
    expect(localStorage.getItem("anodes:auth:token")).toBeNull();
    expect(localStorage.getItem("anodes:auth:refreshToken")).toBeNull();
    expect(logoutDispatched).toBe(true);

    // clearAllAppData НЕ вызывался — оффлайн-мутации и кэш сохранены!
    expect(clearAllSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
    clearAllSpy.mockRestore();
  });

  it("12. гидратация с restoredDirtyNodes оставляет lastSyncedSnapshot равным чистому кэшу, сохраняя dirtyFields", async () => {
    const hydrator = (sp as any).hydrator;
    const restoredDirtyNodes = new Map<string, any>();
    const pendingDeleteIds = new Set<string>();

    mocks.getSnapshot.mockResolvedValueOnce({
      nodes: [{ _id: "node-clean-1", t: "Чистый серверный текст", x: 10, y: 10, s: 10, v: 2 }],
      pageNode: null,
      serverTime: "2026-11-26T14:00:00.000Z",
    });

    mocks.getPendingMutations.mockResolvedValueOnce({
      nodes: [{ _id: "node-clean-1", t: "Измененный оффлайн текст", x: 50, y: 50, s: 20, v: 2 }],
      deletedIds: [],
    });

    const res = await hydrator.initHydration("desk-test-1", restoredDirtyNodes, pendingDeleteIds);
    expect(res.hasCache).toBe(true);

    const loadedNode = manager.nodes.values().next().value;
    if (loadedNode && loadedNode._id === "node-clean-1") {
      // Локально применились оффлайн правки
      expect(loadedNode.title).toBe("Измененный оффлайн текст");
      // А lastSyncedSnapshot равен чистому кэшу
      expect(loadedNode.lastSyncedSnapshot).toBeDefined();
      expect(loadedNode.lastSyncedSnapshot?.t).toBe("Чистый серверный текст");
      expect(loadedNode.lastSyncedSnapshot?.s).toBe(10);
    }
  });

  it("13. pendingRemoteUpdate, пришедший во время inFlightDirtyNodes, применяется сразу после saveDirtyNodes", async () => {
    const node = makeSyncedNode("node-flight-1", "Текст", 10, 10, 1);
    manager.registerNode(node);

    // Имитируем отправку сохранения
    const item = { node, db: { _id: "node-flight-1", v: 1, x: 10, y: 10, T: 1 } as any };
    // Во время сохранения пришёл удалённый апдейт (версия 2 с сервера)
    node.pendingRemoteUpdate = { _id: "node-flight-1", v: 2, t: "Обновлено извне", x: 99, y: 99, T: 1 };

    // Успешный ответ на сохранение
    (sp as any).queue.applyBatchSaveSuccess(
      [item],
      { ids: ["node-flight-1"], versions: { "node-flight-1": 1 }, serverTime: "2026-11-26T15:00:00.000Z" },
      false,
    );

    // Так как pending.v (2) > node.v (1), pendingRemoteUpdate применился сразу после сохранения
    expect(node.title).toBe("Обновлено извне");
    expect(node.x).toBe(99);
    expect(node.pendingRemoteUpdate).toBeUndefined();
  });

  it("14. удаление редактируемой ноды откладывается в pendingRemoteUpdate", async () => {
    const node = makeSyncedNode("node-edit-del", "Редактируемый текст", 10, 10, 1);
    manager.registerNode(node);

    const dirtyNodes = new Set<any>([node]);
    const { diffDeskSnapshot } = await import("@/features/nodes/nodeSnapshotDiff");

    // Пришёл снапшот, где эта нода отсутствует (удалена на сервере)
    diffDeskSnapshot(manager, { nodes: [], pageNode: null, removedIds: ["node-edit-del"] }, { isDelta: true, dirtyNodes });

    // Нода не была сразу удалена, так как находится в процессе редактирования
    expect(node.inTrash).toBeUndefined();
    // Но удаление зафиксировано в pendingRemoteUpdate
    expect(node.pendingRemoteUpdate).toBeDefined();
    expect(node.pendingRemoteUpdate?.inTrash).toBe(true);
  });

  it("15. восстановление из корзины выставляет одноразовый pendingRestore: true, который сериализуется в restore: true и сбрасывается", async () => {
    const { restoreNodeFromTrash } = await import("@/features/nodes/nodeTrashManager");
    const { toDB } = await import("@shared/types/INodeDB");

    const node = makeSyncedNode("node-restore-test", "Восстанавливаемая нода", 20, 20, 1);
    node.inTrash = true;

    restoreNodeFromTrash(manager, node);

    expect(node.inTrash).toBe(false);
    expect(node.pendingRestore).toBe(true);

    const dbPayload = toDB(node);
    expect(dbPayload.restore).toBe(true);
    expect(dbPayload.inTrash).toBe(false);

    // При подтверждении сохранения pendingRestore сбрасывается
    (sp as any).queue.applyBatchSaveSuccess([{ node, db: dbPayload }], { ids: ["node-restore-test"], versions: { "node-restore-test": 2 } }, false);
    expect(node.pendingRestore).toBe(false);
  });

  it("16. последовательные события beforeunload и pagehide инициируют flushSync ровно 1 раз (hasFlushedOnUnload)", () => {
    const flushSpy = vi.spyOn((sp as any).saver, "flushSync");

    const beforeUnloadEvent = new Event("beforeunload", { cancelable: true });
    const pageHideEvent = new Event("pagehide");

    window.dispatchEvent(beforeUnloadEvent);
    window.dispatchEvent(pageHideEvent);

    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(sp.hasFlushedOnUnload).toBe(true);
  });

  it("17. суммарный объём keepalive-запросов не превышает глобальный лимит 64 КБ", async () => {
    const { flushPendingViaKeepalive } = await import("../persistenceKeepalive");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());

    // Создаём 50 нод с крупным текстом, чтобы превысить бюджет одного keepalive-запроса
    const bigNodes: any[] = [];
    for (let i = 0; i < 50; i++) {
      bigNodes.push({
        _id: `node-big-${i}`,
        t: "x".repeat(1500),
        v: 1,
        x: i * 10,
        y: i * 10,
        T: 1,
      });
    }

    flushPendingViaKeepalive(bigNodes, [], "mock-token");

    // Отправляется ровно один keepalive-запрос в рамках глобального лимита (остаток дошлётся из localStorage-бэкапа)
    expect(fetchSpy.mock.calls.length).toBe(1);
    let totalBytes = 0;
    for (const call of fetchSpy.mock.calls) {
      const body = (call[1] as any)?.body;
      totalBytes += new TextEncoder().encode(String(body)).length;
    }
    expect(totalBytes).toBeLessThanOrEqual(56 * 1024);
  });

  it("18. initHydration только читает мутации из стора: перенос и удаление орфанов — зона ответственности стора", async () => {
    const { PersistenceHydrator } = await import("../persistence/PersistenceHydrator");
    const hydrator = new PersistenceHydrator();

    mocks.getSnapshot.mockResolvedValue({
      nodes: [{ _id: "n-orphan", t: "Старая версия", v: 1, x: 0, y: 0, T: 1 }],
      pageNode: null,
    });
    mocks.getPendingMutations.mockResolvedValue({
      nodes: [],
      deletedIds: ["del-orphan-1"],
      updatedAt: Date.now(),
    });
    mocks.savePendingMutations.mockClear();
    mocks.removePendingMutationEntry.mockClear();

    const restoredDirtyNodes = new Map<string, any>();
    const pendingDeleteIds = new Set<string>();

    await hydrator.initHydration("desk-orphan", restoredDirtyNodes, pendingDeleteIds);

    expect(pendingDeleteIds.has("del-orphan-1")).toBe(true);
    expect(mocks.savePendingMutations).not.toHaveBeenCalled();
    expect(mocks.removePendingMutationEntry).not.toHaveBeenCalled();
  });

  it("19. loadFreshSnapshot вызывает onPersistPendingMutations при отбрасывании устаревших restoredDirtyNodes", async () => {
    const { PersistenceHydrator } = await import("../persistence/PersistenceHydrator");
    const hydrator = new PersistenceHydrator();

    const restoredDirtyNodes = new Map<string, any>([
      ["n-stale", { _id: "n-stale", t: "Устаревший черновик", baseV: 1, v: 1, x: 0, y: 0, T: 1 }],
    ]);
    const onPersistPendingMutations = vi.fn();

    mocks.api.loadNodes.mockResolvedValue({
      nodes: [{ _id: "n-stale", t: "Свежая серверная версия", v: 3, x: 0, y: 0, T: 1 }],
      pageNode: null,
      breadcrumbs: [],
      serverTime: new Date().toISOString(),
    });

    await hydrator.loadFreshSnapshot({
      deskId: "desk-stale",
      cachedSnapshot: null,
      restoredDirtyNodes,
      serverClockOffsetMs: 0,
      isPendingOrInFlightDelete: () => false,
      getProtectedDirtySet: () => ({ nodes: new Set(), ids: new Set() }),
      hasPendingMutations: () => restoredDirtyNodes.size > 0,
      isUnmounted: () => false,
      onCacheCurrentNodes: vi.fn(),
      onPersistPendingMutations,
    });

    expect(restoredDirtyNodes.has("n-stale")).toBe(false);
    expect(onPersistPendingMutations).toHaveBeenCalledTimes(1);
  });
});
