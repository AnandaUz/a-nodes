import { describe, it, expect, beforeEach } from "vitest";
import {
  deskSnapshotStore,
  savePendingMutations,
  getPendingMutations,
  listPendingMutationEntriesForUser,
} from "../index";

describe("pendingMutations: единственный владелец — deskSnapshotStore", () => {
  beforeEach(async () => {
    localStorage.clear();
    await deskSnapshotStore.clearSnapshots();
  });

  it("объединяет осиротевшие записи других вкладок под текущий clientId и удаляет орфаны", async () => {
    await savePendingMutations(
      "desk-owner",
      [{ _id: "n1", t: "от старой вкладки", T: 1 } as any],
      ["del-1"],
      "old-tab-1",
    );
    await savePendingMutations(
      "desk-owner",
      [{ _id: "n2", t: "от текущей вкладки", T: 1 } as any],
      [],
      "cur-tab",
    );

    const merged = await getPendingMutations("desk-owner", {
      currentClientId: "cur-tab",
    });

    expect(merged?.nodes.map((n) => n._id).sort()).toEqual(["n1", "n2"]);
    expect(merged?.deletedIds).toEqual(["del-1"]);
    expect(merged).not.toHaveProperty("consumedOrphanKeys");

    const entries = await listPendingMutationEntriesForUser("");
    const owned = entries.filter((e) => e.deskId.includes("desk-owner"));
    expect(owned.map((e) => e.clientId)).toEqual(["cur-tab"]);
    expect(owned[0]?.nodes.map((n) => n._id).sort()).toEqual(["n1", "n2"]);
  });

  it("повторное чтение после консолидации возвращает те же данные без орфанов", async () => {
    await savePendingMutations(
      "desk-owner-2",
      [{ _id: "a", t: "x", T: 1 } as any],
      [],
      "dead-tab",
    );

    const first = await getPendingMutations("desk-owner-2", {
      currentClientId: "cur-tab",
    });
    const second = await getPendingMutations("desk-owner-2", {
      currentClientId: "cur-tab",
    });

    expect(first?.nodes.map((n) => n._id)).toEqual(["a"]);
    expect(second?.nodes.map((n) => n._id)).toEqual(["a"]);
  });

  it("без явного currentClientId чтение ничего не переносит", async () => {
    await savePendingMutations(
      "desk-owner-3",
      [{ _id: "z", t: "x", T: 1 } as any],
      [],
      "other-tab",
    );

    await getPendingMutations("desk-owner-3");
    const entries = await listPendingMutationEntriesForUser("");
    const owned = entries.filter((e) => e.deskId.includes("desk-owner-3"));
    expect(owned.map((e) => e.clientId)).toEqual(["other-tab"]);
  });
});
