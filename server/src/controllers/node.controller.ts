import type { Request, Response } from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import { Node } from "../models/Node";
import { patchLIDInS } from "../../../shared/types/INodeDB";
import type { AuthRequest } from "../middleware/auth.middleware";
import {
  bulkSaveNodes,
  canUserAccessPage,
  createQuickNode,
  deleteNodeById,
  deleteNodesByIds,
  findQuickTargets,
  getDeskManifest,
  getNodesAndPageByNodeId,
  getPlanSubtreeNodes,
  isValidObjectId,
  resolveParentDeskIds,
} from "../services/node.service";
import { sseService, type SSEClient } from "../services/sse.service";
import {
  clearAllTrash,
  getTrashNodes,
  purgeTrashNode,
  restoreTrashNode,
} from "../services/nodeTrash.service";
import { reorderOutNodes } from "../services/nodeOutProjection.service";
import {
  deleteNodesWithFamilyLogic,
  applyFamilySnapshots,
  syncCloneFamilyRepeatMode,
  type NodeMutationSnapshot,
} from "../services/cloneFamily.service";
import {
  getNodeRevisions,
  restoreNodeRevision,
} from "../services/nodeRevision.service";
import { getNodeBodyForUser } from "../services/nodeBody.service";

export interface BroadcastAffectedDesksOptions {
  deskIds: Iterable<string>;
  nodeIds?: (string | mongoose.Types.ObjectId)[] | undefined;
  userId?: string | undefined;
  senderId?: string | undefined;
  serverTime?: Date | string | undefined;
  extraPayload?: Record<string, unknown> | undefined;
  inlineNodes?: unknown[] | undefined;
  inlineTargetDeskId?: string | undefined;
  removedOutIdsByDesk?: Map<string, string[]> | undefined;
}

export async function broadcastAffectedDesks({
  deskIds,
  nodeIds = [],
  userId,
  senderId,
  serverTime = new Date(),
  extraPayload,
  inlineNodes,
  inlineTargetDeskId,
  removedOutIdsByDesk,
}: BroadcastAffectedDesksOptions): Promise<string[]> {
  const affectedDesks = new Set<string>(deskIds);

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
    const clones = await Node.find({
      c: { $in: validObjIds },
      inTrash: { $ne: true },
    })
      .select("pI")
      .lean();

    for (const cl of clones) {
      affectedDesks.add(cl.pI ? String(cl.pI) : "root");
    }
  }

  const parentDesks = await resolveParentDeskIds(Array.from(affectedDesks));
  for (const pd of parentDesks) {
    affectedDesks.add(pd);
  }

  const serverTimeIso =
    typeof serverTime === "string" ? serverTime : serverTime.toISOString();

  const targetUserIds = new Set<string>();
  if (userId) {
    targetUserIds.add(userId);
  }

  for (const deskId of affectedDesks) {
    if (deskId === "root" && !userId) continue;
    const channelId = deskId === "root" && userId ? `root:${userId}` : deskId;
    const removedForThisDesk = removedOutIdsByDesk?.get(deskId);

    const shouldAttachInline =
      Boolean(inlineNodes && inlineNodes.length > 0 && inlineTargetDeskId) &&
      deskId === inlineTargetDeskId;

    const payload = {
      type: "nodes_updated",
      deskId,
      senderId,
      serverTime: serverTimeIso,
      ...(removedForThisDesk && removedForThisDesk.length > 0
        ? { removedIds: removedForThisDesk }
        : {}),
      ...extraPayload,
      ...(shouldAttachInline ? { inlineNodes } : {}),
    };

    sseService.broadcastToDesk(channelId, payload, senderId);

    for (const uid of targetUserIds) {
      sseService.broadcastToDesk(`user:${uid}`, payload, undefined);
    }
  }
  return Array.from(affectedDesks);
}

export const getDeskManifestController = async (req: Request, res: Response) => {
  try {
    const nodeId = req.params["nodeId"] as string;
    const userId = (req as AuthRequest).user?.id;

    if (!nodeId) {
      return res.status(400).json({ message: "Не указан nodeId" });
    }

    if (nodeId !== "root") {
      const hasAccess = await canUserAccessPage(nodeId, userId, "read");
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied" });
      }
    }

    const manifest = await getDeskManifest(nodeId, userId);
    return res.json(manifest);
  } catch (err: unknown) {
    console.error("[getDeskManifest Error]:", err);
    return res.status(500).json({ message: "Ошибка получения манифеста" });
  }
};

export const getNodesByParentNodeId = async (req: Request, res: Response) => {
  try {
    const nodeId = req.params["nodeId"] as string;
    const sinceParam = req.query["since"] as string | undefined;
    let since: Date | undefined;
    if (sinceParam !== undefined && sinceParam !== "") {
      since = new Date(sinceParam);
      if (isNaN(since.getTime())) {
        return res.status(400).json({ message: "Некорректный параметр since" });
      }
    }
    const afterSeqParam = req.query["afterSeq"] as string | undefined;
    let afterSeq: number | undefined;
    if (afterSeqParam !== undefined && afterSeqParam !== "") {
      const parsedSeq = Number(afterSeqParam);
      if (!Number.isInteger(parsedSeq) || parsedSeq < 0) {
        return res.status(400).json({ message: "Некорректный параметр afterSeq" });
      }
      afterSeq = parsedSeq;
    }
    const userId = (req as AuthRequest).user?.id;

    const result = await getNodesAndPageByNodeId(nodeId, userId, since, afterSeq);
    res.json(result);
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status || 500;
    if (status >= 500) {
      console.error("[getNodesByParentNodeId Error]:", err);
    }
    const message = err instanceof Error ? err.message : "Ошибка загрузки desk";
    res.status(status).json({ message });
  }
};

export const getPlanSubtreeController = async (req: Request, res: Response) => {
  try {
    const nodeId = req.params["nodeId"] as string;
    const userId = (req as AuthRequest).user?.id;
    const result = await getPlanSubtreeNodes(nodeId, userId);
    res.json(result);
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status || 500;
    if (status >= 500) {
      console.error("[getPlanSubtree Error]:", err);
    }
    const message =
      err instanceof Error ? err.message : "Ошибка загрузки поддерева планёра";
    res.status(status).json({ message });
  }
};

export const getSSETicketController = (req: Request, res: Response) => {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) {
    return res.status(401).json({ error: "Не авторизован" });
  }
  const ticket = sseService.createTicket(userId);
  res.json({ ticket });
};

export const userEventsController = async (req: Request, res: Response) => {
  const userId = (req as AuthRequest).user?.id;
  const clientId =
    (req.query["clientId"] as string) ||
    (req.headers["x-client-id"] as string) ||
    undefined;

  if (!userId) {
    return res.status(401).json({ message: "Требуется авторизация" });
  }

  if (
    res.writableEnded ||
    Boolean((res as unknown as { destroyed?: boolean }).destroyed)
  )
    return;

  let closed = false;
  let cleanup = () => {};

  req.on("close", () => {
    closed = true;
    cleanup();
  });
  res.on("error", () => {
    closed = true;
    cleanup();
  });

  try {
    const channelId = `user:${userId}`;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    if (closed || res.writableEnded) return;
    res.write(": connected\n\n");

    const sseClient: SSEClient = {
      id: `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      clientId,
      userId,
      res,
    };

    const unsubscribe = sseService.subscribe(channelId, sseClient);

    const pingInterval = setInterval(() => {
      if (closed || res.writableEnded) {
        cleanup();
        return;
      }
      try {
        res.write(": ping\n\n");
        res.write("event: ping\ndata: {}\n\n");
      } catch {
        cleanup();
      }
    }, 25000);

    cleanup = () => {
      clearInterval(pingInterval);
      unsubscribe();
    };
  } catch (err) {
    cleanup();
    if (!res.headersSent && !res.writableEnded) {
      res.status(500).json({ message: "Ошибка подключения к событиям" });
    }
  }
};

export const deskEventsController = async (req: Request, res: Response) => {
  const nodeId = (req.params["nodeId"] as string) || "root";
  const clientId =
    (req.query["clientId"] as string) ||
    (req.headers["x-client-id"] as string) ||
    undefined;
  const userId = (req as AuthRequest).user?.id;

  if (
    res.writableEnded ||
    Boolean((res as unknown as { destroyed?: boolean }).destroyed)
  )
    return;

  let closed = false;
  let cleanup = () => {};

  req.on("close", () => {
    closed = true;
    cleanup();
  });
  res.on("error", () => {
    closed = true;
    cleanup();
  });

  try {
    const hasAccess = await canUserAccessPage(nodeId, userId, "read");
    if (closed || res.writableEnded) return;

    if (!hasAccess) {
      return res
        .status(403)
        .json({ message: "Доступ к событиям страницы запрещён" });
    }

    const channelId = nodeId === "root" && userId ? `root:${userId}` : nodeId;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    if (closed || res.writableEnded) return;
    res.write(": connected\n\n");

    const sseClient: SSEClient = {
      id: `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      clientId,
      userId,
      res,
    };

    const unsubscribe = sseService.subscribe(channelId, sseClient);

    const pingInterval = setInterval(() => {
      if (closed || res.writableEnded) {
        cleanup();
        return;
      }
      try {
        res.write(": ping\n\n");
        res.write("event: ping\ndata: {}\n\n");
      } catch {
        cleanup();
      }
    }, 25000);

    cleanup = () => {
      clearInterval(pingInterval);
      unsubscribe();
    };
  } catch (err) {
    cleanup();
    if (!res.headersSent && !res.writableEnded) {
      res.status(500).json({ message: "Ошибка подключения к событиям" });
    }
  }
};

const mutationCache = new Map<string, { response: any; timestamp: number }>();
const inFlightMutations = new Map<string, Promise<any>>();
const MUTATION_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_MUTATION_ID_LENGTH = 128;

function cleanupMutationCache() {
  const now = Date.now();
  for (const [key, entry] of mutationCache.entries()) {
    if (now - entry.timestamp > MUTATION_CACHE_TTL_MS) {
      mutationCache.delete(key);
    }
  }
}

export const saveNodesController = async (req: Request, res: Response) => {
  try {
    const rawMutationId =
      typeof req.header === "function"
        ? req.header("X-Mutation-Id")
        : ((req.headers?.["x-mutation-id"] ??
            req.headers?.["X-Mutation-Id"]) as string | undefined);
    const mutationId =
      typeof rawMutationId === "string" && rawMutationId.trim().length > 0
        ? rawMutationId.trim()
        : undefined;

    if (mutationId && mutationId.length > MAX_MUTATION_ID_LENGTH) {
      return res
        .status(400)
        .json({ message: "Превышена максимальная длина X-Mutation-Id (128)" });
    }

    const { nodes } = req.body;
    const userId = (req as AuthRequest).user?.id;
    const senderId = (req.headers?.["x-client-id"] as string) || undefined;

    if (!Array.isArray(nodes)) {
      return res.status(400).json({ message: "Ожидался массив нод" });
    }

    const cacheKey = mutationId ? `${userId ?? "anon"}:${mutationId}` : undefined;
    if (cacheKey) {
      const cached = mutationCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < MUTATION_CACHE_TTL_MS) {
        return res.json(cached.response);
      }
      const inFlight = inFlightMutations.get(cacheKey);
      if (inFlight) {
        const responsePayload = await inFlight;
        return res.json(responsePayload);
      }
    }

    const executeSave = async () => {
      const saveResult = await bulkSaveNodes(nodes, userId);
    const ids = Array.isArray(saveResult) ? saveResult : saveResult.ids;
    const serverTime =
      (!Array.isArray(saveResult) && saveResult.serverTime) || new Date();
    const affectedPageIds: string[] =
      (!Array.isArray(saveResult) && saveResult.affectedPageIds) || [];

    const affectedDesks = new Set<string>(affectedPageIds);

    for (const n of nodes) {
      const pid = n.pI ?? n.pageId;
      if (
        pid === "root" ||
        pid === null ||
        pid === "" ||
        (pid === undefined && !n._id)
      ) {
        affectedDesks.add("root");
        break;
      }
    }

    const movedOutMap = !Array.isArray(saveResult)
      ? saveResult.movedOutIdsByDesk
      : undefined;

    const savedIds = (
      Array.isArray(saveResult) ? saveResult : saveResult.ids
    ).filter((id): id is string => typeof id === "string");

    const rejectedDeletedIds =
      (!Array.isArray(saveResult) && saveResult.rejectedDeletedIds) || [];
    const versions = (!Array.isArray(saveResult) && saveResult.versions) || {};
    const mergedNodes =
      (!Array.isArray(saveResult) && (saveResult as any).mergedNodes) ||
      undefined;
    const reassignedLIDs =
      (!Array.isArray(saveResult) && (saveResult as any).reassignedLIDs) ||
      undefined;

    const rejectedDeletedSet = new Set<string>(rejectedDeletedIds);
    const mergedMap = new Map<string, Record<string, any>>();
    if (Array.isArray(mergedNodes)) {
      for (const m of mergedNodes) {
        if (m && m._id) mergedMap.set(String(m._id), m);
      }
    }

    const savedEntries: Array<{ raw: any; id: string }> = [];
    for (let idx = 0; idx < nodes.length; idx++) {
      const n = nodes[idx];
      const assignedId =
        (Array.isArray(saveResult) ? saveResult[idx] : saveResult.ids?.[idx]) ||
        n?._id;
      const idStr = assignedId ? String(assignedId) : "";
      if (!idStr) continue;
      if (rejectedDeletedSet.has(idStr)) continue;
      if (!Array.isArray(saveResult) && versions[idStr] === undefined) {
        continue;
      }
      savedEntries.push({ raw: n, id: idStr });
    }

    let inlineNodes: any[] | undefined = undefined;
    let inlineTargetDeskId: string | undefined = undefined;
    if (savedEntries.length > 0 && savedEntries.length <= 10) {
      const builtItems: Array<{ doc: Record<string, any>; deskId: string | undefined }> = [];
      let allEligible = true;
      for (const { raw, id } of savedEntries) {
        const mergedDoc = mergedMap.get(id);
        const effectiveType = mergedDoc?.T ?? raw.T;
        const effectiveClone = mergedDoc?.c ?? raw.c;
        if (effectiveType === 4 || effectiveClone || raw.isPage) {
          allEligible = false;
          break;
        }
        const {
          UI: _ui,
          __v: _v,
          dirtyFields: _df,
          baseV: _bv,
          baseS: _bs,
          restore: _res,
          lastOpId: _lop,
          ...cleanRaw
        } = raw;
        const baseDoc: Record<string, any> = mergedDoc
          ? { ...mergedDoc }
          : { ...cleanRaw };
        delete baseDoc.UI;
        delete baseDoc.__v;
        delete baseDoc.dirtyFields;
        delete baseDoc.baseV;
        delete baseDoc.baseS;
        delete baseDoc.restore;
        delete baseDoc.lastOpId;

        const assignedV = versions[id] ?? baseDoc.v ?? 1;
        baseDoc._id = id;
        baseDoc.v = assignedV;
        baseDoc.lU = serverTime;

        const newLID = reassignedLIDs?.[id];
        if (typeof newLID === "number" && typeof baseDoc.s === "number") {
          baseDoc.s = patchLIDInS(baseDoc.s, newLID);
        }

        const rawPI = mergedDoc ? mergedDoc.pI : raw.pI;
        const resolvedDesk =
          rawPI === "root" || rawPI === null || rawPI === ""
            ? "root"
            : rawPI !== undefined
              ? String(rawPI)
              : !raw._id
                ? "root"
                : undefined;

        builtItems.push({ doc: baseDoc, deskId: resolvedDesk });
      }

      if (allEligible && builtItems.length > 0) {
        const firstDesk = builtItems[0]?.deskId;
        if (firstDesk && builtItems.every((item) => item.deskId === firstDesk)) {
          inlineTargetDeskId = firstDesk;
          inlineNodes = builtItems.map((item) => item.doc);
          if (JSON.stringify(inlineNodes).length > 16 * 1024) {
            inlineNodes = undefined;
            inlineTargetDeskId = undefined;
          }
        }
      }
    }

    const affected = await broadcastAffectedDesks({
      deskIds: affectedDesks,
      nodeIds: savedIds,
      userId,
      senderId,
      serverTime,
      removedOutIdsByDesk: movedOutMap,
      ...(inlineNodes && inlineTargetDeskId
        ? { inlineNodes, inlineTargetDeskId }
        : {}),
    });

    const finalAffectedDesks = Array.from(
      new Set([...(affected || []), ...affectedDesks]),
    );
    const movedOutObj: Record<string, string[]> = {};
    if (movedOutMap) {
      for (const [k, v] of movedOutMap.entries()) {
        movedOutObj[k] = v;
      }
    }

    const responsePayload = {
      ids,
      versions,
      serverTime,
      updatedAt: serverTime,
      rejectedDeletedIds,
      affectedPageIds: finalAffectedDesks,
      movedOutIdsByDesk: movedOutObj,
      ...(mergedNodes && mergedNodes.length > 0 ? { mergedNodes } : {}),
      ...(reassignedLIDs && Object.keys(reassignedLIDs).length > 0
        ? { reassignedLIDs }
        : {}),
    };

      if (cacheKey) {
        if (mutationCache.size > 1000) cleanupMutationCache();
        mutationCache.set(cacheKey, { response: responsePayload, timestamp: Date.now() });
      }

      return responsePayload;
    };

    if (cacheKey) {
      const mutationPromise = executeSave().finally(() => {
        inFlightMutations.delete(cacheKey);
      });
      inFlightMutations.set(cacheKey, mutationPromise);
      const responsePayload = await mutationPromise;
      return res.json(responsePayload);
    }

    const responsePayload = await executeSave();
    return res.json(responsePayload);
  } catch (err: unknown) {
    console.error("[saveNodes Error]:", err);
    res.status(500).json({ message: "Ошибка сохранения нод" });
  }
};

export const deleteNodeController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    const senderId = (req.headers["x-client-id"] as string) || undefined;
    const bodyIds = Array.isArray(req.body?.ids)
      ? (req.body.ids as string[])
      : null;

    if (bodyIds) {
      const validIds = bodyIds.filter(
        (id) => typeof id === "string" && isValidObjectId(id),
      );
      if (validIds.length === 0) {
        return res.status(400).json({ message: "Невалидный список ids" });
      }
      const deleteResult = await deleteNodesByIds(validIds, userId);
      const affected = await broadcastAffectedDesks({
        deskIds: deleteResult.affectedPageIds || [],
        nodeIds: deleteResult.allowedIds || [],
        userId,
        senderId,
        serverTime: deleteResult.serverTime,
        extraPayload: { deletedIds: deleteResult.allowedIds },
      });
      const st =
        typeof deleteResult.serverTime === "string"
          ? deleteResult.serverTime
          : (deleteResult.serverTime as Date)?.toISOString?.() ||
            new Date().toISOString();
      return res.json({
        success: true,
        ids: deleteResult.allowedIds || [],
        serverTime: st,
        affectedPageIds:
          affected || Array.from(deleteResult.affectedPageIds || []),
      });
    }

    const id = req.params["id"] as string;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: "Невалидный id" });
    }
    const deletedNode = await deleteNodeById(id, userId);
    if (!deletedNode) {
      return res
        .status(404)
        .json({ error: "Нода не найдена или нет прав для удаления" });
    }

    const deskId = deletedNode.pI ? String(deletedNode.pI) : "root";
    const serverTime =
      (deletedNode as { lU?: Date | string | null })?.lU || new Date();
    const affected = await broadcastAffectedDesks({
      deskIds: [deskId],
      nodeIds: [id],
      userId,
      senderId,
      serverTime,
      extraPayload: { deletedIds: [id] },
    });
    const st =
      typeof serverTime === "string"
        ? serverTime
        : (serverTime as Date)?.toISOString?.() || new Date().toISOString();
    res.json({
      success: true,
      id,
      serverTime: st,
      affectedPageIds: affected || [deskId],
    });
  } catch (err: unknown) {
    console.error("[deleteNode Error]:", err);
    res.status(500).json({ message: "Ошибка удаления ноды" });
  }
};

const checkApiKey = (req: Request): boolean => {
  const secretKey = process.env.API_SECRET_KEY;
  if (!secretKey) return false;
  const authHeader = req.headers.authorization;
  const apiKey =
    (req.headers["x-api-key"] as string) ||
    (authHeader && authHeader.startsWith("Bearer ")
      ? authHeader.split(" ")[1]
      : null);
  if (!apiKey) return false;
  const keyBuf = Buffer.from(apiKey);
  const secretBuf = Buffer.from(secretKey);
  if (keyBuf.length !== secretBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, secretBuf);
};

export const getQuickTargetsController = async (
  req: Request,
  res: Response,
) => {
  try {
    if (!checkApiKey(req)) {
      return res.status(401).json({ message: "Неверный API ключ" });
    }

    const rawQ = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const marker = (rawQ || ">>").slice(0, 64);
    const pageId =
      typeof req.query.pI === "string"
        ? req.query.pI
        : typeof req.query.pageId === "string"
          ? req.query.pageId
          : undefined;

    const userId =
      (req as AuthRequest).user?.id ||
      (typeof req.headers["x-user-id"] === "string"
        ? req.headers["x-user-id"]
        : undefined);

    const targets = await findQuickTargets(marker, pageId, userId);
    res.json({ success: true, targets });
  } catch (err: unknown) {
    console.error("[getQuickTargets Error]:", err);
    res.status(500).json({ message: "Ошибка получения списка целей" });
  }
};

export const quickAddNodeController = async (req: Request, res: Response) => {
  try {
    if (!checkApiKey(req)) {
      return res.status(401).json({ message: "Неверный API ключ" });
    }

    let rawText = "";
    let customParentTitle: string | undefined;
    let customPageId: string | undefined;
    let customParentLID: number | undefined;
    let customTab: number | undefined;
    let customIndex: number | undefined;
    let customUserId: string | undefined =
      (req as AuthRequest).user?.id ||
      (typeof req.headers["x-user-id"] === "string"
        ? req.headers["x-user-id"]
        : undefined);
    let customS: number | undefined;

    if (typeof req.body === "string") {
      rawText = req.body.trim();
    } else if (req.body && typeof req.body === "object") {
      rawText = (req.body.text || req.body.t || req.body.title || "")
        .toString()
        .trim();
      customParentTitle =
        typeof req.body.parentTitle === "string"
          ? req.body.parentTitle.trim()
          : undefined;
      customPageId =
        typeof req.body.pI === "string"
          ? req.body.pI
          : typeof req.body.pageId === "string"
            ? req.body.pageId
            : undefined;
      if (req.body.parentLID !== undefined) {
        const parsed = Number(req.body.parentLID);
        if (!isNaN(parsed)) customParentLID = parsed;
      }
      if (req.body.tab !== undefined) {
        const parsed = Number(req.body.tab);
        if (!isNaN(parsed)) customTab = parsed;
      }
      if (req.body.index !== undefined) {
        const parsed = Number(req.body.index);
        if (!isNaN(parsed)) customIndex = parsed;
      }
      if (req.body.s !== undefined) {
        const parsed = Number(req.body.s);
        if (!isNaN(parsed)) customS = parsed;
      }
      if (req.body.UI || req.body.userId) {
        customUserId = req.body.UI || req.body.userId;
      }
    }

    if (!rawText) {
      return res
        .status(400)
        .json({ message: "Текст ноды не может быть пустым" });
    }

    const node = await createQuickNode({
      rawText,
      customParentTitle,
      customPageId,
      customParentLID,
      customTab,
      customIndex,
      customUserId,
      customS,
    });

    const targetDesk = node.pageId || "root";
    const resolvedOwnerId =
      (customUserId && isValidObjectId(String(customUserId))
        ? String(customUserId)
        : process.env.ADMIN_USER_ID) || undefined;

    await broadcastAffectedDesks({
      deskIds: [targetDesk],
      userId: resolvedOwnerId,
    });

    res.status(201).json({
      success: true,
      node,
    });
  } catch (err: unknown) {
    const status =
      typeof (err as { status?: number })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status >= 500) {
      console.error("[quickAddNode Error]:", err);
    }
    const message =
      status < 500
        ? err instanceof Error
          ? err.message
          : "Ошибка быстрого добавления ноды"
        : "Ошибка быстрого добавления ноды";
    res.status(status).json({ message });
  }
};

export const getTrashNodesController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const items = await getTrashNodes(userId);
    return res.json({ items });
  } catch (err: unknown) {
    console.error("[getTrashNodes Error]:", err);
    return res.status(500).json({ message: "Ошибка получения корзины" });
  }
};

export const restoreTrashNodeController = async (
  req: Request,
  res: Response,
) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const id = req.params["id"] as string;
    if (!id || !isValidObjectId(id)) {
      return res.status(400).json({ message: "Некорректный ID ноды" });
    }

    const result = await restoreTrashNode(id, userId);
    if (result.restoredIds.length === 0) {
      return res.status(404).json({ message: "Нода не найдена в корзине" });
    }

    const senderId = (req.headers["x-client-id"] as string) || undefined;
    await broadcastAffectedDesks({
      deskIds: result.affectedPageIds.length > 0
        ? result.affectedPageIds
        : [result.deskId || "root"],
      nodeIds: result.restoredIds,
      userId,
      senderId,
      serverTime: result.serverTime,
    });

    return res.json({
      success: true,
      restoredIds: result.restoredIds,
      deskId: result.deskId,
      serverTime: result.serverTime.toISOString(),
      affectedPageIds: result.affectedPageIds,
    });
  } catch (err: unknown) {
    const status =
      typeof (err as { status?: number })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status >= 500) {
      console.error("[restoreTrashNode Error]:", err);
    }
    return res.status(status).json({
      message:
        err instanceof Error ? err.message : "Ошибка восстановления ноды",
    });
  }
};

export const purgeTrashNodeController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const id = req.params["id"] as string;
    if (!id || !isValidObjectId(id)) {
      return res.status(400).json({ message: "Некорректный ID ноды" });
    }

    const result = await purgeTrashNode(id, userId);
    if (result.deletedCount === 0) {
      return res.status(404).json({ message: "Нода не найдена в корзине" });
    }

    return res.json({
      success: true,
      deletedId: result.deletedId,
      deletedCount: result.deletedCount,
    });
  } catch (err: unknown) {
    const status =
      typeof (err as { status?: number })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status >= 500) {
      console.error("[purgeTrashNode Error]:", err);
    }
    return res.status(status).json({
      message:
        err instanceof Error ? err.message : "Ошибка удаления ноды из базы",
    });
  }
};

export const clearTrashController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }

    const result = await clearAllTrash(userId);
    return res.json({
      success: true,
      deletedCount: result.deletedCount,
    });
  } catch (err: unknown) {
    console.error("[clearTrash Error]:", err);
    return res.status(500).json({ message: "Ошибка очистки корзины" });
  }
};

export const reorderOutNodesController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const { targetPageId, updates } = req.body as {
      targetPageId: string;
      updates: Array<{
        nodeId: string;
        parentLID: number;
        tab: number;
        index: number;
      }>;
    };

    const { updatedIds, serverTime } = await reorderOutNodes(
      targetPageId,
      updates,
      userId,
    );

    if (updatedIds.length > 0) {
      const senderId = (req.headers["x-client-id"] as string | undefined) || undefined;
      await broadcastAffectedDesks({
        deskIds: [targetPageId],
        nodeIds: updatedIds,
        userId,
        senderId,
        serverTime,
      });
    }

    return res.json({
      success: true,
      updatedCount: updatedIds.length,
      serverTime: serverTime.toISOString(),
    });
  } catch (err: unknown) {
    const status =
      typeof (err as { status?: number })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status >= 500) {
      console.error("[reorderOutNodes Error]:", err);
    }
    return res.status(status).json({
      message:
        err instanceof Error ? err.message : "Ошибка обновления порядка OUT-нод",
    });
  }
};

export const deleteNodesFamilyController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const senderId = (req.headers["x-client-id"] as string | undefined) || undefined;
    const { ids, withClones } = req.body as {
      ids: string[];
      withClones: boolean;
    };

    const result = await deleteNodesWithFamilyLogic(ids, Boolean(withClones), userId);
    const allNodeIds = Array.from(new Set([...result.deletedIds, ...result.updatedIds]));

    const affected =
      result.affectedPageIds.length > 0 || allNodeIds.length > 0
        ? await broadcastAffectedDesks({
            deskIds: result.affectedPageIds,
            nodeIds: allNodeIds,
            userId,
            senderId,
            serverTime: result.serverTime,
            extraPayload:
              result.deletedIds.length > 0
                ? { deletedIds: result.deletedIds }
                : undefined,
          })
        : [];

    return res.json({
      success: true,
      deletedIds: result.deletedIds,
      updatedIds: result.updatedIds,
      promotedIds: result.promotedIds,
      affectedPageIds: affected || result.affectedPageIds,
      beforeSnapshots: result.beforeSnapshots,
      afterSnapshots: result.afterSnapshots,
      serverTime: result.serverTime.toISOString(),
    });
  } catch (err: unknown) {
    console.error("[deleteNodesFamily Error]:", err);
    return res.status(500).json({ message: "Ошибка удаления нод с клонами" });
  }
};

export const applyFamilySnapshotsController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const senderId = (req.headers["x-client-id"] as string | undefined) || undefined;
    const { snapshots } = req.body as { snapshots: NodeMutationSnapshot[] };

    const result = await applyFamilySnapshots(snapshots, userId);
    const deletedIds = snapshots
      .filter((s) => s.inTrash)
      .map((s) => s._id);

    const affected =
      result.affectedPageIds.length > 0 || result.updatedIds.length > 0
        ? await broadcastAffectedDesks({
            deskIds: result.affectedPageIds,
            nodeIds: result.updatedIds,
            userId,
            senderId,
            serverTime: result.serverTime,
            extraPayload: deletedIds.length > 0 ? { deletedIds } : undefined,
          })
        : [];

    return res.json({
      success: true,
      updatedIds: result.updatedIds,
      affectedPageIds: affected || result.affectedPageIds,
      serverTime: result.serverTime.toISOString(),
    });
  } catch (err: unknown) {
    console.error("[applyFamilySnapshots Error]:", err);
    return res.status(500).json({ message: "Ошибка отката/повтора удаления семейства" });
  }
};

export const syncRepeatFamilyController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const senderId = (req.headers["x-client-id"] as string | undefined) || undefined;
    const body = req.body as {
      nodeIds: string[];
      mode?: number;
      date?: string | null;
      hiddenBD?: boolean;
      clear?: boolean;
    };

    const result = await syncCloneFamilyRepeatMode(body, userId);
    const affected =
      result.affectedPageIds.length > 0 || result.updatedIds.length > 0
        ? await broadcastAffectedDesks({
            deskIds: result.affectedPageIds,
            nodeIds: result.updatedIds,
            userId,
            senderId,
            serverTime: result.serverTime,
          })
        : [];

    return res.json({
      success: true,
      updatedIds: result.updatedIds,
      affectedPageIds: affected || result.affectedPageIds,
      serverTime: result.serverTime.toISOString(),
    });
  } catch (err: unknown) {
    console.error("[syncRepeatFamily Error]:", err);
    return res.status(500).json({ message: "Ошибка синхронизации режима повтора" });
  }
};

export const getNodeRevisionsController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const id = String(req.params.id || "");
    const revisions = await getNodeRevisions(id, userId);
    return res.json(revisions);
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    if (status) {
      return res.status(status).json({ message: (err as Error).message });
    }
    console.error("[getNodeRevisions Error]:", err);
    return res.status(500).json({ message: "Ошибка получения истории ревизий" });
  }
};

export const restoreNodeRevisionController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const senderId = (req.headers["x-client-id"] as string | undefined) || undefined;
    const id = String(req.params.id || "");
    const revId = String(req.params.revId || "");
    const result = await restoreNodeRevision(id, revId, userId);

    await broadcastAffectedDesks({
      deskIds: [result.deskId],
      nodeIds: [id],
      userId,
      senderId,
      serverTime: result.serverTime,
    });

    return res.json({
      success: true,
      node: result.node,
      serverTime: result.serverTime.toISOString(),
    });
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    if (status) {
      return res.status(status).json({ message: (err as Error).message });
    }
    console.error("[restoreNodeRevision Error]:", err);
    return res.status(500).json({ message: "Ошибка восстановления ревизии" });
  }
};

export const getNodeBodyController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    const id = String(req.params.id || "");
    const body = await getNodeBodyForUser(id, userId);
    return res.json(body);
  } catch (err: unknown) {
    const status = (err as { status?: number })?.status;
    if (status) {
      return res.status(status).json({ message: (err as Error).message });
    }
    console.error("[getNodeBody Error]:", err);
    return res.status(500).json({ message: "Ошибка загрузки тела заметки" });
  }
};
