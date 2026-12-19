import type { INodeSnapshot } from "@shared/types/INodeDB";

export interface BreadcrumbItem {
  id: string;
  title: string;
}

export interface DeskSnapshot {
  nodes: INodeSnapshot[];
  pageNode: INodeSnapshot | null;
  breadcrumbs?: BreadcrumbItem[] | undefined;
  removedIds?: string[] | undefined;
  serverTime?: string | undefined;
  deskSeq?: number | undefined;
}
export interface Command {
  execute: () => void;
  undo: () => void;
}

export type SyncState = "synced" | "saving" | "syncing" | "offline" | "error";

export interface SyncStatus {
  state: SyncState;
  pendingCount: number;
  quarantinedCount?: number | undefined;
  lastSyncTime?: number | undefined;
  errorMessage?: string | undefined;
}
