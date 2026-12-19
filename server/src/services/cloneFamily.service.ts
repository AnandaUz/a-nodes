import mongoose from "mongoose";
import { Node } from "../models/Node";
import {
  daysFromStartDay,
  extractLIDFromS,
  extractRepeatFromD,
  packD,
  patchFlagInS,
  patchLIDInS,
  patchMainNodeLIDInA,
} from "../../../shared/types/INodeDB";
import {
  getUserOwnedPageIds,
  isNodeOwnedByUser,
  isValidObjectId,
} from "./nodeAccess.service";
import {
  allocateDeskFreeLID,
  allocateDeskSeqs,
  buildVersionedUpdate,
  recordDeskChanges,
  clearDeskDeleteChanges,
  cascadeTouchAffectedPages,
} from "./nodeMutation.helper";
import {
  applySessionToQuery,
  runInTransaction,
  sessionArgs,
} from "../utils/mongoTransaction";

export interface NodeMutationSnapshot {
  _id: string;
  inTrash: boolean;
  T?: number;
  t?: string;
  c?: string | null;
  A?: number | null;
  s?: number | null;
  D?: number | null;
}

export interface DeleteFamilyResult {
  deletedIds: string[];
  updatedIds: string[];
  promotedIds: string[];
  affectedPageIds: string[];
  beforeSnapshots: NodeMutationSnapshot[];
  afterSnapshots: NodeMutationSnapshot[];
  serverTime: Date;
}

export interface ApplyFamilySnapshotsResult {
  updatedIds: string[];
  affectedPageIds: string[];
  serverTime: Date;
}

export interface SyncRepeatFamilyInput {
  nodeIds: string[];
  mode?: number | undefined;
  date?: string | null | undefined;
  hiddenBD?: boolean | undefined;
  clear?: boolean | undefined;
}

export interface SyncRepeatFamilyResult {
  updatedIds: string[];
  affectedPageIds: string[];
  serverTime: Date;
}

interface LeanFamilyDoc {
  _id: mongoose.Types.ObjectId;
  pI?: mongoose.Types.ObjectId | string | null;
  UI?: mongoose.Types.ObjectId | string | null;
  T?: number;
  t?: string | null;
  x?: number;
  y?: number;
  s?: number | null;
  L?: number | null;
  A?: number | null;
  D?: number | null;
  c?: mongoose.Types.ObjectId | string | null;
  inTrash?: boolean;
  v?: number;
}

const FAMILY_SELECT = "_id pI UI T t x y s L A D c inTrash v";

function getDeskKey(pI: unknown): string {
  return pI && isValidObjectId(String(pI)) ? String(pI) : "root";
}

function getNextWeekdayServer(
  dayOfWeek: number,
  fromDate: Date = new Date(),
): Date {
  const today = new Date(
    fromDate.getFullYear(),
    fromDate.getMonth(),
    fromDate.getDate(),
  );
  const current = (today.getDay() + 6) % 7;
  const targetDay = (dayOfWeek - 1 + 7) % 7;
  const diff = (targetDay - current + 7) % 7 || 7;
  today.setDate(today.getDate() + diff);
  return today;
}

function toMutationSnapshot(doc: LeanFamilyDoc): NodeMutationSnapshot {
  const snap: NodeMutationSnapshot = {
    _id: String(doc._id),
    inTrash: Boolean(doc.inTrash),
    t: doc.t ?? "",
    c: doc.c ? String(doc.c) : null,
    A: doc.A ?? null,
    s: doc.s ?? null,
    D: doc.D ?? null,
  };
  if (doc.T !== undefined) {
    snap.T = doc.T;
  }
  return snap;
}

function buildBulkUpdateFromSnapshot(
  docId: mongoose.Types.ObjectId,
  nextSnap: NodeMutationSnapshot,
  now: Date,
) {
  const setObj: Record<string, unknown> = {
    inTrash: nextSnap.inTrash,
    lU: now,
  };
  const unsetObj: Record<string, string> = {};

  if (nextSnap.T !== undefined) setObj.T = nextSnap.T;
  if (nextSnap.t !== undefined) setObj.t = nextSnap.t;

  if (nextSnap.c && isValidObjectId(nextSnap.c)) {
    setObj.c = new mongoose.Types.ObjectId(nextSnap.c);
  } else {
    unsetObj.c = "";
  }

  if (nextSnap.A !== undefined && nextSnap.A !== null) {
    setObj["A"] = nextSnap.A;
  } else {
    unsetObj["A"] = "";
  }

  if (nextSnap.s !== undefined && nextSnap.s !== null) {
    setObj["s"] = nextSnap.s;
  } else {
    unsetObj["s"] = "";
  }

  if (nextSnap.D !== undefined && nextSnap.D !== null) {
    setObj["D"] = nextSnap.D;
  } else {
    unsetObj["D"] = "";
  }

  return {
    updateOne: {
      filter: { _id: docId },
      update: buildVersionedUpdate(setObj, unsetObj, now),
    },
  };
}

async function applyDeskSeqsToBulkOps(
  bulkOps: Array<{
    updateOne: {
      filter: { _id: mongoose.Types.ObjectId };
      update: Record<string, unknown>;
    };
  }>,
  deskByDocId: Map<string, string>,
  deskIds: Iterable<string>,
  userId?: string,
  session?: mongoose.ClientSession,
): Promise<Map<string, number>> {
  const seqByDesk = await allocateDeskSeqs(deskIds, userId, session);
  if (seqByDesk.size === 0) return seqByDesk;
  for (const op of bulkOps) {
    const idStr = String(op.updateOne.filter._id);
    const desk = deskByDocId.get(idStr) ?? "root";
    const seq = seqByDesk.get(desk);
    const setObj = op.updateOne.update.$set as Record<string, unknown> | undefined;
    if (typeof seq === "number" && seq > 0 && setObj) {
      setObj.seq = seq;
    }
  }
  return seqByDesk;
}

function selectWinningClone(
  doc: Pick<LeanFamilyDoc, "pI" | "x" | "y">,
  survivingClones: LeanFamilyDoc[],
): LeanFamilyDoc {
  const docPageKey = getDeskKey(doc.pI);
  const samePage = survivingClones.filter(
    (cl) => getDeskKey(cl.pI) === docPageKey,
  );

  if (samePage.length > 0) {
    samePage.sort((a, b) => {
      const distA =
        ((a.x ?? 0) - (doc.x ?? 0)) ** 2 + ((a.y ?? 0) - (doc.y ?? 0)) ** 2;
      const distB =
        ((b.x ?? 0) - (doc.x ?? 0)) ** 2 + ((b.y ?? 0) - (doc.y ?? 0)) ** 2;
      if (distA !== distB) return distA - distB;
      return String(a._id).localeCompare(String(b._id));
    });
    return samePage[0]!;
  }

  const sorted = [...survivingClones].sort((a, b) =>
    String(a._id).localeCompare(String(b._id)),
  );
  return sorted[0]!;
}

export async function promoteSurvivingClonesForPurgedOriginals(
  purgedOriginals: Array<{
    _id: mongoose.Types.ObjectId;
    pI?: mongoose.Types.ObjectId | string | null;
    UI?: mongoose.Types.ObjectId | string | null;
    x?: number;
    y?: number;
    t?: string | null;
    D?: number | null;
  }>,
  userId?: string,
  now: Date = new Date(),
  session?: mongoose.ClientSession,
): Promise<{
  promotedIds: string[];
  updatedIds: string[];
  affectedPageIds: string[];
}> {
  if (purgedOriginals.length === 0) {
    return { promotedIds: [], updatedIds: [], affectedPageIds: [] };
  }

  return await runInTransaction(
    async (txSession) => {
      const purgedIdSet = new Set(purgedOriginals.map((d) => String(d._id)));
      const purgedObjIds = purgedOriginals.map((d) => d._id);

      const rawClones = (await applySessionToQuery(
        Node.find({
          c: { $in: purgedObjIds },
          inTrash: { $ne: true },
        }),
        txSession,
      )
        .select(FAMILY_SELECT)
        .lean()) as LeanFamilyDoc[];

      if (rawClones.length === 0) {
        return { promotedIds: [], updatedIds: [], affectedPageIds: [] };
      }

      const clonesByOrigId = new Map<string, LeanFamilyDoc[]>();
      for (const cl of rawClones) {
        if (purgedIdSet.has(String(cl._id))) continue;
        const origIdStr = cl.c ? String(cl.c) : "";
        if (!origIdStr) continue;
        const list = clonesByOrigId.get(origIdStr) ?? [];
        list.push(cl);
        clonesByOrigId.set(origIdStr, list);
      }

      if (clonesByOrigId.size === 0) {
        return { promotedIds: [], updatedIds: [], affectedPageIds: [] };
      }

      const allocatedLIDsByPage = new Map<string, Set<number>>();
      const bulkOps: ReturnType<typeof buildBulkUpdateFromSnapshot>[] = [];
      const promotedIds: string[] = [];
      const updatedIds: string[] = [];
      const affectedDeskSet = new Set<string>();

      for (const origDoc of purgedOriginals) {
        const survivingClones = clonesByOrigId.get(String(origDoc._id));
        if (!survivingClones || survivingClones.length === 0) continue;

        const winner = selectWinningClone(origDoc, survivingClones);
        const winnerIdStr = String(winner._id);
        const winnerPageKey = getDeskKey(winner.pI);
        const ownerForLID =
          userId && isValidObjectId(userId)
            ? userId
            : winner.UI && isValidObjectId(String(winner.UI))
              ? String(winner.UI)
              : origDoc.UI && isValidObjectId(String(origDoc.UI))
                ? String(origDoc.UI)
                : "";

        let winnerLID = extractLIDFromS(winner.s);
        if (winnerLID === 0 && (winner.pI || ownerForLID)) {
          let extraSet = allocatedLIDsByPage.get(winnerPageKey);
          if (!extraSet) {
            extraSet = new Set<number>();
            allocatedLIDsByPage.set(winnerPageKey, extraSet);
          }
          winnerLID = await allocateDeskFreeLID(
            winnerPageKey,
            ownerForLID,
            extraSet,
            txSession,
          );
        }

        const winnerNewS =
          winnerLID > 0
            ? patchLIDInS(winner.s, winnerLID)
            : (winner.s ?? null);
        const winnerTitle =
          origDoc.t && origDoc.t.length > 0 ? origDoc.t : (winner.t ?? "");
        const winnerD =
          winner.D !== undefined && winner.D !== null
            ? winner.D
            : (origDoc.D ?? null);

        bulkOps.push(
          buildBulkUpdateFromSnapshot(
            winner._id,
            {
              ...toMutationSnapshot(winner),
              T: 1,
              c: null,
              A: null,
              t: winnerTitle,
              s: winnerNewS,
              D: winnerD,
            },
            now,
          ),
        );
        promotedIds.push(winnerIdStr);
        updatedIds.push(winnerIdStr);
        affectedDeskSet.add(winnerPageKey);

        for (const cl of survivingClones) {
          const clIdStr = String(cl._id);
          if (clIdStr === winnerIdStr) continue;
          const clPageKey = getDeskKey(cl.pI);
          const nextA =
            clPageKey === winnerPageKey && winnerLID > 0
              ? patchMainNodeLIDInA(cl.A, winnerLID)
              : null;
          bulkOps.push(
            buildBulkUpdateFromSnapshot(
              cl._id,
              {
                ...toMutationSnapshot(cl),
                c: winnerIdStr,
                A: nextA,
              },
              now,
            ),
          );
          updatedIds.push(clIdStr);
          affectedDeskSet.add(clPageKey);
        }
      }

      if (bulkOps.length > 0) {
        const deskById = new Map<string, string>();
        for (const cl of rawClones) {
          deskById.set(String(cl._id), getDeskKey(cl.pI));
        }
        await applyDeskSeqsToBulkOps(
          bulkOps,
          deskById,
          affectedDeskSet,
          userId,
          txSession,
        );
        await Node.bulkWrite(bulkOps, ...sessionArgs(txSession));
      }

      return {
        promotedIds,
        updatedIds,
        affectedPageIds: Array.from(affectedDeskSet),
      };
    },
    { session },
  );
}

function getRepeatStatus(dValue: number | null | undefined, now: Date) {
  const { mode, days } = extractRepeatFromD(dValue);
  const date = daysFromStartDay.getDate(days);
  const isOneTimeExpired = !mode && Boolean(date) && date! <= now;
  const isActiveRepeat = mode > 0 || (Boolean(date) && !isOneTimeExpired);
  return { mode, date, isOneTimeExpired, isActiveRepeat };
}

export async function deleteNodesWithFamilyLogic(
  ids: string[],
  withClones: boolean,
  userId: string,
): Promise<DeleteFamilyResult> {
  const now = new Date();
  const emptyResult: DeleteFamilyResult = {
    deletedIds: [],
    updatedIds: [],
    promotedIds: [],
    affectedPageIds: [],
    beforeSnapshots: [],
    afterSnapshots: [],
    serverTime: now,
  };

  if (!userId || !isValidObjectId(userId)) return emptyResult;

  const uniqueValidIds = Array.from(
    new Set(ids.filter((id) => typeof id === "string" && isValidObjectId(id))),
  );
  if (uniqueValidIds.length === 0) return emptyResult;

  const objectIds = uniqueValidIds.map((id) => new mongoose.Types.ObjectId(id));
  const ownedPages = await getUserOwnedPageIds(userId);

  return await runInTransaction(async (txSession) => {
    const rawTargets = (await applySessionToQuery(
      Node.find({
        _id: { $in: objectIds },
        inTrash: { $ne: true },
      }),
      txSession,
    )
      .select(FAMILY_SELECT)
      .lean()) as LeanFamilyDoc[];

    const ownedTargets: LeanFamilyDoc[] = [];
    for (const doc of rawTargets) {
      if (await isNodeOwnedByUser(doc, userId, ownedPages)) {
        ownedTargets.push(doc);
      }
    }
    if (ownedTargets.length === 0) return emptyResult;

  const beforeMap = new Map<string, NodeMutationSnapshot>();
  const afterMap = new Map<string, NodeMutationSnapshot>();
  const docDeskById = new Map<string, string>();
  const bulkOps: Array<ReturnType<typeof buildBulkUpdateFromSnapshot>> = [];
  const deletedIdSet = new Set<string>();
  const updatedIdSet = new Set<string>();
  const promotedIdSet = new Set<string>();
  const initialDeskIds = new Set<string>();
  const allocatedLIDsByPage = new Map<string, Set<number>>();

  const recordDocMutation = (
    doc: LeanFamilyDoc,
    nextSnap: NodeMutationSnapshot,
  ) => {
    const idStr = String(doc._id);
    if (!beforeMap.has(idStr)) {
      beforeMap.set(idStr, toMutationSnapshot(doc));
    }
    afterMap.set(idStr, nextSnap);
    const desk = getDeskKey(doc.pI);
    docDeskById.set(idStr, desk);
    initialDeskIds.add(desk);
    bulkOps.push(buildBulkUpdateFromSnapshot(doc._id, nextSnap, now));
  };

  if (withClones) {
    const processedSources = new Set<string>();
    for (const target of ownedTargets) {
      const sourceId =
        target.c && isValidObjectId(String(target.c))
          ? String(target.c)
          : String(target._id);
      if (processedSources.has(sourceId)) continue;
      processedSources.add(sourceId);

      const sourceObjId = new mongoose.Types.ObjectId(sourceId);
      const rawFamily = (await applySessionToQuery(
        Node.find({
          $or: [{ _id: sourceObjId }, { c: sourceObjId }],
          inTrash: { $ne: true },
        }),
        txSession,
      )
        .select(FAMILY_SELECT)
        .lean()) as LeanFamilyDoc[];

      const ownedFamily: LeanFamilyDoc[] = [];
      for (const m of rawFamily) {
        if (await isNodeOwnedByUser(m, userId, ownedPages)) {
          ownedFamily.push(m);
        }
      }
      if (ownedFamily.length === 0) continue;

      const origDoc = ownedFamily.find((m) => String(m._id) === sourceId);
      const effectiveD =
        target.D !== undefined && target.D !== null
          ? target.D
          : (origDoc?.D ?? null);
      const repeat = getRepeatStatus(effectiveD, now);

      if (repeat.isActiveRepeat) {
        const nextD =
          repeat.mode > 0
            ? packD(repeat.mode, getNextWeekdayServer(repeat.mode, now))
            : packD(0, repeat.date);

        for (const member of ownedFamily) {
          const idStr = String(member._id);
          if (beforeMap.has(idStr)) continue;
          const nextSnap: NodeMutationSnapshot = {
            ...toMutationSnapshot(member),
            s: patchFlagInS(member.s, "hiddenBD", true),
            D: nextD,
          };
          recordDocMutation(member, nextSnap);
          updatedIdSet.add(idStr);
        }
      } else {
        for (const member of ownedFamily) {
          const idStr = String(member._id);
          if (beforeMap.has(idStr)) continue;
          const prevSnap = toMutationSnapshot(member);
          const nextSnap: NodeMutationSnapshot = {
            ...prevSnap,
            inTrash: true,
            D: repeat.isOneTimeExpired ? null : (prevSnap.D ?? null),
          };
          recordDocMutation(member, nextSnap);
          deletedIdSet.add(idStr);
        }
      }
    }
  } else {
    const targetIdSet = new Set(ownedTargets.map((d) => String(d._id)));

    for (const doc of ownedTargets) {
      const docIdStr = String(doc._id);
      if (beforeMap.has(docIdStr)) continue;

      const repeat = getRepeatStatus(doc.D, now);
      if (repeat.isActiveRepeat) {
        const nextD =
          repeat.mode > 0
            ? packD(repeat.mode, getNextWeekdayServer(repeat.mode, now))
            : packD(0, repeat.date);
        const nextSnap: NodeMutationSnapshot = {
          ...toMutationSnapshot(doc),
          s: patchFlagInS(doc.s, "hiddenBD", true),
          D: nextD,
        };
        recordDocMutation(doc, nextSnap);
        updatedIdSet.add(docIdStr);
        continue;
      }

      const isOriginal = !doc.c && doc.T !== 3;
      let survivingClones: LeanFamilyDoc[] = [];

      if (isOriginal) {
        const rawClones = (await applySessionToQuery(
          Node.find({
            c: doc._id,
            inTrash: { $ne: true },
          }),
          txSession,
        )
          .select(FAMILY_SELECT)
          .lean()) as LeanFamilyDoc[];

        for (const cl of rawClones) {
          const clIdStr = String(cl._id);
          if (targetIdSet.has(clIdStr) || beforeMap.has(clIdStr)) continue;
          if (await isNodeOwnedByUser(cl, userId, ownedPages)) {
            survivingClones.push(cl);
          }
        }
      }

      if (survivingClones.length > 0) {
        const winner = selectWinningClone(doc, survivingClones);

        const winnerIdStr = String(winner._id);
        const winnerPageKey = getDeskKey(winner.pI);
        let winnerLID = extractLIDFromS(winner.s);
        if (winnerLID === 0) {
          let extraSet = allocatedLIDsByPage.get(winnerPageKey);
          if (!extraSet) {
            extraSet = new Set<number>();
            allocatedLIDsByPage.set(winnerPageKey, extraSet);
          }
          winnerLID = await allocateDeskFreeLID(
            winnerPageKey,
            userId,
            extraSet,
            txSession,
          );
        }

        const winnerNewS =
          winnerLID > 0 ? patchLIDInS(winner.s, winnerLID) : (winner.s ?? null);

        const oldOrigSnap = toMutationSnapshot(doc);
        recordDocMutation(doc, {
          ...oldOrigSnap,
          inTrash: true,
          D: repeat.isOneTimeExpired ? null : (oldOrigSnap.D ?? null),
        });
        deletedIdSet.add(docIdStr);

        const winnerTitle =
          doc.t && doc.t.length > 0 ? doc.t : (winner.t ?? "");
        const winnerD =
          winner.D !== undefined && winner.D !== null
            ? winner.D
            : !repeat.isOneTimeExpired
              ? (doc.D ?? null)
              : null;
        recordDocMutation(winner, {
          ...toMutationSnapshot(winner),
          T: 1,
          c: null,
          A: null,
          t: winnerTitle,
          s: winnerNewS,
          D: winnerD,
        });
        promotedIdSet.add(winnerIdStr);
        updatedIdSet.add(winnerIdStr);

        for (const cl of survivingClones) {
          const clIdStr = String(cl._id);
          if (clIdStr === winnerIdStr) continue;
          const clPageKey = getDeskKey(cl.pI);
          const nextA =
            clPageKey === winnerPageKey && winnerLID > 0
              ? patchMainNodeLIDInA(cl.A, winnerLID)
              : null;
          recordDocMutation(cl, {
            ...toMutationSnapshot(cl),
            c: winnerIdStr,
            A: nextA,
          });
          updatedIdSet.add(clIdStr);
        }
      } else {
        const prevSnap = toMutationSnapshot(doc);
        recordDocMutation(doc, {
          ...prevSnap,
          inTrash: true,
          D: repeat.isOneTimeExpired ? null : (prevSnap.D ?? null),
        });
        deletedIdSet.add(docIdStr);
      }
    }
  }

  let seqByDesk = new Map<string, number>();
  if (bulkOps.length > 0) {
    seqByDesk = await applyDeskSeqsToBulkOps(
      bulkOps,
      docDeskById,
      initialDeskIds,
      userId,
      txSession,
    );
    await Node.bulkWrite(bulkOps, ...sessionArgs(txSession));
  }

  const deletedIds = Array.from(deletedIdSet);
  const updatedIds = Array.from(updatedIdSet);
  const promotedIds = Array.from(promotedIdSet);
  const allMutatedIds = Array.from(new Set([...deletedIds, ...updatedIds]));

  if (deletedIds.length > 0) {
    await recordDeskChanges(
      deletedIds.map((idStr) => ({
        deskId: docDeskById.get(idStr) || "root",
        nodeId: idStr,
        op: "delete" as const,
      })),
      userId,
      now,
      seqByDesk,
      txSession,
    );
  }

  const affectedPages = await cascadeTouchAffectedPages(
    initialDeskIds,
    allMutatedIds,
    now,
    txSession,
  );

  return {
    deletedIds,
    updatedIds,
    promotedIds,
    affectedPageIds: Array.from(affectedPages),
    beforeSnapshots: Array.from(beforeMap.values()),
    afterSnapshots: Array.from(afterMap.values()),
    serverTime: now,
  };
  });
}

export async function applyFamilySnapshots(
  snapshots: NodeMutationSnapshot[],
  userId: string,
): Promise<ApplyFamilySnapshotsResult> {
  const now = new Date();
  if (!userId || !isValidObjectId(userId) || !snapshots || snapshots.length === 0) {
    return { updatedIds: [], affectedPageIds: [], serverTime: now };
  }

  const snapById = new Map<string, NodeMutationSnapshot>();
  for (const s of snapshots) {
    if (s && typeof s._id === "string" && isValidObjectId(s._id)) {
      snapById.set(s._id, s);
    }
  }
  if (snapById.size === 0) {
    return { updatedIds: [], affectedPageIds: [], serverTime: now };
  }

  const ownedPages = await getUserOwnedPageIds(userId);
  const objectIds = Array.from(snapById.keys()).map(
    (id) => new mongoose.Types.ObjectId(id),
  );

  return await runInTransaction(async (txSession) => {
    const existingDocs = (await applySessionToQuery(
      Node.find({ _id: { $in: objectIds } }),
      txSession,
    )
      .select("_id pI UI T inTrash")
      .lean()) as LeanFamilyDoc[];

  const bulkOps: Array<ReturnType<typeof buildBulkUpdateFromSnapshot>> = [];
  const updatedIds: string[] = [];
  const restoredObjIds: mongoose.Types.ObjectId[] = [];
  const deletedEntries: Array<{ deskId: string; nodeId: mongoose.Types.ObjectId }> = [];
  const initialDeskIds = new Set<string>();

  for (const doc of existingDocs) {
    if (!(await isNodeOwnedByUser(doc, userId, ownedPages))) continue;
    const idStr = String(doc._id);
    const snap = snapById.get(idStr);
    if (!snap) continue;

    const desk = getDeskKey(doc.pI);
    initialDeskIds.add(desk);
    bulkOps.push(buildBulkUpdateFromSnapshot(doc._id, snap, now));
    updatedIds.push(idStr);

    if (snap.inTrash) {
      deletedEntries.push({
        deskId: desk === "root" ? `root:${userId}` : desk,
        nodeId: doc._id,
      });
    } else {
      restoredObjIds.push(doc._id);
    }
  }

  let seqByDesk = new Map<string, number>();
  if (bulkOps.length > 0) {
    const deskById = new Map<string, string>();
    for (const doc of existingDocs) {
      deskById.set(String(doc._id), getDeskKey(doc.pI));
    }
    seqByDesk = await applyDeskSeqsToBulkOps(
      bulkOps,
      deskById,
      initialDeskIds,
      userId,
      txSession,
    );
    await Node.bulkWrite(bulkOps, ...sessionArgs(txSession));
  }

  if (restoredObjIds.length > 0) {
    await clearDeskDeleteChanges(restoredObjIds, undefined, txSession);
  }

  if (deletedEntries.length > 0) {
    const seqByScopedDesk = new Map<string, number>();
    for (const [dKey, dSeq] of seqByDesk.entries()) {
      seqByScopedDesk.set(dKey === "root" ? `root:${userId}` : dKey, dSeq);
    }
    await recordDeskChanges(
      deletedEntries.map((entry) => ({
        deskId: entry.deskId,
        nodeId: entry.nodeId,
        op: "delete" as const,
      })),
      undefined,
      now,
      seqByScopedDesk,
      txSession,
    );
  }

  const affectedPages = await cascadeTouchAffectedPages(
    initialDeskIds,
    updatedIds,
    now,
    txSession,
  );

  return {
    updatedIds,
    affectedPageIds: Array.from(affectedPages),
    serverTime: now,
  };
  });
}

export async function syncCloneFamilyRepeatMode(
  input: SyncRepeatFamilyInput,
  userId: string,
): Promise<SyncRepeatFamilyResult> {
  const now = new Date();
  if (
    !userId ||
    !isValidObjectId(userId) ||
    !input.nodeIds ||
    input.nodeIds.length === 0
  ) {
    return { updatedIds: [], affectedPageIds: [], serverTime: now };
  }

  const validIds = Array.from(
    new Set(
      input.nodeIds.filter(
        (id) => typeof id === "string" && isValidObjectId(id),
      ),
    ),
  );
  if (validIds.length === 0) {
    return { updatedIds: [], affectedPageIds: [], serverTime: now };
  }

  const ownedPages = await getUserOwnedPageIds(userId);
  const targetObjIds = validIds.map((id) => new mongoose.Types.ObjectId(id));

  return await runInTransaction(async (txSession) => {
    const rawTargets = (await applySessionToQuery(
      Node.find({
        _id: { $in: targetObjIds },
        inTrash: { $ne: true },
      }),
      txSession,
    )
      .select(FAMILY_SELECT)
      .lean()) as LeanFamilyDoc[];

  const ownedTargets: LeanFamilyDoc[] = [];
  for (const doc of rawTargets) {
    if (await isNodeOwnedByUser(doc, userId, ownedPages)) {
      ownedTargets.push(doc);
    }
  }
  if (ownedTargets.length === 0) {
    return { updatedIds: [], affectedPageIds: [], serverTime: now };
  }

  const sourceObjIds: mongoose.Types.ObjectId[] = [];
  const seenSourceIds = new Set<string>();
  for (const doc of ownedTargets) {
    const srcId =
      doc.c && isValidObjectId(String(doc.c))
        ? String(doc.c)
        : String(doc._id);
    if (!seenSourceIds.has(srcId)) {
      seenSourceIds.add(srcId);
      sourceObjIds.push(new mongoose.Types.ObjectId(srcId));
    }
  }

  const rawMembers = (await applySessionToQuery(
    Node.find({
      $or: [{ _id: { $in: sourceObjIds } }, { c: { $in: sourceObjIds } }],
      inTrash: { $ne: true },
    }),
    txSession,
  )
    .select(FAMILY_SELECT)
    .lean()) as LeanFamilyDoc[];

  const memberMap = new Map<string, LeanFamilyDoc>();
  for (const t of ownedTargets) {
    memberMap.set(String(t._id), t);
  }
  for (const m of rawMembers) {
    if (await isNodeOwnedByUser(m, userId, ownedPages)) {
      memberMap.set(String(m._id), m);
    }
  }

  const bulkOps: Array<ReturnType<typeof buildBulkUpdateFromSnapshot>> = [];
  const updatedIds: string[] = [];
  const initialDeskIds = new Set<string>();

  for (const member of memberMap.values()) {
    const { mode: curMode, days: curDays } = extractRepeatFromD(member.D);
    const curDate = daysFromStartDay.getDate(curDays);

    let nextMode: number;
    let nextDate: Date | null;
    let nextHiddenBD: boolean | undefined;

    if (input.clear) {
      nextMode = 0;
      nextDate = null;
      nextHiddenBD = false;
    } else {
      nextMode = input.mode !== undefined ? input.mode : curMode;
      if (input.date !== undefined) {
        if (input.date) {
          const parsed = new Date(input.date);
          nextDate = Number.isNaN(parsed.getTime()) ? null : parsed;
        } else {
          nextDate = null;
        }
      } else {
        nextDate = curDate;
      }
      nextHiddenBD = input.hiddenBD;
    }

    const nextD = packD(nextMode, nextDate);
    const nextS =
      nextHiddenBD !== undefined
        ? patchFlagInS(member.s, "hiddenBD", nextHiddenBD)
        : (member.s ?? null);

    const prevSnap = toMutationSnapshot(member);
    const nextSnap: NodeMutationSnapshot = {
      ...prevSnap,
      D: nextD,
      s: nextS,
    };

    const idStr = String(member._id);
    initialDeskIds.add(getDeskKey(member.pI));
    bulkOps.push(buildBulkUpdateFromSnapshot(member._id, nextSnap, now));
    updatedIds.push(idStr);
  }

  if (bulkOps.length > 0) {
    const deskById = new Map<string, string>();
    for (const m of memberMap.values()) {
      deskById.set(String(m._id), getDeskKey(m.pI));
    }
    await applyDeskSeqsToBulkOps(
      bulkOps,
      deskById,
      initialDeskIds,
      userId,
      txSession,
    );
    await Node.bulkWrite(bulkOps, ...sessionArgs(txSession));
  }

  const affectedPages = await cascadeTouchAffectedPages(
    initialDeskIds,
    updatedIds,
    now,
    txSession,
  );

  return {
    updatedIds,
    affectedPageIds: Array.from(affectedPages),
    serverTime: now,
  };
  });
}

