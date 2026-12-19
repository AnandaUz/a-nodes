import mongoose from "mongoose";
import { Node } from "../models/Node";
import { DeskChange } from "../models/DeskChange";
import {
  S_BITMASKS,
  extractLIDFromS,
  packL,
  patchLIDInS,
  unpackL,
} from "../../../shared/types/INodeDB";
import {
  getUserOwnedPageIds,
  isNodeOwnedByUser,
  isValidObjectId,
} from "./nodeAccess.service";
import { cascadeTouchAffectedPages } from "./node.service";
import { promoteSurvivingClonesForPurgedOriginals } from "./cloneFamily.service";
import { invalidatePageOutCache } from "./nodeOutProjection.service";

export interface TrashNodeItem {
  _id: string;
  T: number;
  t: string;
  lU: string;
  pI: string | null;
  pageTitle: string;
}

function buildUserTrashFilter(
  userId: string,
  ownedPages: Set<string>,
): Record<string, unknown> {
  const userObjId = new mongoose.Types.ObjectId(userId);
  const ownedPageObjIds = Array.from(ownedPages)
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const ownerConditions: Record<string, unknown>[] = [{ UI: userObjId }];
  if (ownedPageObjIds.length > 0) {
    ownerConditions.push({ pI: { $in: ownedPageObjIds } });
  }

  return {
    inTrash: true,
    $or: ownerConditions,
  };
}

export async function getTrashNodes(userId: string): Promise<TrashNodeItem[]> {
  if (!isValidObjectId(userId)) return [];

  const ownedPages = await getUserOwnedPageIds(userId);
  const filter = buildUserTrashFilter(userId, ownedPages);

  const docs = await Node.find(filter)
    .sort({ lU: -1 })
    .limit(500)
    .select("_id T t lU pI")
    .lean();

  const pageIds = new Set<string>();
  for (const doc of docs) {
    if (doc.pI && isValidObjectId(String(doc.pI))) {
      pageIds.add(String(doc.pI));
    }
  }

  const pageTitleMap = new Map<string, string>();
  if (pageIds.size > 0) {
    const pageObjIds = Array.from(pageIds).map(
      (id) => new mongoose.Types.ObjectId(id),
    );
    const pages = await Node.find({ _id: { $in: pageObjIds } })
      .select("_id t")
      .lean();
    for (const p of pages) {
      pageTitleMap.set(String(p._id), (p.t || "").trim() || "Без названия");
    }
  }

  return docs.map((doc) => {
    const pI = doc.pI ? String(doc.pI) : null;
    const pageTitle = pI
      ? (pageTitleMap.get(pI) ?? "Удалённая страница")
      : "Главная";
    return {
      _id: String(doc._id),
      T: typeof doc.T === "number" ? doc.T : 1,
      t: typeof doc.t === "string" ? doc.t : "",
      lU: doc.lU ? new Date(doc.lU).toISOString() : new Date(0).toISOString(),
      pI,
      pageTitle,
    };
  });
}

const TRASH_SUBTREE_TIME_WINDOW_MS = 60 * 1000;

interface LeanRestoreDoc {
  _id: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  T?: number;
  s?: number | null;
  L?: number | null;
  f?: number[] | null;
  lU?: Date | null;
  inTrash?: boolean;
}

interface LeanPurgeDoc {
  _id: mongoose.Types.ObjectId;
  T?: number;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  t?: string | null;
  x?: number;
  y?: number;
  s?: number | null;
  D?: number | null;
}

function getTimeMs(val: Date | string | null | undefined): number | null {
  if (!val) return null;
  const ms = new Date(val).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export async function restoreTrashNode(id: string, userId: string) {
  if (!isValidObjectId(userId) || !isValidObjectId(id)) {
    return {
      restoredIds: [] as string[],
      deskId: null as string | null,
      affectedPageIds: [] as string[],
      serverTime: new Date(),
    };
  }

  const target = (await Node.findById(id)
    .select("_id pI UI T s L f lU inTrash")
    .lean()) as LeanRestoreDoc | null;
  if (!target || !target.inTrash) {
    return {
      restoredIds: [] as string[],
      deskId: null as string | null,
      affectedPageIds: [] as string[],
      serverTime: new Date(),
    };
  }

  const isOwned = await isNodeOwnedByUser(target, userId);
  if (!isOwned) {
    const err = new Error("Нет прав на восстановление ноды") as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }

  const docsToRestore: LeanRestoreDoc[] = [target];
  const rootLID = typeof target.s === "number" ? extractLIDFromS(target.s) : 0;

  if (rootLID > 0) {
    const deskTrashQuery: Record<string, unknown> = {
      pI: target.pI ?? null,
      inTrash: true,
      _id: { $ne: target._id },
    };
    if (!target.pI) {
      deskTrashQuery.UI = new mongoose.Types.ObjectId(userId);
    }

    const candidates = (await Node.find(deskTrashQuery)
      .select("_id s L f lU")
      .lean()) as LeanRestoreDoc[];

    const byParentLID = new Map<
      number,
      Array<{ doc: LeanRestoreDoc; lID: number; lUMs: number | null }>
    >();
    const nodesByLID = new Map<
      number,
      Array<{ idStr: string; lUMs: number | null }>
    >();

    const rootLUMs = getTimeMs(target.lU);
    nodesByLID.set(rootLID, [{ idStr: String(target._id), lUMs: rootLUMs }]);

    for (const cand of candidates) {
      const lID = typeof cand.s === "number" ? extractLIDFromS(cand.s) : 0;
      const candLUMs = getTimeMs(cand.lU);
      if (lID > 0) {
        const lidList = nodesByLID.get(lID) ?? [];
        lidList.push({ idStr: String(cand._id), lUMs: candLUMs });
        nodesByLID.set(lID, lidList);
      }

      const parentLID =
        typeof cand.L === "number" ? (unpackL(cand.L).parentLID ?? 0) : 0;
      if (parentLID > 0) {
        const list = byParentLID.get(parentLID) ?? [];
        list.push({ doc: cand, lID, lUMs: candLUMs });
        byParentLID.set(parentLID, list);
      }
    }

    const queue: Array<{ lID: number; idStr: string; lUMs: number | null }> = [
      { lID: rootLID, idStr: String(target._id), lUMs: rootLUMs },
    ];
    const visitedLIDs = new Set<number>([rootLID]);
    const visitedDocIds = new Set<string>([String(target._id)]);

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const children = byParentLID.get(curr.lID);
      if (!children) continue;

      const sameLIDNodes = nodesByLID.get(curr.lID) ?? [];
      for (const ch of children) {
        const chIdStr = String(ch.doc._id);
        if (visitedDocIds.has(chIdStr)) continue;

        if (curr.lUMs !== null && ch.lUMs !== null) {
          const diffMs = Math.abs(ch.lUMs - curr.lUMs);
          if (diffMs > TRASH_SUBTREE_TIME_WINDOW_MS) continue;

          // Если в корзине есть другой удалённый родитель с тем же lID, чей момент удаления ближе к ребёнку, пропускаем
          const hasCloserParent = sameLIDNodes.some(
            (other) =>
              other.idStr !== curr.idStr &&
              other.lUMs !== null &&
              Math.abs(ch.lUMs! - other.lUMs) < diffMs,
          );
          if (hasCloserParent) continue;
        } else if (sameLIDNodes.length > 1) {
          // Без временных меток при наличии конфликтующего удалённого родителя не рискуем захватывать чужих детей
          continue;
        }

        visitedDocIds.add(chIdStr);
        docsToRestore.push(ch.doc);
        if (ch.lID > 0 && !visitedLIDs.has(ch.lID)) {
          visitedLIDs.add(ch.lID);
          queue.push({ lID: ch.lID, idStr: chIdStr, lUMs: ch.lUMs });
        }
      }
    }
  }

  // Загружаем занятые lID активных нод на целевой доске
  const activeFilter: Record<string, unknown> = {
    pI: target.pI ?? null,
    inTrash: { $ne: true },
  };
  if (!target.pI) {
    activeFilter.UI = new mongoose.Types.ObjectId(userId);
  }
  const activeNodes = (await Node.find(activeFilter)
    .select("s")
    .lean()) as Array<{ s?: number | null }>;

  const usedLIDs = new Set<number>();
  let maxLID = 0;
  for (const n of activeNodes) {
    const lid = typeof n.s === "number" ? extractLIDFromS(n.s) : 0;
    if (lid > 0) {
      usedLIDs.add(lid);
      if (lid > maxLID) maxLID = lid;
    }
  }

  const allocateFreeLID = (): number => {
    let candidate = Math.max(1, maxLID + 1);
    while (candidate <= S_BITMASKS.LID_MASK && usedLIDs.has(candidate)) {
      candidate++;
    }
    if (candidate > S_BITMASKS.LID_MASK) {
      candidate = 1;
      while (candidate <= S_BITMASKS.LID_MASK && usedLIDs.has(candidate)) {
        candidate++;
      }
    }
    if (candidate <= S_BITMASKS.LID_MASK && !usedLIDs.has(candidate)) {
      usedLIDs.add(candidate);
      if (candidate > maxLID) maxLID = candidate;
      return candidate;
    }
    return 0;
  };

  const remapLIDs = new Map<number, number>();
  const patchedSByDocId = new Map<string, number>();

  for (const doc of docsToRestore) {
    const oldLID = typeof doc.s === "number" ? extractLIDFromS(doc.s) : 0;
    if (oldLID <= 0) continue;

    if (usedLIDs.has(oldLID)) {
      const newLID = allocateFreeLID();
      if (newLID > 0) {
        if (!remapLIDs.has(oldLID)) {
          remapLIDs.set(oldLID, newLID);
        }
        patchedSByDocId.set(String(doc._id), patchLIDInS(doc.s, newLID));
      }
    } else {
      usedLIDs.add(oldLID);
      if (oldLID > maxLID) maxLID = oldLID;
    }
  }

  const idsToRestore = docsToRestore.map((d) => d._id);
  const now = new Date();

  if (remapLIDs.size === 0 && patchedSByDocId.size === 0) {
    await Node.updateMany(
      { _id: { $in: idsToRestore } },
      { $unset: { inTrash: "" }, $set: { lU: now }, $inc: { v: 1 } },
    );
  } else {
    const bulkOps = docsToRestore.map((doc) => {
      const setFields: Record<string, unknown> = { lU: now };
      const patchedS = patchedSByDocId.get(String(doc._id));
      if (patchedS !== undefined) {
        setFields["s"] = patchedS;
      }
      if (typeof doc.L === "number") {
        const unpacked = unpackL(doc.L);
        if (unpacked.parentLID && remapLIDs.has(unpacked.parentLID)) {
          setFields["L"] = packL(
            unpacked.tab,
            unpacked.index,
            remapLIDs.get(unpacked.parentLID),
          );
        }
      }
      if (Array.isArray(doc.f) && doc.f.some((lid) => remapLIDs.has(lid))) {
        setFields.f = doc.f.map((lid) => remapLIDs.get(lid) ?? lid);
      }

      return {
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $unset: { inTrash: "" },
            $set: setFields,
            $inc: { v: 1 },
          },
        },
      };
    });
    await Node.bulkWrite(bulkOps);
  }

  try {
    await DeskChange.deleteMany({
      nodeId: { $in: idsToRestore },
      op: "delete",
    });
  } catch {}

  const deskId =
    target.pI && isValidObjectId(String(target.pI))
      ? String(target.pI)
      : "root";

  const restoredIdStrings = idsToRestore.map((objId) => String(objId));
  const affectedPages = await cascadeTouchAffectedPages(
    [deskId],
    idsToRestore,
    now,
  );

  return {
    restoredIds: restoredIdStrings,
    deskId,
    affectedPageIds: Array.from(affectedPages),
    serverTime: now,
  };
}

async function purgeCollectedTree(
  initialDocs: LeanPurgeDoc[],
  userId: string,
): Promise<number> {
  if (initialDocs.length === 0) return 0;

  const purgedMap = new Map<string, LeanPurgeDoc>();
  const visitedPageIds = new Set<string>();
  const affectedDeskIds = new Set<string>();
  let frontierPageIds: mongoose.Types.ObjectId[] = [];

  for (const doc of initialDocs) {
    const idStr = String(doc._id);
    purgedMap.set(idStr, doc);
    if (doc.pI && isValidObjectId(String(doc.pI))) {
      affectedDeskIds.add(String(doc.pI));
    }
    if (doc.T === 4 && !visitedPageIds.has(idStr)) {
      visitedPageIds.add(idStr);
      affectedDeskIds.add(idStr);
      frontierPageIds.push(doc._id);
    }
  }

  while (frontierPageIds.length > 0) {
    const children = (await Node.find({ pI: { $in: frontierPageIds } })
      .select("_id T pI UI t x y s D")
      .lean()) as LeanPurgeDoc[];

    const nextFrontier: mongoose.Types.ObjectId[] = [];
    for (const ch of children) {
      const chIdStr = String(ch._id);
      if (!purgedMap.has(chIdStr)) {
        purgedMap.set(chIdStr, ch);
      }
      if (ch.T === 4 && !visitedPageIds.has(chIdStr)) {
        visitedPageIds.add(chIdStr);
        affectedDeskIds.add(chIdStr);
        nextFrontier.push(ch._id);
      }
    }
    frontierPageIds = nextFrontier;
  }

  const allPurgedDocs = Array.from(purgedMap.values());
  const allPurgedObjIds = allPurgedDocs.map((d) => d._id);

  // Промоут ближайших живых клонов, если удаляются оригиналы
  const now = new Date();
  const promoteResult = await promoteSurvivingClonesForPurgedOriginals(
    allPurgedDocs,
    userId,
    now,
  );

  const res = await Node.deleteMany({ _id: { $in: allPurgedObjIds } });

  const deskChangeOr: Record<string, unknown>[] = [
    { nodeId: { $in: allPurgedObjIds } },
  ];
  if (visitedPageIds.size > 0) {
    deskChangeOr.push({ deskId: { $in: Array.from(visitedPageIds) } });
  }
  try {
    await DeskChange.deleteMany({ $or: deskChangeOr });
  } catch {}

  for (const pageId of promoteResult.affectedPageIds) {
    if (pageId !== "root") {
      affectedDeskIds.add(pageId);
    }
  }
  if (affectedDeskIds.size > 0) {
    invalidatePageOutCache(Array.from(affectedDeskIds));
  }
  if (promoteResult.updatedIds.length > 0) {
    await cascadeTouchAffectedPages(
      promoteResult.affectedPageIds,
      promoteResult.updatedIds,
      now,
    );
  }

  return res.deletedCount ?? 0;
}

export async function purgeTrashNode(id: string, userId: string) {
  if (!isValidObjectId(userId) || !isValidObjectId(id)) {
    return { deletedCount: 0, deletedId: null as string | null };
  }

  const existing = (await Node.findById(id)
    .select("_id T pI UI t x y s D inTrash")
    .lean()) as (LeanPurgeDoc & { inTrash?: boolean }) | null;
  if (!existing || !existing.inTrash) {
    return { deletedCount: 0, deletedId: null as string | null };
  }

  const isOwned = await isNodeOwnedByUser(existing, userId);
  if (!isOwned) {
    const err = new Error("Нет прав на удаление ноды") as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }

  const deletedCount = await purgeCollectedTree([existing], userId);
  return {
    deletedCount,
    deletedId: id,
  };
}

export async function clearAllTrash(userId: string) {
  if (!isValidObjectId(userId)) {
    return { deletedCount: 0 };
  }

  const ownedPages = await getUserOwnedPageIds(userId);
  const filter = buildUserTrashFilter(userId, ownedPages);
  const initialDocs = (await Node.find(filter)
    .select("_id T pI UI t x y s D")
    .lean()) as LeanPurgeDoc[];

  const deletedCount = await purgeCollectedTree(initialDocs, userId);
  return {
    deletedCount,
  };
}
