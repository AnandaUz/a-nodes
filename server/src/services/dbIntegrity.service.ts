import mongoose from "mongoose";
import { Node } from "../models/Node";
import {
  daysFromStartDay,
  extractLIDFromS,
  extractParentLIDFromL,
  extractRepeatFromD,
  packL,
  patchLIDInS,
  patchMainNodeLIDInA,
  unpackL,
} from "../../../shared/types/INodeDB";
import { isValidObjectId } from "./nodeAccess.service";
import {
  allocateDeskFreeLID,
  allocateDeskSeq,
  allocateDeskSeqs,
  allocateNextFreeLID,
  buildVersionedUpdate,
  cascadeTouchAffectedPages,
  clearDeskDeleteChanges,
  persistDeskMaxLID,
} from "./nodeMutation.helper";
import { promoteSurvivingClonesForPurgedOriginals } from "./cloneFamily.service";
import { deleteNodeBodiesByNodeIds } from "./nodeBody.service";
import {
  invalidatePageOutCache,
  touchPagesForOutDelta,
} from "./nodeOutProjection.service";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_TRASH_RETENTION_DAYS = 30;
const DEFAULT_INTEGRITY_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 часов
const INITIAL_WORKER_DELAY_MS = 60 * 1000; // 1 минута после старта
const MAX_ORPHAN_PASSES = 20;

interface LeanTrashCandidateDoc {
  _id: mongoose.Types.ObjectId;
  T?: number;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  t?: string | null;
  x?: number;
  y?: number;
  s?: number | null;
  D?: number | null;
  exData?: {
    repeatDay?: Date | string | null;
  } | null;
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

interface LeanDanglingCloneDoc {
  _id: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  T?: number;
  t?: string | null;
  x?: number;
  y?: number;
  s?: number | null;
  A?: number | null;
  D?: number | null;
  c?: mongoose.Types.ObjectId | null;
  v?: number;
}

interface LeanDeskIntegrityDoc {
  _id: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  s?: number | null;
  L?: number | null;
  v?: number;
}

export interface TrashCleanupResult {
  dryRun: boolean;
  retentionDays: number;
  cutoffDate: string;
  purgedCount: number;
  skippedFutureDelayedCount: number;
  promotedClonesCount: number;
  affectedPageIds: string[];
}

export interface GraphIntegrityAuditResult {
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  orphanedNodesDeleted: number;
  danglingClonesPromoted: number;
  danglingClonesRelinked: number;
  duplicateLIDsFixed: number;
  parentLIDCyclesFixed: number;
  affectedPageIds: string[];
}

export interface DbMaintenanceCycleResult {
  trash: TrashCleanupResult;
  integrity: GraphIntegrityAuditResult;
}

function getRawDeskId(pI: unknown): string {
  return pI && isValidObjectId(String(pI)) ? String(pI) : "root";
}

function getScopedDeskKey(pI: unknown, UI: unknown): string {
  if (pI && isValidObjectId(String(pI))) {
    return String(pI);
  }
  if (UI && isValidObjectId(String(UI))) {
    return `root:${String(UI)}`;
  }
  return "root";
}

function parseDeskKey(deskKey: string): {
  deskId: string;
  userId?: string;
} {
  if (deskKey.startsWith("root:")) {
    return { deskId: "root", userId: deskKey.slice(5) };
  }
  return { deskId: deskKey };
}

/**
 * Проверяет, является ли нода активной отложенной задачей с датой в будущем.
 */
export function isFutureDelayedTask(
  doc: Pick<LeanTrashCandidateDoc, "D" | "exData">,
  now: Date = new Date(),
): boolean {
  if (typeof doc.D === "number" && doc.D > 0) {
    const { days } = extractRepeatFromD(doc.D);
    const todayDays = daysFromStartDay.getDays(now);
    if (days > 0 && todayDays !== undefined && days > todayDays) {
      return true;
    }
  }

  const repeatDay = doc.exData?.repeatDay;
  if (repeatDay) {
    const repeatMs = new Date(repeatDay).getTime();
    if (Number.isFinite(repeatMs) && repeatMs > now.getTime()) {
      return true;
    }
  }

  return false;
}

async function promoteClonesGroupedByUser(
  purgedDocs: LeanPurgeDoc[],
  now: Date,
): Promise<{
  promotedCount: number;
  updatedIds: string[];
  affectedPageIds: string[];
}> {
  if (purgedDocs.length === 0) {
    return { promotedCount: 0, updatedIds: [], affectedPageIds: [] };
  }

  const docsByUser = new Map<string, LeanPurgeDoc[]>();
  for (const doc of purgedDocs) {
    const uid = doc.UI && isValidObjectId(String(doc.UI)) ? String(doc.UI) : "";
    const list = docsByUser.get(uid) ?? [];
    list.push(doc);
    docsByUser.set(uid, list);
  }

  let promotedCount = 0;
  const updatedIds: string[] = [];
  const affectedPageIds = new Set<string>();

  for (const [uid, groupDocs] of docsByUser) {
    const res = await promoteSurvivingClonesForPurgedOriginals(
      groupDocs,
      uid || undefined,
      now,
    );
    promotedCount += res.promotedIds.length;
    updatedIds.push(...res.updatedIds);
    for (const p of res.affectedPageIds) {
      affectedPageIds.add(p);
    }
  }

  return {
    promotedCount,
    updatedIds,
    affectedPageIds: Array.from(affectedPageIds),
  };
}

/**
 * Автоочистка корзины по возрасту (по умолчанию старше 30 дней),
 * исключая активные отложенные задачи с датой в будущем, с каскадным удалением подстраниц.
 */
export async function purgeExpiredTrash(options?: {
  retentionDays?: number | undefined;
  now?: Date | undefined;
  dryRun?: boolean | undefined;
}): Promise<TrashCleanupResult> {
  const retentionDays =
    typeof options?.retentionDays === "number" && options.retentionDays > 0
      ? options.retentionDays
      : Number(process.env.TRASH_RETENTION_DAYS) || DEFAULT_TRASH_RETENTION_DAYS;
  const now = options?.now ?? new Date();
  const dryRun = Boolean(options?.dryRun);
  const cutoffDate = new Date(now.getTime() - retentionDays * MS_PER_DAY);

  const candidates = (await Node.find({
    inTrash: true,
    lU: { $lt: cutoffDate },
  })
    .select("_id T pI UI t x y s D exData")
    .lean()) as LeanTrashCandidateDoc[];

  let skippedFutureDelayedCount = 0;
  const eligibleInitialDocs: LeanPurgeDoc[] = [];

  for (const doc of candidates) {
    if (isFutureDelayedTask(doc, now)) {
      skippedFutureDelayedCount++;
      continue;
    }
    eligibleInitialDocs.push(doc);
  }

  if (eligibleInitialDocs.length === 0) {
    return {
      dryRun,
      retentionDays,
      cutoffDate: cutoffDate.toISOString(),
      purgedCount: 0,
      skippedFutureDelayedCount,
      promotedClonesCount: 0,
      affectedPageIds: [],
    };
  }

  const purgedMap = new Map<string, LeanPurgeDoc>();
  const visitedPageIds = new Set<string>();
  const affectedDeskIds = new Set<string>();
  let frontierPageIds: mongoose.Types.ObjectId[] = [];

  for (const doc of eligibleInitialDocs) {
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
  if (dryRun) {
    return {
      dryRun: true,
      retentionDays,
      cutoffDate: cutoffDate.toISOString(),
      purgedCount: allPurgedDocs.length,
      skippedFutureDelayedCount,
      promotedClonesCount: 0,
      affectedPageIds: Array.from(affectedDeskIds),
    };
  }

  const promoteRes = await promoteClonesGroupedByUser(allPurgedDocs, now);
  const allPurgedObjIds = allPurgedDocs.map((d) => d._id);
  const deleteRes = await Node.deleteMany({ _id: { $in: allPurgedObjIds } });
  await deleteNodeBodiesByNodeIds(allPurgedObjIds);

  await clearDeskDeleteChanges(allPurgedObjIds, Array.from(visitedPageIds));

  for (const pageId of promoteRes.affectedPageIds) {
    if (pageId !== "root") {
      affectedDeskIds.add(pageId);
    }
  }
  if (affectedDeskIds.size > 0) {
    invalidatePageOutCache(Array.from(affectedDeskIds));
  }
  if (promoteRes.updatedIds.length > 0) {
    await cascadeTouchAffectedPages(
      promoteRes.affectedPageIds,
      promoteRes.updatedIds,
      now,
    );
  }

  return {
    dryRun: false,
    retentionDays,
    cutoffDate: cutoffDate.toISOString(),
    purgedCount: deleteRes.deletedCount ?? allPurgedObjIds.length,
    skippedFutureDelayedCount,
    promotedClonesCount: promoteRes.promotedCount,
    affectedPageIds: Array.from(affectedDeskIds),
  };
}

/**
 * Фаза 1: Поиск и удаление осиротевших нод, чей pI указывает на несуществующую в БД страницу.
 */
async function repairOrphanedNodes(
  now: Date,
  dryRun: boolean,
  affectedDeskIds: Set<string>,
): Promise<number> {
  let orphanedNodesDeleted = 0;
  const simulatedDeletedIds = new Set<string>();

  for (let pass = 0; pass < MAX_ORPHAN_PASSES; pass++) {
    const rawPIs = await Node.distinct("pI", { pI: { $ne: null } });
    const validPIs = rawPIs
      .filter((id) => id && isValidObjectId(String(id)))
      .map((id) => new mongoose.Types.ObjectId(String(id)));

    if (validPIs.length === 0) break;

    const existingPages = (await Node.find({ _id: { $in: validPIs } })
      .select("_id")
      .lean()) as Array<{ _id: mongoose.Types.ObjectId }>;

    const existingPageSet = new Set(
      existingPages
        .map((p) => String(p._id))
        .filter((id) => !simulatedDeletedIds.has(id)),
    );

    const missingPIs = validPIs.filter(
      (id) => !existingPageSet.has(String(id)),
    );
    if (missingPIs.length === 0) break;

    const orphans = (await Node.find({ pI: { $in: missingPIs } })
      .select("_id T pI UI t x y s D")
      .lean()) as LeanPurgeDoc[];

    const activeOrphans = orphans.filter(
      (o) => !simulatedDeletedIds.has(String(o._id)),
    );
    if (activeOrphans.length === 0) break;

    if (dryRun) {
      orphanedNodesDeleted += activeOrphans.length;
      for (const o of activeOrphans) {
        simulatedDeletedIds.add(String(o._id));
      }
      for (const pId of missingPIs) {
        affectedDeskIds.add(String(pId));
      }
      continue;
    }

    const promoteRes = await promoteClonesGroupedByUser(activeOrphans, now);
    const orphanObjIds = activeOrphans.map((o) => o._id);
    const delRes = await Node.deleteMany({ _id: { $in: orphanObjIds } });
    await deleteNodeBodiesByNodeIds(orphanObjIds);
    orphanedNodesDeleted += delRes.deletedCount ?? orphanObjIds.length;

    const missingStrs = missingPIs.map((id) => String(id));
    await clearDeskDeleteChanges(orphanObjIds, missingStrs);
    for (const pId of missingStrs) {
      affectedDeskIds.add(pId);
    }
    for (const pId of promoteRes.affectedPageIds) {
      if (pId !== "root") {
        affectedDeskIds.add(pId);
      }
    }
    if (promoteRes.updatedIds.length > 0) {
      await cascadeTouchAffectedPages(
        promoteRes.affectedPageIds,
        promoteRes.updatedIds,
        now,
      );
    }
  }

  return orphanedNodesDeleted;
}

/**
 * Фаза 2: Поиск живых клонов (c), чей оригинал физически отсутствует,
 * и промоут в самостоятельную ноду (T: 1, c: unset).
 */
async function repairDanglingClones(
  now: Date,
  dryRun: boolean,
  affectedDeskIds: Set<string>,
): Promise<{ promoted: number; relinked: number }> {
  const liveClones = (await Node.find({
    c: { $ne: null },
    inTrash: { $ne: true },
  })
    .select("_id pI UI T t x y s A D c v")
    .lean()) as LeanDanglingCloneDoc[];

  if (liveClones.length === 0) {
    return { promoted: 0, relinked: 0 };
  }

  const referencedOrigIds = Array.from(
    new Set(
      liveClones
        .map((cl) => (cl.c ? String(cl.c) : ""))
        .filter((id) => isValidObjectId(id)),
    ),
  );

  const existingOrigs =
    referencedOrigIds.length > 0
      ? ((await Node.find({
          _id: {
            $in: referencedOrigIds.map((id) => new mongoose.Types.ObjectId(id)),
          },
        })
          .select("_id")
          .lean()) as Array<{ _id: mongoose.Types.ObjectId }>)
      : [];

  const existingOrigSet = new Set(existingOrigs.map((d) => String(d._id)));

  const danglingByOrig = new Map<string, LeanDanglingCloneDoc[]>();
  for (const cl of liveClones) {
    const clIdStr = String(cl._id);
    const origIdStr = cl.c ? String(cl.c) : "";
    const isDangling =
      !origIdStr ||
      !isValidObjectId(origIdStr) ||
      origIdStr === clIdStr ||
      !existingOrigSet.has(origIdStr);
    if (!isDangling) continue;

    const groupKey = origIdStr || clIdStr;
    const list = danglingByOrig.get(groupKey) ?? [];
    list.push(cl);
    danglingByOrig.set(groupKey, list);
  }

  if (danglingByOrig.size === 0) {
    return { promoted: 0, relinked: 0 };
  }

  let promoted = 0;
  let relinked = 0;
  const allocatedLIDsByDesk = new Map<string, Set<number>>();
  const bulkOps: Array<{
    updateOne: {
      filter: { _id: mongoose.Types.ObjectId };
      update: Record<string, unknown>;
    };
  }> = [];
  const deskByDocId = new Map<string, string>();
  const desksToSeq = new Set<string>();
  const updatedDocIds: string[] = [];
  let fallbackUserId: string | undefined;

  for (const group of danglingByOrig.values()) {
    group.sort((a, b) => String(a._id).localeCompare(String(b._id)));
    const winner = group[0]!;
    const winnerIdStr = String(winner._id);
    const winnerRawDesk = getRawDeskId(winner.pI);
    const winnerOwner =
      winner.UI && isValidObjectId(String(winner.UI))
        ? String(winner.UI)
        : undefined;
    if (!fallbackUserId && winnerOwner) {
      fallbackUserId = winnerOwner;
    }

    let winnerLID = extractLIDFromS(winner.s);
    if (!dryRun && winnerLID === 0 && (winner.pI || winnerOwner)) {
      const scopedKey = getScopedDeskKey(winner.pI, winner.UI);
      let extraSet = allocatedLIDsByDesk.get(scopedKey);
      if (!extraSet) {
        extraSet = new Set<number>();
        allocatedLIDsByDesk.set(scopedKey, extraSet);
      }
      winnerLID = await allocateDeskFreeLID(winnerRawDesk, winnerOwner, extraSet);
    }

    const winnerS =
      winnerLID > 0 ? patchLIDInS(winner.s, winnerLID) : (winner.s ?? null);

    const winnerSet: Record<string, unknown> = { T: 1 };
    if (winnerS !== null && winnerS !== undefined) {
      winnerSet["s"] = winnerS;
    }
    const winnerUnset: Record<string, string> = { c: "", A: "" };

    promoted++;
    if (winnerRawDesk !== "root") affectedDeskIds.add(winnerRawDesk);
    desksToSeq.add(winnerRawDesk);
    deskByDocId.set(winnerIdStr, winnerRawDesk);
    updatedDocIds.push(winnerIdStr);

    if (!dryRun) {
      bulkOps.push({
        updateOne: {
          filter: { _id: winner._id },
          update: buildVersionedUpdate(winnerSet, winnerUnset, now, {
            existingV: winner.v,
            hasExistingDoc: true,
          }),
        },
      });
    }

    for (let i = 1; i < group.length; i++) {
      const sibling = group[i]!;
      const sibIdStr = String(sibling._id);
      const sibRawDesk = getRawDeskId(sibling.pI);
      const nextA =
        sibRawDesk === winnerRawDesk && winnerLID > 0
          ? patchMainNodeLIDInA(sibling.A, winnerLID)
          : null;

      const sibSet: Record<string, unknown> = { c: winner._id };
      const sibUnset: Record<string, string> = {};
      if (nextA !== null) {
        sibSet["A"] = nextA;
      } else {
        sibUnset["A"] = "";
      }

      relinked++;
      if (sibRawDesk !== "root") affectedDeskIds.add(sibRawDesk);
      desksToSeq.add(sibRawDesk);
      deskByDocId.set(sibIdStr, sibRawDesk);
      updatedDocIds.push(sibIdStr);

      if (!dryRun) {
        bulkOps.push({
          updateOne: {
            filter: { _id: sibling._id },
            update: buildVersionedUpdate(sibSet, sibUnset, now, {
              existingV: sibling.v,
              hasExistingDoc: true,
            }),
          },
        });
      }
    }
  }

  if (!dryRun && bulkOps.length > 0) {
    const seqByDesk = await allocateDeskSeqs(desksToSeq, fallbackUserId);
    for (const op of bulkOps) {
      const docIdStr = String(op.updateOne.filter._id);
      const desk = deskByDocId.get(docIdStr) ?? "root";
      const seq = seqByDesk.get(desk);
      const setObj = op.updateOne.update.$set as
        | Record<string, unknown>
        | undefined;
      if (typeof seq === "number" && seq > 0 && setObj) {
        setObj.seq = seq;
      }
    }
    await Node.bulkWrite(bulkOps);
    await cascadeTouchAffectedPages(
      Array.from(desksToSeq),
      updatedDocIds,
      now,
    );
  }

  return { promoted, relinked };
}

/**
 * Фаза 3: Обнаружение и лечение дублирующихся lID и циклов parentLID внутри одной доски.
 */
async function repairDeskLIDsAndCycles(
  now: Date,
  dryRun: boolean,
  affectedDeskIds: Set<string>,
): Promise<{ duplicateLIDsFixed: number; parentLIDCyclesFixed: number }> {
  const activeNodes = (await Node.find({
    inTrash: { $ne: true },
    $or: [{ s: { $gt: 0 } }, { L: { $gt: 0 } }],
  })
    .select("_id pI UI s L v")
    .lean()) as LeanDeskIntegrityDoc[];

  if (activeNodes.length === 0) {
    return { duplicateLIDsFixed: 0, parentLIDCyclesFixed: 0 };
  }

  const nodesByDesk = new Map<string, LeanDeskIntegrityDoc[]>();
  for (const doc of activeNodes) {
    const key = getScopedDeskKey(doc.pI, doc.UI);
    const list = nodesByDesk.get(key) ?? [];
    list.push(doc);
    nodesByDesk.set(key, list);
  }

  let duplicateLIDsFixed = 0;
  let parentLIDCyclesFixed = 0;
  const touchedDesksForDelta = new Set<string>();

  for (const [deskKey, deskDocs] of nodesByDesk) {
    deskDocs.sort((a, b) => String(a._id).localeCompare(String(b._id)));

    const usedLIDs = new Set<number>();
    let maxLID = 0;
    for (const doc of deskDocs) {
      const lid = extractLIDFromS(doc.s);
      if (lid > maxLID) maxLID = lid;
    }

    const nodeByLID = new Map<number, LeanDeskIntegrityDoc>();
    const pendingSetByDocId = new Map<string, Record<string, unknown>>();
    const pendingUnsetByDocId = new Map<string, Record<string, string>>();
    const docMetaById = new Map<string, LeanDeskIntegrityDoc>();
    let deskHasDuplicateFix = false;

    for (const doc of deskDocs) {
      const docIdStr = String(doc._id);
      docMetaById.set(docIdStr, doc);
      const lid = extractLIDFromS(doc.s);
      if (lid <= 0) continue;

      if (!usedLIDs.has(lid)) {
        usedLIDs.add(lid);
        nodeByLID.set(lid, doc);
      } else {
        const allocated = allocateNextFreeLID(usedLIDs, maxLID);
        if (allocated.lid > 0) {
          usedLIDs.add(allocated.lid);
          maxLID = allocated.maxLID;
          const patchedS = patchLIDInS(doc.s, allocated.lid);
          const setFields = pendingSetByDocId.get(docIdStr) ?? {};
          setFields["s"] = patchedS;
          pendingSetByDocId.set(docIdStr, setFields);
          nodeByLID.set(allocated.lid, { ...doc, s: patchedS });
          duplicateLIDsFixed++;
          deskHasDuplicateFix = true;
        }
      }
    }

    // Проверка циклов parentLID (0 = не посещён, 1 = в текущем пути, 2 = проверен)
    const visitState = new Map<string, 0 | 1 | 2>();
    const clearedParentDocIds = new Set<string>();

    for (const startDoc of deskDocs) {
      const startId = String(startDoc._id);
      if (visitState.get(startId) === 2) continue;

      const path: LeanDeskIntegrityDoc[] = [];
      let curr: LeanDeskIntegrityDoc | undefined = startDoc;

      while (curr) {
        const currId = String(curr._id);
        const state = visitState.get(currId) ?? 0;
        if (state === 2) break;

        if (state === 1) {
          const targetToBreak = path[path.length - 1];
          if (targetToBreak) {
            const breakId = String(targetToBreak._id);
            const unpacked = unpackL(targetToBreak.L);
            // packL с parentLID = undefined возвращает undefined -> сбрасываем L
            const nextL = packL(unpacked.tab, unpacked.index, undefined);
            if (nextL === undefined) {
              const unsetFields = pendingUnsetByDocId.get(breakId) ?? {};
              unsetFields["L"] = "";
              pendingUnsetByDocId.set(breakId, unsetFields);
            }
            clearedParentDocIds.add(breakId);
            parentLIDCyclesFixed++;
          }
          break;
        }

        visitState.set(currId, 1);
        path.push(curr);

        if (clearedParentDocIds.has(currId)) break;

        const parentLID = extractParentLIDFromL(curr.L);
        if (!parentLID) break;

        const nextNode = nodeByLID.get(parentLID);
        if (!nextNode) break;
        curr = nextNode;
      }

      for (const pathDoc of path) {
        visitState.set(String(pathDoc._id), 2);
      }
    }

    const modifiedDocIds = new Set<string>([
      ...pendingSetByDocId.keys(),
      ...pendingUnsetByDocId.keys(),
    ]);

    if (modifiedDocIds.size > 0) {
      const { deskId, userId } = parseDeskKey(deskKey);
      if (deskId !== "root") {
        affectedDeskIds.add(deskId);
      }
      touchedDesksForDelta.add(deskId);

      if (!dryRun) {
        const seq = await allocateDeskSeq(deskId, userId);
        const bulkOps = Array.from(modifiedDocIds).map((docIdStr) => {
          const origDoc = docMetaById.get(docIdStr)!;
          return {
            updateOne: {
              filter: { _id: origDoc._id },
              update: buildVersionedUpdate(
                pendingSetByDocId.get(docIdStr) ?? {},
                pendingUnsetByDocId.get(docIdStr) ?? {},
                now,
                {
                  existingV: origDoc.v,
                  hasExistingDoc: true,
                  seq: seq > 0 ? seq : undefined,
                },
              ),
            },
          };
        });
        await Node.bulkWrite(bulkOps);
        if (deskHasDuplicateFix) {
          await persistDeskMaxLID(deskId, userId, maxLID);
        }
      }
    }
  }

  if (!dryRun && touchedDesksForDelta.size > 0) {
    await touchPagesForOutDelta(Array.from(touchedDesksForDelta), now);
  }

  return { duplicateLIDsFixed, parentLIDCyclesFixed };
}

/**
 * Запускает полный аудит целостности графа БД с автоматическим лечением и логированием метрик.
 */
export async function runGraphIntegrityAudit(options?: {
  now?: Date | undefined;
  dryRun?: boolean | undefined;
}): Promise<GraphIntegrityAuditResult> {
  const startedDate = new Date();
  const now = options?.now ?? startedDate;
  const dryRun = Boolean(options?.dryRun);
  const affectedDeskIds = new Set<string>();

  const orphanedNodesDeleted = await repairOrphanedNodes(
    now,
    dryRun,
    affectedDeskIds,
  );
  const { promoted: danglingClonesPromoted, relinked: danglingClonesRelinked } =
    await repairDanglingClones(now, dryRun, affectedDeskIds);
  const { duplicateLIDsFixed, parentLIDCyclesFixed } =
    await repairDeskLIDsAndCycles(now, dryRun, affectedDeskIds);

  if (!dryRun && affectedDeskIds.size > 0) {
    invalidatePageOutCache(Array.from(affectedDeskIds));
  }

  const finishedDate = new Date();
  const result: GraphIntegrityAuditResult = {
    dryRun,
    startedAt: startedDate.toISOString(),
    finishedAt: finishedDate.toISOString(),
    durationMs: Math.max(0, finishedDate.getTime() - startedDate.getTime()),
    orphanedNodesDeleted,
    danglingClonesPromoted,
    danglingClonesRelinked,
    duplicateLIDsFixed,
    parentLIDCyclesFixed,
    affectedPageIds: Array.from(affectedDeskIds),
  };

  console.info("[dbIntegrity] Аудит целостности завершён:", JSON.stringify(result));
  return result;
}

/**
 * Запускает полный цикл обслуживания БД: автоочистка корзины + аудит целостности графа.
 */
export async function runDbMaintenanceCycle(options?: {
  retentionDays?: number | undefined;
  now?: Date | undefined;
  dryRun?: boolean | undefined;
}): Promise<DbMaintenanceCycleResult> {
  const trash = await purgeExpiredTrash(options);
  const integrity = await runGraphIntegrityAudit({
    now: options?.now,
    dryRun: options?.dryRun,
  });

  if (trash.purgedCount > 0 || trash.skippedFutureDelayedCount > 0) {
    console.info("[dbIntegrity] Автоочистка корзины:", JSON.stringify(trash));
  }

  return { trash, integrity };
}

let integrityInitialTimer: ReturnType<typeof setTimeout> | null = null;
let integrityIntervalTimer: ReturnType<typeof setInterval> | null = null;
let isCycleRunning = false;

async function executeScheduledCycle(): Promise<void> {
  if (isCycleRunning) return;
  if (mongoose.connection.readyState !== 1) return;

  isCycleRunning = true;
  try {
    await runDbMaintenanceCycle();
  } catch (err) {
    console.error("[dbIntegrity] Ошибка фонового обслуживания БД:", err);
  } finally {
    isCycleRunning = false;
  }
}

/**
 * Запускает периодический фоновый воркер очистки корзины и аудита целостности графа.
 */
export function startDbIntegrityWorker(): void {
  if (process.env.DB_INTEGRITY_ENABLED === "false") {
    return;
  }
  if (integrityIntervalTimer || integrityInitialTimer) {
    return;
  }

  const intervalMs = Math.max(
    60_000,
    Number(process.env.DB_INTEGRITY_INTERVAL_MS) ||
      DEFAULT_INTEGRITY_INTERVAL_MS,
  );

  integrityInitialTimer = setTimeout(() => {
    integrityInitialTimer = null;
    void executeScheduledCycle();
  }, INITIAL_WORKER_DELAY_MS);
  integrityInitialTimer.unref();

  integrityIntervalTimer = setInterval(() => {
    void executeScheduledCycle();
  }, intervalMs);
  integrityIntervalTimer.unref();
}

/**
 * Останавливает фоновый воркер обслуживания БД (при graceful shutdown).
 */
export function stopDbIntegrityWorker(): void {
  if (integrityInitialTimer) {
    clearTimeout(integrityInitialTimer);
    integrityInitialTimer = null;
  }
  if (integrityIntervalTimer) {
    clearInterval(integrityIntervalTimer);
    integrityIntervalTimer = null;
  }
}
