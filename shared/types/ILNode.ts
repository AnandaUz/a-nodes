import type { IExData } from "./IExData";
import type { ILinkDB, IOutFrameData, OutAncestorEntry } from "./INodeDB";

export interface ITList {
  parentLID?: number | undefined;
  index?: number | undefined;
  tab?: number | undefined;
  isListOpen?: boolean;
  isHiddenOpen?: boolean;
}
export interface IFrame {
  isFrame: boolean;
  isFrameIn?: boolean;
  isFrameOut?: boolean;
  parents: { size: number };
  pack(): number[];
  parentsLID?: number[];
}

export interface IClones {
  mainNodeLID?: number | undefined;
  sourceNodeId?: string | undefined;
}
export interface IRepeatMode {
  mode?: number;
  date?: Date | null;
}
export interface ILinks {
  readonly items: readonly ILinkDB[];
  add(link: ILinkDB, at?: number): number;
  removeAt(index: number): ILinkDB | undefined;
  update(index: number, patch: Partial<ILinkDB>): boolean;
  toDB(): ILinkDB[] | null;
  fromDB(raw?: ILinkDB[] | null): void;
}

/** интерфейс для LNode */
export interface ILNode {
  _id: string | undefined;
  userId: string | undefined;
  pageId: string | undefined;
  inTrash: boolean | undefined;
  lastUpdate: Date | undefined;
  type: number;
  x: number;
  y: number;
  title?: string | undefined;
  list?: ITList | undefined;
  frame?: IFrame | undefined;
  lID?: number | undefined;
  hiddenBD?: boolean | undefined;
  exData?: IExData | undefined;
  clones?: IClones | undefined;
  repeatMode: IRepeatMode;
  links?: ILinks | undefined;
  deadline?: string | null | undefined;
  dayCount?: number | undefined;
  planY?: number | undefined;
  planReroute?: boolean | undefined;
  pendingRestore?: boolean | undefined;
  isLockedInOutFrame?: boolean | undefined;
  outFrameLID?: number | undefined;
  outFrameTitle?: string | undefined;
  outAncestors?: OutAncestorEntry[] | undefined;
  outOrigParentLID?: number | undefined;
  isOutGroupHeader?: boolean;
  selectedOutLID?: number | undefined;
  outLimit?: number | undefined;
  out?: IOutFrameData[] | null | undefined;
  v?: number | undefined;
  baseV?: number | undefined;
  hasBody?: boolean | undefined;
  isBodyLoaded?: boolean | undefined;
  pendingRemoteUpdate?: import("./INodeDB").INodeSnapshot | undefined;
  lastSyncedSnapshot?: import("./INodeDB").INodeSnapshot | undefined;
}
