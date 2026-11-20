import mongoose from "mongoose";
import { Node } from "../models/Node";
import {
  isValidObjectId,
  invalidateUserPagesCache,
  getUserPageIds,
  getUserOwnedPageIds,
  canUserAccessPage,
} from "./nodeAccess.service";
import { syncPageOutSnapshot } from "./nodeOutSnapshot.service";
import { getNodesAndPageByNodeId } from "./nodeRead.service";
import {
  findQuickTargets,
  createQuickNode,
  type QuickAddNodeInput,
  type QuickTargetItem,
} from "./nodeQuickAdd.service";

export {
  syncPageOutSnapshot,
  isValidObjectId,
  invalidateUserPagesCache,
  getUserPageIds,
  getUserOwnedPageIds,
  canUserAccessPage,
  getNodesAndPageByNodeId,
  findQuickTargets,
  createQuickNode,
  type QuickAddNodeInput,
  type QuickTargetItem,
};

const ALLOWED_NODE_FIELDS = new Set([
  "pI",
  "inTrash",
  "lU",
  "T",
  "x",
  "y",
  "t",
  "ok",
  "L",
  "s",
  "A",
  "P",
  "out",
  "c",
  "exData",
  "f",
  "D",
  "i",
  "o",
]);

export async function bulkSaveNodes(nodes: any[], userId?: string) {
  if (!nodes || nodes.length === 0) return { ids: [], serverTime: new Date() };
  if (!userId || !isValidObjectId(userId)) {
    throw new Error("Не указан авторизованный пользователь");
  }

  const now = new Date();
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const ownedPages = await getUserOwnedPageIds(userId);

  const incomingIds = nodes
    .map((n) => n?._id)
    .filter((id): id is string => typeof id === "string" && isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const existingDocs =
    incomingIds.length > 0
      ? await Node.find({ _id: { $in: incomingIds } })
          .select("_id pI UI T")
          .lean()
      : [];
  const existingMap = new Map(existingDocs.map((d) => [String(d._id), d]));

  const isExistingDocOwned = async (doc: { _id: any; pI?: any; UI?: any }) => {
    if (doc.pI) {
      if (allowedPageIds.has(String(doc.pI))) return true;
      const canAccess = await canUserAccessPage(String(doc.pI), userId, "write");
      if (canAccess) {
        allowedPageIds.add(String(doc.pI));
        return true;
      }
      return false;
    }
    if (Boolean(doc.UI && String(doc.UI) === userId) || allowedPageIds.has(String(doc._id))) {
      return true;
    }
    return await canUserAccessPage(String(doc._id), userId, "write");
  };

  const allowedPageIds = new Set(ownedPages);
  let addedAllowed = true;
  while (addedAllowed) {
    addedAllowed = false;
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      const nType = node.T ?? node.type;
      if (nType !== 4) continue;
      const idStr =
        node._id && isValidObjectId(String(node._id)) ? String(node._id) : null;
      if (!idStr || allowedPageIds.has(idStr)) continue;

      const existingDoc = existingMap.get(idStr);
      if (existingDoc && !(await isExistingDocOwned(existingDoc))) {
        continue;
      }

      const nPI = node.pI ?? node.pageId;
      const isRootPI = !nPI || nPI === "root" || nPI === "";
      if (isRootPI || allowedPageIds.has(String(nPI))) {
        allowedPageIds.add(idStr);
        addedAllowed = true;
      }
    }
  }

  let hasPageChanges = false;
  const validNodeIndexes: number[] = [];
  const operations: any[] = [];

  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node || typeof node !== "object") continue;
    const { _id, UI: _ignoredUI, userId: _ignoredUserId, ...updateData } = node;
    const idStr = _id && isValidObjectId(String(_id)) ? String(_id) : undefined;
    const existingDoc = idStr ? existingMap.get(idStr) : undefined;

    if (existingDoc && !(await isExistingDocOwned(existingDoc))) {
      continue;
    }

    const targetPageId = updateData.pI ?? updateData.pageId;
    if (
      targetPageId &&
      targetPageId !== "root" &&
      !allowedPageIds.has(String(targetPageId))
    ) {
      continue;
    }

    const setFields: Record<string, any> = {};
    const unsetFields: Record<string, ""> = {};

    for (const [key, value] of Object.entries(updateData)) {
      if (!ALLOWED_NODE_FIELDS.has(key)) continue;
      if (value === null) {
        unsetFields[key] = "";
      } else {
        setFields[key] = value;
      }
    }

    if (setFields.x !== undefined && setFields.x !== null) setFields.x = Number(setFields.x);
    if (setFields.y !== undefined && setFields.y !== null) setFields.y = Number(setFields.y);
    if (setFields.T !== undefined && setFields.T !== null) setFields.T = Number(setFields.T);

    const rawPI = updateData.pI ?? updateData.pageId;
    if (rawPI === "root" || rawPI === "") {
      delete setFields.pI;
      unsetFields.pI = "";
    } else if (rawPI !== undefined) {
      if (isValidObjectId(String(rawPI))) {
        setFields.pI = new mongoose.Types.ObjectId(String(rawPI));
      } else {
        delete setFields.pI;
        unsetFields.pI = "";
      }
    }

    const effectiveType = setFields.T ?? existingDoc?.T;
    const effectivePageId =
      "pI" in setFields
        ? setFields.pI
        : "pI" in unsetFields
          ? undefined
          : existingDoc?.pI;
    const isRootNode = !effectivePageId;

    if (isRootNode || effectiveType === 4) {
      setFields.UI = userObjectId;
      delete unsetFields.UI;
      hasPageChanges = true;
    } else {
      if (existingDoc?.UI) {
        unsetFields.UI = "";
      }
      delete setFields.UI;
    }

    if (setFields.c !== undefined) {
      if (setFields.c && isValidObjectId(String(setFields.c))) {
        setFields.c = new mongoose.Types.ObjectId(String(setFields.c));
      } else {
        delete setFields.c;
        unsetFields.c = "";
      }
    }

    delete setFields.lastUpdate;
    setFields.lU = now;

    for (const key of Object.keys(setFields)) {
      delete unsetFields[key];
    }

    const update: Record<string, any> = {};
    if (Object.keys(setFields).length > 0) update.$set = setFields;
    if (Object.keys(unsetFields).length > 0) update.$unset = unsetFields;

    const filter: any = {
      _id: idStr
        ? new mongoose.Types.ObjectId(idStr)
        : new mongoose.Types.ObjectId(),
    };

    validNodeIndexes.push(index);
    operations.push({
      updateOne: {
        filter,
        update,
        upsert: true,
      },
    });
  }

  if (operations.length === 0) return { ids: [], serverTime: now, affectedPageIds: [] };

  const result = await Node.bulkWrite(operations, { ordered: false });

  if (hasPageChanges) {
    invalidateUserPagesCache(userId);
  }

  const upsertedByOriginalIndex = new Map<number, string>();
  validNodeIndexes.forEach((origIdx, opIdx) => {
    const upsertedId = (result.upsertedIds as any)?.[opIdx];
    const resolvedId = upsertedId ? upsertedId.toString() : nodes[origIdx]._id;
    upsertedByOriginalIndex.set(origIdx, resolvedId);
  });

  const ids = nodes.map(
    (node: any, idx: number) => upsertedByOriginalIndex.get(idx) ?? node._id,
  );

  const allSavedIds = ids
    .filter((id): id is string => typeof id === "string" && isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (allSavedIds.length > 0) {
    await Node.updateMany({ c: { $in: allSavedIds } }, { $set: { lU: now } });
  }

  // Автоматическая синхронизация слепка `out` для страниц, внутри которых изменились ноды
  const affectedPageIds = new Set<string>();
  for (const idx of validNodeIndexes) {
    const node = nodes[idx];
    const pid = node.pI ?? node.pageId;
    if (pid && isValidObjectId(String(pid))) {
      affectedPageIds.add(String(pid));
    }
    const idStr = node._id ? String(node._id) : undefined;
    const existingDoc = idStr ? existingMap.get(idStr) : undefined;
    if (existingDoc?.pI && isValidObjectId(String(existingDoc.pI))) {
      affectedPageIds.add(String(existingDoc.pI));
    }
  }
  for (const pId of affectedPageIds) {
    await syncPageOutSnapshot(pId);
  }

  return { ids, serverTime: now, affectedPageIds: Array.from(affectedPageIds) };
}

export async function deleteNodeById(id: string, userId?: string) {
  if (!userId || !isValidObjectId(userId) || !isValidObjectId(id)) return null;
  const ownedPages = await getUserOwnedPageIds(userId);
  const existing = await Node.findById(id).select("_id pI UI T").lean();
  if (!existing) return null;

  let isOwned = existing.pI
    ? ownedPages.has(String(existing.pI))
    : (existing.UI && String(existing.UI) === userId) ||
      ownedPages.has(String(existing._id));

  if (!isOwned && existing.pI && isValidObjectId(String(existing.pI))) {
    isOwned = await canUserAccessPage(String(existing.pI), userId, "write");
    if (isOwned) ownedPages.add(String(existing.pI));
  }
  if (!isOwned) return null;

  const now = new Date();
  const deleted = await Node.findOneAndUpdate(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { inTrash: true, lU: now } },
    { returnDocument: "after" },
  ).lean();
  if (deleted?.T === 4) {
    invalidateUserPagesCache(userId);
  }
  if (deleted?.pI && isValidObjectId(String(deleted.pI))) {
    await syncPageOutSnapshot(String(deleted.pI));
  }
  return deleted;
}

export async function deleteNodesByIds(ids: string[], userId?: string) {
  if (!userId || !isValidObjectId(userId)) {
    return { deletedCount: 0, allowedIds: [], affectedPageIds: [] };
  }
  const objectIds = ids
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (objectIds.length === 0) {
    return { deletedCount: 0, allowedIds: [], affectedPageIds: [] };
  }

  const ownedPages = await getUserOwnedPageIds(userId);
  const docs = await Node.find({ _id: { $in: objectIds } })
    .select("_id pI UI T")
    .lean();

  const allowedIds: mongoose.Types.ObjectId[] = [];
  const affectedPages = new Set<string>();
  let hasDeletedPage = false;

  for (const doc of docs) {
    let isOwned = doc.pI
      ? ownedPages.has(String(doc.pI))
      : (doc.UI && String(doc.UI) === userId) ||
        ownedPages.has(String(doc._id));

    if (!isOwned && doc.pI && isValidObjectId(String(doc.pI))) {
      isOwned = await canUserAccessPage(String(doc.pI), userId, "write");
      if (isOwned) ownedPages.add(String(doc.pI));
    }

    if (isOwned) {
      allowedIds.push(doc._id);
      if (doc.T === 4) hasDeletedPage = true;
      if (doc.pI && isValidObjectId(String(doc.pI))) {
        affectedPages.add(String(doc.pI));
      }
    }
  }

  if (allowedIds.length === 0) {
    return { deletedCount: 0, allowedIds: [], affectedPageIds: [] };
  }

  const now = new Date();
  const res = await Node.updateMany(
    { _id: { $in: allowedIds } },
    { $set: { inTrash: true, lU: now } },
  );
  if (hasDeletedPage) {
    invalidateUserPagesCache(userId);
  }
  for (const pid of affectedPages) {
    await syncPageOutSnapshot(pid);
  }
  return {
    deletedCount: res.modifiedCount,
    allowedIds: allowedIds.map((id) => id.toString()),
    affectedPageIds: Array.from(affectedPages),
  };
}

/**
 * Миграция владения страниц: гарантирует наличие UI у всех T===4 страниц,
 * наследуя его от родителя (или root), и удаляет UI у всех дочерних нод (T !== 4).
 */
export async function migratePagesUI(): Promise<{ updatedPagesCount: number; cleanedNodesCount: number }> {
  // 1. Очистить UI у обычных нод (T !== 4), у которых есть pI
  const cleanRes = await Node.updateMany(
    { pI: { $ne: null }, T: { $ne: 4 }, UI: { $exists: true, $ne: null } },
    { $unset: { UI: "" } }
  );

  // 2. Найти все страницы T === 4 без UI
  const missingUiPages = await Node.find({
    T: 4,
    $or: [{ UI: { $exists: false } }, { UI: null }],
  }).select("_id pI").lean();

  let updatedPagesCount = 0;
  for (const page of missingUiPages) {
    let curr: any = page;
    let foundUserId: any = null;
    const visited = new Set<string>();

    while (curr && curr.pI) {
      const pidStr = String(curr.pI);
      if (visited.has(pidStr)) break;
      visited.add(pidStr);

      const parent: any = await Node.findOne({ _id: curr.pI }).select("UI pI").lean();
      if (!parent) break;
      if (parent.UI) {
        foundUserId = parent.UI;
        break;
      }
      curr = parent;
    }

    if (foundUserId) {
      await Node.updateOne({ _id: page._id }, { $set: { UI: foundUserId } });
      updatedPagesCount++;
    }
  }

  return {
    updatedPagesCount,
    cleanedNodesCount: cleanRes.modifiedCount ?? 0,
  };
}
