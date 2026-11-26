import crypto from "crypto";
import type { Response } from "express";

export interface SSEClient {
  id: string;
  clientId?: string | undefined;
  userId?: string | undefined;
  res: Response;
}

interface SSETicket {
  userId: string;
  expiresAt: number;
}

export interface RealtimeBus {
  publish(deskId: string, event: Record<string, any>, excludeClientId?: string): void;
  subscribe(
    deskId: string,
    handler: (event: Record<string, any>, excludeClientId?: string) => void,
  ): () => void;
}

export class InMemoryRealtimeBus implements RealtimeBus {
  private handlers = new Map<
    string,
    Set<(event: Record<string, any>, excludeClientId?: string) => void>
  >();

  publish(deskId: string, event: Record<string, any>, excludeClientId?: string): void {
    const set = this.handlers.get(deskId);
    if (!set) return;
    for (const handler of set) {
      try {
        handler(event, excludeClientId);
      } catch (err) {
        console.warn("[InMemoryRealtimeBus] Ошибка обработчика события:", err);
      }
    }
  }

  subscribe(
    deskId: string,
    handler: (event: Record<string, any>, excludeClientId?: string) => void,
  ): () => void {
    let set = this.handlers.get(deskId);
    if (!set) {
      set = new Set();
      this.handlers.set(deskId, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set?.size === 0) {
        this.handlers.delete(deskId);
      }
    };
  }
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32).toString("hex");

function getSseSigningKey(): string {
  const secret =
    process.env["SSE_SECRET"] ||
    process.env["JWT_SECRET"] ||
    process.env["SESSION_SECRET"];
  if (secret) return secret;
  if (process.env["NODE_ENV"] === "production") {
    throw new Error(
      "[SSEService] SSE_SECRET или JWT_SECRET должен быть задан в production",
    );
  }
  return EPHEMERAL_FALLBACK_KEY;
}

function signSseTicketPayload(payload: string): string {
  return crypto
    .createHmac("sha256", getSseSigningKey())
    .update(`sse-ticket:v1:${payload}`)
    .digest("hex");
}

export class SSEService {
  private rooms = new Map<string, Set<SSEClient>>();
  private tickets = new Map<string, SSETicket>();
  private consumedTickets = new Map<string, number>();
  private busUnsubscribers = new Map<string, () => void>();
  private realtimeBus: RealtimeBus;
  private gcInterval: NodeJS.Timeout | null = null;

  constructor(bus: RealtimeBus = new InMemoryRealtimeBus()) {
    this.realtimeBus = bus;
    if (typeof setInterval !== "undefined") {
      this.gcInterval = setInterval(() => {
        this.cleanupTickets();
      }, 60_000);
      this.gcInterval.unref?.();
    }
  }

  setRealtimeBus(bus: RealtimeBus): void {
    for (const unsub of this.busUnsubscribers.values()) {
      unsub();
    }
    this.busUnsubscribers.clear();
    this.realtimeBus = bus;
    for (const deskId of this.rooms.keys()) {
      this.bindBusToRoom(deskId);
    }
  }

  private bindBusToRoom(normalizedDeskId: string): void {
    if (this.busUnsubscribers.has(normalizedDeskId)) return;
    const unsub = this.realtimeBus.subscribe(
      normalizedDeskId,
      (event, excludeClientId) => {
        this.sendToLocalRoom(normalizedDeskId, event, excludeClientId);
      },
    );
    this.busUnsubscribers.set(normalizedDeskId, unsub);
  }

  private cleanupTickets(): void {
    const now = Date.now();
    for (const [ticket, entry] of this.tickets.entries()) {
      if (entry.expiresAt < now) {
        this.tickets.delete(ticket);
      }
    }
    for (const [ticket, expiresAt] of this.consumedTickets.entries()) {
      if (expiresAt < now) {
        this.consumedTickets.delete(ticket);
      }
    }
  }

  /**
   * Создать одноразовый билет для подключения к SSE (срок жизни 60 сек).
   * Поддерживает stateless HMAC валидацию для multi-instance сред.
   */
  createTicket(userId: string): string {
    this.cleanupTickets();
    const expiresAt = Date.now() + 60_000;
    const payload = `${userId}.${expiresAt}`;
    const signature = signSseTicketPayload(payload);
    const ticket = `${payload}.${signature}`;
    this.tickets.set(ticket, { userId, expiresAt });
    return ticket;
  }

  /**
   * Использовать одноразовый билет
   */
  consumeTicket(ticket: string): string | null {
    this.cleanupTickets();
    if (this.consumedTickets.has(ticket)) {
      return null;
    }
    const entry = this.tickets.get(ticket);
    if (entry) {
      this.tickets.delete(ticket);
      this.consumedTickets.set(ticket, entry.expiresAt);
      if (entry.expiresAt < Date.now()) return null;
      return entry.userId;
    }
    // Stateless HMAC validation (для распределённого деплоя между разными инстансами)
    const parts = ticket.split(".");
    if (parts.length === 3) {
      const [userId, expiresAtStr, signature] = parts;
      const expiresAt = Number(expiresAtStr);
      if (!userId || !expiresAt || isNaN(expiresAt) || expiresAt < Date.now()) {
        return null;
      }
      const expected = signSseTicketPayload(`${userId}.${expiresAt}`);
      try {
        if (
          signature &&
          signature.length === expected.length &&
          crypto.timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))
        ) {
          this.consumedTickets.set(ticket, expiresAt);
          return userId;
        }
      } catch {}
    }
    return null;
  }

  /**
   * Подключение клиента к SSE-комнате деска
   */
  subscribe(deskId: string, client: SSEClient): () => void {
    const normalizedDeskId = deskId || "root";
    let room = this.rooms.get(normalizedDeskId);
    if (!room) {
      room = new Set();
      this.rooms.set(normalizedDeskId, room);
      this.bindBusToRoom(normalizedDeskId);
    }
    room.add(client);

    return () => {
      room.delete(client);
      if (room.size === 0) {
        this.rooms.delete(normalizedDeskId);
        const unsub = this.busUnsubscribers.get(normalizedDeskId);
        if (unsub) {
          unsub();
          this.busUnsubscribers.delete(normalizedDeskId);
        }
      }
    };
  }

  /**
   * Рассылка события через RealtimeBus (всем клиентам комнаты деска)
   */
  broadcastToDesk(
    deskId: string,
    event: Record<string, any>,
    excludeClientId?: string,
  ): void {
    const normalizedDeskId = deskId || "root";
    this.realtimeBus.publish(normalizedDeskId, event, excludeClientId);
  }

  private sendToLocalRoom(
    normalizedDeskId: string,
    event: Record<string, any>,
    excludeClientId?: string,
  ): void {
    const room = this.rooms.get(normalizedDeskId);
    if (!room || room.size === 0) return;

    const payload = `data: ${JSON.stringify(event)}\n\n`;

    for (const client of room) {
      if (
        excludeClientId &&
        client.clientId &&
        client.clientId === excludeClientId
      ) {
        continue;
      }
      try {
        if (client.res.writableEnded || (client.res as any).destroyed) {
          room.delete(client);
          continue;
        }
        client.res.write(payload);
      } catch (err) {
        console.warn(`[SSEService] Ошибка отправки клиенту ${client.id}:`, err);
        room.delete(client);
        if (room.size === 0) {
          this.rooms.delete(normalizedDeskId);
          const unsub = this.busUnsubscribers.get(normalizedDeskId);
          if (unsub) {
            unsub();
            this.busUnsubscribers.delete(normalizedDeskId);
          }
        }
      }
    }
  }

  /**
   * Число активных клиентов деска
   */
  getClientCount(deskId: string): number {
    return this.rooms.get(deskId || "root")?.size ?? 0;
  }

  /**
   * Закрыть все SSE-соединения при shutdown
   */
  closeAll(): void {
    if (this.gcInterval) {
      clearInterval(this.gcInterval);
      this.gcInterval = null;
    }
    for (const unsub of this.busUnsubscribers.values()) {
      unsub();
    }
    this.busUnsubscribers.clear();
    for (const [, room] of this.rooms.entries()) {
      for (const client of room) {
        try {
          if (!client.res.writableEnded) {
            client.res.end();
          }
        } catch {}
      }
      room.clear();
    }
    this.rooms.clear();
    this.tickets.clear();
    this.consumedTickets.clear();
  }
}

export const sseService = new SSEService();
