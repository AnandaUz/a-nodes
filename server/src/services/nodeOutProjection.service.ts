import mongoose from "mongoose";
import { Node } from "../models/Node";
import type {
  IOutFrameData,
  IOutNodeItem,
} from "../../../shared/types/INodeDB";
import {
  extractLIDFromS,
  extractFlagsFromS,
  unpackL,
} from "../../../shared/types/INodeDB";
import {
  isValidObjectId,
  getUserOwnedPageIds,
  PUBLIC_READONLY_PAGE_IDS,
} from "./nodeAccess.service";

interface CacheEntry {
  data: IOutFrameData[];
  expiresAt: number;
}

interface LeanOutNode {
  _id: unknown;
  pI?: unknown;
  s?: number | null | undefined;
  L?: number | null | undefined;
  D?: number | null | undefined;
  c?: unknown;
  t?: string | null | undefined;
  title?: string | null | undefined;
  ok?: boolean | null | undefined;
}

const MAX_OUT_CACHE_SIZE = 2000;
const CACHE_TTL_MS = 45 * 1000;
const CACHE_CLEANUP_INTERVAL_MS = 60 * 1000;
const outProjectionCache = new Map<string, CacheEntry>();

export function cleanExpiredOutProjectionCache(nowMs: number = Date.now()): void {
  for (const [key, entry] of outProjectionCache.entries()) {
    if (entry.expiresAt <= nowMs) {
      outProjectionCache.delete(key);
    }
  }
}

function setOutProjectionCache(
  key: string,
  data: IOutFrameData[],
  nowMs: number,
): void {
  if (outProjectionCache.has(key)) {
    outProjectionCache.delete(key);
  } else if (outProjectionCache.size >= MAX_OUT_CACHE_SIZE) {
    cleanExpiredOutProjectionCache(nowMs);
    if (outProjectionCache.size >= MAX_OUT_CACHE_SIZE) {
      const oldestKey = outProjectionCache.keys().next().value;
      if (oldestKey !== undefined) {
        outProjectionCache.delete(oldestKey);
      }
    }
  }
  outProjectionCache.set(key, {
    data,
    expiresAt: nowMs + CACHE_TTL_MS,
  });
}

const outProjectionCleanupTimer = setInterval(
  () => cleanExpiredOutProjectionCache(),
  CACHE_CLEANUP_INTERVAL_MS,
);
outProjectionCleanupTimer.unref();

export function invalidatePageOutCache(
  pageIds?: (string | mongoose.Types.ObjectId)[],
): void {
  if (!pageIds || pageIds.length === 0) {
    outProjectionCache.clear();
    return;
  }
  for (const id of pageIds) {
    const idStr = String(id);
    outProjectionCache.delete(idStr);
    for (const key of outProjectionCache.keys()) {
      if (key.startsWith(`${idStr}:`)) {
        outProjectionCache.delete(key);
      }
    }
  }
}

export async function touchPagesForOutDelta(
  pageIds: (string | mongoose.Types.ObjectId)[],
  now: Date = new Date(),
): Promise<void> {
  const validIds = pageIds
    .map((id) => String(id))
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (validIds.length === 0) return;

  invalidatePageOutCache(validIds);
  await Node.updateMany({ _id: { $in: validIds } }, { $set: { lU: now } });
}

export async function buildPagesOutProjections(
  pageIds: string[],
  userId?: string,
): Promise<Map<string, IOutFrameData[]>> {
  const result = new Map<string, IOutFrameData[]>();
  if (!pageIds || pageIds.length === 0) return result;

  const getCacheKey = (id: string) => (userId ? `${id}:${userId}` : id);
  const nowMs = Date.now();
  const missingPageIds: string[] = [];
  const seenRequestedIds = new Set<string>();

  for (const rawId of pageIds) {
    const id = String(rawId);
    if (seenRequestedIds.has(id)) continue;
    seenRequestedIds.add(id);

    if (!isValidObjectId(id)) {
      result.set(id, []);
      continue;
    }

    const cached = outProjectionCache.get(getCacheKey(id));
    if (cached && cached.expiresAt > nowMs) {
      result.set(id, cached.data);
    } else {
      missingPageIds.push(id);
    }
  }

  if (missingPageIds.length === 0) {
    return result;
  }

  const pageObjIds = missingPageIds.map((id) => new mongoose.Types.ObjectId(id));

  const rawOutFrames = await Node.find({
    pI: { $in: pageObjIds },
    o: true,
    inTrash: { $ne: true },
  })
    .sort({ y: 1, x: 1, _id: 1 })
    .lean();

  const validOutFrames = rawOutFrames.filter((f) => {
    const flags = extractFlagsFromS(f.s);
    return flags.isFrame && !f.ok;
  });

  const framesByPageId = new Map<string, LeanOutNode[]>();
  for (const f of validOutFrames) {
    const pId = String(f.pI);
    let list = framesByPageId.get(pId);
    if (!list) {
      list = [];
      framesByPageId.set(pId, list);
    }
    list.push(f);
  }

  const pagesWithFramesObjIds = [...framesByPageId.keys()].map(
    (id) => new mongoose.Types.ObjectId(id),
  );

  const now = new Date();
  const subNodes =
    pagesWithFramesObjIds.length > 0
      ? await Node.find({
          pI: { $in: pagesWithFramesObjIds },
          inTrash: { $ne: true },
          $or: [
            { ok: { $ne: true } },
            { "exData.repeatDay": { $lt: now } },
          ],
        }).lean()
      : [];

  const subNodesByPageId = new Map<string, LeanOutNode[]>();
  for (const n of subNodes) {
    const pId = String(n.pI);
    let list = subNodesByPageId.get(pId);
    if (!list) {
      list = [];
      subNodesByPageId.set(pId, list);
    }
    list.push(n);
  }

  // Серверный резолв текста клонов (item.c)
  const cloneSourceIds = new Set<string>();
  for (const n of subNodes) {
    if (n.c && isValidObjectId(String(n.c))) {
      cloneSourceIds.add(String(n.c));
    }
  }
  for (const f of rawOutFrames) {
    if (f.c && isValidObjectId(String(f.c))) {
      cloneSourceIds.add(String(f.c));
    }
  }

  const originalTitleById = new Map<string, string>();
  if (cloneSourceIds.size > 0) {
    const cloneSourceObjIds = [...cloneSourceIds].map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    const originalFilter: Record<string, unknown> = {
      _id: { $in: cloneSourceObjIds },
      inTrash: { $ne: true },
    };
    if (userId && isValidObjectId(userId)) {
      const ownedPages = await getUserOwnedPageIds(userId);
      const allowedPageIds = new Set<string>([
        ...ownedPages,
        ...PUBLIC_READONLY_PAGE_IDS,
        ...missingPageIds,
      ]);
      const allowedPageObjIds = [...allowedPageIds]
        .filter((id) => isValidObjectId(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      originalFilter.$or = [
        { pI: { $in: allowedPageObjIds } },
        { pI: null, UI: new mongoose.Types.ObjectId(userId) },
      ];
    } else {
      const allowedPageIds = new Set<string>([
        ...PUBLIC_READONLY_PAGE_IDS,
        ...missingPageIds,
      ]);
      const allowedPageObjIds = [...allowedPageIds]
        .filter((id) => isValidObjectId(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      originalFilter.pI = { $in: allowedPageObjIds };
    }
    const originalDocs = await Node.find(originalFilter)
      .select("_id t title")
      .lean();

    for (const doc of originalDocs) {
      const legacyDoc = doc as LeanOutNode;
      const title = (legacyDoc.t ?? legacyDoc.title ?? "").trim();
      originalTitleById.set(String(doc._id), title);
    }
  }

  const getNodeTitle = (n: LeanOutNode): string => {
    if (n.c) {
      const origId = String(n.c);
      if (originalTitleById.has(origId)) {
        return originalTitleById.get(origId) ?? "";
      }
    }
    return (n.t ?? n.title ?? "").trim();
  };

  for (const pageId of missingPageIds) {
    const frames = framesByPageId.get(pageId);
    if (!frames || frames.length === 0) {
      result.set(pageId, []);
      setOutProjectionCache(getCacheKey(pageId), [], nowMs);
      continue;
    }

    const pageSubNodes = subNodesByPageId.get(pageId) || [];
    const pageRawFrames: LeanOutNode[] = rawOutFrames.filter(
      (f) => String(f.pI) === pageId,
    );

    const nodeByLID = new Map<number, LeanOutNode>();
    for (const n of pageSubNodes) {
      const lid = extractLIDFromS(n.s);
      if (lid > 0) nodeByLID.set(lid, n);
    }
    for (const f of pageRawFrames) {
      const lid = extractLIDFromS(f.s);
      if (lid > 0 && !nodeByLID.has(lid)) nodeByLID.set(lid, f);
    }

    const getAncestors = (startLID: number): string[] => {
      const titles: string[] = [];
      let curLID = startLID;
      const seen = new Set<number>();
      while (curLID > 0 && !seen.has(curLID)) {
        seen.add(curLID);
        const node = nodeByLID.get(curLID);
        if (!node) break;
        const flags = extractFlagsFromS(node.s);
        if (!flags.hiddenBD) {
          const title = getNodeTitle(node);
          if (title) titles.push(title);
        }
        if (!node.L) break;
        const { parentLID = 0 } = unpackL(node.L);
        curLID = parentLID ?? 0;
      }
      return titles.reverse();
    };

    type ParsedChild = {
      raw: LeanOutNode;
      nodeLID: number;
      parentLID: number;
      tab: number;
      index: number;
    };

    const childrenByParentLID = new Map<number, ParsedChild[]>();
    for (const n of pageSubNodes) {
      if (n.L === undefined || n.L === null) continue;
      const { tab, index, parentLID } = unpackL(n.L);
      if (!parentLID || parentLID <= 0) continue;
      const nodeLID = extractLIDFromS(n.s);

      let list = childrenByParentLID.get(parentLID);
      if (!list) {
        list = [];
        childrenByParentLID.set(parentLID, list);
      }
      list.push({ raw: n, nodeLID, parentLID, tab, index });
    }

    const pageOut: IOutFrameData[] = [];

    for (const frame of frames) {
      const outFrameLID = extractLIDFromS(frame.s);
      if (!outFrameLID) continue;

      const frameParentLID = frame.L ? (unpackL(frame.L).parentLID ?? 0) : 0;
      const frameAncestors = getAncestors(frameParentLID);
      const frameTitle = getNodeTitle(frame);
      const baseAncestors = [...frameAncestors, ...(frameTitle ? [frameTitle] : [])];

      const items: IOutNodeItem[] = [];
      const visited = new Set<number>([outFrameLID]);

      const walk = (pLID: number, parentAncestors: string[]) => {
        const children = childrenByParentLID.get(pLID) || [];
        children.sort((a, b) => a.index - b.index);
        for (const ch of children) {
          const { hiddenBD } = extractFlagsFromS(ch.raw.s);
          if (hiddenBD || ch.nodeLID <= 0) continue;
          const itemTitle = getNodeTitle(ch.raw);
          const ancestors =
            parentAncestors.length > 0 ? [...parentAncestors] : undefined;
          items.push({
            _id: String(ch.raw._id),
            lID: ch.nodeLID,
            parentLID: pLID,
            t: itemTitle,
            tab: ch.tab || 1,
            index: ch.index,
            c: ch.raw.c ? String(ch.raw.c) : undefined,
            s: ch.raw.s,
            D: ch.raw.D,
            ancestors,
            outNodeTitle: frameTitle || undefined,
          });
          if (ch.nodeLID > 0 && !visited.has(ch.nodeLID)) {
            visited.add(ch.nodeLID);
            walk(
              ch.nodeLID,
              itemTitle ? [...parentAncestors, itemTitle] : parentAncestors,
            );
          }
        }
      };

      walk(outFrameLID, baseAncestors);

      pageOut.push({
        _id: String(frame._id),
        lID: outFrameLID,
        t: frame.t ?? frame.title ?? "",
        ancestors: frameAncestors.length > 0 ? frameAncestors : undefined,
        items,
        totalItems: items.length,
      });
    }

    result.set(pageId, pageOut);
    setOutProjectionCache(getCacheKey(pageId), pageOut, nowMs);
  }

  return result;
}

/**
 * @deprecated Обратная совместимость для мутаций до Этапа 3.
 */
export async function syncPageOutSnapshot(
  pageId: string | mongoose.Types.ObjectId,
): Promise<IOutFrameData[]> {
  const idStr = String(pageId);
  invalidatePageOutCache([idStr]);
  await touchPagesForOutDelta([idStr]);
  const map = await buildPagesOutProjections([idStr]);
  return map.get(idStr) ?? [];
}
