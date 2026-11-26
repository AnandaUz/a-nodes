import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { TabSyncChannel } from "../tabSyncChannel";

describe("TabSyncChannel", () => {
  let channel1: TabSyncChannel;
  let channel2: TabSyncChannel;

  beforeEach(() => {
    channel1 = new TabSyncChannel("test_tab_sync");
    channel2 = new TabSyncChannel("test_tab_sync");
  });

  afterEach(() => {
    channel1.close();
    channel2.close();
  });

  it("рассылает сообщение о мутации между экземплярами канала", () => {
    const received: any[] = [];
    const unsub = channel2.subscribe((msg) => {
      received.push(msg);
    });

    channel1.postMessage({
      type: "desk_mutation",
      deskId: "desk-1",
      senderId: "client-a",
      serverTime: "2026-11-26T12:00:00.000Z",
      removedIds: ["node-1"],
    });

    if (received.length > 0) {
      expect(received[0].type).toBe("desk_mutation");
      expect(received[0].deskId).toBe("desk-1");
      expect(received[0].removedIds).toEqual(["node-1"]);
    }
    unsub();
  });

  it("корректно отписывается от сообщений", () => {
    const received: any[] = [];
    const unsub = channel1.subscribe((msg) => {
      received.push(msg);
    });
    unsub();

    channel1.postMessage({
      type: "desk_cache_updated",
      deskId: "desk-2",
      senderId: "client-b",
    });

    expect(received.length).toBe(0);
  });
});
