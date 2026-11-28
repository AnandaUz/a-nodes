import { describe, it, expect, vi, beforeEach } from "vitest";

vi.hoisted(() => {
  process.env["JWT_SECRET"] = "test_jwt_secret_32_bytes_long_minimum!!";
  process.env["JWT_REFRESH_SECRET"] = "test_jwt_refresh_secret_32_bytes_long!!";
});
import { EventEmitter } from "events";
import { MongoRealtimeBus } from "../mongoRealtimeBus";
import { outProjectionCache } from "../nodeOutProjection.service";
import { tokenRevocationCache } from "../../middleware/auth.middleware";
import { RealtimeEvent } from "../../models/RealtimeEvent";

vi.mock("../../models/RealtimeEvent", () => {
  return {
    RealtimeEvent: {
      create: vi.fn().mockResolvedValue({}),
      watch: vi.fn(),
    },
  };
});

describe("MongoRealtimeBus", () => {
  let bus: MongoRealtimeBus;

  beforeEach(() => {
    vi.clearAllMocks();
    outProjectionCache.clear();
    tokenRevocationCache.clear();
    bus = new MongoRealtimeBus();
  });

  it("события с чужим originInstanceId передаются локальным подписчикам канала, собственное эхо игнорируется", async () => {
    const received: any[] = [];
    bus.subscribe("desk-1", (evt) => {
      received.push(evt);
    });

    // 1. Событие с собственным originInstanceId (эхо) должно быть проигнорировано
    bus.handleIncomingEvent({
      channel: "desk-1",
      event: { type: "my-echo", data: 1 },
      originInstanceId: bus.originInstanceId,
    });
    expect(received).toHaveLength(0);

    // 2. Событие с чужим originInstanceId передается подписчикам
    bus.handleIncomingEvent({
      channel: "desk-1",
      event: { type: "remote-event", data: 42 },
      originInstanceId: "another-instance-uuid",
    });
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({ type: "remote-event", data: 42 });
  });

  it("системные события: sys:out_cache_invalidate и sys:token_revoked сбрасывают соответствующие кэши", () => {
    // Заполняем кэш outProjection
    outProjectionCache.set("page-1", { data: [{ id: "n1" }], expiresAt: Date.now() + 60000 });
    outProjectionCache.set("page-2", { data: [{ id: "n2" }], expiresAt: Date.now() + 60000 });
    expect(outProjectionCache.size).toBe(2);

    // Заполняем кэш tokenRevocation
    tokenRevocationCache.set("user-1", { revokedBefore: 12345, expiresAt: Date.now() + 60000 });
    expect(tokenRevocationCache.size).toBe(1);

    // 1. Приход события sys:out_cache_invalidate сбрасывает указанную страницу
    bus.handleIncomingEvent({
      channel: "sys:out_cache_invalidate",
      event: { pageIds: ["page-1"] },
      originInstanceId: "other-node",
    });
    expect(outProjectionCache.has("page-1")).toBe(false);
    expect(outProjectionCache.has("page-2")).toBe(true);

    // 2. Приход события sys:token_revoked сбрасывает кэш отозванных токенов
    bus.handleIncomingEvent({
      channel: "sys:token_revoked",
      event: { userId: "user-1" },
      originInstanceId: "other-node",
    });
    expect(tokenRevocationCache.has("user-1")).toBe(false);
  });

  it("graceful fallback: при ошибке отсутствия Replica Set (код 40573) происходит откат без сбоя сервера", async () => {
    const mockChangeStream = new EventEmitter() as any;
    mockChangeStream.close = vi.fn().mockResolvedValue(undefined);
    vi.mocked(RealtimeEvent.watch).mockReturnValue(mockChangeStream);

    (globalThis as any).__FORCE_MONGO_REALTIME_BUS__ = true;
    try {
      await bus.start();

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Эмулируем выброс ошибки standalone mongo 40573
      const error40573: any = new Error("The $changeStream stage is only supported on replica sets");
      error40573.code = 40573;
      mockChangeStream.emit("error", error40573);

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("40573"),
      );

      // Проверяем, что локальная доставка по-прежнему работает без сбоя
      const localEvents: any[] = [];
      bus.subscribe("desk-test", (e) => localEvents.push(e));
      bus.publish("desk-test", { ok: true });
      expect(localEvents).toHaveLength(1);
    } finally {
      delete (globalThis as any).__FORCE_MONGO_REALTIME_BUS__;
    }
  });
});
