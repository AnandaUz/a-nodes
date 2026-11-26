import api from "@/features/core/api";

export interface PersistenceSSECallbacks {
  deskId: string;
  isActive: () => boolean;
  onNodesUpdated: (serverTime?: string, removedIds?: string[]) => void;
  onReconnect?: () => void;
}

export class PersistenceSSEClient {
  private callbacks: PersistenceSSECallbacks;
  private eventSource: EventSource | null = null;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private hasConnectedOnce = false;
  private readonly WATCHDOG_DELAY_MS = 40000;

  constructor(callbacks: PersistenceSSECallbacks) {
    this.callbacks = callbacks;
  }

  isClosed(): boolean {
    return Boolean(
      !this.eventSource ||
        (typeof EventSource !== "undefined" &&
          this.eventSource.readyState === EventSource.CLOSED),
    );
  }

  private resetWatchdog(): void {
    if (this.watchdogTimeout !== null) {
      clearTimeout(this.watchdogTimeout);
      this.watchdogTimeout = null;
    }
    if (!this.eventSource || this.isClosed()) return;
    this.watchdogTimeout = setTimeout(() => {
      this.watchdogTimeout = null;
      if (this.isClosed() || !this.callbacks.isActive()) return;
      console.warn(
        "[PersistenceSSEClient] SSE heartbeat watchdog сработал (>40с), переподключение...",
      );
      this.close();
      this.scheduleReconnect();
    }, this.WATCHDOG_DELAY_MS);
    (this.watchdogTimeout as any)?.unref?.();
  }

  private scheduleReconnect(): void {
    if (!this.callbacks.isActive()) return;
    if (this.reconnectTimeout !== null) return;

    const delay = Math.min(30000, 1000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts++;

    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      void this.connect();
    }, delay);
  }

  async connect(): Promise<void> {
    if (typeof window === "undefined" || typeof EventSource === "undefined") {
      return;
    }
    this.close();

    const clientIdParam = `clientId=${encodeURIComponent(api.clientId)}`;
    let sseUrl = `${import.meta.env.VITE_API_URL}/nodes/${this.callbacks.deskId}/events?${clientIdParam}`;

    try {
      const ticketRes = await api.post<{ ticket: string }>("/nodes/sse-ticket");
      if (ticketRes?.ticket) {
        sseUrl += `&ticket=${encodeURIComponent(ticketRes.ticket)}`;
      } else {
        this.scheduleReconnect();
        return;
      }
    } catch {
      this.scheduleReconnect();
      return;
    }

    if (!this.callbacks.isActive()) return;

    const es = new EventSource(sseUrl);
    this.eventSource = es;

    es.onopen = () => {
      const wasReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.reconnectAttempts = 0;
      this.resetWatchdog();
      if (wasReconnect) {
        this.callbacks.onReconnect?.();
      }
    };

    if (typeof es.addEventListener === "function") {
      es.addEventListener("ping", () => {
        this.resetWatchdog();
      });
    }

    es.onmessage = (event) => {
      this.resetWatchdog();
      try {
        const data = JSON.parse(event.data);
        if (data?.type === "nodes_updated") {
          if (data.senderId && data.senderId === api.clientId) return;
          const removed = [
            ...(Array.isArray(data.deletedIds) ? data.deletedIds : []),
            ...(Array.isArray(data.removedIds) ? data.removedIds : []),
          ];
          this.callbacks.onNodesUpdated(
            data.serverTime,
            removed.length > 0 ? removed : undefined,
          );
        }
      } catch {
        // Пропускаем служебные SSE-сообщения (например ": ping")
      }
    };

    es.onerror = () => {
      this.close();
      if (
        typeof navigator !== "undefined" &&
        !navigator.onLine &&
        typeof window !== "undefined"
      ) {
        window.dispatchEvent(new CustomEvent("connection:offline"));
      }
      this.scheduleReconnect();
    };
  }

  close(): void {
    if (this.watchdogTimeout !== null) {
      clearTimeout(this.watchdogTimeout);
      this.watchdogTimeout = null;
    }
    if (this.reconnectTimeout !== null) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }
}
