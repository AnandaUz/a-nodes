import { describe, it, expect, vi, beforeEach } from "vitest";
import { OutboxDrainer } from "../persistence/OutboxDrainer";
import api from "../api";
import { core } from "../core";
import * as authService from "@services/auth.service";
import * as storage from "@services/storage";

describe("OutboxDrainer", () => {
  let drainer: OutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    drainer = new OutboxDrainer();
    vi.spyOn(authService, "getUser").mockReturnValue({ id: "user-123", email: "test@test.com" } as any);
    vi.spyOn(storage, "getAliveTabClientIds").mockResolvedValue(new Set());
    vi.spyOn(api, "saveNodes").mockResolvedValue({ ids: ["node-1"], versions: { "node-1": 1 }, serverTime: new Date().toISOString() });
    vi.spyOn(api, "deleteNodesBatch").mockResolvedValue({ success: true, ids: ["del-1"] } as any);
  });

  it("мутации деска A, оставшиеся в оффлайн-очереди, отправляются при drainNow/online, пока пользователь на деске B", async () => {
    core.serverPersistence = {
      opts: { deskId: "desk-B" },
      isSaving: false,
    } as any;

    const removeSpy = vi.spyOn(storage, "removePendingMutationEntry").mockResolvedValue();
    vi.spyOn(storage, "listPendingMutationEntriesForUser").mockResolvedValue([
      {
        storageKey: "user-123:desk-A::tab-dead",
        deskId: "desk-A",
        clientId: "tab-dead",
        nodes: [{ _id: "node-1", t: "Оффлайн заметка на деске A", v: 1 } as any],
        deletedIds: ["del-1"],
      },
    ]);

    await drainer.drainNow();

    // Запрос отправлен на сервер
    expect(api.saveNodes).toHaveBeenCalledWith([
      expect.objectContaining({ _id: "node-1", t: "Оффлайн заметка на деске A" }),
    ]);
    expect(api.deleteNodesBatch).toHaveBeenCalledWith(["del-1"]);

    // Запись очищена из хранилища
    expect(removeSpy).toHaveBeenCalledWith("user-123:desk-A::tab-dead");
  });

  it("пропускает мутации живых других вкладок и активного сохраняющегося деска", async () => {
    core.serverPersistence = {
      opts: { deskId: "desk-B" },
      deskId: "desk-B",
      isSaving: true, // Вкладка сейчас активно сохраняет desk-B
    } as any;

    vi.spyOn(storage, "getAliveTabClientIds").mockResolvedValue(new Set(["alive-tab-client"]));
    const removeSpy = vi.spyOn(storage, "removePendingMutationEntry").mockResolvedValue();

    vi.spyOn(storage, "listPendingMutationEntriesForUser").mockResolvedValue([
      {
        storageKey: "user-123:desk-A::alive-tab-client",
        deskId: "desk-A",
        clientId: "alive-tab-client",
        nodes: [{ _id: "node-alive", v: 1 } as any],
        deletedIds: [],
      },
      {
        storageKey: "user-123:desk-B::my-tab",
        deskId: "desk-B",
        clientId: api.clientId,
        nodes: [{ _id: "node-b", v: 1 } as any],
        deletedIds: [],
      },
    ]);

    await drainer.drainNow();

    expect(api.saveNodes).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
  });
});
