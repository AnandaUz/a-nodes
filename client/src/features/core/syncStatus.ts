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
    const prev = this.currentStatus;
    const next: SyncStatus = { ...prev, ...status };
    if (next.state !== "error" && !("errorMessage" in status)) {
      next.errorMessage = undefined;
    }

    const unchanged =
      prev.state === next.state &&
      prev.pendingCount === next.pendingCount &&
      prev.quarantinedCount === next.quarantinedCount &&
      prev.errorMessage === next.errorMessage &&
      prev.lastSyncTime === next.lastSyncTime;
    if (unchanged) return;

    this.currentStatus = next;

    const wasBusy = prev.state === "saving" || prev.state === "syncing";
    const isBusy = next.state === "saving" || next.state === "syncing";

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("sync:status", { detail: this.currentStatus }),
      );
      if (!wasBusy && isBusy) {
        window.dispatchEvent(new CustomEvent("loader:mini:show"));
      } else if (wasBusy && !isBusy) {
        window.dispatchEvent(new CustomEvent("loader:mini:hide"));
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(this.currentStatus);
      } catch {}
    }
  }

  reset(): void {
    this.setStatus({
      state: "synced",
      pendingCount: 0,
      errorMessage: undefined,
    });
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
