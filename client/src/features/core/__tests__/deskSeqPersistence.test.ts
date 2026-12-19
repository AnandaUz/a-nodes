import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  api: {
    clientId: "client-seq-test",
    loadNodes: vi.fn(),
    loadManifest: vi.fn(),
    saveNodes: vi.fn(),
    deleteNodesBatch: vi.fn(),
  },
  getSnapshot: vi.fn(),
  setSnapshot: vi.fn(),
  getPendingMutations: vi.fn(),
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
  };
});

import { core, EVENTS } from "../core";
import { Store } from "../store";
import { PersistenceHydrator } from "../persistence/PersistenceHydrator";
import { PersistenceDeltaSync } from "../persistence/PersistenceDeltaSync";
import type { DeskSnapshot } from "../interfaces";

describe("Блок 7: курсорная синхронизация deskSeq на клиенте", () => {
  const origNodeManager = core.nodeManager;
  const origStore = core.store;

  beforeEach(() => {
    vi.clearAllMocks();
    (core as any).store = new Store();
    mocks.getPendingMutations.mockResolvedValue(null);
    mocks.setSnapshot.mockResolvedValue(undefined);
  });

  afterEach(() => {
    (core as any).nodeManager = origNodeManager;
    (core as any).store = origStore;
  });

  it("PersistenceHydrator при открытии из IndexedDB сверяет один deskSeq вместо /manifest и при unchanged:true не перезагружает граф", async () => {
    const cached: DeskSnapshot = {
      nodes: [{ _id: "n1", T: 1, t: "Кэш", v: 2, s: 1 }],
      pageNode: { _id: "desk-1", T: 4, t: "Доска", v: 1, s: 0 },
      breadcrumbs: [],
      serverTime: "2026-12-19T10:00:00.000Z",
      deskSeq: 5,
    };
    mocks.getSnapshot.mockResolvedValue(cached);
    mocks.api.loadNodes.mockResolvedValue({
      nodes: [],
      pageNode: null,
      removedIds: [],
      unchanged: true,
      deskSeq: 5,
      serverTime: "2026-12-19T10:05:00.000Z",
    });

    const loadedSpy = vi.fn();
    const unsub = core.store.on(EVENTS.server.loaded, loadedSpy);

    const hydrator = new PersistenceHydrator();
    const initRes = await hydrator.initHydration("desk-1", new Map(), new Set());

    expect(initRes.hasCache).toBe(true);
    expect(initRes.lastDeskSeq).toBe(5);
    expect(loadedSpy).toHaveBeenCalledTimes(1);

    const freshRes = await hydrator.loadFreshSnapshot({
      deskId: "desk-1",
      cachedSnapshot: initRes.cachedSnapshot,
      cachedDeskSeq: initRes.lastDeskSeq,
      restoredDirtyNodes: new Map(),
      serverClockOffsetMs: null,
      isPendingOrInFlightDelete: () => false,
      getProtectedDirtySet: () => ({ nodes: new Set(), ids: new Set() }),
      hasPendingMutations: () => false,
      isUnmounted: () => false,
      onCacheCurrentNodes: vi.fn(),
    });

    expect(mocks.api.loadManifest).not.toHaveBeenCalled();
    expect(mocks.api.loadNodes).toHaveBeenCalledWith(
      "desk-1",
      undefined,
      undefined,
      5,
    );
    expect(freshRes.lastDeskSeq).toBe(5);
    // Граф не перерисовывался повторно
    expect(loadedSpy).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("PersistenceHydrator применяет дельту после cachedDeskSeq через applyDeltaSnapshot и обновляет lastDeskSeq", async () => {
    const cached: DeskSnapshot = {
      nodes: [{ _id: "n1", T: 1, t: "Старая", v: 1, s: 1 }],
      pageNode: { _id: "desk-1", T: 4, t: "Доска", v: 1, s: 0 },
      breadcrumbs: [],
      deskSeq: 5,
    };
    const applyDeltaSnapshot = vi.fn();
    (core as any).nodeManager = { applyDeltaSnapshot };
    const onCacheCurrentNodes = vi.fn();

    mocks.api.loadNodes.mockResolvedValue({
      nodes: [{ _id: "n2", T: 1, t: "Новая", v: 1, s: 2 }],
      pageNode: null,
      removedIds: ["n1"],
      deskSeq: 7,
      serverTime: "2026-12-19T10:10:00.000Z",
    });

    const hydrator = new PersistenceHydrator();
    const res = await hydrator.loadFreshSnapshot({
      deskId: "desk-1",
      cachedSnapshot: cached,
      cachedDeskSeq: 5,
      restoredDirtyNodes: new Map(),
      serverClockOffsetMs: null,
      isPendingOrInFlightDelete: () => false,
      getProtectedDirtySet: () => ({ nodes: new Set(), ids: new Set() }),
      hasPendingMutations: () => false,
      isUnmounted: () => false,
      onCacheCurrentNodes,
    });

    expect(applyDeltaSnapshot).toHaveBeenCalledWith(
      {
        nodes: [{ _id: "n2", T: 1, t: "Новая", v: 1, s: 2 }],
        pageNode: null,
        removedIds: ["n1"],
      },
      expect.any(Set),
      expect.any(Set),
    );
    expect(onCacheCurrentNodes).toHaveBeenCalledTimes(1);
    expect(res.lastDeskSeq).toBe(7);
  });

  it("PersistenceDeltaSync использует afterSeq при наличии lastDeskSeq и fallback на since при его отсутствии", async () => {
    const applyDeltaSnapshot = vi.fn();
    (core as any).nodeManager = { applyDeltaSnapshot };

    const deltaSync = new PersistenceDeltaSync();
    deltaSync.lastServerTime = "2026-12-19T09:00:00.000Z";
    deltaSync.lastDeskSeq = null;

    mocks.api.loadNodes.mockResolvedValueOnce({
      nodes: [{ _id: "n1", T: 1, t: "Fallback", v: 2, s: 1 }],
      pageNode: null,
      deskSeq: 10,
      serverTime: "2026-12-19T09:05:00.000Z",
    });

    await deltaSync.applyDelta({
      deskId: "desk-1",
      getProtectedDirtySet: () => ({ nodes: new Set(), ids: new Set() }),
      isPendingOrInFlightDelete: () => false,
      onCacheCurrentNodes: vi.fn(),
      isUnmounted: () => false,
      onSyncStatusChange: vi.fn(),
    });

    expect(mocks.api.loadNodes).toHaveBeenNthCalledWith(
      1,
      "desk-1",
      "2026-12-19T09:00:00.000Z",
      undefined,
    );
    expect(deltaSync.lastDeskSeq).toBe(10);

    mocks.api.loadNodes.mockResolvedValueOnce({
      nodes: [],
      pageNode: null,
      unchanged: true,
      deskSeq: 10,
      serverTime: "2026-12-19T09:06:00.000Z",
    });

    await deltaSync.applyDelta({
      deskId: "desk-1",
      getProtectedDirtySet: () => ({ nodes: new Set(), ids: new Set() }),
      isPendingOrInFlightDelete: () => false,
      onCacheCurrentNodes: vi.fn(),
      isUnmounted: () => false,
      onSyncStatusChange: vi.fn(),
    });

    expect(mocks.api.loadNodes).toHaveBeenNthCalledWith(
      2,
      "desk-1",
      undefined,
      undefined,
      10,
    );
    // При unchanged: true applyDeltaSnapshot не вызывается повторно
    expect(applyDeltaSnapshot).toHaveBeenCalledTimes(1);
  });
});
