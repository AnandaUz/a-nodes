import mongoose from "mongoose";
import { Node } from "../models/Node";
import {
  isValidObjectId,
  getUserPageIds,
  getUserOwnedPageIds,
  canUserAccessPage,
  isNodeOwnedByUser,
  assertNodeOwned,
  PUBLIC_READONLY_PAGE_IDS,
  type NodeOwnershipFields,
} from "./nodeAccess.service";
import {
  syncPageOutSnapshot,
  invalidatePageOutCache,
  touchPagesForOutDelta,
  buildPagesOutProjections,
} from "./nodeOutProjection.service";
import { getNodesAndPageByNodeId } from "./nodeRead.service";
import {
  findQuickTargets,
  createQuickNode,
  type QuickAddNodeInput,
  type QuickTargetItem,
} from "./nodeQuickAdd.service";

export {
  syncPageOutSnapshot,
  invalidatePageOutCache,
  touchPagesForOutDelta,
  buildPagesOutProjections,
  isValidObjectId,
  getUserPageIds,
  getUserOwnedPageIds,
  canUserAccessPage,
  isNodeOwnedByUser,
  assertNodeOwned,
  type NodeOwnershipFields,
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
  "c",
  "exData",
  "f",
  "D",
  "i",
  "o",
]);

const DIRTY_GROUP_FIELDS: Record<string, readonly string[]> = {
  text: ["t"],
  pos: ["x", "y"],
  structure: ["L", "f", "A", "c", "pI", "T"],
  flags: ["s", "D", "P", "i", "o", "ok", "inTrash"],
  styles: ["exData"],
};

interface LeanExistingNode {
  _id: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  T?: number;
  inTrash?: boolean;
  v?: number;
  t?: string;
  x?: number;
  y?: number;
  L?: number;
  f?: number;
  s?: number;
  A?: number;
  P?: number;
  D?: number;
  c?: mongoose.Types.ObjectId | null;
  i?: unknown;
  o?: unknown;
  ok?: boolean;
  exData?: unknown;
  [key: string]: unknown;
}

export async function bulkSaveNodes(nodes: Array<Record<string, unknown>>, userId?: string) {
  if (!nodes || nodes.length === 0) {
    return { ids: [], versions: {} as Record<string, number>, serverTime: new Date() };
  }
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

  const existingDocs: LeanExistingNode[] =
    incomingIds.length > 0
      ? await Node.find({ _id: { $in: incomingIds } })
          .select("_id pI UI T inTrash v t x y L f s A P D c i o ok exData")
          .lean<LeanExistingNode[]>()
      : [];
  const existingMap = new Map<string, LeanExistingNode>(
    existingDocs.map((d) => [String(d._id), d]),
  );

  const isExistingDocOwned = async (doc: {
    _id: mongoose.Types.ObjectId | string;
    pI?: mongoose.Types.ObjectId | string | null;
    UI?: mongoose.Types.ObjectId | string | null;
  }) => {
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

  const batchOwnedIds = new Set<string>();
  const incomingCloneIds = new Set<string>();
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const idStr = node._id && isValidObjectId(String(node._id)) ? String(node._id) : undefined;
    const existingDoc = idStr ? existingMap.get(idStr) : undefined;
    const targetPageId = node.pI ?? node.pageId;
    let targetAllowed =
      !targetPageId ||
      targetPageId === "root" ||
      allowedPageIds.has(String(targetPageId));
    if (
      !targetAllowed &&
      targetPageId &&
      isValidObjectId(String(targetPageId)) &&
      (await canUserAccessPage(String(targetPageId), userId, "write"))
    ) {
      allowedPageIds.add(String(targetPageId));
      targetAllowed = true;
    }
    if (idStr && targetAllowed && (!existingDoc || (await isExistingDocOwned(existingDoc)))) {
      batchOwnedIds.add(idStr);
    }
    if (node.c && isValidObjectId(String(node.c))) {
      incomingCloneIds.add(String(node.c));
    }
  }

  const cloneSourceDocsMap = new Map<string, NodeOwnershipFields>();
  const missingCloneObjIds: mongoose.Types.ObjectId[] = [];
  for (const cId of incomingCloneIds) {
    const existing = existingMap.get(cId);
    if (existing) {
      cloneSourceDocsMap.set(cId, existing);
    } else if (!batchOwnedIds.has(cId)) {
      missingCloneObjIds.push(new mongoose.Types.ObjectId(cId));
    }
  }
  if (missingCloneObjIds.length > 0) {
    const missingCloneDocs = await Node.find({ _id: { $in: missingCloneObjIds } })
      .select("_id pI UI")
      .lean<NodeOwnershipFields[]>();
    for (const doc of missingCloneDocs) {
      cloneSourceDocsMap.set(String(doc._id), doc);
    }
  }

  const validNodeIndexes: number[] = [];
  const expectedVersionByOrigIdx = new Map<number, number>();
  const effectiveDeskByOrigIdx = new Map<number, string>();
  const operations: mongoose.AnyBulkWriteOperation<LeanExistingNode>[] = [];
  const rejectedDeletedIds: string[] = [];

  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node || typeof node !== "object") continue;
    const { _id, UI: _ignoredUI, userId: _ignoredUserId, ...updateData } = node;
    const idStr = _id && isValidObjectId(String(_id)) ? String(_id) : undefined;
    const existingDoc = idStr ? existingMap.get(idStr) : undefined;

    // Защита от воскрешения удалённых нод
    if (existingDoc && existingDoc.inTrash === true) {
      const isRestoring = Boolean(
        node.restore || updateData.restore || updateData.inTrash === false,
      );
      if (!isRestoring) {
        if (idStr) rejectedDeletedIds.push(idStr);
        continue;
      }
    }

    if (existingDoc && !(await isExistingDocOwned(existingDoc))) {
      continue;
    }

    const targetPageId = updateData.pI ?? updateData.pageId;
    if (
      targetPageId &&
      targetPageId !== "root" &&
      !allowedPageIds.has(String(targetPageId))
    ) {
      if (
        isValidObjectId(String(targetPageId)) &&
        (await canUserAccessPage(String(targetPageId), userId, "write"))
      ) {
        allowedPageIds.add(String(targetPageId));
      } else {
        continue;
      }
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
    const resolvedDesk =
      effectivePageId && isValidObjectId(String(effectivePageId))
        ? String(effectivePageId)
        : "root";
    effectiveDeskByOrigIdx.set(index, resolvedDesk);

    if (isRootNode || effectiveType === 4) {
      setFields.UI = userObjectId;
      delete unsetFields.UI;
    } else {
      if (existingDoc?.UI) {
        unsetFields.UI = "";
      }
      delete setFields.UI;
    }

    if (setFields.c !== undefined) {
      if (setFields.c && isValidObjectId(String(setFields.c))) {
        const cStr = String(setFields.c);
        const srcDoc = cloneSourceDocsMap.get(cStr);
        const canUseCloneSource =
          batchOwnedIds.has(cStr) ||
          Boolean(
            srcDoc &&
              ((await isExistingDocOwned(srcDoc)) ||
                (srcDoc.pI && PUBLIC_READONLY_PAGE_IDS.has(String(srcDoc.pI)))),
          );
        if (canUseCloneSource) {
          setFields.c = new mongoose.Types.ObjectId(cStr);
        } else {
          delete setFields.c;
        }
      } else {
        delete setFields.c;
        unsetFields.c = "";
      }
    }

    delete setFields.lastUpdate;
    setFields.lU = now;

    // Полевой merge при конкурентном обновлении (baseV < existingDoc.v)
    const baseV = (node.baseV as number | undefined) ?? (node.v as number | undefined);
    const existingV = typeof existingDoc?.v === "number" ? existingDoc.v : 1;
    if (existingDoc && typeof baseV === "number" && baseV < existingV) {
      const dirtyGroups = Array.isArray(node.dirtyFields)
        ? new Set<string>(
            node.dirtyFields.filter((g: unknown): g is string => typeof g === "string"),
          )
        : null;

      if (dirtyGroups && dirtyGroups.size > 0) {
        for (const [groupName, fields] of Object.entries(DIRTY_GROUP_FIELDS)) {
          if (dirtyGroups.has(groupName)) continue;
          for (const field of fields) {
            delete unsetFields[field];
            const serverVal = existingDoc[field];
            if (serverVal !== undefined && serverVal !== null) {
              setFields[field] = serverVal;
            } else {
              delete setFields[field];
            }
          }
        }
        if (!dirtyGroups.has("structure")) {
          delete setFields.UI;
          delete unsetFields.UI;
        }
      } else {
        if (
          node?.t === undefined &&
          (node?.title as string | undefined) === undefined &&
          existingDoc.t !== undefined
        ) {
          setFields.t = existingDoc.t;
        }
        if (node?.x === undefined && existingDoc.x !== undefined) {
          setFields.x = existingDoc.x;
        }
        if (node?.y === undefined && existingDoc.y !== undefined) {
          setFields.y = existingDoc.y;
        }
      }
    }

    delete setFields.v;
    delete setFields.baseV;
    delete setFields.restore;
    delete unsetFields.v;
    delete unsetFields.baseV;
    delete unsetFields.restore;

    for (const key of Object.keys(setFields)) {
      delete unsetFields[key];
    }

    const hasNonNumericExistingV =
      Boolean(existingDoc) &&
      existingDoc?.v !== undefined &&
      typeof existingDoc?.v !== "number";

    const update: Record<string, unknown> = {};
    if (hasNonNumericExistingV) {
      setFields.v = 1;
    } else {
      update.$inc = { v: 1 };
    }
    if (Object.keys(setFields).length > 0) update.$set = setFields;
    if (Object.keys(unsetFields).length > 0) update.$unset = unsetFields;

    const filter: Record<string, unknown> = {
      _id: idStr
        ? new mongoose.Types.ObjectId(idStr)
        : new mongoose.Types.ObjectId(),
    };

    const nextV =
      existingDoc && typeof existingDoc.v === "number" ? existingDoc.v + 1 : 1;
    expectedVersionByOrigIdx.set(index, nextV);

    validNodeIndexes.push(index);
    operations.push({
      updateOne: {
        filter,
        update,
        upsert: true,
      },
    });
  }

  if (operations.length === 0) {
    return {
      ids: [],
      versions: {} as Record<string, number>,
      serverTime: now,
      affectedPageIds: [],
      rejectedDeletedIds: Array.from(new Set(rejectedDeletedIds)),
    };
  }

  const result = await Node.bulkWrite(operations, { ordered: false });

  const upsertedByOriginalIndex = new Map<number, string>();
  const versions: Record<string, number> = {};
  validNodeIndexes.forEach((origIdx, opIdx) => {
    const upsertedId = (result.upsertedIds as Record<number, mongoose.Types.ObjectId>)?.[opIdx];
    const resolvedId = upsertedId ? upsertedId.toString() : (nodes[origIdx]?._id as string | undefined);
    upsertedByOriginalIndex.set(origIdx, String(resolvedId));
    const nextV = expectedVersionByOrigIdx.get(origIdx);
    if (resolvedId && nextV !== undefined) {
      versions[String(resolvedId)] = nextV;
    }
  });

  const ids = nodes.map(
    (node: Record<string, unknown>, idx: number) => upsertedByOriginalIndex.get(idx) ?? (node._id as string | undefined),
  );

  const allSavedIds = ids
    .filter((id): id is string => typeof id === "string" && isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  // Автоматическая синхронизация слепка `out` для страниц, внутри которых изменились ноды
  const affectedPageIds = new Set<string>();
  const movedOutIdsByDesk = new Map<string, string[]>();

  for (const idx of validNodeIndexes) {
    const node = nodes[idx];
    if (!node) continue;
    const newDesk = effectiveDeskByOrigIdx.get(idx) ?? "root";
    affectedPageIds.add(newDesk);

    const idStr = node._id ? String(node._id) : undefined;
    const existingDoc = idStr ? existingMap.get(idStr) : undefined;
    if (existingDoc) {
      const oldDesk =
        existingDoc.pI && isValidObjectId(String(existingDoc.pI))
          ? String(existingDoc.pI)
          : "root";
      affectedPageIds.add(oldDesk);
      if (oldDesk !== newDesk && idStr) {
        const list = movedOutIdsByDesk.get(oldDesk) || [];
        list.push(idStr);
        movedOutIdsByDesk.set(oldDesk, list);
      }
    }
  }

  if (allSavedIds.length > 0) {
    await Node.updateMany({ c: { $in: allSavedIds } }, { $set: { lU: now } });

    // Каскад для оригиналов клонов: находим страницы, где лежат их клоны
    const clonePageObjIds = await Node.distinct("pI", {
      c: { $in: allSavedIds },
      inTrash: { $ne: true },
    });

    for (const cPid of clonePageObjIds) {
      if (cPid && isValidObjectId(String(cPid))) {
        affectedPageIds.add(String(cPid));
      }
    }
  }

  if (affectedPageIds.size > 0) {
    await touchPagesForOutDelta(Array.from(affectedPageIds), now);
  }

  return {
    ids,
    versions,
    serverTime: now,
    affectedPageIds: Array.from(affectedPageIds),
    movedOutIdsByDesk,
    rejectedDeletedIds: Array.from(new Set(rejectedDeletedIds)),
  };
}

export async function cascadeTouchAffectedPages(
  initialPageIds: Iterable<string>,
  nodeIds: (string | mongoose.Types.ObjectId)[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const affectedPages = new Set<string>(initialPageIds);
  const validObjIds = nodeIds
    .map((id) => (typeof id === "string" ? (isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : null) : id))
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  if (validObjIds.length > 0) {
    const clonePageIds = await Node.distinct("pI", {
      c: { $in: validObjIds },
      inTrash: { $ne: true },
    });
    for (const cPid of clonePageIds) {
      if (cPid && isValidObjectId(String(cPid))) {
        affectedPages.add(String(cPid));
      }
    }
  }

  if (affectedPages.size > 0) {
    await touchPagesForOutDelta(Array.from(affectedPages), now);
  }
  return affectedPages;
}

export async function deleteNodeById(id: string, userId?: string) {
  if (!userId || !isValidObjectId(userId) || !isValidObjectId(id)) return null;
  const existing = await Node.findById(id).select("_id pI UI T").lean();
  if (!existing) return null;

  const isOwned = await isNodeOwnedByUser(existing, userId);
  if (!isOwned) return null;

  const now = new Date();
  const deleted = await Node.findOneAndUpdate(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { inTrash: true, lU: now } },
    { returnDocument: "after" },
  ).lean();

  const deskId = deleted?.pI && isValidObjectId(String(deleted.pI)) ? String(deleted.pI) : "root";
  await cascadeTouchAffectedPages([deskId], [id], now);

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
  const initialDeskIds = new Set<string>();

  for (const doc of docs) {
    const isOwned = await isNodeOwnedByUser(doc, userId, ownedPages);
    if (isOwned) {
      allowedIds.push(doc._id);
      if (doc.pI && isValidObjectId(String(doc.pI))) {
        initialDeskIds.add(String(doc.pI));
      } else {
        initialDeskIds.add("root");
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

  const affectedPages = await cascadeTouchAffectedPages(initialDeskIds, allowedIds, now);

  return {
    deletedCount: res.modifiedCount,
    allowedIds: allowedIds.map((id) => id.toString()),
    affectedPageIds: Array.from(affectedPages),
    serverTime: now,
  };
}

/**
 * Находит ID десков, на которых расположены отображения страниц pageIds
 * (их pI, либо "root", если страница на корневом деске).
 */
export async function resolveParentDeskIds(
  pageIds: (string | mongoose.Types.ObjectId)[],
): Promise<string[]> {
  const validObjIds = pageIds
    .map((id) => String(id))
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (validObjIds.length === 0) return [];

  const pages = await Node.find({ _id: { $in: validObjIds } })
    .select("pI")
    .lean();

  const parentDeskIds = new Set<string>();
  for (const p of pages) {
    parentDeskIds.add(p.pI ? String(p.pI) : "root");
  }
  return Array.from(parentDeskIds);
}

/**
 * Переключает статус ok ноды (выполнено / не выполнено) с проверкой прав,
 * инвалидацией кэша OUT-проекции и touchPagesForOutDelta.
 */
export async function toggleNodeOk(
  nodeId: string,
  userId?: string,
): Promise<{ node: Record<string, unknown>; ok: boolean; affectedPageIds: string[]; serverTime?: Date }> {
  if (!userId || !isValidObjectId(userId) || !isValidObjectId(nodeId)) {
    const err = new Error("Невалидный запрос или нет авторизации") as Error & { status?: number };
    err.status = 401;
    throw err;
  }

  const existing = await Node.findById(nodeId).select("_id pI UI ok T").lean();
  if (!existing) {
    const err = new Error("Нода не найдена") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  await assertNodeOwned(existing, userId);

  const nextOk = !existing.ok;
  const now = new Date();

  await Node.updateOne(
    { _id: new mongoose.Types.ObjectId(nodeId) },
    { $set: { ok: nextOk, lU: now }, $inc: { v: 1 } },
  );

  const deskId = existing.pI && isValidObjectId(String(existing.pI)) ? String(existing.pI) : "root";
  const affectedPages = await cascadeTouchAffectedPages([deskId], [nodeId], now);

  return {
    node: existing as unknown as Record<string, unknown>,
    ok: nextOk,
    affectedPageIds: Array.from(affectedPages),
    serverTime: now,
  };
}
