import type { INodeSnapshot } from "@shared/types/INodeDB";

export interface BreadcrumbItem {
  id: string;
  title: string;
}

export interface DeskSnapshot {
  nodes: INodeSnapshot[];
  pageNode: INodeSnapshot | null;
  breadcrumbs?: BreadcrumbItem[] | undefined;
}
export interface Command {
  execute: () => void;
  undo: () => void;
}
