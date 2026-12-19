import crypto from "crypto";
import mongoose from "mongoose";
import { Node } from "../models/Node";
import { NodeBody } from "../models/NodeBody";
import { canUserAccessPage, isValidObjectId } from "./nodeAccess.service";
import {
  NODE_BODY_THRESHOLD_BYTES,
  buildNodeBodyPreview,
  getUtf8ByteLength,
} from "../../../shared/utils/nodeBody";
import { sessionArgs, sessionOptions } from "../utils/mongoTransaction";

export interface SplitNodeTextResult {
  shouldOffload: boolean;
  previewText: string;
  fullText: string;
  hash: string;
  byteLength: number;
}

export function computeBodyHash(fullText: string): string {
  return crypto.createHash("sha256").update(fullText, "utf8").digest("hex");
}

export function splitNodeTextForStorage(
  text: string,
  thresholdBytes = NODE_BODY_THRESHOLD_BYTES,
): SplitNodeTextResult {
  const byteLength = getUtf8ByteLength(text);
  const hash = computeBodyHash(text);
  if (byteLength > thresholdBytes) {
    return {
      shouldOffload: true,
      previewText: buildNodeBodyPreview(text),
      fullText: text,
      hash,
      byteLength,
    };
  }
  return {
    shouldOffload: false,
    previewText: text,
    fullText: text,
    hash,
    byteLength,
  };
}

export async function upsertNodeBody(
  nodeId: string | mongoose.Types.ObjectId,
  userId: string | mongoose.Types.ObjectId | undefined,
  fullText: string,
  session?: mongoose.ClientSession,
): Promise<{ hash: string; byteLength: number; updatedAt: Date }> {
  const objNodeId =
    typeof nodeId === "string" ? new mongoose.Types.ObjectId(nodeId) : nodeId;
  const objUserId =
    userId && isValidObjectId(String(userId))
      ? new mongoose.Types.ObjectId(String(userId))
      : undefined;

  const hash = computeBodyHash(fullText);
  const byteLength = getUtf8ByteLength(fullText);
  const updatedAt = new Date();

  const updateDoc: Record<string, unknown> = {
    fullText,
    hash,
    byteLength,
    updatedAt,
  };
  if (objUserId) {
    updateDoc.UI = objUserId;
  }

  await NodeBody.findOneAndUpdate(
    { nodeId: objNodeId },
    {
      $set: updateDoc,
      $setOnInsert: { nodeId: objNodeId },
    },
    { upsert: true, ...sessionOptions(session) },
  );

  return { hash, byteLength, updatedAt };
}

export async function getNodeBodiesMap(
  nodeIds: (string | mongoose.Types.ObjectId)[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const validObjIds = nodeIds
    .map((id) =>
      typeof id === "string"
        ? isValidObjectId(id)
          ? new mongoose.Types.ObjectId(id)
          : null
        : id,
    )
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  if (validObjIds.length === 0) return result;

  const docs = await NodeBody.find({ nodeId: { $in: validObjIds } })
    .select("nodeId fullText")
    .lean();

  for (const doc of docs) {
    result.set(String(doc.nodeId), doc.fullText);
  }
  return result;
}

export async function deleteNodeBodiesByNodeIds(
  nodeIds: (string | mongoose.Types.ObjectId)[],
  session?: mongoose.ClientSession,
): Promise<number> {
  const validObjIds = nodeIds
    .map((id) =>
      typeof id === "string"
        ? isValidObjectId(id)
          ? new mongoose.Types.ObjectId(id)
          : null
        : id,
    )
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  if (validObjIds.length === 0) return 0;

  const res = await NodeBody.deleteMany(
    { nodeId: { $in: validObjIds } },
    ...sessionArgs(session),
  );
  return res.deletedCount ?? 0;
}

export interface NodeBodyResponseDto {
  nodeId: string;
  fullText: string;
  hash: string;
  byteLength: number;
  updatedAt: string;
}

export async function getNodeBodyForUser(
  nodeId: string,
  userId?: string,
): Promise<NodeBodyResponseDto> {
  if (!isValidObjectId(nodeId)) {
    const err = new Error("Некорректный ID ноды") as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const node = await Node.findById(nodeId)
    .select("_id UI pI t hasBody lU")
    .lean();

  if (!node) {
    const err = new Error("Нода не найдена") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const pageId = node.pI ? String(node.pI) : "root";
  const isOwner = Boolean(userId && node.UI && String(node.UI) === String(userId));
  const canReadPage =
    pageId === "root"
      ? isOwner
      : await canUserAccessPage(pageId, userId, "read");

  if (!isOwner && !canReadPage) {
    const err = new Error("Доступ к содержимому ноды запрещён") as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }

  const bodyDoc = await NodeBody.findOne({ nodeId: node._id })
    .select("fullText hash byteLength updatedAt")
    .lean();

  if (bodyDoc) {
    return {
      nodeId: String(node._id),
      fullText: bodyDoc.fullText,
      hash: bodyDoc.hash,
      byteLength: bodyDoc.byteLength,
      updatedAt:
        bodyDoc.updatedAt instanceof Date
          ? bodyDoc.updatedAt.toISOString()
          : new Date(bodyDoc.updatedAt).toISOString(),
    };
  }

  const fallbackText = typeof node.t === "string" ? node.t : "";
  return {
    nodeId: String(node._id),
    fullText: fallbackText,
    hash: computeBodyHash(fallbackText),
    byteLength: getUtf8ByteLength(fallbackText),
    updatedAt:
      node.lU instanceof Date
        ? node.lU.toISOString()
        : new Date().toISOString(),
  };
}
