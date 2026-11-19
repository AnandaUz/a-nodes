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

export class SSEService {
  private rooms = new Map<string, Set<SSEClient>>();
  private tickets = new Map<string, SSETicket>();

  /**
   * Создать одноразовый билет для подключения к SSE (срок жизни 60 сек)
   */
  createTicket(userId: string): string {
    const ticket = crypto.randomBytes(24).toString("hex");
    this.tickets.set(ticket, { userId, expiresAt: Date.now() + 60_000 });
    return ticket;
  }

  /**
   * Использовать одноразовый билет
   */
  consumeTicket(ticket: string): string | null {
    const entry = this.tickets.get(ticket);
    if (!entry) return null;
    this.tickets.delete(ticket);
    if (entry.expiresAt < Date.now()) return null;
    return entry.userId;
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
    }
    room.add(client);

    return () => {
      room.delete(client);
      if (room.size === 0) {
        this.rooms.delete(normalizedDeskId);
      }
    };
  }

  /**
   * Рассылка события всем клиентам комнаты деска, кроме отправителя (senderId)
   */
  broadcastToDesk(
    deskId: string,
    event: Record<string, any>,
    excludeClientId?: string,
  ): void {
    const normalizedDeskId = deskId || "root";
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
  }
}

export const sseService = new SSEService();
