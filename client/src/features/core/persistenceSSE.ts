import api from "@/features/core/api";
import { tabSyncChannel } from "@/services/storage/tabSyncChannel";
import { getUser } from "@/services/auth.service";

export interface PersistenceSSECallbacks {
  deskId: string;
  isActive: () => boolean;
  onNodesUpdated: (serverTime?: string, removedIds?: string[]) => void;
  onInlineNodesUpdated?: (
    inlineNodes: import("@shared/types/INodeDB").INodeDB[],
    serverTime?: string,
    removedIds?: string[],
  ) => void;
  onReconnect?: () => void;
}

export class PersistenceSSEClient {
  private callbacks: PersistenceSSECallbacks;
  private eventSource: EventSource | null = null;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimeout: ReturnType<typeof setTimeout> | null = null;
  private visibilityTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private hasConnectedOnce = false;
  private readonly WATCHDOG_DELAY_MS = 40000;
  private readonly BACKGROUND_SLEEP_DELAY_MS = 15000;

  private lockAbortController: AbortController | null = null;
  private releaseLockResolve: (() => void) | null = null;
  private isLeader = false;
  private isConnectingOrHolding = false;
  private boundVisibilityHandler: (() => void) | null = null;
  private boundAuthLogoutHandler: (() => void) | null = null;
  private boundAuthLoginHandler: (() => void) | null = null;

  constructor(callbacks: PersistenceSSECallbacks) {
    this.callbacks = callbacks;
    this.bindVisibility();
    this.bindAuthEvents();
  }

  private bindAuthEvents(): void {
    if (typeof window === "undefined") return;
    this.boundAuthLogoutHandler = () => {
      this.close();
    };
    this.boundAuthLoginHandler = () => {
      if (this.callbacks.isActive()) {
        void this.connect();
      }
    };
    window.addEventListener("auth:logout", this.boundAuthLogoutHandler);
    window.addEventListener("auth:login", this.boundAuthLoginHandler);
  }

  private getLockName(): string {
    const user = getUser();
    const uid = user?.id || (user as any)?._id || "anon";
    return `anodes_sse_user_${uid}`;
  }

  private bindVisibility(): void {
    if (typeof document === "undefined") return;
    this.boundVisibilityHandler = () => {
      if (document.visibilityState === "hidden") {
        this.scheduleBackgroundSleep();
      } else if (document.visibilityState === "visible") {
        this.wakeFromBackground();
      }
    };
    document.addEventListener("visibilitychange", this.boundVisibilityHandler);
  }

  private scheduleBackgroundSleep(): void {
    if (this.visibilityTimeout !== null) return;
    this.visibilityTimeout = setTimeout(() => {
      this.visibilityTimeout = null;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden" &&
        this.callbacks.isActive()
      ) {
        this.close();
      }
    }, this.BACKGROUND_SLEEP_DELAY_MS);
    (this.visibilityTimeout as any)?.unref?.();
  }

  private wakeFromBackground(): void {
    if (this.visibilityTimeout !== null) {
      clearTimeout(this.visibilityTimeout);
      this.visibilityTimeout = null;
    }
    if (this.isClosed() && this.callbacks.isActive()) {
      void this.connect();
    }
  }

  isClosed(): boolean {
    if (!this.callbacks.isActive()) return true;
    if (this.isLeader) {
      return Boolean(
        !this.eventSource ||
          (typeof EventSource !== "undefined" &&
            this.eventSource.readyState === EventSource.CLOSED),
      );
    }
    return !this.isConnectingOrHolding;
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
    if (!this.callbacks.isActive()) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }

    this.close();
    this.isConnectingOrHolding = true;

    const hasWebLocks =
      typeof navigator !== "undefined" &&
      navigator?.locks &&
      typeof navigator.locks.request === "function";

    if (hasWebLocks) {
      this.lockAbortController = new AbortController();
      const signal = this.lockAbortController.signal;
      const lockName = this.getLockName();
      const requestStartTime = Date.now();

      void navigator.locks
        .request(lockName, { signal }, async () => {
          if (signal.aborted || !this.callbacks.isActive()) return;
          const waitDuration = Date.now() - requestStartTime;
          const isHandover = waitDuration > 1000 || this.hasConnectedOnce;
          this.isLeader = true;
          await this.openDirectConnection();

          if (isHandover) {
            this.callbacks.onReconnect?.();
            const currentUserId = getUser()?.id;
            tabSyncChannel.postMessage({
              type: "sse_reconnected",
              senderId: api.clientId,
              ...(currentUserId ? { userId: currentUserId } : {}),
            });
          }

          await new Promise<void>((resolve) => {
            this.releaseLockResolve = resolve;
            signal.addEventListener("abort", () => resolve(), { once: true });
          });

          this.isLeader = false;
          this.closeDirectEventSource();
        })
        .catch(() => {
          // AbortError штатен при смене лидера/unmount
        });
    } else {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      this.isLeader = true;
      await this.openDirectConnection();
    }
  }

  private async openDirectConnection(): Promise<void> {
    if (!this.callbacks.isActive()) return;
    this.closeDirectEventSource();

    const clientIdParam = `clientId=${encodeURIComponent(api.clientId)}`;
    let sseUrl = `${import.meta.env.VITE_API_URL}/nodes/events?${clientIdParam}`;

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
        const currentUserId = getUser()?.id;
        tabSyncChannel.postMessage({
          type: "sse_reconnected",
          senderId: api.clientId,
          ...(currentUserId ? { userId: currentUserId } : {}),
        });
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
          const removed = [
            ...(Array.isArray(data.deletedIds) ? data.deletedIds : []),
            ...(Array.isArray(data.removedIds) ? data.removedIds : []),
          ];
          const serverTime = typeof data.serverTime === "string" ? data.serverTime : undefined;
          const deskId = typeof data.deskId === "string" ? data.deskId : undefined;
          const inlineNodes = Array.isArray(data.inlineNodes) ? data.inlineNodes : undefined;

          const isOwnEcho = data.senderId && data.senderId === api.clientId;
          if (!isOwnEcho && (!deskId || deskId === this.callbacks.deskId)) {
            if (inlineNodes && this.callbacks.onInlineNodesUpdated) {
              this.callbacks.onInlineNodesUpdated(
                inlineNodes,
                serverTime,
                removed.length > 0 ? (removed as string[]) : undefined,
              );
            } else {
              this.callbacks.onNodesUpdated(
                serverTime,
                removed.length > 0 ? (removed as string[]) : undefined,
              );
            }
          }
          if (deskId) {
            tabSyncChannel.postMessage({
              type: "desk_mutation",
              deskId,
              senderId: typeof data.senderId === "string" ? data.senderId : api.clientId,
              ...(serverTime ? { serverTime } : {}),
              ...(removed.length > 0 ? { removedIds: removed as string[] } : {}),
              ...(inlineNodes && inlineNodes.length > 0 ? { inlineNodes } : {}),
            });
          }
        }
      } catch {
        // Пропускаем служебные SSE-сообщения (например ": ping")
      }
    };

    es.onerror = () => {
      this.closeDirectEventSource();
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

  private closeDirectEventSource(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  }

  close(): void {
    this.isConnectingOrHolding = false;
    this.isLeader = false;
    if (this.visibilityTimeout !== null) {
      clearTimeout(this.visibilityTimeout);
      this.visibilityTimeout = null;
    }
    if (this.reconnectTimeout !== null) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.watchdogTimeout !== null) {
      clearTimeout(this.watchdogTimeout);
      this.watchdogTimeout = null;
    }
    if (this.releaseLockResolve) {
      this.releaseLockResolve();
      this.releaseLockResolve = null;
    }
    if (this.lockAbortController) {
      this.lockAbortController.abort();
      this.lockAbortController = null;
    }
    this.closeDirectEventSource();
  }

  destroy(): void {
    this.close();
    if (this.boundVisibilityHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.boundVisibilityHandler);
      this.boundVisibilityHandler = null;
    }
    if (this.boundAuthLogoutHandler && typeof window !== "undefined") {
      window.removeEventListener("auth:logout", this.boundAuthLogoutHandler);
      this.boundAuthLogoutHandler = null;
    }
    if (this.boundAuthLoginHandler && typeof window !== "undefined") {
      window.removeEventListener("auth:login", this.boundAuthLoginHandler);
      this.boundAuthLoginHandler = null;
    }
  }
}
