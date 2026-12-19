import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { Node } from "../models/Node";
import { DeskChange } from "../models/DeskChange";
import {
  mergePackedS,
  extractLIDFromS,
  patchLIDInS,
  S_BITMASKS,
  unpackL,
  packL,
  unpackP,
  packP,
  extractMainNodeLIDFromA,
  patchMainNodeLIDInA,
} from "../../../shared/types/INodeDB";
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
import {
  getNodesAndPageByNodeId,
  getDeskManifest,
  getPlanSubtreeNodes,
} from "./nodeRead.service";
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
  getDeskManifest,
  getPlanSubtreeNodes,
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
  "L",
  "s",
  "A",
  "P",
  "c",
  "exData",
  "f",
  "D",
  "K",
  "deadline",
  "dayCount",
  "planY",
  "planReroute",
  "i",
  "o",
]);

const DIRTY_GROUP_FIELDS: Record<string, readonly string[]> = {
  text: ["t"],
  pos: ["x", "y"],
  structure: ["L", "f", "A", "c", "pI", "T"],
  flags: ["s", "D", "P", "i", "o", "inTrash"],
  styles: ["exData"],
  sFlags: ["s"],
  repeat: ["D"],
  pageSettings: ["P"],
  io: ["i", "o"],
  links: ["K"],
  deadline: ["deadline", "dayCount"],
  plan: ["planY", "planReroute"],
};

const EXISTING_NODE_SELECT =
  "_id pI UI T inTrash v t x y L f s A P D K c i o exData deadline dayCount planY planReroute lU lastOpId";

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
  f?: number[] | null;
  s?: number;
  A?: number;
  P?: number;
  D?: number;
  K?: unknown;
  deadline?: string | null;
  dayCount?: number | null;
  planY?: number | null;
  planReroute?: boolean | null;
  c?: mongoose.Types.ObjectId | null;
  i?: unknown;
  o?: unknown;
  exData?: unknown;
  lU?: Date | string | null;
  lastOpId?: string | null;
  [key: string]: unknown;
}

export interface BulkSaveResult {
  ids: (string | undefined)[];
  versions: Record<string, number>;
  serverTime: Date;
  affectedPageIds: string[];
  movedOutIdsByDesk: Map<string, string[]>;
  rejectedDeletedIds: string[];
  mergedNodes?: Record<string, any>[];
  reassignedLIDs?: Record<string, number>;
}

export async function bulkSaveNodes(
  nodes: Array<Record<string, unknown>>,
  userId?: string,
): Promise<BulkSaveResult> {
  if (!nodes || nodes.length === 0) {
    return {
      ids: [],
      versions: {} as Record<string, number>,
      serverTime: new Date(),
      affectedPageIds: [] as string[],
      movedOutIdsByDesk: new Map<string, string[]>(),
      rejectedDeletedIds: [] as string[],
    };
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
          .select(EXISTING_NODE_SELECT)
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
      const canAccess = await canUserAccessPage(
        String(doc.pI),
        userId,
        "write",
      );
      if (canAccess) {
        allowedPageIds.add(String(doc.pI));
        return true;
      }
      return false;
    }
    if (
      Boolean(doc.UI && String(doc.UI) === userId) ||
      allowedPageIds.has(String(doc._id))
    ) {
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
    const idStr =
      node._id && isValidObjectId(String(node._id))
        ? String(node._id)
        : undefined;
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
    if (
      idStr &&
      targetAllowed &&
      (!existingDoc || (await isExistingDocOwned(existingDoc)))
    ) {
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
    const missingCloneDocs = await Node.find({
      _id: { $in: missingCloneObjIds },
    })
      .select("_id pI UI")
      .lean<NodeOwnershipFields[]>();
    for (const doc of missingCloneDocs) {
      cloneSourceDocsMap.set(String(doc._id), doc);
    }
  }

  const validNodeIndexes: number[] = [];
  const expectedVersionByOrigIdx = new Map<number, number>();
  const effectiveDeskByOrigIdx = new Map<number, string>();
  const rejectedDeletedIds: string[] = [];
  const mergedNodeIds = new Set<string>();
  const mergedDocsById = new Map<string, Record<string, any>>();

  const candidateDesks = new Set<string>();
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const rawPI = node.pI ?? node.pageId;
    if (rawPI && rawPI !== "root" && isValidObjectId(String(rawPI))) {
      candidateDesks.add(String(rawPI));
    } else {
      candidateDesks.add("root");
    }
  }

  const usedLIDToIdByDesk = new Map<string, Map<number, string>>();
  const maxLIDByDesk = new Map<string, number>();

  const loadDeskLIDState = async (desks: Iterable<string>) => {
    for (const desk of desks) {
      const filter =
        desk === "root"
          ? { pI: null, UI: userObjectId, inTrash: { $ne: true } }
          : { pI: new mongoose.Types.ObjectId(desk), inTrash: { $ne: true } };
      const deskDocs =
        (await Node.find(filter)
          .select("_id s")
          .lean<{ _id: mongoose.Types.ObjectId; s?: number | null }[]>()) ||
        [];
      const usedMap = new Map<number, string>();
      let maxLID = 0;
      if (Array.isArray(deskDocs)) {
        for (const d of deskDocs) {
          const lid = extractLIDFromS(d.s);
          if (lid && lid > 0) {
            usedMap.set(lid, String(d._id));
            if (lid > maxLID) maxLID = lid;
          }
        }
      }
      usedLIDToIdByDesk.set(desk, usedMap);
      maxLIDByDesk.set(desk, maxLID);
    }
  };

  await loadDeskLIDState(candidateDesks);

  const reassignedLIDs: Record<string, number> = {};
  const batchRemapByDesk = new Map<string, Map<number, number>>();

  const buildOperationsForIndexes = async (
    targetIndexes: number[],
    attemptOpId: string,
  ) => {
    const ops: mongoose.AnyBulkWriteOperation<LeanExistingNode>[] = [];
    const opOrigIndexes: number[] = [];
    const pendingMergedMeta: Array<{
      idStr: string;
      existingDoc: LeanExistingNode | undefined;
      nextV: number;
      opIdx: number;
    }> = [];
    let existingOpsCount = 0;

    for (const index of targetIndexes) {
      const node = nodes[index];
      if (!node || typeof node !== "object") continue;
      const {
        _id,
        UI: _ignoredUI,
        userId: _ignoredUserId,
        ...updateData
      } = node;
      const idStr =
        _id && isValidObjectId(String(_id)) ? String(_id) : undefined;
      const existingDoc = idStr ? existingMap.get(idStr) : undefined;

      // Защита от воскрешения удалённых нод
      const isRestoring = Boolean(node.restore || updateData.restore);
      if (existingDoc && existingDoc.inTrash === true) {
        if (!isRestoring) {
          if (idStr) rejectedDeletedIds.push(idStr);
          continue;
        }
      }

      if (existingDoc && !(await isExistingDocOwned(existingDoc))) {
        continue;
      }

      const dirtyGroups =
        existingDoc && !isRestoring && Array.isArray(node.dirtyFields)
          ? new Set<string>(
              node.dirtyFields.filter(
                (g: unknown): g is string => typeof g === "string",
              ),
            )
          : null;

      if (existingDoc && !isRestoring && dirtyGroups && dirtyGroups.size === 0) {
        if (idStr) {
          const currentV = typeof existingDoc.v === "number" ? existingDoc.v : 1;
          versions[idStr] = currentV;
          upsertedByOriginalIndex.set(index, idStr);
        }
        continue;
      }

      const allowedDirtyFields = dirtyGroups
        ? new Set<string>(
            Array.from(dirtyGroups).flatMap(
              (group) => DIRTY_GROUP_FIELDS[group] ?? [],
            ),
          )
        : null;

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
        if (allowedDirtyFields && !allowedDirtyFields.has(key)) continue;
        if (value === null) {
          unsetFields[key] = "";
        } else {
          setFields[key] = value;
        }
      }

      if (setFields.x !== undefined && setFields.x !== null)
        setFields.x = Number(setFields.x);
      if (setFields.y !== undefined && setFields.y !== null)
        setFields.y = Number(setFields.y);
      if (setFields.planY !== undefined && setFields.planY !== null)
        setFields.planY = Number(setFields.planY);
      if (setFields.T !== undefined && setFields.T !== null)
        setFields.T = Number(setFields.T);

      if (!allowedDirtyFields || allowedDirtyFields.has("pI")) {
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

      if (
        !allowedDirtyFields ||
        allowedDirtyFields.has("pI") ||
        allowedDirtyFields.has("T")
      ) {
        if (isRootNode || effectiveType === 4) {
          setFields.UI = userObjectId;
          delete unsetFields.UI;
        } else {
          if (existingDoc?.UI) {
            unsetFields.UI = "";
          }
          delete setFields.UI;
        }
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
      const baseV =
        (node.baseV as number | undefined) ?? (node.v as number | undefined);
      const existingV = typeof existingDoc?.v === "number" ? existingDoc.v : 1;
      if (existingDoc && typeof baseV === "number" && baseV < existingV) {
        if (idStr) {
          mergedNodeIds.add(idStr);
        }

        if (dirtyGroups && dirtyGroups.size > 0) {
          if (!dirtyGroups.has("structure")) {
            delete setFields.UI;
            delete unsetFields.UI;
          }
          if (
            (dirtyGroups.has("sFlags") || dirtyGroups.has("flags")) &&
            typeof node.baseS === "number"
          ) {
            const mergedS = mergePackedS(
              existingDoc.s,
              (setFields["s"] as number | null | undefined) ?? null,
              node.baseS,
            );
            if (mergedS === null) {
              delete setFields["s"];
              unsetFields["s"] = "";
            } else {
              setFields["s"] = mergedS;
              delete unsetFields["s"];
            }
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
          if (typeof node.baseS === "number") {
            const mergedS = mergePackedS(
              existingDoc.s,
              (setFields["s"] as number | null | undefined) ?? null,
              node.baseS,
            );
            if (mergedS === null) {
              delete setFields["s"];
              unsetFields["s"] = "";
            } else {
              setFields["s"] = mergedS;
              delete unsetFields["s"];
            }
          }
        }
      }

      if (setFields["s"] !== undefined && setFields["s"] !== null) {
        const incomingLID = extractLIDFromS(setFields["s"]);
        if (incomingLID && incomingLID > 0) {
          let usedMap = usedLIDToIdByDesk.get(resolvedDesk);
          if (!usedMap) {
            usedMap = new Map<number, string>();
            usedLIDToIdByDesk.set(resolvedDesk, usedMap);
          }
          let maxLID = maxLIDByDesk.get(resolvedDesk) ?? 0;
          const currentOccupant = usedMap.get(incomingLID);
          if (currentOccupant && currentOccupant !== idStr) {
            let newLID = Math.max(1, maxLID + 1);
            while (newLID <= S_BITMASKS.LID_MASK && usedMap.has(newLID)) {
              newLID++;
            }
            if (newLID > S_BITMASKS.LID_MASK) {
              newLID = 1;
              while (newLID <= S_BITMASKS.LID_MASK && usedMap.has(newLID)) {
                newLID++;
              }
            }
            setFields["s"] = patchLIDInS(setFields["s"], newLID);
            usedMap.set(newLID, idStr ?? "");
            if (newLID > maxLID) maxLID = newLID;
            maxLIDByDesk.set(resolvedDesk, maxLID);
            if (idStr) {
              reassignedLIDs[idStr] = newLID;
            }
            let deskRemap = batchRemapByDesk.get(resolvedDesk);
            if (!deskRemap) {
              deskRemap = new Map<number, number>();
              batchRemapByDesk.set(resolvedDesk, deskRemap);
            }
            deskRemap.set(incomingLID, newLID);
          } else {
            if (idStr) usedMap.set(incomingLID, idStr);
            if (incomingLID > maxLID) {
              maxLIDByDesk.set(resolvedDesk, incomingLID);
            }
          }
        }
      }

      if (isRestoring) {
        unsetFields["inTrash"] = "";
        delete setFields["inTrash"];
      }

      delete setFields.v;
      delete setFields.baseV;
      delete setFields.baseS;
      delete setFields.restore;
      delete unsetFields.v;
      delete unsetFields.baseV;
      delete unsetFields.baseS;
      delete unsetFields.restore;

      if (isRestoring) {
        unsetFields["inTrash"] = "";
        delete setFields["inTrash"];
      }

      for (const key of Object.keys(setFields)) {
        delete unsetFields[key];
      }
      setFields.lastOpId = attemptOpId;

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

      let filter: Record<string, unknown>;
      let upsert = false;
      if (existingDoc && idStr) {
        existingOpsCount++;
        upsert = false;
        if (typeof existingDoc.v === "number") {
          filter = {
            _id: new mongoose.Types.ObjectId(idStr),
            v: existingDoc.v,
          };
        } else {
          filter = {
            _id: new mongoose.Types.ObjectId(idStr),
            $or: [{ v: { $exists: false } }, { v: null }],
          };
        }
      } else {
        upsert = true;
        filter = {
          _id: idStr
            ? new mongoose.Types.ObjectId(idStr)
            : new mongoose.Types.ObjectId(),
        };
      }

      const nextV =
        existingDoc && typeof existingDoc.v === "number"
          ? existingDoc.v + 1
          : 1;
      expectedVersionByOrigIdx.set(index, nextV);

      if (idStr && mergedNodeIds.has(idStr)) {
        pendingMergedMeta.push({
          idStr,
          existingDoc,
          nextV,
          opIdx: ops.length,
        });
      }

      opOrigIndexes.push(index);
      ops.push({
        updateOne: {
          filter,
          update,
          upsert,
        },
      });
    }

    if (batchRemapByDesk.size > 0) {
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const origIdx = opOrigIndexes[i];
        if (origIdx === undefined) continue;
        const desk = effectiveDeskByOrigIdx.get(origIdx) ?? "root";
        const remap = batchRemapByDesk.get(desk);
        const rawNodeId = nodes[origIdx]?._id;
        const nodeIdStr =
          rawNodeId && isValidObjectId(String(rawNodeId))
            ? String(rawNodeId)
            : undefined;
        const ownDeskRemap = nodeIdStr
          ? batchRemapByDesk.get(nodeIdStr)
          : undefined;
        const hasDeskRemap = Boolean(remap && remap.size > 0);
        const hasOwnDeskRemap = Boolean(ownDeskRemap && ownDeskRemap.size > 0);
        if (!hasDeskRemap && !hasOwnDeskRemap) continue;

        const update = (op as any)?.updateOne?.update;
        if (!update || !update.$set) continue;

        if (remap && remap.size > 0) {
          const rawL = update.$set["L"];
          if (rawL !== undefined && rawL !== null) {
            const unpacked = unpackL(rawL);
            if (unpacked.parentLID && remap.has(unpacked.parentLID)) {
              const newParentLID = remap.get(unpacked.parentLID);
              update.$set["L"] = packL(
                unpacked.tab,
                unpacked.index,
                newParentLID,
              );
            }
          }

          const rawF = update.$set["f"];
          if (Array.isArray(rawF)) {
            update.$set["f"] = rawF.map(
              (pLid: number) => remap.get(pLid) ?? pLid,
            );
          }

          const rawA = update.$set["A"];
          if (rawA !== undefined && rawA !== null) {
            const mainLID = extractMainNodeLIDFromA(rawA);
            if (mainLID && remap.has(mainLID)) {
              const newMainLID = remap.get(mainLID);
              update.$set["A"] = patchMainNodeLIDInA(rawA, newMainLID);
            }
          }

          const rawK = update.$set["K"];
          if (Array.isArray(rawK)) {
            update.$set["K"] = rawK.map((link: any) => {
              if (
                link &&
                typeof link === "object" &&
                !link.tId &&
                typeof link.t === "number" &&
                remap.has(link.t)
              ) {
                return { ...link, t: remap.get(link.t) };
              }
              return link;
            });
          }
        }

        if (ownDeskRemap && ownDeskRemap.size > 0) {
          const rawP = update.$set["P"];
          if (rawP !== undefined && rawP !== null) {
            const unpackedP = unpackP(rawP);
            if (
              unpackedP.selectedOutLID &&
              ownDeskRemap.has(unpackedP.selectedOutLID)
            ) {
              const newSelectedOutLID = ownDeskRemap.get(
                unpackedP.selectedOutLID,
              );
              const packedP = packP(newSelectedOutLID, unpackedP.outLimit);
              if (packedP !== null) {
                update.$set["P"] = packedP;
              } else {
                delete update.$set["P"];
                if (!update.$unset) update.$unset = {};
                update.$unset["P"] = "";
              }
            }
          }
        }
      }
    }

    for (const meta of pendingMergedMeta) {
      const update = (ops[meta.opIdx] as any)?.updateOne?.update as
        | { $set?: Record<string, any>; $unset?: Record<string, string> }
        | undefined;
      const finalSet = update?.$set ?? {};
      const finalUnset = update?.$unset ?? {};
      const mergedDoc: Record<string, any> = {
        ...meta.existingDoc,
        ...finalSet,
        _id: meta.idStr,
        v: meta.nextV,
        lU: now,
      };
      for (const key of Object.keys(finalUnset)) {
        delete mergedDoc[key];
      }
      delete mergedDoc.UI;
      delete mergedDoc.__v;
      delete mergedDoc.lastOpId;
      mergedDocsById.set(meta.idStr, mergedDoc);
    }

    return { ops, opOrigIndexes, existingOpsCount };
  };

  const upsertedByOriginalIndex = new Map<number, string>();
  const versions: Record<string, number> = {};
  let currentTargetIndexes = Array.from(nodes.keys());
  let lastCasError: unknown = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const attemptOpId = randomUUID();
    const { ops, opOrigIndexes, existingOpsCount } =
      await buildOperationsForIndexes(currentTargetIndexes, attemptOpId);

    if (ops.length === 0) {
      break;
    }

    let bulkResult: any = null;
    let hasConflict = false;

    try {
      bulkResult = await Node.bulkWrite(ops, { ordered: false });
      if (
        typeof bulkResult?.matchedCount === "number" &&
        bulkResult.matchedCount < existingOpsCount
      ) {
        hasConflict = true;
      }
    } catch (err: any) {
      const isDupKey =
        err?.code === 11000 ||
        err?.writeErrors?.some((we: any) => we.code === 11000);
      if (isDupKey) {
        hasConflict = true;
        lastCasError = err;
      } else {
        throw err;
      }
    }

    if (!hasConflict) {
      opOrigIndexes.forEach((origIdx, opIdx) => {
        validNodeIndexes.push(origIdx);
        const upsertedId = (
          bulkResult?.upsertedIds as Record<number, mongoose.Types.ObjectId>
        )?.[opIdx];
        const resolvedId = upsertedId
          ? upsertedId.toString()
          : (nodes[origIdx]?._id as string | undefined);
        upsertedByOriginalIndex.set(origIdx, String(resolvedId));
        const nextV = expectedVersionByOrigIdx.get(origIdx);
        if (resolvedId && nextV !== undefined) {
          versions[String(resolvedId)] = nextV;
        }
      });
      break;
    }

    if (attempt === 3) {
      const conflictErr = new Error(
        "Конфликт параллельного сохранения нод (CAS исчерпал попытки)",
      ) as Error & { status?: number; statusCode?: number };
      conflictErr.status = 409;
      conflictErr.statusCode = 409;
      throw lastCasError || conflictErr;
    }

    const candidateIds = opOrigIndexes
      .map((idx) => nodes[idx]?._id)
      .filter(
        (id): id is string => typeof id === "string" && isValidObjectId(id),
      )
      .map((id) => new mongoose.Types.ObjectId(id));

    const freshDocs: LeanExistingNode[] =
      candidateIds.length > 0
        ? await Node.find({ _id: { $in: candidateIds } })
            .select(EXISTING_NODE_SELECT)
            .lean<LeanExistingNode[]>()
        : [];

    const freshMap = new Map<string, LeanExistingNode>(
      freshDocs.map((d) => [String(d._id), d]),
    );

    const retryIndexes: number[] = [];

    opOrigIndexes.forEach((origIdx, opIdx) => {
      const node = nodes[origIdx];
      const idStr = node?._id ? String(node._id) : undefined;
      const expectedV = expectedVersionByOrigIdx.get(origIdx);
      const freshDoc = idStr ? freshMap.get(idStr) : undefined;
      const hadExistingDoc = idStr ? existingMap.has(idStr) : false;

      let isWritten = false;
      if (!hadExistingDoc) {
        // Новая нода (upsert): успешна, если есть в upsertedIds
        isWritten = Boolean(
          bulkResult?.upsertedIds &&
          (bulkResult.upsertedIds as Record<number, unknown>)[opIdx],
        );
      } else {
        const zeroMatched =
          typeof bulkResult?.matchedCount === "number" &&
          bulkResult.matchedCount === 0;
        if (!zeroMatched && freshDoc && freshDoc.lastOpId === attemptOpId) {
          isWritten = true;
        }
      }

      if (isWritten) {
        validNodeIndexes.push(origIdx);
        const upsertedId = (
          bulkResult?.upsertedIds as Record<number, mongoose.Types.ObjectId>
        )?.[opIdx];
        const resolvedId = upsertedId ? upsertedId.toString() : idStr;
        upsertedByOriginalIndex.set(origIdx, String(resolvedId));
        if (resolvedId && expectedV !== undefined) {
          versions[String(resolvedId)] = expectedV;
        }
        if (idStr && freshDoc) {
          existingMap.set(idStr, freshDoc);
        }
      } else {
        if (idStr && freshDoc) {
          existingMap.set(idStr, freshDoc);
        }
        retryIndexes.push(origIdx);
      }
    });

    currentTargetIndexes = retryIndexes;
    if (currentTargetIndexes.length === 0) {
      break;
    }

    const retryDesks = new Set<string>();
    for (const idx of currentTargetIndexes) {
      retryDesks.add(effectiveDeskByOrigIdx.get(idx) ?? "root");
    }
    await loadDeskLIDState(retryDesks);
  }

  if (
    validNodeIndexes.length === 0 &&
    Object.keys(versions).length === 0 &&
    rejectedDeletedIds.length === 0 &&
    nodes.length > 0
  ) {
    return {
      ids: [],
      versions: {} as Record<string, number>,
      serverTime: now,
      affectedPageIds: [],
      movedOutIdsByDesk: new Map<string, string[]>(),
      rejectedDeletedIds: Array.from(new Set(rejectedDeletedIds)),
      reassignedLIDs: {},
    };
  }

  const ids = nodes.map(
    (node: Record<string, unknown>, idx: number) =>
      upsertedByOriginalIndex.get(idx) ?? (node._id as string | undefined),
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

  if (validNodeIndexes.length > 0 && allSavedIds.length > 0) {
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

  if (movedOutIdsByDesk.size > 0 && userId) {
    const changes: Array<{
      deskId: string;
      nodeId: mongoose.Types.ObjectId;
      op: "move_out";
      at: Date;
    }> = [];
    for (const [desk, movedIds] of movedOutIdsByDesk.entries()) {
      const scopedDeskKey = desk === "root" ? `root:${userId}` : desk;
      for (const mId of movedIds) {
        if (isValidObjectId(mId)) {
          changes.push({
            deskId: scopedDeskKey,
            nodeId: new mongoose.Types.ObjectId(mId),
            op: "move_out",
            at: now,
          });
        }
      }
    }
    if (changes.length > 0) {
      try {
        await DeskChange.insertMany(changes, { ordered: false });
      } catch {}
    }
  }

  const mergedNodes = Array.from(mergedDocsById.values());

  return {
    ids,
    versions,
    serverTime: now,
    affectedPageIds: Array.from(affectedPageIds),
    movedOutIdsByDesk,
    rejectedDeletedIds: Array.from(new Set(rejectedDeletedIds)),
    ...(mergedNodes.length > 0 ? { mergedNodes } : {}),
    ...(Object.keys(reassignedLIDs).length > 0 ? { reassignedLIDs } : {}),
  };
}

export async function cascadeTouchAffectedPages(
  initialPageIds: Iterable<string>,
  nodeIds: (string | mongoose.Types.ObjectId)[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const affectedPages = new Set<string>(initialPageIds);
  const validObjIds = nodeIds
    .map((id) =>
      typeof id === "string"
        ? isValidObjectId(id)
          ? new mongoose.Types.ObjectId(id)
          : null
        : id,
    )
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
    { $set: { inTrash: true, lU: now }, $inc: { v: 1 } },
    { returnDocument: "after" },
  ).lean();

  const deskId =
    deleted?.pI && isValidObjectId(String(deleted.pI))
      ? String(deleted.pI)
      : "root";
  const scopedDesk = deskId === "root" ? `root:${userId}` : deskId;
  try {
    await Node.updateMany(
      { c: new mongoose.Types.ObjectId(id) },
      { $set: { lU: now } },
    );
    await DeskChange.create({
      deskId: scopedDesk,
      nodeId: new mongoose.Types.ObjectId(id),
      op: "delete",
      at: now,
    });
  } catch {}
  await cascadeTouchAffectedPages([deskId], [id], now);

  return deleted;
}

export async function deleteNodesByIds(ids: string[], userId?: string) {
  if (!userId || !isValidObjectId(userId)) {
    return { deletedCount: 0, allowedIds: [], affectedPageIds: [], serverTime: new Date() };
  }
  const objectIds = ids
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (objectIds.length === 0) {
    return { deletedCount: 0, allowedIds: [], affectedPageIds: [], serverTime: new Date() };
  }

  const ownedPages = await getUserOwnedPageIds(userId);
  const docs = await Node.find({ _id: { $in: objectIds } })
    .select("_id pI UI T")
    .lean();

  const allowedIds: mongoose.Types.ObjectId[] = [];
  const initialDeskIds = new Set<string>();
  const deskByNodeId = new Map<string, string>();

  for (const doc of docs) {
    const isOwned = await isNodeOwnedByUser(doc, userId, ownedPages);
    if (isOwned) {
      allowedIds.push(doc._id);
      const nodeDesk =
        doc.pI && isValidObjectId(String(doc.pI)) ? String(doc.pI) : "root";
      initialDeskIds.add(nodeDesk);
      deskByNodeId.set(String(doc._id), nodeDesk);
    }
  }

  if (allowedIds.length === 0) {
    return { deletedCount: 0, allowedIds: [], affectedPageIds: [], serverTime: new Date() };
  }

  const now = new Date();
  const res = await Node.updateMany(
    { _id: { $in: allowedIds } },
    { $set: { inTrash: true, lU: now }, $inc: { v: 1 } },
  );

  try {
    await Node.updateMany(
      { c: { $in: allowedIds } },
      { $set: { lU: now } },
    );
    const changes = allowedIds.map((objId) => {
      const desk = deskByNodeId.get(String(objId)) ?? "root";
      const scopedDeskKey = desk === "root" ? `root:${userId}` : desk;
      return {
        deskId: scopedDeskKey,
        nodeId: objId,
        op: "delete" as const,
        at: now,
      };
    });
    await DeskChange.insertMany(changes, { ordered: false });
  } catch {}

  const affectedPages = await cascadeTouchAffectedPages(
    initialDeskIds,
    allowedIds,
    now,
  );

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
