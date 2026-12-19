import mongoose from "mongoose";
import { Node } from "../models/Node";
import type {
  IOutAncestorItem,
  IOutFrameData,
  IOutNodeItem,
} from "../../../shared/types/INodeDB";
import {
  daysFromStartDay,
  extractLIDFromS,
  extractFlagsFromS,
  extractRepeatFromD,
  packL,
  unpackL,
} from "../../../shared/types/INodeDB";
import {
  isValidObjectId,
  assertNodeOwned,
  getUserOwnedPageIds,
  PUBLIC_READONLY_PAGE_IDS,
} from "./nodeAccess.service";
import {
  allocateDeskSeq,
  buildVersionedUpdate,
  cascadeTouchAffectedPages,
} from "./nodeMutation.helper";
import { sessionArgs } from "../utils/mongoTransaction";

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

export { outProjectionCache };

export function invalidatePageOutCacheLocal(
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

export function invalidatePageOutCache(
  pageIds?: (string | mongoose.Types.ObjectId)[],
): void {
  invalidatePageOutCacheLocal(pageIds);
}

export async function touchPagesForOutDelta(
  pageIds: (string | mongoose.Types.ObjectId)[],
  now: Date = new Date(),
  session?: mongoose.ClientSession,
): Promise<void> {
  const validIds = pageIds
    .map((id) => String(id))
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (validIds.length === 0) return;

  invalidatePageOutCache(validIds);
  await Node.updateMany(
    { _id: { $in: validIds } },
    { $set: { lU: now } },
    ...sessionArgs(session),
  );
}

const MAX_CLONE_CHAIN_DEPTH = 10;

function appendAncestor(
  target: IOutAncestorItem[],
  title: string,
  sep: "frame" | "parent",
): void {
  const trimmed = title.trim();
  if (!trimmed) return;
  target.push(
    target.length > 0 ? { title: trimmed, sep } : { title: trimmed },
  );
}

function buildInDeskAncestors(
  startLID: number,
  nodeByLID: Map<number, LeanOutNode>,
  getNodeTitle: (n: LeanOutNode) => string,
  reverseOrder: boolean = true,
): { title: string; isFrame: boolean }[] {
  const chain: { title: string; isFrame: boolean }[] = [];
  let curLID = startLID;
  const seen = new Set<number>();
  while (curLID > 0 && !seen.has(curLID)) {
    seen.add(curLID);
    const node = nodeByLID.get(curLID);
    if (!node) break;
    const flags = extractFlagsFromS(node.s);
    if (!flags.hiddenBD) {
      const title = getNodeTitle(node);
      if (title) {
        chain.push({ title, isFrame: Boolean(flags.isFrame) });
      }
    }
    if (!node.L) break;
    const { parentLID = 0 } = unpackL(node.L);
    curLID = parentLID ?? 0;
  }
  return reverseOrder ? chain.reverse() : chain;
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
    return flags.isFrame;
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

  const subNodes =
    pagesWithFramesObjIds.length > 0
      ? await Node.find({
          pI: { $in: pagesWithFramesObjIds },
          inTrash: { $ne: true },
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

  // Серверный резолв текста и цепочек клонов (item.c)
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

  let userOwnedPages: Set<string> | undefined;
  let allowedCloneSourceFilter: Record<string, unknown> = {};
  if (cloneSourceIds.size > 0) {
    if (userId && isValidObjectId(userId)) {
      userOwnedPages = await getUserOwnedPageIds(userId);
      const allowedPageIds = new Set<string>([
        ...userOwnedPages,
        ...PUBLIC_READONLY_PAGE_IDS,
        ...missingPageIds,
      ]);
      const allowedPageObjIds = [...allowedPageIds]
        .filter((id) => isValidObjectId(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      allowedCloneSourceFilter = {
        $or: [
          { pI: { $in: allowedPageObjIds } },
          { pI: null, UI: new mongoose.Types.ObjectId(userId) },
        ],
      };
    } else {
      const allowedPageIds = new Set<string>([
        ...PUBLIC_READONLY_PAGE_IDS,
        ...missingPageIds,
      ]);
      const allowedPageObjIds = [...allowedPageIds]
        .filter((id) => isValidObjectId(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      allowedCloneSourceFilter = {
        pI: { $in: allowedPageObjIds },
      };
    }
  }

  const cloneDocById = new Map<string, LeanOutNode>();
  let cloneFrontier = [...cloneSourceIds];
  for (
    let depth = 0;
    depth < MAX_CLONE_CHAIN_DEPTH && cloneFrontier.length > 0;
    depth++
  ) {
    const frontierObjIds = cloneFrontier.map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    const originalFilter: Record<string, unknown> = {
      _id: { $in: frontierObjIds },
      inTrash: { $ne: true },
      ...allowedCloneSourceFilter,
    };
    const originalDocs = (await Node.find(originalFilter)
      .select("_id pI s L c t title")
      .lean()) as unknown as LeanOutNode[];

    const nextFrontier: string[] = [];
    for (const doc of originalDocs) {
      const idStr = String(doc._id);
      if (cloneDocById.has(idStr)) continue;
      cloneDocById.set(idStr, doc);

      if (doc.c && isValidObjectId(String(doc.c))) {
        const nextId = String(doc.c);
        if (!cloneDocById.has(nextId)) {
          nextFrontier.push(nextId);
        }
      }
    }
    cloneFrontier = [...new Set(nextFrontier)];
  }

  const originalTitleById = new Map<string, string>();
  const resolveFinalCloneTitle = (startId: string): string => {
    let curId: string | null = startId;
    const seen = new Set<string>();
    let lastDoc: LeanOutNode | undefined;
    for (let i = 0; i < MAX_CLONE_CHAIN_DEPTH && curId; i++) {
      if (seen.has(curId)) break;
      seen.add(curId);
      const doc = cloneDocById.get(curId);
      if (!doc) break;
      lastDoc = doc;
      curId = doc.c && isValidObjectId(String(doc.c)) ? String(doc.c) : null;
    }
    return lastDoc ? (lastDoc.t ?? lastDoc.title ?? "").trim() : "";
  };

  for (const id of cloneDocById.keys()) {
    originalTitleById.set(id, resolveFinalCloneTitle(id));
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

  // Загружаем узлы внешних досок, где лежат оригиналы клонов с parentLID > 0
  const extraCloneDeskIds = new Set<string>();
  for (const doc of cloneDocById.values()) {
    const deskId = doc.pI ? String(doc.pI) : "";
    if (deskId && isValidObjectId(deskId)) {
      if (!subNodesByPageId.has(deskId) && doc.L) {
        const { parentLID = 0 } = unpackL(doc.L);
        if (parentLID > 0) {
          extraCloneDeskIds.add(deskId);
        }
      }
    }
  }

  if (extraCloneDeskIds.size > 0) {
    const extraObjIds = [...extraCloneDeskIds].map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    const extraSubNodes = (await Node.find({
      pI: { $in: extraObjIds },
      inTrash: { $ne: true },
    })
      .select("_id pI s L c t title")
      .lean()) as unknown as LeanOutNode[];

    for (const n of extraSubNodes) {
      const pId = String(n.pI);
      let list = subNodesByPageId.get(pId);
      if (!list) {
        list = [];
        subNodesByPageId.set(pId, list);
      }
      list.push(n);
    }
  }

  const nodeByLIDByDeskId = new Map<string, Map<number, LeanOutNode>>();
  const getDeskNodeByLIDMap = (deskId: string): Map<number, LeanOutNode> => {
    let map = nodeByLIDByDeskId.get(deskId);
    if (map) return map;
    map = new Map<number, LeanOutNode>();
    const deskNodes = subNodesByPageId.get(deskId) || [];
    for (const n of deskNodes) {
      const lid = extractLIDFromS(n.s);
      if (lid > 0) map.set(lid, n);
    }
    nodeByLIDByDeskId.set(deskId, map);
    return map;
  };

  const buildCloneOriginAncestors = (
    startCloneId: string,
  ): IOutAncestorItem[] => {
    const chain: IOutAncestorItem[] = [];
    const seen = new Set<string>();
    let curId: string | null = startCloneId;

    for (let i = 0; i < MAX_CLONE_CHAIN_DEPTH && curId; i++) {
      if (seen.has(curId)) break;
      seen.add(curId);
      const doc = cloneDocById.get(curId);
      if (!doc) break;

      const deskId = doc.pI ? String(doc.pI) : "";
      if (doc.L) {
        const { parentLID = 0 } = unpackL(doc.L);
        if (parentLID > 0 && deskId) {
          const inDesk = buildInDeskAncestors(
            parentLID,
            getDeskNodeByLIDMap(deskId),
            getNodeTitle,
            false,
          );
          inDesk.forEach((anc, idx) => {
            const sep: "frame" | "parent" = idx === 0 ? "frame" : "parent";
            appendAncestor(chain, anc.title, sep);
          });
        }
      }

      curId = doc.c && isValidObjectId(String(doc.c)) ? String(doc.c) : null;
    }

    return chain;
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

    const nodeByLID = getDeskNodeByLIDMap(pageId);
    for (const f of pageRawFrames) {
      const lid = extractLIDFromS(f.s);
      if (lid > 0 && !nodeByLID.has(lid)) nodeByLID.set(lid, f);
    }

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
      const inDeskFrameAncestors = buildInDeskAncestors(
        frameParentLID,
        nodeByLID,
        getNodeTitle,
      );

      const frameAncestors: IOutAncestorItem[] = [];
      for (const anc of inDeskFrameAncestors) {
        appendAncestor(frameAncestors, anc.title, anc.isFrame ? "frame" : "parent");
      }

      const frameTitle = getNodeTitle(frame);
      const baseAncestors: IOutAncestorItem[] = [...frameAncestors];

      const items: IOutNodeItem[] = [];
      const visited = new Set<number>([outFrameLID]);

      const walk = (pLID: number, parentAncestors: IOutAncestorItem[]) => {
        const children = childrenByParentLID.get(pLID) || [];
        children.sort((a, b) => a.index - b.index);
        for (const ch of children) {
          const { hiddenBD, isFrame: chIsFrame } = extractFlagsFromS(ch.raw.s);
          let isHidden = hiddenBD;
          if (isHidden && ch.raw.D) {
            const { days } = extractRepeatFromD(ch.raw.D);
            const repeatDate = daysFromStartDay.getDate(days);
            if (repeatDate && repeatDate.getTime() < nowMs) {
              isHidden = false;
            }
          }
          if (isHidden) continue;
          const itemTitle = getNodeTitle(ch.raw);
          const itemAncestors: IOutAncestorItem[] = [...parentAncestors];
          if (ch.raw.c && isValidObjectId(String(ch.raw.c))) {
            const cloneChain = buildCloneOriginAncestors(String(ch.raw.c));
            for (const cAnc of cloneChain) {
              appendAncestor(itemAncestors, cAnc.title, cAnc.sep ?? "frame");
            }
          }
          const ancestors =
            itemAncestors.length > 0 ? itemAncestors : undefined;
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
            const nextParentAncestors: IOutAncestorItem[] = [...parentAncestors];
            if (itemTitle) {
              appendAncestor(
                nextParentAncestors,
                itemTitle,
                chIsFrame ? "frame" : "parent",
              );
            }
            walk(ch.nodeLID, nextParentAncestors);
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

export interface ReorderOutItemInput {
  nodeId: string;
  parentLID: number;
  tab: number;
  index: number;
}

export async function reorderOutNodes(
  targetPageId: string,
  updates: ReorderOutItemInput[],
  userId: string,
): Promise<{ updatedIds: string[]; serverTime: Date }> {
  if (!isValidObjectId(targetPageId)) {
    const err = new Error("Некорректный ID страницы") as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const pageObjId = new mongoose.Types.ObjectId(targetPageId);
  const pageDoc = await Node.findOne({ _id: pageObjId, inTrash: { $ne: true } })
    .select("_id UI pI")
    .lean();

  if (!pageDoc) {
    const err = new Error("Целевая страница не найдена") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  await assertNodeOwned(pageDoc, userId);

  const uniqueUpdates = new Map<string, ReorderOutItemInput>();
  for (const u of updates) {
    if (isValidObjectId(u.nodeId)) {
      uniqueUpdates.set(u.nodeId, u);
    }
  }
  if (uniqueUpdates.size === 0) {
    return { updatedIds: [], serverTime: new Date() };
  }

  const targetNodeObjIds = [...uniqueUpdates.keys()].map(
    (id) => new mongoose.Types.ObjectId(id),
  );
  const existingNodes = await Node.find({
    _id: { $in: targetNodeObjIds },
    pI: pageObjId,
    inTrash: { $ne: true },
  })
    .select("_id L")
    .lean();

  const now = new Date();
  const bulkOps: Array<{
    updateOne: {
      filter: { _id: mongoose.Types.ObjectId };
      update: Record<string, unknown>;
    };
  }> = [];
  const updatedIds: string[] = [];

  for (const doc of existingNodes) {
    const idStr = String(doc._id);
    const input = uniqueUpdates.get(idStr);
    if (!input) continue;

    const nextL = packL(input.tab, input.index, input.parentLID);
    if (nextL === undefined || nextL === null) continue;

    if (doc.L !== nextL) {
      bulkOps.push({
        updateOne: {
          filter: { _id: doc._id as mongoose.Types.ObjectId },
          update: buildVersionedUpdate({ L: nextL }, {}, now),
        },
      });
      updatedIds.push(idStr);
    }
  }

  if (bulkOps.length > 0) {
    const deskSeq = await allocateDeskSeq(targetPageId, userId);
    if (deskSeq > 0) {
      for (const op of bulkOps) {
        const setObj = op.updateOne.update.$set as Record<string, unknown> | undefined;
        if (setObj) setObj.seq = deskSeq;
      }
    }
    await Node.bulkWrite(bulkOps);
    await cascadeTouchAffectedPages([targetPageId], updatedIds, now);
  }

  return { updatedIds, serverTime: now };
}
