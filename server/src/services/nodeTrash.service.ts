import mongoose from "mongoose";
import { Node } from "../models/Node";
import { extractLIDFromS, unpackL } from "../../../shared/types/INodeDB";
import {
  getUserOwnedPageIds,
  isNodeOwnedByUser,
  isValidObjectId,
} from "./nodeAccess.service";
import { cascadeTouchAffectedPages } from "./node.service";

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

export async function restoreTrashNode(id: string, userId: string) {
  if (!isValidObjectId(userId) || !isValidObjectId(id)) {
    return {
      restoredIds: [] as string[],
      deskId: null as string | null,
      affectedPageIds: [] as string[],
      serverTime: new Date(),
    };
  }

  const target = await Node.findById(id)
    .select("_id pI UI T s L inTrash")
    .lean();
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

  const idsToRestore: mongoose.Types.ObjectId[] = [target._id];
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

    const candidates = await Node.find(deskTrashQuery)
      .select("_id s L")
      .lean();

    const byParentLID = new Map<number, Array<{ _id: mongoose.Types.ObjectId; lID: number }>>();
    for (const cand of candidates) {
      const parentLID =
        typeof cand.L === "number" ? (unpackL(cand.L).parentLID ?? 0) : 0;
      if (parentLID > 0) {
        const list = byParentLID.get(parentLID) ?? [];
        const lID = typeof cand.s === "number" ? extractLIDFromS(cand.s) : 0;
        list.push({ _id: cand._id, lID });
        byParentLID.set(parentLID, list);
      }
    }

    const queue: number[] = [rootLID];
    const visitedLIDs = new Set<number>([rootLID]);
    while (queue.length > 0) {
      const currLID = queue.shift()!;
      const children = byParentLID.get(currLID);
      if (!children) continue;
      for (const ch of children) {
        idsToRestore.push(ch._id);
        if (ch.lID > 0 && !visitedLIDs.has(ch.lID)) {
          visitedLIDs.add(ch.lID);
          queue.push(ch.lID);
        }
      }
    }
  }

  const now = new Date();
  await Node.updateMany(
    { _id: { $in: idsToRestore } },
    { $set: { inTrash: false, lU: now }, $inc: { v: 1 } },
  );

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

export async function purgeTrashNode(id: string, userId: string) {
  if (!isValidObjectId(userId) || !isValidObjectId(id)) {
    return { deletedCount: 0, deletedId: null as string | null };
  }

  const existing = await Node.findById(id)
    .select("_id pI UI inTrash")
    .lean();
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

  const res = await Node.deleteOne({ _id: existing._id, inTrash: true });
  return {
    deletedCount: res.deletedCount ?? 0,
    deletedId: id,
  };
}

export async function clearAllTrash(userId: string) {
  if (!isValidObjectId(userId)) {
    return { deletedCount: 0 };
  }

  const ownedPages = await getUserOwnedPageIds(userId);
  const filter = buildUserTrashFilter(userId, ownedPages);
  const res = await Node.deleteMany(filter);

  return {
    deletedCount: res.deletedCount ?? 0,
  };
}
