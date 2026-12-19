import type { IExData } from "./IExData";
import type { ILNode } from "./ILNode";

export const S_BITMASKS = {
  LID_BITS: 17,
  LID_MASK: 0x1ffff, // (1 << 17) - 1 = 131071
  FRAME_BIT: 17,
  HIDDEN_BD_BIT: 18,
  LIST_CLOSED_BIT: 19,
  RESERVED_BIT_20: 20,
  HIDDEN_OPEN_BIT: 21,
} as const;

export function extractLIDFromS(s: number | null | undefined): number {
  if (s === undefined || s === null) return 0;
  return (s >>> 0) & S_BITMASKS.LID_MASK;
}

export function patchLIDInS(s: number | null | undefined, lid: number): number {
  const current = (s ?? 0) >>> 0;
  const clampedLID = Math.max(0, Math.min(S_BITMASKS.LID_MASK, lid >>> 0));
  const cleanLID = clampedLID & S_BITMASKS.LID_MASK;
  return ((current & ~S_BITMASKS.LID_MASK) | cleanLID) >>> 0;
}

export function extractFlagsFromS(s: number | null | undefined) {
  const unsigned = (s ?? 0) >>> 0;
  return {
    isFrame: Boolean((unsigned >>> S_BITMASKS.FRAME_BIT) & 1),
    hiddenBD: Boolean((unsigned >>> S_BITMASKS.HIDDEN_BD_BIT) & 1),
    isListOpen: !Boolean((unsigned >>> S_BITMASKS.LIST_CLOSED_BIT) & 1),
    isHiddenOpen: Boolean((unsigned >>> S_BITMASKS.HIDDEN_OPEN_BIT) & 1),
  };
}

export function patchFlagInS(
  s: number | null | undefined,
  flag: "isFrame" | "hiddenBD" | "isListClosed" | "isHiddenOpen",
  value: boolean,
): number {
  const current = (s ?? 0) >>> 0;
  let bitOffset = 0;
  switch (flag) {
    case "isFrame":
      bitOffset = S_BITMASKS.FRAME_BIT;
      break;
    case "hiddenBD":
      bitOffset = S_BITMASKS.HIDDEN_BD_BIT;
      break;
    case "isListClosed":
      bitOffset = S_BITMASKS.LIST_CLOSED_BIT;
      break;
    case "isHiddenOpen":
      bitOffset = S_BITMASKS.HIDDEN_OPEN_BIT;
      break;
  }
  const mask = 1 << bitOffset;
  return (value ? current | mask : current & ~mask) >>> 0;
}

export function mergePackedS(
  serverS: number | null | undefined,
  clientS: number | null | undefined,
  baseS: number | null | undefined,
): number | null {
  const sVal = (serverS ?? 0) >>> 0;
  const cVal = (clientS ?? 0) >>> 0;
  const bVal = (baseS ?? 0) >>> 0;

  const sLid = sVal & S_BITMASKS.LID_MASK;
  const cLid = cVal & S_BITMASKS.LID_MASK;
  const bLid = bVal & S_BITMASKS.LID_MASK;
  const finalLid = cLid !== bLid && cLid > 0 ? cLid : sLid;

  const flagBits = [
    S_BITMASKS.FRAME_BIT,
    S_BITMASKS.HIDDEN_BD_BIT,
    S_BITMASKS.LIST_CLOSED_BIT,
    S_BITMASKS.HIDDEN_OPEN_BIT,
  ];

  let resultFlags = 0;
  for (const bit of flagBits) {
    const mask = 1 << bit;
    const cBit = (cVal & mask) !== 0;
    const bBit = (bVal & mask) !== 0;
    const sBit = (sVal & mask) !== 0;
    const chosenBit = cBit !== bBit ? cBit : sBit;
    if (chosenBit) {
      resultFlags = (resultFlags | mask) >>> 0;
    }
  }

  const knownMask =
    (flagBits.reduce((acc, b) => acc | (1 << b), 0) | S_BITMASKS.LID_MASK) >>> 0;
  const otherServerBits = (sVal & ~knownMask) >>> 0;

  const finalS = (otherServerBits | resultFlags | finalLid) >>> 0;
  return finalS === 0 ? null : finalS;
}

export const L_BITMASKS = {
  TAB_MASK: 0x7,
  INDEX_MASK: 0xfff,
  PARENT_LID_MASK: 0x1ffff,
} as const;

export function extractParentLIDFromL(
  L: number | null | undefined,
): number | undefined {
  if (L === undefined || L === null) return undefined;
  const unsigned = L >>> 0;
  const parentLID = (unsigned >>> 15) & L_BITMASKS.PARENT_LID_MASK;
  return parentLID > 0 ? parentLID : undefined;
}

export interface IUnpackedL {
  tab: number;
  index: number;
  parentLID?: number | undefined;
}

export function unpackL(L: number | null | undefined): IUnpackedL {
  if (L === undefined || L === null) {
    return { tab: 1, index: 0, parentLID: undefined };
  }
  const unsigned = L >>> 0;
  const tab = (unsigned & L_BITMASKS.TAB_MASK) >>> 0;
  const rawIdx = ((unsigned >>> 3) & L_BITMASKS.INDEX_MASK) >>> 0;
  const index = rawIdx > 0 ? rawIdx - 1 : 0;
  const parentLID = ((unsigned >>> 15) & L_BITMASKS.PARENT_LID_MASK) >>> 0;
  return {
    tab,
    index,
    parentLID: parentLID > 0 ? parentLID : undefined,
  };
}

export function packL(
  tab: number,
  index: number | undefined,
  parentLID: number | undefined,
): number | undefined {
  if (parentLID === undefined) return undefined;
  const clampedTab = Math.max(0, Math.min(L_BITMASKS.TAB_MASK, Math.floor(tab)));
  const t = (clampedTab & L_BITMASKS.TAB_MASK) >>> 0;
  const rawIdx = index !== undefined && Number.isFinite(index) && index >= 0 ? Math.floor(index) + 1 : 0;
  const clampedIdx = Math.max(0, Math.min(L_BITMASKS.INDEX_MASK, rawIdx));
  const idx = (clampedIdx & L_BITMASKS.INDEX_MASK) >>> 0;
  const rawParent = Number.isFinite(parentLID) ? Math.floor(parentLID) : 0;
  const clampedParent = Math.max(0, Math.min(L_BITMASKS.PARENT_LID_MASK, rawParent));
  const p = (clampedParent & L_BITMASKS.PARENT_LID_MASK) >>> 0;
  return (t | (idx << 3) | (p << 15)) >>> 0;
}

export const A_BITMASKS = {
  MAIN_NODE_LID_MASK: 0x1ffff,
} as const;

export function extractMainNodeLIDFromA(
  A: number | null | undefined,
): number | undefined {
  if (A === undefined || A === null) return undefined;
  const unsigned = A >>> 0;
  const mainLID = (unsigned & A_BITMASKS.MAIN_NODE_LID_MASK) >>> 0;
  return mainLID > 0 ? mainLID : undefined;
}

export function patchMainNodeLIDInA(
  A: number | null | undefined,
  mainNodeLID: number | undefined,
): number | null {
  const current = (A ?? 0) >>> 0;
  const otherBits = (current & ~A_BITMASKS.MAIN_NODE_LID_MASK) >>> 0;
  const targetLID =
    mainNodeLID !== undefined && Number.isFinite(mainNodeLID)
      ? Math.max(0, Math.min(A_BITMASKS.MAIN_NODE_LID_MASK, Math.floor(mainNodeLID)))
      : 0;
  const result = (otherBits | targetLID) >>> 0;
  return result === 0 ? null : result;
}

export const P_BITMASKS = {
  SELECTED_OUT_LID_BITS: 17,
  SELECTED_OUT_LID_MASK: 0x1ffff,
  OUT_LIMIT_SHIFT: 17,
  OUT_LIMIT_BITS: 8,
  OUT_LIMIT_MASK: 0xff,
  DEFAULT_OUT_LIMIT: 10,
  MAX_OUT_LIMIT: 254,
} as const;

export interface IUnpackedP {
  selectedOutLID: number;
  outLimit: number;
}

export function unpackP(P: number | null | undefined): IUnpackedP {
  if (P === undefined || P === null) {
    return { selectedOutLID: 0, outLimit: P_BITMASKS.DEFAULT_OUT_LIMIT };
  }
  const unsigned = P >>> 0;
  const selectedOutLID = (unsigned & P_BITMASKS.SELECTED_OUT_LID_MASK) >>> 0;
  const rawLimit =
    ((unsigned >>> P_BITMASKS.OUT_LIMIT_SHIFT) & P_BITMASKS.OUT_LIMIT_MASK) >>> 0;
  const outLimit = rawLimit > 0 ? rawLimit - 1 : P_BITMASKS.DEFAULT_OUT_LIMIT;
  return { selectedOutLID, outLimit };
}

export function packP(
  selectedOutLID: number | undefined,
  outLimit: number | undefined,
): number | null {
  const rawLID =
    selectedOutLID !== undefined && Number.isFinite(selectedOutLID)
      ? Math.floor(selectedOutLID)
      : 0;
  const clampedLID = Math.max(
    0,
    Math.min(P_BITMASKS.SELECTED_OUT_LID_MASK, rawLID),
  );
  const lid = (clampedLID & P_BITMASKS.SELECTED_OUT_LID_MASK) >>> 0;

  let encodedLimit = 0;
  if (outLimit !== undefined && Number.isFinite(outLimit)) {
    const clampedLimit = Math.max(
      0,
      Math.min(P_BITMASKS.MAX_OUT_LIMIT, Math.floor(outLimit)),
    );
    if (clampedLimit !== P_BITMASKS.DEFAULT_OUT_LIMIT) {
      encodedLimit = (clampedLimit + 1) & P_BITMASKS.OUT_LIMIT_MASK;
    }
  }

  const packed = (lid | (encodedLimit << P_BITMASKS.OUT_LIMIT_SHIFT)) >>> 0;
  return packed > 0 ? packed : null;
}

export interface IOutAncestorItem {
  title: string;
  sep?: "frame" | "parent" | undefined;
}

export type OutAncestorEntry = string | IOutAncestorItem;

export interface IOutNodeItem {
  _id?: string | undefined;
  lID: number;
  parentLID?: number | undefined;
  t?: string | undefined;
  tab?: number | undefined;
  index?: number | undefined;
  c?: string | null | undefined;
  s?: number | null | undefined;
  D?: number | null | undefined;
  ancestors?: OutAncestorEntry[] | undefined;
  outNodeTitle?: string | undefined;
}

export interface IOutFrameData {
  _id?: string | undefined;
  lID: number;
  t?: string | undefined;
  ancestors?: OutAncestorEntry[] | undefined;
  items: IOutNodeItem[];
  totalItems?: number | undefined;
}

export interface ILinkDB {
  t: number;
  tId?: string | undefined;
  c?: string | undefined;
  w?: number | undefined;
  a?: 0 | 1 | undefined;
  d?: 0 | 1 | 2 | undefined;
}

export interface ILinkStyle {
  c?: string | undefined;
  w?: number | undefined;
  a: 0 | 1;
  d: 0 | 1 | 2;
}

export const DEFAULT_LINK_COLOR = "#64748b";

export const DEFAULT_LINK_STYLE: Readonly<ILinkStyle> = {
  c: undefined,
  w: 1,
  a: 1,
  d: 0,
};

export type DirtyFieldGroup =
  | "text"
  | "pos"
  | "structure"
  | "flags"
  | "styles"
  | "sFlags"
  | "repeat"
  | "pageSettings"
  | "io"
  | "links"
  | "deadline"
  | "plan";

export interface INodeDB {
  _id?: string | undefined;
  UI?: string | undefined;
  pI?: string | undefined;
  inTrash?: boolean | undefined;
  lU?: Date | undefined;
  T?: number | undefined;
  x?: number | null | undefined;
  y?: number | null | undefined;
  t?: string | undefined;
  hasBody?: boolean | undefined;
  L?: number | null | undefined; //list - разные переменные
  s?: number | null | undefined; //lID - разные переменные
  A?: number | null | undefined; //переменные для клонов LNode_TEClone,
  P?: number | null | undefined; //настройки LNode_Page (selectedOutLID + outLimit)
  readonly out?: IOutFrameData[] | null | undefined; //read-only проекция OUT-фреймов из ответа сервера (клиент не сериализует в toDB())
  readonly isExternalCloneSource?: boolean | undefined; //read-only маркер оригинала клона с другой страницы (не рендерить на холсте)
  c?: string | null | undefined; // ID оригинальной ноды для клона (sourceNodeId / clone of)
  exData?: IExData | undefined;
  f?: number[] | null | undefined;
  D?: number | null | undefined; //переменные для repeatMode и разных дат
  K?: ILinkDB[] | null | undefined; //исходящие связи ноды
  deadline?: string | null | undefined; //календарная дата дедлайна YYYY-MM-DD
  dayCount?: number | null | undefined; //длительность задачи в днях (>= 0)
  planY?: number | null | undefined; //координата Y на !стрПлан
  planReroute?: boolean | null | undefined; //reroute-нода, созданная на !стрПлан
  i?: boolean | null | undefined;
  o?: boolean | null | undefined;
  v?: number | undefined;
  baseV?: number | undefined;
  baseS?: number | null | undefined;
  baseT?: string | null | undefined;
  dirtyFields?: DirtyFieldGroup[] | undefined;
  restore?: boolean | undefined;
}

export interface INodeSnapshot extends INodeDB {
  isLockedInOutFrame?: boolean | undefined;
  outFrameLID?: number | undefined;
}

const START_DATE_UTC_MS = Date.UTC(2020, 0, 1);
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const daysFromStartDay = {
  getDate(days: number | undefined): Date | null {
    if (days === undefined || days <= 0) return null;
    const utcDate = new Date(START_DATE_UTC_MS + (days - 1) * MS_PER_DAY);
    return new Date(
      utcDate.getUTCFullYear(),
      utcDate.getUTCMonth(),
      utcDate.getUTCDate(),
    );
  },
  getDays(date: Date | undefined | null): number | undefined {
    if (date === null || date === undefined || Number.isNaN(date.getTime())) {
      return undefined;
    }
    const targetUtcMs = Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
    );
    const diff = targetUtcMs - START_DATE_UTC_MS;
    if (diff < 0) return undefined;
    return Math.floor(diff / MS_PER_DAY) + 1;
  },
  getDaysForYMD(year: number, month: number, day: number): number | undefined {
    const targetUtcMs = Date.UTC(year, month - 1, day);
    const diff = targetUtcMs - START_DATE_UTC_MS;
    if (diff < 0) return undefined;
    return Math.floor(diff / MS_PER_DAY) + 1;
  },
};

export function extractRepeatFromD(d: number | null | undefined): {
  mode: number;
  days: number;
} {
  if (d === undefined || d === null) return { mode: 0, days: 0 };
  const unsigned = d >>> 0;
  const mode = (unsigned & 0x7) >>> 0;
  const days = ((unsigned >>> 3) & 0x1fff) >>> 0;
  return { mode, days };
}

export function packD(
  mode: number | undefined,
  date: Date | null | undefined,
): number | null {
  const m =
    mode !== undefined && Number.isFinite(mode)
      ? Math.max(0, Math.min(7, Math.floor(mode))) & 0x7
      : 0;
  const rawDays = daysFromStartDay.getDays(date) ?? 0;
  const d = Math.max(0, Math.min(0x1fff, Math.floor(rawDays))) & 0x1fff;
  const packed = ((m & 0x7) | ((d & 0x1fff) << 3)) >>> 0;
  return packed === 0 ? null : packed;
}

// function daysDiff(d1: Date, d2: Date): number {
//   const msDiff = Math.abs(d1.getTime() - d2.getTime());
//   return Math.round(msDiff / MS_PER_DAY);
// }
class TPackedData<T> {
  private fields: Array<{
    get: (obj: T) => boolean | number | Date | undefined;
    set: (obj: T, v: number) => void;
    bits: number;
  }> = [];
  // private offsets: number[] = [];
  // private _currentOffset = 0;

  add<OpsT extends boolean | number | Date>(
    accessor: {
      get: (o: T) => OpsT | undefined;
      set: (o: T, v: OpsT) => void;
    },
    bits: number,
  ) {
    this.fields.push({
      get: accessor.get,
      set: (o: T, v: number) => accessor.set(o, v as unknown as OpsT),
      bits,
    });
    return this;
  }

  pack(obj: T): number | null {
    let result = 0;
    let offset = 0;
    let ff = false;
    this.fields.forEach((f) => {
      const mask = ((1 << f.bits) - 1) >>> 0;
      const rawVal = f.get(obj);
      if (rawVal !== undefined && rawVal !== null) {
        const num = Number(rawVal);
        const clamped = Math.max(
          0,
          Math.min(mask, Number.isFinite(num) ? Math.floor(num) : 0),
        );
        const val = (clamped & mask) >>> 0;
        if (val > 0) {
          result = (result | (val << offset)) >>> 0;
          ff = true;
        }
      }
      offset += f.bits;
    });
    return ff ? result >>> 0 : null;
  }

  unpack(obj: T, packed: number | null | undefined): void {
    if (packed === undefined || packed === null) return;
    const unsignedPacked = packed >>> 0;
    let offset = 0;
    this.fields.forEach((f) => {
      const mask = ((1 << f.bits) - 1) >>> 0;
      const val = (unsignedPacked >>> offset) & mask;
      if (val > 0 || f.bits === 1) {
        f.set(obj, val);
      }
      offset += f.bits;
    });
  }
}
// переменные для repeatMode и разных дат
export const blockD = new TPackedData<ILNode>()
  .add<number>(
    {
      get: (node) => node.repeatMode.mode,
      set: (node, v) => {
        node.repeatMode.mode = v;
      },
    },
    3,
  )
  .add<number>(
    {
      get: (node) => daysFromStartDay.getDays(node.repeatMode.date),
      set: (node, v) => {
        node.repeatMode.date = daysFromStartDay.getDate(v);
      },
    },
    13,
  );
// переменные для клонов LNode_TEClone
const blockA = new TPackedData<ILNode>().add<number>(
  {
    get: (node) => node.clones?.mainNodeLID,
    set: (node, v) => {
      if (node.clones) node.clones.mainNodeLID = v;
    },
  },
  17,
);
// настройки для LNode_Page (выбранный OUT-фрейм и лимит количества в группе)
const blockP = new TPackedData<ILNode>()
  .add<number>(
    {
      get: (node) => node.selectedOutLID,
      set: (node, v) => {
        node.selectedOutLID = v;
      },
    },
    P_BITMASKS.SELECTED_OUT_LID_BITS,
  )
  .add<number>(
    {
      get: (node) => {
        if (
          node.outLimit === undefined ||
          node.outLimit === P_BITMASKS.DEFAULT_OUT_LIMIT
        ) {
          return 0;
        }
        const clampedLimit = Math.max(
          0,
          Math.min(P_BITMASKS.MAX_OUT_LIMIT, Math.floor(node.outLimit)),
        );
        return clampedLimit + 1;
      },
      set: (node, v) => {
        if (v > 0) node.outLimit = v - 1;
      },
    },
    P_BITMASKS.OUT_LIMIT_BITS,
  );
// универсальные переменные
export const blockS = new TPackedData<ILNode>()
  .add<number>(
    {
      get: (node) => node.lID,
      set: (node, v) => (node.lID = v),
    },
    17,
  )
  .add<boolean>(
    {
      get: (node) => node.frame?.isFrame,
      set: (node, v) => {
        if (node.frame) node.frame.isFrame = Boolean(v);
      },
    },
    1,
  )
  .add<boolean>(
    {
      get: (node) => node.hiddenBD,
      set: (node, v) => {
        node.hiddenBD = Boolean(v);
      },
    },
    1,
  )
  .add<boolean>(
    {
      get: (node) => (node.list ? !node.list.isListOpen : undefined),
      set: (node, v) => {
        if (node.list) node.list.isListOpen = !v;
      },
    },
    1,
  )
  .add<boolean>(
    {
      get: () => false,
      set: () => {},
    },
    1, // Бит 20 зарезервирован (ранее isRepeatsOpen)
  )
  .add<boolean>(
    {
      get: (node) => node.list?.isHiddenOpen,
      set: (node, v) => {
        if (node.list) node.list.isHiddenOpen = Boolean(v);
      },
    },
    1,
  );

// упаковка - list
const blockL = new TPackedData<ILNode>()
  .add<number>(
    {
      get: (node) => node.list?.tab,
      set: (node, v) => {
        if (node.list) node.list.tab = v;
      },
    },
    3,
  )
  .add<number>(
    {
      get: (node) => (node.list?.index !== undefined && node.list.index >= 0 ? node.list.index + 1 : undefined),
      set: (node, v) => {
        if (node.list && v > 0) node.list.index = v - 1;
      },
    },
    12,
  )
  .add<number>(
    {
      get: (node) => node.list?.parentLID,
      set: (node, v) => {
        if (node.list) node.list.parentLID = v;
      },
    },
    17,
  );

export function toDB(node: ILNode): INodeSnapshot {
  const res: INodeSnapshot = {
    _id: node._id,
    pI: node.pageId,
    inTrash: node.inTrash,
    lU: node.lastUpdate,
    T: node.type,
    t: node.title,
    ...(node.hasBody ? { hasBody: true } : {}),
    v: node.v,
    baseV: node.baseV ?? node.v,
  };
  if (node.pendingRestore) {
    res.restore = true;
    res.inTrash = false;
  }
  // родители фреймов
  if (node.frame) {
    res.f = node.frame.parents.size > 0 ? node.frame.pack() : null;
    res.i = node.frame.isFrameIn ? true : null;
    res.o = node.frame.isFrameOut ? true : null;
  } else {
    res.f = null;
    res.i = null;
    res.o = null;
  }
  // упаковываем данные в одну переменную listData
  if (node.list && node.list.parentLID !== undefined) {
    if (node.list.index === undefined || !Number.isFinite(node.list.index) || node.list.index < 0) {
      node.list.index = 0;
    }
    const restoreParentLID = node.outOrigParentLID || node.outFrameLID;
    if (node.isLockedInOutFrame && restoreParentLID) {
      const origParentLID = node.list.parentLID;
      node.list.parentLID = restoreParentLID;
      res.L = blockL.pack(node) ?? null;
      node.list.parentLID = origParentLID;
    } else {
      res.L = blockL.pack(node) ?? null;
    }
    res.x = null;
    res.y = null;
  } else {
    res.x = node.x ?? null;
    res.y = node.y ?? null;
    res.L = null;
  }
  // упаковка - s - разные переменные
  res.s = blockS.pack(node) ?? null;
  // упаковка - TClones
  res.A = blockA.pack(node) ?? null;
  if (node.type === 4) {
    res.P = blockP.pack(node) ?? null;
  } else {
    res.P = null;
  }
  res.c = node.clones?.sourceNodeId ?? null;
  // переменные для repeatMode и разных дат
  res.D = blockD.pack(node) ?? null;

  const serializedLinks = node.links?.toDB();
  res.K = serializedLinks && serializedLinks.length > 0 ? serializedLinks : null;

  res.deadline = node.deadline ?? null;
  const normalizedDayCount =
    typeof node.dayCount === "number" && Number.isFinite(node.dayCount) && node.dayCount > 0
      ? Math.floor(node.dayCount)
      : 0;
  res.dayCount = normalizedDayCount > 0 ? normalizedDayCount : null;
  res.planY =
    typeof node.planY === "number" && Number.isFinite(node.planY) && node.planY !== 0
      ? Math.round(node.planY)
      : null;
  res.planReroute = node.planReroute ? true : null;

  if (node.exData) {
    res.exData = {
      ownerNodesIds: node.exData.ownerNodesIds ?? undefined,
      bgColor: node.exData.bgColor ?? undefined,
      tColor: node.exData.tColor ?? undefined,
      repeatMode: node.exData.repeatMode ?? undefined,
      repeatDay: node.exData.repeatDay ?? undefined,
      url: node.exData.url ?? undefined,
      h: node.exData.h ?? undefined,
      hh: node.exData.hh ?? undefined,
      shape: node.exData.shape ?? undefined,
      attachments: node.exData.attachments ?? undefined,
    };
  }
  if (node.isLockedInOutFrame) {
    res.isLockedInOutFrame = true;
    res.outFrameLID = node.outFrameLID;
  }
  return res;
}
export function computeDirtyFieldGroups(
  baseline: INodeDB,
  current: INodeDB,
): DirtyFieldGroup[] {
  const dirty: DirtyFieldGroup[] = [];

  if ((baseline.t ?? "") !== (current.t ?? "")) {
    dirty.push("text");
  }

  if (
    (baseline.x ?? null) !== (current.x ?? null) ||
    (baseline.y ?? null) !== (current.y ?? null)
  ) {
    dirty.push("pos");
  }

  const sameFrames =
    JSON.stringify(baseline.f ?? null) === JSON.stringify(current.f ?? null);
  if (
    (baseline.L ?? null) !== (current.L ?? null) ||
    (baseline.A ?? null) !== (current.A ?? null) ||
    (baseline.c ?? null) !== (current.c ?? null) ||
    (baseline.pI ?? null) !== (current.pI ?? null) ||
    (baseline.T ?? 0) !== (current.T ?? 0) ||
    !sameFrames
  ) {
    dirty.push("structure");
  }

  if ((baseline.s ?? null) !== (current.s ?? null)) {
    dirty.push("sFlags");
  }

  if ((baseline.D ?? null) !== (current.D ?? null)) {
    dirty.push("repeat");
  }

  if ((baseline.P ?? null) !== (current.P ?? null)) {
    dirty.push("pageSettings");
  }

  if (
    Boolean(baseline.i) !== Boolean(current.i) ||
    Boolean(baseline.o) !== Boolean(current.o)
  ) {
    dirty.push("io");
  }

  if (Boolean(baseline.inTrash) !== Boolean(current.inTrash)) {
    dirty.push("flags");
  }

  if (
    JSON.stringify(baseline.exData ?? null) !==
    JSON.stringify(current.exData ?? null)
  ) {
    dirty.push("styles");
  }

  if (
    JSON.stringify(baseline.K ?? null) !==
    JSON.stringify(current.K ?? null)
  ) {
    dirty.push("links");
  }

  if (
    (baseline.deadline ?? null) !== (current.deadline ?? null) ||
    (baseline.dayCount ?? 0) !== (current.dayCount ?? 0)
  ) {
    dirty.push("deadline");
  }

  if (
    (baseline.planY ?? 0) !== (current.planY ?? 0) ||
    Boolean(baseline.planReroute) !== Boolean(current.planReroute)
  ) {
    dirty.push("plan");
  }

  return dirty;
}

export const DIRTY_FIELD_GROUP_KEYS: Record<
  DirtyFieldGroup,
  readonly (keyof INodeDB)[]
> = {
  text: ["t"],
  pos: ["x", "y"],
  structure: ["L", "A", "c", "pI", "T", "f"],
  sFlags: ["s"],
  repeat: ["D"],
  pageSettings: ["P"],
  io: ["i", "o"],
  flags: ["inTrash"],
  styles: ["exData"],
  links: ["K"],
  deadline: ["deadline", "dayCount"],
  plan: ["planY", "planReroute"],
};

export function buildPostponedSyncedSnapshot(
  prevBaseline: INodeDB | undefined,
  sentDb: INodeDB,
  serverSnap: INodeDB,
  prevBaseV: number | undefined,
): {
  snapshot: INodeDB;
  hasPostponedRemoteGroups: boolean;
  safeBaseV: number;
} {
  const { dirtyFields: _df, baseS: _bs, baseT: _bt, restore: _r, ...cleanServer } = serverSnap;
  const { dirtyFields: _sdf, baseS: _sbs, baseT: _sbt, restore: _sr, ...cleanSent } = sentDb;
  const baseFallback: INodeDB = prevBaseline ?? cleanSent;
  const effectiveSent: INodeDB =
    prevBaseline && Array.isArray(sentDb.dirtyFields)
      ? { ...prevBaseline, ...cleanSent }
      : cleanSent;
  const postponedGroups = computeDirtyFieldGroups(effectiveSent, cleanServer);
  const result: INodeDB = { ...cleanServer };

  for (const group of postponedGroups) {
    for (const key of DIRTY_FIELD_GROUP_KEYS[group]) {
      const fallbackVal = baseFallback[key];
      if (fallbackVal !== undefined) {
        (result as Record<string, unknown>)[key] = fallbackVal;
      } else {
        delete (result as Record<string, unknown>)[key];
      }
    }
  }

  const serverV = typeof serverSnap.v === "number" ? serverSnap.v : 1;
  const hasPostponedRemoteGroups = postponedGroups.length > 0;
  const safeBaseV = hasPostponedRemoteGroups
    ? typeof prevBaseV === "number" && prevBaseV < serverV
      ? prevBaseV
      : Math.max(0, serverV - 1)
    : serverV;

  result.v = safeBaseV;
  result.baseV = safeBaseV;

  return {
    snapshot: result,
    hasPostponedRemoteGroups,
    safeBaseV,
  };
}

export function toDBWithDirtyFields(node: ILNode): INodeSnapshot {
  const snap = toDB(node);
  if (node.lastSyncedSnapshot) {
    const dirtyFields = computeDirtyFieldGroups(node.lastSyncedSnapshot, snap);
    if (dirtyFields.length > 0) {
      snap.dirtyFields = dirtyFields;
    }
    if ((node.lastSyncedSnapshot.s ?? null) !== (snap.s ?? null)) {
      snap.baseS = node.lastSyncedSnapshot.s ?? 0;
    }
    if ((node.lastSyncedSnapshot.t ?? null) !== (snap.t ?? null)) {
      snap.baseT = node.lastSyncedSnapshot.t ?? "";
    }
  }
  return snap;
}

export function toDBPatch(node: ILNode): INodeSnapshot {
  if (!node.lastSyncedSnapshot || node.baseV === undefined || node.pendingRestore) {
    return toDBWithDirtyFields(node);
  }
  const fullSnap = toDB(node);
  const dirtyFields = computeDirtyFieldGroups(node.lastSyncedSnapshot, fullSnap);
  const patch: INodeSnapshot = {
    _id: fullSnap._id,
    pI: fullSnap.pI,
    v: fullSnap.v,
    baseV: fullSnap.baseV,
    dirtyFields,
  };
  if (
    (dirtyFields.includes("sFlags") || dirtyFields.includes("flags")) &&
    (node.lastSyncedSnapshot.s ?? null) !== (fullSnap.s ?? null)
  ) {
    patch.baseS = node.lastSyncedSnapshot.s ?? 0;
  }
  if (
    dirtyFields.includes("text") &&
    (node.lastSyncedSnapshot.t ?? null) !== (fullSnap.t ?? null)
  ) {
    patch.baseT = node.lastSyncedSnapshot.t ?? "";
  }
  for (const group of dirtyFields) {
    for (const key of DIRTY_FIELD_GROUP_KEYS[group]) {
      const value = fullSnap[key];
      (patch as Record<string, unknown>)[key] = value === undefined ? null : value;
    }
  }
  if (fullSnap.isLockedInOutFrame) {
    patch.isLockedInOutFrame = true;
    patch.outFrameLID = fullSnap.outFrameLID;
  }
  return patch;
}

interface INodeDBLegacyAliases {
  userId?: string | undefined;
  pageId?: string | undefined;
  lastUpdate?: Date | undefined;
  type?: number | undefined;
  title?: string | undefined;
}

export function fromDB(db: INodeSnapshot | INodeDB, node: ILNode) {
  const legacy = db as INodeDB & INodeDBLegacyAliases;
  node._id = db._id ?? "";
  node.userId = db.UI ?? legacy.userId;
  node.pageId = db.pI ?? legacy.pageId;
  node.inTrash = db.inTrash;
  node.lastUpdate = db.lU ?? legacy.lastUpdate;
  node.type = db.T ?? legacy.type ?? 0;
  node.x = db.x ?? 0;
  node.y = db.y ?? 0;
  node.title = db.t ?? legacy.title;
  node.hasBody = Boolean(db.hasBody);
  node.isBodyLoaded = !db.hasBody;
  node.lID = 0;

  // сброс полей перед распаковкой
  if (node.repeatMode) {
    node.repeatMode.mode = 0;
    node.repeatMode.date = null;
  }
  if (node.frame) {
    node.frame.isFrame = node.type === 4;
  }
  node.hiddenBD = false;
  if (node.clones) {
    node.clones.sourceNodeId = undefined;
    node.clones.mainNodeLID = undefined;
  }

  // распаковываем list
  if (node.list) {
    node.list.parentLID = undefined;
    node.list.index = undefined;
    node.list.tab = 0;
    node.list.isListOpen = true;
    node.list.isHiddenOpen = false;
  }
  if (db.L !== undefined && db.L !== null) {
    blockL.unpack(node, db.L);
  }
  if (db.exData) {
    node.exData = {
      ownerNodesIds: db.exData.ownerNodesIds,
      bgColor: db.exData.bgColor,
      tColor: db.exData.tColor,
      repeatMode: db.exData.repeatMode,
      repeatDay: db.exData.repeatDay,
      url: db.exData.url,
      h: db.exData.h,
      hh: db.exData.hh,
      shape: db.exData.shape,
      attachments: db.exData.attachments,
    };
  } else {
    node.exData = undefined;
  }
  // распаковываем разные переменные
  if (db.s !== undefined && db.s !== null) {
    blockS.unpack(node, db.s);
  }
  if (node.type === 4 && node.frame) {
    node.frame.isFrame = true;
  }

  // распаковываем TClones
  if (db.A !== undefined && db.A !== null) {
    blockA.unpack(node, db.A);
  }
  if (db.c && node.clones) {
    node.clones.sourceNodeId = String(db.c);
  }

  // распаковываем настройки и проекцию LNode_Page
  node.selectedOutLID = 0;
  node.outLimit = P_BITMASKS.DEFAULT_OUT_LIMIT;
  if (db.P !== undefined && db.P !== null) {
    blockP.unpack(node, db.P);
  }
  node.out = db.out ? [...db.out] : [];

  // распаковываем repeatMode и разные дат
  if (db.D !== undefined && db.D !== null) {
    blockD.unpack(node, db.D);
  }
  // родители фреймов
  if (node.frame) {
    node.frame.parentsLID = db.f ? [...db.f] : [];
    node.frame.isFrameIn = Boolean(db.i);
    node.frame.isFrameOut = Boolean(db.o);
  }
  // переменные связей
  if (node.links) {
    node.links.fromDB(db.K);
  }
  node.deadline = db.deadline ?? null;
  node.dayCount =
    typeof db.dayCount === "number" && Number.isFinite(db.dayCount) && db.dayCount > 0
      ? Math.floor(db.dayCount)
      : 0;
  node.planY =
    typeof db.planY === "number" && Number.isFinite(db.planY)
      ? Math.round(db.planY)
      : 0;
  node.planReroute = Boolean(db.planReroute);
  const snapshot = db as INodeSnapshot;
  if (db.v !== undefined) {
    node.v = db.v;
    node.baseV = db.v;
  }
  if (snapshot.isLockedInOutFrame) {
    node.isLockedInOutFrame = true;
    node.outFrameLID = snapshot.outFrameLID;
  } else {
    node.isLockedInOutFrame = false;
    node.outFrameLID = undefined;
  }
  if (db._id) {
    node.lastSyncedSnapshot = toDB(node);
  }
  return node;
}
