import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { Node } from "../models/Node";
import {
  mergePackedS,
  extractLIDFromS,
  patchLIDInS,
} from "../../../shared/types/INodeDB";
import {
  createDeskLIDAllocator,
  allocateDeskSeq,
  allocateDeskSeqs,
  remapNodeReferencesInFields,
  buildVersionedUpdate,
  recordDeskChanges,
  touchClonesLU,
  cascadeTouchAffectedPages,
  type DeskChangeEntry,
} from "./nodeMutation.helper";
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
import { runInTransaction, sessionArgs, sessionOptions } from "../utils/mongoTransaction";
import {
  findQuickTargets,
  createQuickNode,
  type QuickAddNodeInput,
  type QuickTargetItem,
} from "./nodeQuickAdd.service";
import { mergeText3Way } from "./textMerge3Way";
import { maybeSaveNodeRevision, type SaveRevisionInput } from "./nodeRevision.service";
import {
  splitNodeTextForStorage,
  upsertNodeBody,
  getNodeBodiesMap,
  deleteNodeBodiesByNodeIds,
} from "./nodeBody.service";

export {
  syncPageOutSnapshot,
  invalidatePageOutCache,
  touchPagesForOutDelta,
  buildPagesOutProjections,
  cascadeTouchAffectedPages,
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
  "hasBody",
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
  text: ["t", "hasBody"],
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
  "_id pI UI T inTrash v t hasBody x y L f s A P D K c i o exData deadline dayCount planY planReroute lU lastOpId";

interface LeanExistingNode {
  _id: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  T?: number;
  inTrash?: boolean;
  v?: number;
  t?: string;
  hasBody?: boolean | null;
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
  const committedRevisions: SaveRevisionInput[] = [];
  const committedBodyUpserts: Array<{
    nodeId: string;
    userId: string;
    fullText: string;
  }> = [];
  const committedBodyDeletes: string[] = [];

  const bodyNodeIdsToPreload = Array.from(existingMap.values())
    .filter((doc) => Boolean(doc.hasBody))
    .map((doc) => doc._id);
  const existingBodyMap =
    bodyNodeIdsToPreload.length > 0
      ? await getNodeBodiesMap(bodyNodeIdsToPreload)
      : new Map<string, string>();

  const lidAllocator = createDeskLIDAllocator(userId);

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
    const pendingRevisionByOrigIdx = new Map<number, SaveRevisionInput>();
    const pendingBodyUpsertByOrigIdx = new Map<
      number,
      { userId: string; fullText: string }
    >();
    const pendingBodyDeleteByOrigIdx = new Set<number>();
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
          if (dirtyGroups.has("text") && node.baseT !== undefined) {
            const baseT = typeof node.baseT === "string" ? node.baseT : "";
            const serverT =
              (idStr && existingBodyMap.get(idStr)) ??
              (typeof existingDoc.t === "string" ? existingDoc.t : "");
            const clientT = typeof setFields.t === "string" ? setFields.t : "";
            const { merged } = mergeText3Way(baseT, serverT, clientT);
            setFields.t = merged;
            delete unsetFields.t;
          }
        } else {
          if (
            node?.t === undefined &&
            (node?.title as string | undefined) === undefined &&
            existingDoc.t !== undefined
          ) {
            setFields.t = existingDoc.t;
            if (existingDoc.hasBody) {
              setFields.hasBody = true;
            }
          } else if (node.baseT !== undefined) {
            const baseT = typeof node.baseT === "string" ? node.baseT : "";
            const serverT =
              (idStr && existingBodyMap.get(idStr)) ??
              (typeof existingDoc.t === "string" ? existingDoc.t : "");
            const clientT = typeof setFields.t === "string" ? setFields.t : "";
            const { merged } = mergeText3Way(baseT, serverT, clientT);
            setFields.t = merged;
            delete unsetFields.t;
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
          const existingLID = existingDoc
            ? extractLIDFromS(existingDoc.s)
            : 0;
          const isExistingUnchangedLID = Boolean(
            existingDoc && existingLID === incomingLID,
          );
          const { finalLID, reassignedFrom } = await lidAllocator.resolveLID(
            resolvedDesk,
            idStr,
            incomingLID,
            isExistingUnchangedLID,
          );
          if (reassignedFrom !== undefined) {
            setFields["s"] = patchLIDInS(setFields["s"], finalLID);
            if (idStr) {
              reassignedLIDs[idStr] = finalLID;
            }
            let deskRemap = batchRemapByDesk.get(resolvedDesk);
            if (!deskRemap) {
              deskRemap = new Map<number, number>();
              batchRemapByDesk.set(resolvedDesk, deskRemap);
            }
            deskRemap.set(reassignedFrom, finalLID);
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
      delete setFields.baseT;
      delete setFields.restore;
      delete unsetFields.v;
      delete unsetFields.baseV;
      delete unsetFields.baseS;
      delete unsetFields.baseT;
      delete unsetFields.restore;

      let fullTextForRevision: string | undefined;
      if (setFields.t !== undefined) {
        const incomingText = String(setFields.t);
        const isBlindPreviewResave =
          Boolean(existingDoc?.hasBody) &&
          Boolean(node.hasBody) &&
          !dirtyGroups?.has("text") &&
          incomingText === (existingDoc?.t ?? "");
        if (isBlindPreviewResave) {
          delete setFields.t;
          delete unsetFields.t;
          setFields.hasBody = true;
        } else {
          const split = splitNodeTextForStorage(incomingText);
          fullTextForRevision = split.fullText;
          if (split.shouldOffload) {
            setFields.t = split.previewText;
            setFields.hasBody = true;
            delete unsetFields.hasBody;
            pendingBodyUpsertByOrigIdx.set(index, {
              userId: String(existingDoc?.UI || userId),
              fullText: split.fullText,
            });
          } else {
            unsetFields.hasBody = "";
            delete setFields.hasBody;
            if (existingDoc?.hasBody) {
              pendingBodyDeleteByOrigIdx.add(index);
            }
          }
        }
      } else if (unsetFields.t !== undefined) {
        unsetFields.hasBody = "";
        delete setFields.hasBody;
        if (existingDoc?.hasBody) {
          pendingBodyDeleteByOrigIdx.add(index);
        }
      }

      if (existingDoc && idStr) {
        const hasTextUpdate =
          setFields.t !== undefined || unsetFields.t !== undefined;
        if (hasTextUpdate) {
          const prevText =
            existingBodyMap.get(idStr) ??
            (typeof existingDoc.t === "string" ? existingDoc.t : "");
          const nextText =
            fullTextForRevision ??
            (typeof setFields.t === "string" ? setFields.t : "");
          if (prevText !== nextText && prevText.trim().length > 0) {
            pendingRevisionByOrigIdx.set(index, {
              nodeId: idStr,
              userId: String(existingDoc.UI || userId),
              prevV: existingV,
              prevText,
              nextText,
              now,
            });
          }
        }
      }

      setFields.lastOpId = attemptOpId;

      const update = buildVersionedUpdate(setFields, unsetFields, now, {
        existingV: existingDoc?.v,
        hasExistingDoc: Boolean(existingDoc),
      });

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

        const extraUnset: Record<string, string> = update.$unset ?? {};
        remapNodeReferencesInFields(update.$set, extraUnset, remap, ownDeskRemap);
        if (!update.$unset && Object.keys(extraUnset).length > 0) {
          update.$unset = extraUnset;
        }
      }
    }

    if (ops.length > 0) {
      const desksToBump = new Set<string>();
      for (const origIdx of opOrigIndexes) {
        desksToBump.add(effectiveDeskByOrigIdx.get(origIdx) ?? "root");
      }
      const attemptSeqByDesk = await allocateDeskSeqs(desksToBump, userId);
      for (const [dId, dSeq] of attemptSeqByDesk.entries()) {
        deskSeqByDesk.set(dId, dSeq);
      }
      for (let i = 0; i < ops.length; i++) {
        const origIdx = opOrigIndexes[i];
        if (origIdx === undefined) continue;
        const desk = effectiveDeskByOrigIdx.get(origIdx) ?? "root";
        const seq = attemptSeqByDesk.get(desk);
        const update = (ops[i] as any)?.updateOne?.update;
        if (typeof seq === "number" && seq > 0 && update?.$set) {
          update.$set.seq = seq;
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

    return {
      ops,
      opOrigIndexes,
      existingOpsCount,
      pendingRevisionByOrigIdx,
      pendingBodyUpsertByOrigIdx,
      pendingBodyDeleteByOrigIdx,
    };
  };

  const upsertedByOriginalIndex = new Map<number, string>();
  const versions: Record<string, number> = {};
  const deskSeqByDesk = new Map<string, number>();
  let currentTargetIndexes = Array.from(nodes.keys());
  let lastCasError: unknown = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const attemptOpId = randomUUID();
    const {
      ops,
      opOrigIndexes,
      existingOpsCount,
      pendingRevisionByOrigIdx,
      pendingBodyUpsertByOrigIdx,
      pendingBodyDeleteByOrigIdx,
    } = await buildOperationsForIndexes(currentTargetIndexes, attemptOpId);

    if (ops.length === 0) {
      break;
    }

    let bulkResult: any = null;
    let hasConflict = false;

    try {
      bulkResult = await runInTransaction(async (txSession) => {
        return await Node.bulkWrite(ops, {
          ordered: false,
          ...sessionOptions(txSession),
        });
      });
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
        const revCandidate = pendingRevisionByOrigIdx.get(origIdx);
        if (revCandidate) {
          committedRevisions.push(revCandidate);
        }
        if (resolvedId) {
          const bodyUpsert = pendingBodyUpsertByOrigIdx.get(origIdx);
          if (bodyUpsert) {
            committedBodyUpserts.push({
              nodeId: String(resolvedId),
              userId: bodyUpsert.userId,
              fullText: bodyUpsert.fullText,
            });
          } else if (pendingBodyDeleteByOrigIdx.has(origIdx)) {
            committedBodyDeletes.push(String(resolvedId));
          }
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
        if (resolvedId) {
          const bodyUpsert = pendingBodyUpsertByOrigIdx.get(origIdx);
          if (bodyUpsert) {
            committedBodyUpserts.push({
              nodeId: String(resolvedId),
              userId: bodyUpsert.userId,
              fullText: bodyUpsert.fullText,
            });
          } else if (pendingBodyDeleteByOrigIdx.has(origIdx)) {
            committedBodyDeletes.push(String(resolvedId));
          }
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
    lidAllocator.invalidateDesks(retryDesks);
  }

  await lidAllocator.flushMaxLIDs();

  if (
    validNodeIndexes.length === 0 &&
    Object.keys(versions).length === 0 &&
    rejectedDeletedIds.length === 0 &&
    nodes.length > 0 &&
    committedBodyUpserts.length === 0 &&
    committedBodyDeletes.length === 0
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

  const finalAffectedPages = await runInTransaction(async (txSession) => {
    if (committedBodyUpserts.length > 0) {
      await Promise.all(
        committedBodyUpserts.map((entry) =>
          upsertNodeBody(entry.nodeId, entry.userId, entry.fullText, txSession),
        ),
      );
    }
    if (committedBodyDeletes.length > 0) {
      await deleteNodeBodiesByNodeIds(committedBodyDeletes, txSession);
    }

    if (validNodeIndexes.length > 0 && allSavedIds.length > 0) {
      await touchClonesLU(allSavedIds, now, txSession);
    }

    const touchedPages =
      affectedPageIds.size > 0 || allSavedIds.length > 0
        ? await cascadeTouchAffectedPages(
            affectedPageIds,
            allSavedIds,
            now,
            txSession,
          )
        : new Set<string>();

    if (movedOutIdsByDesk.size > 0 && userId) {
      const missingMovedDesks: string[] = [];
      for (const desk of movedOutIdsByDesk.keys()) {
        if (!deskSeqByDesk.has(desk)) {
          missingMovedDesks.push(desk);
        }
      }
      if (missingMovedDesks.length > 0) {
        const movedSeqs = await allocateDeskSeqs(
          missingMovedDesks,
          userId,
          txSession,
        );
        for (const [dId, dSeq] of movedSeqs.entries()) {
          deskSeqByDesk.set(dId, dSeq);
        }
      }
      const changes: DeskChangeEntry[] = [];
      for (const [desk, movedIds] of movedOutIdsByDesk.entries()) {
        for (const mId of movedIds) {
          changes.push({ deskId: desk, nodeId: mId, op: "move_out" });
        }
      }
      await recordDeskChanges(changes, userId, now, deskSeqByDesk, txSession);
    }

    return touchedPages;
  });

  if (committedRevisions.length > 0) {
    await Promise.all(committedRevisions.map((rev) => maybeSaveNodeRevision(rev)));
  }

  const mergedNodes = Array.from(mergedDocsById.values());
  const deskSeqObj = Object.fromEntries(deskSeqByDesk);

  return {
    ids,
    versions,
    serverTime: now,
    affectedPageIds: Array.from(finalAffectedPages),
    movedOutIdsByDesk,
    rejectedDeletedIds: Array.from(new Set(rejectedDeletedIds)),
    ...(Object.keys(deskSeqObj).length > 0 ? { deskSeqByDesk: deskSeqObj } : {}),
    ...(mergedNodes.length > 0 ? { mergedNodes } : {}),
    ...(Object.keys(reassignedLIDs).length > 0 ? { reassignedLIDs } : {}),
  };
}

export async function deleteNodeById(id: string, userId?: string) {
  if (!userId || !isValidObjectId(userId) || !isValidObjectId(id)) return null;
  const existing = await Node.findById(id).select("_id pI UI T").lean();
  if (!existing) return null;

  const isOwned = await isNodeOwnedByUser(existing, userId);
  if (!isOwned) return null;

  const deskId =
    existing.pI && isValidObjectId(String(existing.pI))
      ? String(existing.pI)
      : "root";
  const now = new Date();
  const seq = await allocateDeskSeq(deskId, userId);
  const deleted = await Node.findOneAndUpdate(
    { _id: new mongoose.Types.ObjectId(id) },
    buildVersionedUpdate({ inTrash: true }, {}, now, { seq }),
    { returnDocument: "after" },
  ).lean();

  const effectiveDeskId =
    deleted?.pI && isValidObjectId(String(deleted.pI))
      ? String(deleted.pI)
      : deskId;
  try {
    await touchClonesLU([id], now);
  } catch {}
  await recordDeskChanges(
    [{ deskId: effectiveDeskId, nodeId: id, op: "delete" }],
    userId,
    now,
    seq,
  );
  await cascadeTouchAffectedPages([effectiveDeskId], [id], now);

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
  const idsByDesk = new Map<string, mongoose.Types.ObjectId[]>();
  for (const objId of allowedIds) {
    const dId = deskByNodeId.get(String(objId)) ?? "root";
    const list = idsByDesk.get(dId);
    if (list) list.push(objId);
    else idsByDesk.set(dId, [objId]);
  }

  const { modifiedCount, seqByDesk, affectedPages } = await runInTransaction(
    async (txSession) => {
      const txSeqByDesk = await allocateDeskSeqs(
        initialDeskIds,
        userId,
        txSession,
      );
      let txModifiedCount = 0;
      if (idsByDesk.size <= 1) {
        const singleDesk = Array.from(idsByDesk.keys())[0] ?? "root";
        const seq = txSeqByDesk.get(singleDesk);
        const res = await Node.updateMany(
          { _id: { $in: allowedIds } },
          buildVersionedUpdate({ inTrash: true }, {}, now, { seq }),
          ...sessionArgs(txSession),
        );
        txModifiedCount = res.modifiedCount ?? 0;
      } else {
        const results = await Promise.all(
          Array.from(idsByDesk.entries()).map(([dId, dObjIds]) =>
            Node.updateMany(
              { _id: { $in: dObjIds } },
              buildVersionedUpdate({ inTrash: true }, {}, now, {
                seq: txSeqByDesk.get(dId),
              }),
              ...sessionArgs(txSession),
            ),
          ),
        );
        for (const r of results) {
          txModifiedCount += r.modifiedCount ?? 0;
        }
      }

      try {
        await touchClonesLU(allowedIds, now, txSession);
      } catch {}
      await recordDeskChanges(
        allowedIds.map((objId) => ({
          deskId: deskByNodeId.get(String(objId)) ?? "root",
          nodeId: objId,
          op: "delete" as const,
        })),
        userId,
        now,
        txSeqByDesk,
        txSession,
      );

      const txAffectedPages = await cascadeTouchAffectedPages(
        initialDeskIds,
        allowedIds,
        now,
        txSession,
      );

      return {
        modifiedCount: txModifiedCount,
        seqByDesk: txSeqByDesk,
        affectedPages: txAffectedPages,
      };
    },
  );

  const deskSeqObj = Object.fromEntries(seqByDesk);

  return {
    deletedCount: modifiedCount,
    allowedIds: allowedIds.map((id) => id.toString()),
    affectedPageIds: Array.from(affectedPages),
    ...(Object.keys(deskSeqObj).length > 0 ? { deskSeqByDesk: deskSeqObj } : {}),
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
