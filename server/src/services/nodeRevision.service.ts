import mongoose from "mongoose";
import { Node } from "../models/Node";
import { NodeRevision } from "../models/NodeRevision";
import { assertNodeOwned, isValidObjectId } from "./nodeAccess.service";
import {
  allocateDeskSeq,
  cascadeTouchAffectedPages,
  touchClonesLU,
} from "./nodeMutation.helper";

export const REVISION_COALESCE_MS = 5 * 60 * 1000;

export function isLargeTextShrink(prevText: string, nextText: string): boolean {
  const prevLen = prevText.length;
  const nextLen = nextText.length;
  if (nextLen >= prevLen) return false;
  return prevLen - nextLen >= 100 || (prevLen >= 40 && nextLen <= prevLen * 0.5);
}

export interface SaveRevisionInput {
  nodeId: mongoose.Types.ObjectId | string;
  userId: mongoose.Types.ObjectId | string;
  prevV: number;
  prevText: string;
  nextText: string;
  now?: Date;
  force?: boolean;
}

/**
 * Сохраняет снимок предыдущего текста ноды в `NodeRevision` с учётом окна коалесценции (5 минут)
 * или принудительно перед крупным сокращением текста / откатом.
 */
export async function maybeSaveNodeRevision({
  nodeId,
  userId,
  prevV,
  prevText,
  nextText,
  now = new Date(),
  force = false,
}: SaveRevisionInput): Promise<boolean> {
  if (prevText === nextText || prevText.trim().length === 0) {
    return false;
  }

  const nodeObjId =
    typeof nodeId === "string" ? new mongoose.Types.ObjectId(nodeId) : nodeId;
  const userObjId =
    typeof userId === "string" ? new mongoose.Types.ObjectId(userId) : userId;

  const isMocked = Boolean((NodeRevision.findOne as unknown as { mock?: unknown })?.mock);
  if (mongoose.connection.readyState === 0 && !isMocked) {
    return false;
  }

  const latest = await NodeRevision.findOne({ nodeId: nodeObjId })
    .sort({ createdAt: -1 })
    .select("createdAt t")
    .lean();

  if (latest && latest.t === prevText) {
    return false;
  }

  if (!force && latest) {
    const elapsed = now.getTime() - new Date(latest.createdAt).getTime();
    if (elapsed < REVISION_COALESCE_MS && !isLargeTextShrink(prevText, nextText)) {
      return false;
    }
  }

  await NodeRevision.create({
    nodeId: nodeObjId,
    userId: userObjId,
    v: prevV,
    t: prevText,
    createdAt: now,
  });

  return true;
}

export async function getNodeRevisions(nodeIdStr: string, userId: string) {
  if (!isValidObjectId(nodeIdStr)) {
    const err = new Error("Некорректный ID ноды") as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const node = await Node.findById(nodeIdStr).select("_id pI UI").lean();
  if (!node) {
    const err = new Error("Нода не найдена") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  await assertNodeOwned(node, userId);

  const revisions = await NodeRevision.find({
    nodeId: new mongoose.Types.ObjectId(nodeIdStr),
  })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  return revisions.map((rev) => ({
    _id: String(rev._id),
    nodeId: String(rev.nodeId),
    v: rev.v,
    t: rev.t,
    createdAt:
      rev.createdAt instanceof Date
        ? rev.createdAt.toISOString()
        : String(rev.createdAt),
  }));
}

export async function restoreNodeRevision(
  nodeIdStr: string,
  revIdStr: string,
  userId: string,
) {
  if (!isValidObjectId(nodeIdStr) || !isValidObjectId(revIdStr)) {
    const err = new Error("Некорректный ID ноды или ревизии") as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const nodeObjId = new mongoose.Types.ObjectId(nodeIdStr);
  const revObjId = new mongoose.Types.ObjectId(revIdStr);

  const node = await Node.findById(nodeObjId).select("_id pI UI t v").lean();
  if (!node) {
    const err = new Error("Нода не найдена") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  await assertNodeOwned(node, userId);

  const revision = await NodeRevision.findOne({
    _id: revObjId,
    nodeId: nodeObjId,
  }).lean();
  if (!revision) {
    const err = new Error("Ревизия не найдена") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const now = new Date();
  const prevText = typeof node.t === "string" ? node.t : "";
  const prevV = typeof node.v === "number" ? node.v : 1;

  if (prevText !== revision.t && prevText.trim().length > 0) {
    await maybeSaveNodeRevision({
      nodeId: nodeObjId,
      userId,
      prevV,
      prevText,
      nextText: revision.t,
      now,
      force: true,
    });
  }

  const deskId = node.pI ? String(node.pI) : "root";
  const seq = await allocateDeskSeq(deskId, userId);

  const updatedNode = await Node.findOneAndUpdate(
    { _id: nodeObjId },
    {
      $set: {
        t: revision.t,
        lU: now,
        seq,
      },
      $inc: { v: 1 },
    },
    { new: true },
  ).lean();

  if (!updatedNode) {
    const err = new Error("Не удалось обновить ноду") as Error & {
      status?: number;
    };
    err.status = 500;
    throw err;
  }

  await touchClonesLU([nodeObjId], now);
  await cascadeTouchAffectedPages([deskId], [nodeObjId], now);

  return {
    node: updatedNode,
    deskId,
    serverTime: now,
  };
}
