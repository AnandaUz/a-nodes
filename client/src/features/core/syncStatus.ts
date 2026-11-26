import type { SyncState, SyncStatus } from "./interfaces";

export type { SyncState, SyncStatus };

class SyncStatusManager {
  private currentStatus: SyncStatus = {
    state: "synced",
    pendingCount: 0,
  };
  private listeners = new Set<(status: SyncStatus) => void>();

  getStatus(): SyncStatus {
    return this.currentStatus;
  }

  setStatus(status: Partial<SyncStatus>): void {
    this.currentStatus = { ...this.currentStatus, ...status };
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("sync:status", { detail: this.currentStatus }),
      );
      if (
        this.currentStatus.state === "saving" ||
        this.currentStatus.state === "syncing"
      ) {
        window.dispatchEvent(new CustomEvent("loader:mini:show"));
      } else if (this.currentStatus.state === "synced") {
        window.dispatchEvent(new CustomEvent("loader:mini:hide"));
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(this.currentStatus);
      } catch {}
    }
  }

  subscribe(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.currentStatus);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export const syncStatus = new SyncStatusManager();
