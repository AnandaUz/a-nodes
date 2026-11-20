import mongoose from "mongoose";
import { Node } from "../models/Node";
import { User } from "../models/User";
import type {
  IOutFrameData,
  IOutNodeItem,
} from "../../../shared/types/INodeDB";
import {
  extractLIDFromS,
  patchLIDInS,
  extractFlagsFromS,
  packL,
  unpackL,
} from "../../../shared/types/INodeDB";

export async function syncPageOutSnapshot(
  pageId: string | mongoose.Types.ObjectId,
): Promise<IOutFrameData[]> {
  const pageIdStr = String(pageId);
  if (!isValidObjectId(pageIdStr)) return [];
  const pageObjId = new mongoose.Types.ObjectId(pageIdStr);

  const rawOutFrames = await Node.find({
    pI: pageObjId,
    o: true,
    inTrash: { $ne: true },
    ok: { $ne: true },
  })
    .sort({ y: 1, x: 1, _id: 1 })
    .lean();

  const outFrames = rawOutFrames.filter((f) => {
    const flags = extractFlagsFromS(f.s);
    return flags.isFrame && !f.ok;
  });

  const pageDoc = await Node.findById(pageObjId).select("out").lean();

  if (outFrames.length === 0) {
    if (pageDoc?.out && pageDoc.out.length > 0) {
      await Node.updateOne(
        { _id: pageObjId },
        { $set: { out: [], lU: new Date() } },
      );
    }
    return [];
  }

  const subNodes = await Node.find({
    pI: pageObjId,
    inTrash: { $ne: true },
    ok: { $ne: true },
  }).lean();

  type ParsedChild = {
    raw: any;
    nodeLID: number;
    parentLID: number;
    tab: number;
    index: number;
  };

  const childrenByParentLID = new Map<number, ParsedChild[]>();
  for (const n of subNodes) {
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

  const out: IOutFrameData[] = [];

  for (const frame of outFrames) {
    const outFrameLID = extractLIDFromS(frame.s);
    if (!outFrameLID) continue;

    const items: IOutNodeItem[] = [];
    const visited = new Set<number>([outFrameLID]);

    const walk = (pLID: number) => {
      const children = childrenByParentLID.get(pLID) || [];
      children.sort((a, b) => a.index - b.index);
      for (const ch of children) {
        const { hiddenBD } = extractFlagsFromS(ch.raw.s);
        if (hiddenBD || ch.nodeLID <= 0) continue;
        items.push({
          _id: String(ch.raw._id),
          lID: ch.nodeLID,
          parentLID: pLID,
          t: ch.raw.t ?? ch.raw.title ?? "",
          tab: ch.tab || 1,
          index: ch.index,
          c: ch.raw.c ? String(ch.raw.c) : undefined,
          s: ch.raw.s,
          D: ch.raw.D,
        });
        if (ch.nodeLID > 0 && !visited.has(ch.nodeLID)) {
          visited.add(ch.nodeLID);
          walk(ch.nodeLID);
        }
      }
    };

    walk(outFrameLID);

    out.push({
      _id: String(frame._id),
      lID: outFrameLID,
      t: frame.t ?? (frame as any).title ?? "",
      items,
    });
  }

  const hasChanged = JSON.stringify(pageDoc?.out ?? []) !== JSON.stringify(out);
  if (hasChanged) {
    await Node.updateOne({ _id: pageObjId }, { $set: { out, lU: new Date() } });
  }

  return out;
}

export interface QuickAddNodeInput {
  rawText: string;
  customParentTitle?: string | undefined;
  customPageId?: string | undefined;
  customParentLID?: number | undefined;
  customTab?: number | undefined;
  customIndex?: number | undefined;
  customUserId?: any;
  customS?: number | undefined;
}

export interface QuickTargetItem {
  _id: any;
  title: string;
  cleanTitle: string;
  parentLID: number;
  pageId: string;
}

export function isValidObjectId(id: string): boolean {
  return Boolean(id && mongoose.Types.ObjectId.isValid(id));
}

const PUBLIC_READONLY_PAGE_IDS = new Set(["6a38c536ddc2e09f58fe390f"]);

export function invalidateUserPagesCache(_userId?: string): void {
  // В Варианте 3 in-memory кэш удален, так как все страницы имеют UI в БД
}

export async function getUserPageIds(
  userId: string,
): Promise<Set<string>> {
  const owned = new Set<string>();
  if (!isValidObjectId(userId)) return owned;
  const userObjId = new mongoose.Types.ObjectId(userId);

  // Прямой индексный поиск страниц пользователя (T === 4 и UI: userId)
  const pages = await Node.find({ T: 4, UI: userObjId }).select("_id").lean();
  for (const p of pages) {
    owned.add(String(p._id));
  }

  // Резервная проверка homeId для легаси записей
  const userDoc = await User.findById(userObjId).select("settings.homeId").lean();
  const rawHomeId = userDoc?.settings?.homeId
    ? String(userDoc.settings.homeId)
    : null;
  if (rawHomeId && isValidObjectId(rawHomeId) && !owned.has(rawHomeId)) {
    owned.add(rawHomeId);
  }

  return owned;
}

export const getUserOwnedPageIds = getUserPageIds;

export async function canUserAccessPage(
  nodeId: string,
  userId?: string,
  mode: "read" | "write" = "read",
): Promise<boolean> {
  if (!userId || !isValidObjectId(userId)) return false;
  if (nodeId === "root") return true;
  if (mode === "read" && PUBLIC_READONLY_PAGE_IDS.has(nodeId)) return true;

  if (!isValidObjectId(nodeId)) return false;

  const pageObjId = new mongoose.Types.ObjectId(nodeId);
  const userObjId = new mongoose.Types.ObjectId(userId);

  // Прямая проверка по индексу: документ существует и принадлежит пользователю
  const pageDoc = await Node.findOne({ _id: pageObjId })
    .select("UI T pI")
    .lean();

  if (!pageDoc) return false;

  // Если UI напрямую совпадает с пользователем
  if (pageDoc.UI && String(pageDoc.UI) === userId) {
    return true;
  }

  // Авто-миграция/проверка родителя, если UI на дочерней странице еще не проставлен
  if (!pageDoc.UI && pageDoc.pI && isValidObjectId(String(pageDoc.pI))) {
    const parentAccess = await canUserAccessPage(
      String(pageDoc.pI),
      userId,
      mode,
    );
    if (parentAccess) {
      if (pageDoc.T === 4) {
        await Node.updateOne({ _id: pageObjId }, { $set: { UI: userObjId } });
      }
      return true;
    }
  }

  // Резервная проверка для homeId в профиле пользователя
  const userDoc = await User.findById(userObjId).select("settings.homeId").lean();
  if (userDoc?.settings?.homeId === nodeId) {
    if (pageDoc.T === 4 && !pageDoc.UI) {
      await Node.updateOne({ _id: pageObjId }, { $set: { UI: userObjId } });
    }
    return true;
  }

  return false;
}

export async function getNodesAndPageByNodeId(
  nodeId: string,
  userId?: string,
  since?: Date,
) {
  const serverTime = new Date();
  const isRoot = nodeId === "root";
  if (!isRoot && !isValidObjectId(nodeId)) {
    const err: any = new Error("Некорректный ID страницы");
    err.status = 400;
    throw err;
  }

  if (!(await canUserAccessPage(nodeId, userId, "read"))) {
    const err: any = new Error("Доступ к этой странице запрещён");
    err.status = 403;
    throw err;
  }

  const pageFilter = isRoot ? null : new mongoose.Types.ObjectId(nodeId);

  const nodeQuery: any = {
    pI: pageFilter,
  };
  if (isRoot && userId && isValidObjectId(userId)) {
    nodeQuery.UI = new mongoose.Types.ObjectId(userId);
  }

  // Дельта-синхронизация: возвращаем только изменившиеся/удаленные после since
  if (since && !isNaN(since.getTime())) {
    nodeQuery.lU = { $gt: since };
  } else {
    nodeQuery.inTrash = { $ne: true };
    nodeQuery.$or = [
      { ok: { $ne: true } },
      { "exData.repeatDay": { $lt: new Date() } },
    ];
  }

  const exStr = since ? "-__v -UI" : "-__v -inTrash -ok -UI";

  const pageQuery: any = isRoot
    ? null
    : { _id: new mongoose.Types.ObjectId(nodeId) };

  const [nodes, pageNode] = await Promise.all([
    Node.find(nodeQuery).select(exStr).lean(),
    pageQuery ? Node.findOne(pageQuery).select("-__v").lean() : null,
  ]);

  if (pageNode && PUBLIC_READONLY_PAGE_IDS.has(nodeId)) {
    delete (pageNode as any).UI;
  }

  const isDelta = Boolean(since && !isNaN(since.getTime()));

  // Фоновая синхронизация `out` для старых нод-страниц (T === 4), где `out` ещё не сохранён
  for (const n of nodes as any[]) {
    if (n.T === 4 && n.out === undefined && n._id) {
      n.out = [];
      void syncPageOutSnapshot(n._id);
    }
  }

  // Подгрузка оригиналов для клонов (поле `c`), если оригиналы находятся на других страницах
  const loadedIds = new Set(nodes.map((n: any) => String(n._id)));
  const cloneSourceIds = new Set<string>();
  for (const n of nodes as any[]) {
    if (n.c && !loadedIds.has(String(n.c))) {
      cloneSourceIds.add(String(n.c));
    }
    if (n.T === 4 && Array.isArray(n.out)) {
      for (const group of n.out) {
        for (const item of group.items || []) {
          if (item.c && !loadedIds.has(String(item.c))) {
            cloneSourceIds.add(String(item.c));
          }
        }
      }
    }
  }
  const missingSourceIds = [...cloneSourceIds]
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (missingSourceIds.length > 0 && userId) {
    const ownedPages = await getUserOwnedPageIds(userId);
    const ownedPageObjIds = [...ownedPages]
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    const sourcePageFilters: any[] = [{ pI: { $in: ownedPageObjIds } }];
    if (isValidObjectId(userId)) {
      sourcePageFilters.push({
        pI: null,
        UI: new mongoose.Types.ObjectId(userId),
      });
    }
    const publicPageObjIds = [...PUBLIC_READONLY_PAGE_IDS]
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    if (publicPageObjIds.length > 0) {
      sourcePageFilters.push({ pI: { $in: publicPageObjIds } });
    }

    const missingSources = await Node.find({
      _id: { $in: missingSourceIds },
      $or: sourcePageFilters,
      inTrash: { $ne: true },
    })
      .select(exStr)
      .lean();

    for (const src of missingSources) {
      if (!loadedIds.has(String(src._id))) {
        loadedIds.add(String(src._id));
        nodes.push(src);
      }
    }
  }

  if (isDelta) {
    return { nodes, pageNode, serverTime, breadcrumbs: undefined };
  }

  const breadcrumbs: { id: string; title: string }[] = [];
  const ownedPagesForBreadcrumbs = userId
    ? await getUserOwnedPageIds(userId)
    : new Set<string>();

  let targetPageNode: any = pageNode;
  if (!targetPageNode && !isRoot && isValidObjectId(nodeId)) {
    const ownedPageObjIds = [...ownedPagesForBreadcrumbs]
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    targetPageNode = await Node.findOne({
      pI: { $in: ownedPageObjIds },
      $or: [{ "exData.url": nodeId }, { "exData.url": `/desk/${nodeId}` }],
    })
      .select("_id t pI")
      .lean();
  }

  if (targetPageNode && !isRoot) {
    breadcrumbs.unshift({
      id: targetPageNode._id.toString(),
      title: targetPageNode.t || targetPageNode.title || "",
    });

    const firstParentId = targetPageNode.pI;
    if (firstParentId && isValidObjectId(firstParentId.toString())) {
      const collectionName = Node.collection?.name || "nodes";
      const aggResult = await Node.aggregate([
        {
          $match: {
            _id: new mongoose.Types.ObjectId(firstParentId.toString()),
          },
        },
        {
          $graphLookup: {
            from: collectionName,
            startWith: "$pI",
            connectFromField: "pI",
            connectToField: "_id",
            as: "ancestors",
            maxDepth: 19,
          },
        },
        {
          $project: {
            _id: 1,
            t: 1,
            pI: 1,
            "ancestors._id": 1,
            "ancestors.t": 1,
            "ancestors.pI": 1,
          },
        },
      ]);

      const firstDoc = aggResult[0];
      if (firstDoc) {
        const ancestorsMap = new Map<string, any>();
        ancestorsMap.set(firstDoc._id.toString(), firstDoc);
        for (const anc of firstDoc.ancestors || []) {
          ancestorsMap.set(anc._id.toString(), anc);
        }

        let currentParentId: any = firstParentId;
        const visited = new Set<string>([targetPageNode._id.toString()]);
        let depth = 0;

        while (
          currentParentId &&
          isValidObjectId(currentParentId.toString()) &&
          depth < 20
        ) {
          depth++;
          const parentIdStr = currentParentId.toString();
          if (visited.has(parentIdStr)) break;
          visited.add(parentIdStr);

          if (!ownedPagesForBreadcrumbs.has(parentIdStr)) break;
          const parentNode = ancestorsMap.get(parentIdStr);
          if (!parentNode) break;

          const rawTitle = parentNode.t || parentNode.title || "";
          const cleanTitle = rawTitle.replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();
          const isHomeDesk =
            cleanTitle === "главная" ||
            cleanTitle === "главная страница" ||
            cleanTitle === "home";

          if (!isHomeDesk) {
            breadcrumbs.unshift({
              id: parentNode._id.toString(),
              title: rawTitle,
            });
          }

          currentParentId = parentNode.pI;
        }
      }
    }
  }

  return { nodes, pageNode, serverTime, breadcrumbs };
}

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

export async function findQuickTargets(
  marker: string = ">>",
  pageId?: string,
  userId?: string,
): Promise<QuickTargetItem[]> {
  const safeMarker = String(marker || ">>").slice(0, 64);
  const escapedMarker = safeMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const query: any = {
    t: { $regex: escapedMarker },
    inTrash: { $ne: true },
  };

  if (pageId) {
    if (pageId === "root") {
      query.pI = null;
    } else if (isValidObjectId(pageId)) {
      query.pI = new mongoose.Types.ObjectId(pageId);
    }
  } else if (userId && isValidObjectId(userId)) {
    const ownedPages = await getUserOwnedPageIds(userId);
    const ownedObjIds = [...ownedPages]
      .filter(isValidObjectId)
      .map((id) => new mongoose.Types.ObjectId(id));
    query.$or = [
      { pI: { $in: ownedObjIds } },
      { pI: null, UI: new mongoose.Types.ObjectId(userId) },
    ];
  }

  const nodes = await Node.find(query).select("_id t pI s L").lean();

  return nodes.map((n) => {
    const rawTitle = n.t || "";
    const cleanTitle = rawTitle.replace(safeMarker, "").trim();
    const parentLID = (n.s || 0) & 0x1ffff;
    return {
      _id: n._id,
      title: rawTitle,
      cleanTitle: cleanTitle || rawTitle,
      parentLID,
      pageId: n.pI ? n.pI.toString() : "root",
    };
  });
}

export async function createQuickNode(input: QuickAddNodeInput) {
  const {
    rawText,
    customParentTitle,
    customPageId,
    customParentLID,
    customTab,
    customIndex,
    customUserId,
    customS,
  } = input;

  const cleanText = String(rawText || "").trim();
  if (!cleanText) {
    throw new Error("Текст ноды не может быть пустым");
  }

  const resolvedUserId = (customUserId && isValidObjectId(String(customUserId)))
    ? String(customUserId)
    : process.env.ADMIN_USER_ID;

  let targetPageId = customPageId;
  if (!targetPageId && resolvedUserId && isValidObjectId(resolvedUserId)) {
    const userDoc = await User.findById(resolvedUserId).select("settings.homeId").lean();
    targetPageId = userDoc?.settings?.homeId || "root";
  }
  if (!targetPageId) targetPageId = "root";

  let targetParentLID =
    typeof customParentLID === "number" && !isNaN(customParentLID)
      ? customParentLID
      : undefined;
  const targetTab =
    typeof customTab === "number" && !isNaN(customTab)
      ? Math.max(0, Math.min(7, customTab))
      : 1;

  // Поиск родителя по названию
  if (typeof customParentTitle === "string" && customParentTitle.trim() && targetParentLID === undefined) {
    const cleanParentSearch = customParentTitle.trim();
    const escaped = cleanParentSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const parentFilter: any = {
      t: { $regex: escaped, $options: "i" },
      inTrash: { $ne: true },
    };
    if (targetPageId !== "root" && isValidObjectId(targetPageId)) {
      parentFilter.pI = new mongoose.Types.ObjectId(targetPageId);
    } else if (targetPageId === "root") {
      parentFilter.pI = null;
    }
    const parentNode = await Node.findOne(parentFilter);
    if (parentNode) {
      targetPageId = parentNode.pI ? parentNode.pI.toString() : "root";
      let pLID = extractLIDFromS(parentNode.s);
      if (!pLID) {
        const pageNodesForLID = await Node.find({
          pI: parentNode.pI ?? null,
          inTrash: { $ne: true },
        })
          .select("s")
          .lean();
        let maxLID = 0;
        for (const n of pageNodesForLID) {
          const curLID = extractLIDFromS(n.s);
          if (curLID > maxLID) maxLID = curLID;
        }
        pLID = Math.min(131071, maxLID + 1);
        parentNode.s = patchLIDInS(parentNode.s, pLID);
        await parentNode.save();
      }
      targetParentLID = pLID;
    }
  }

  const isRoot = !targetPageId || targetPageId === "root";
  const pageFilter = isRoot ? null : new mongoose.Types.ObjectId(targetPageId);

  let targetUserId: any = isRoot ? resolvedUserId : undefined;

  // Ищем детей целевого родителя, чтобы вычислить следующий index
  const pageNodes = await Node.find({
    pI: pageFilter as any,
    inTrash: { $ne: true },
  })
    .select("L")
    .lean();

  let maxChildIndex = -1;
  for (const n of pageNodes) {
    if (typeof n.L === "number") {
      const { parentLID: pLID, index: cIdx } = unpackL(n.L);
      if (pLID === targetParentLID) {
        if (cIdx > maxChildIndex) maxChildIndex = cIdx;
      }
    }
  }

  const finalIndex =
    typeof customIndex === "number" && !isNaN(customIndex)
      ? customIndex
      : maxChildIndex !== -1
        ? maxChildIndex + 1
        : 0;

  const newL = packL(targetTab, finalIndex, targetParentLID);

  const nodeData: Record<string, any> = {
    t: cleanText,
    T: 1, // TEXT_EDIT
    pI: pageFilter,
    L: newL,
    lU: new Date(),
  };

  if (typeof customS === "number" && !isNaN(customS)) {
    nodeData.s = customS >>> 0;
  }

  if (targetUserId && isValidObjectId(targetUserId)) {
    nodeData.UI = new mongoose.Types.ObjectId(targetUserId);
  }

  const newNode = new Node(nodeData);
  await newNode.save();

  if (!isRoot && isValidObjectId(targetPageId)) {
    await syncPageOutSnapshot(targetPageId);
  }

  return {
    _id: newNode._id,
    title: newNode.t,
    type: newNode.T,
    L: newL,
    parentLID: targetParentLID,
    tab: targetTab,
    index: finalIndex,
    pageId: targetPageId,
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
