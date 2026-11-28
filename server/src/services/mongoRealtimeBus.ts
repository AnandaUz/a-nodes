import crypto from "crypto";
import { RealtimeEvent } from "../models/RealtimeEvent";
import type { RealtimeBus } from "./sse.service";
import { InMemoryRealtimeBus } from "./sse.service";
import { invalidatePageOutCacheLocal } from "./nodeOutProjection.service";
import { tokenRevocationCache } from "../middleware/auth.middleware";

export class MongoRealtimeBus implements RealtimeBus {
  readonly originInstanceId: string = crypto.randomUUID();
  private localBus = new InMemoryRealtimeBus();
  private systemHandlers = new Map<string, Set<(event: Record<string, any>) => void>>();
  private changeStream: any = null;
  private isClosed = false;

  constructor() {
    this.onSystemEvent("sys:out_cache_invalidate", (event) => {
      const pageIds = event?.pageIds;
      invalidatePageOutCacheLocal(pageIds);
    });
    this.onSystemEvent("sys:token_revoked", (event) => {
      const userId = event?.userId;
      if (userId) {
        tokenRevocationCache.delete(userId);
      } else {
        tokenRevocationCache.clear();
      }
    });
  }

  publish(deskId: string, event: Record<string, any>, excludeClientId?: string): void {
    // 1. Немедленная доставка локальным клиентам текущего процесса (нулевой latency)
    this.localBus.publish(deskId, event, excludeClientId);

    // 2. Асинхронная публикация в MongoDB для других инстансов
    if (process.env["NODE_ENV"] !== "test" || (globalThis as any).__FORCE_MONGO_REALTIME_BUS__) {
      RealtimeEvent.create({
        channel: deskId,
        event,
        excludeClientId: excludeClientId || null,
        originInstanceId: this.originInstanceId,
      }).catch((err) => {
        console.warn("[MongoRealtimeBus] Ошибка публикации RealtimeEvent:", err);
      });
    }
  }

  subscribe(
    deskId: string,
    handler: (event: Record<string, any>, excludeClientId?: string) => void,
  ): () => void {
    return this.localBus.subscribe(deskId, handler);
  }

  onSystemEvent(channel: string, handler: (event: Record<string, any>) => void): () => void {
    let set = this.systemHandlers.get(channel);
    if (!set) {
      set = new Set();
      this.systemHandlers.set(channel, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set?.size === 0) {
        this.systemHandlers.delete(channel);
      }
    };
  }

  handleIncomingEvent(doc: {
    channel: string;
    event: Record<string, any>;
    excludeClientId?: string | null;
    originInstanceId: string;
  }): void {
    if (!doc || doc.originInstanceId === this.originInstanceId) {
      // Игнорируем собственное эхо
      return;
    }

    if (doc.channel.startsWith("sys:")) {
      const handlers = this.systemHandlers.get(doc.channel);
      if (handlers) {
        for (const h of handlers) {
          try {
            h(doc.event);
          } catch (err) {
            console.warn(`[MongoRealtimeBus] Ошибка системного обработчика ${doc.channel}:`, err);
          }
        }
      }
      return;
    }

    this.localBus.publish(doc.channel, doc.event, doc.excludeClientId || undefined);
  }

  async start(): Promise<void> {
    if (this.isClosed) return;
    if (process.env["NODE_ENV"] === "test" && !(globalThis as any).__FORCE_MONGO_REALTIME_BUS__) {
      return;
    }

    try {
      this.changeStream = RealtimeEvent.watch([{ $match: { operationType: "insert" } }]);
      this.changeStream.on("change", (change: any) => {
        if (change?.fullDocument) {
          this.handleIncomingEvent(change.fullDocument);
        }
      });
      this.changeStream.on("error", (err: any) => {
        // Код 40573: The $changeStream stage is only supported on replica sets
        if (err?.code === 40573 || err?.codeName === "Location40573") {
          console.warn(
            "[MongoRealtimeBus] MongoDB Standalone без Replica Set (код 40573), автоматический откат на InMemoryRealtimeBus",
          );
          void this.close();
        } else {
          console.warn("[MongoRealtimeBus] Ошибка Change Stream:", err);
        }
      });
    } catch (err: any) {
      if (err?.code === 40573 || err?.codeName === "Location40573") {
        console.warn(
          "[MongoRealtimeBus] MongoDB Standalone без Replica Set (код 40573), откат на InMemoryRealtimeBus",
        );
      } else {
        console.warn("[MongoRealtimeBus] Не удалось инициализировать Change Stream:", err);
      }
    }
  }

  async close(): Promise<void> {
    this.isClosed = true;
    if (this.changeStream) {
      try {
        await this.changeStream.close();
      } catch {}
      this.changeStream = null;
    }
    this.systemHandlers.clear();
  }
}
