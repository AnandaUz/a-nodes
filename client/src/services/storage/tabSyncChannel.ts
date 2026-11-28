export type TabSyncMessage =
  | {
      type: "desk_mutation";
      deskId: string;
      senderId: string;
      serverTime?: string;
      removedIds?: string[];
      inlineNodes?: import("@shared/types/INodeDB").INodeDB[];
    }
  | {
      type: "desk_cache_updated";
      deskId: string;
      senderId: string;
    }
  | {
      type: "sse_reconnected";
      senderId: string;
      userId?: string | undefined;
    };

const BC =
  (typeof window !== "undefined" && (window as any).BroadcastChannel) ||
  (typeof globalThis !== "undefined" && (globalThis as any).BroadcastChannel) ||
  null;

export class TabSyncChannel {
  private channel: BroadcastChannel | null = null;
  private listeners = new Set<(msg: TabSyncMessage) => void>();

  constructor(channelName = "anodes_tab_sync") {
    if (BC) {
      try {
        const ch = new BC(channelName);
        this.channel = ch;
        ch.onmessage = (event: MessageEvent<TabSyncMessage>) => {
          const data = event.data;
          if (data && typeof data.type === "string") {
            for (const listener of this.listeners) {
              try {
                listener(data);
              } catch (err) {
                console.warn("[TabSyncChannel] Ошибка подписчика:", err);
              }
            }
          }
        };
      } catch (e) {
        console.warn("[TabSyncChannel] BroadcastChannel недоступен:", e);
      }
    }
  }

  postMessage(msg: TabSyncMessage): void {
    if (!this.channel) return;
    try {
      this.channel.postMessage(msg);
    } catch (e) {
      console.warn("[TabSyncChannel] Ошибка postMessage:", e);
    }
  }

  dispatchMessage(msg: TabSyncMessage): void {
    for (const listener of this.listeners) {
      try {
        listener(msg);
      } catch (err) {
        console.warn("[TabSyncChannel] Ошибка подписчика:", err);
      }
    }
  }

  subscribe(listener: (msg: TabSyncMessage) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.listeners.clear();
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
  }
}

export const tabSyncChannel = new TabSyncChannel();
