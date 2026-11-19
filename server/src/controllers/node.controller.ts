import type { Request, Response } from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import { Node } from "../models/Node";
import type { AuthRequest } from "../middleware/auth.middleware";
import {
  bulkSaveNodes,
  canUserAccessPage,
  createQuickNode,
  deleteNodeById,
  deleteNodesByIds,
  findQuickTargets,
  getNodesAndPageByNodeId,
  isValidObjectId,
} from "../services/node.service";
import { sseService, type SSEClient } from "../services/sse.service";

export const getNodesByParentNodeId = async (req: Request, res: Response) => {
  try {
    const nodeId = req.params["nodeId"] as string;
    const sinceParam = req.query["since"] as string | undefined;
    const since = sinceParam ? new Date(sinceParam) : undefined;
    const userId = (req as AuthRequest).user?.id;

    const { nodes, pageNode, serverTime, breadcrumbs } = await getNodesAndPageByNodeId(
      nodeId,
      userId,
      since,
    );
    res.json({ nodes, pageNode, serverTime, breadcrumbs });
  } catch (err: any) {
    const status = err?.status || 500;
    if (status >= 500) {
      console.error("[getNodesByParentNodeId Error]:", err);
    }
    res
      .status(status)
      .json({ message: err?.message || "Ошибка загрузки desk" });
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

export const deskEventsController = async (req: Request, res: Response) => {
  const nodeId = (req.params["nodeId"] as string) || "root";
  const clientId =
    (req.query["clientId"] as string) ||
    (req.headers["x-client-id"] as string) ||
    undefined;
  const userId = (req as AuthRequest).user?.id;

  if (res.writableEnded || (res as any).destroyed) return;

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
      return res.status(403).json({ message: "Доступ к событиям страницы запрещён" });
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

export const saveNodesController = async (req: Request, res: Response) => {
  try {
    const { nodes } = req.body;
    const userId = (req as AuthRequest).user?.id;
    const senderId = (req.headers["x-client-id"] as string) || undefined;

    if (!Array.isArray(nodes)) {
      return res.status(400).json({ message: "Ожидался массив нод" });
    }
    const saveResult = await bulkSaveNodes(nodes, userId);
    const ids = Array.isArray(saveResult) ? saveResult : saveResult.ids;
    const serverTime =
      (!Array.isArray(saveResult) && saveResult.serverTime) || new Date();
    const affectedPageIds: string[] =
      (!Array.isArray(saveResult) && saveResult.affectedPageIds) || [];

    const affectedDesks = new Set<string>(affectedPageIds);
    const validSavedIds = ids
      .filter((id): id is string => typeof id === "string" && isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    if (validSavedIds.length > 0) {
      const clones = await Node.find({
        c: { $in: validSavedIds },
        inTrash: { $ne: true },
      })
        .select("pI")
        .lean();

      for (const cl of clones) {
        affectedDesks.add(cl.pI ? String(cl.pI) : "root");
      }
    }

    for (const deskId of affectedDesks) {
      const channelId = deskId === "root" && userId ? `root:${userId}` : deskId;
      sseService.broadcastToDesk(
        channelId,
        {
          type: "nodes_updated",
          senderId,
          serverTime: serverTime.toISOString(),
        },
        senderId,
      );
    }

    res.json({ ids, serverTime, updatedAt: serverTime });
  } catch (err: any) {
    console.error("[saveNodes Error]:", err);
    res
      .status(500)
      .json({ message: "Ошибка сохранения нод" });
  }
};

export const saveNodes = bulkSaveNodes;

export const deleteNodeController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    const senderId = (req.headers["x-client-id"] as string) || undefined;
    const bodyIds = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : null;

    if (bodyIds) {
      const validIds = bodyIds.filter(
        (id) => typeof id === "string" && isValidObjectId(id),
      );
      if (validIds.length === 0) {
        return res.status(400).json({ message: "Невалидный список ids" });
      }
      const deleteResult = await deleteNodesByIds(validIds, userId);
      const affectedDesks = new Set<string>(deleteResult.affectedPageIds || []);

      const deletedObjIds = (deleteResult.allowedIds || []).map(
        (id) => new mongoose.Types.ObjectId(id),
      );

      if (deletedObjIds.length > 0) {
        const clones = await Node.find({
          c: { $in: deletedObjIds },
          inTrash: { $ne: true },
        })
          .select("pI")
          .lean();

        for (const cl of clones) {
          affectedDesks.add(cl.pI ? String(cl.pI) : "root");
        }
      }

      const serverTime = new Date().toISOString();
      for (const deskId of affectedDesks) {
        const channelId =
          deskId === "root" && userId ? `root:${userId}` : deskId;
        sseService.broadcastToDesk(
          channelId,
          {
            type: "nodes_updated",
            senderId,
            serverTime,
            deletedIds: deleteResult.allowedIds,
          },
          senderId,
        );
      }
      if (!deleteResult.allowedIds || deleteResult.allowedIds.length === 0) {
        return res.status(404).json({ success: false, error: "Ноды не найдены или нет прав для удаления" });
      }
      return res.json({ success: true, ids: deleteResult.allowedIds });
    }

    const id = req.params["id"] as string;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ message: "Невалидный id" });
    }
    const deletedNode = await deleteNodeById(id, userId);
    if (!deletedNode) {
      return res.status(404).json({ error: "Нода не найдена или нет прав для удаления" });
    }

    const targetDesks = new Set<string>();
    const deskId = deletedNode.pI ? String(deletedNode.pI) : "root";
    targetDesks.add(deskId);
    if (deletedNode.pI && mongoose.isValidObjectId(deletedNode.pI)) {
      const parentPage = await Node.findOne({ _id: deletedNode.pI })
        .select("pI")
        .lean();
      if (parentPage) {
        targetDesks.add(parentPage.pI ? String(parentPage.pI) : "root");
      }
    }
    const nowIso = new Date().toISOString();
    for (const dId of targetDesks) {
      const channelId = dId === "root" && userId ? `root:${userId}` : dId;
      sseService.broadcastToDesk(
        channelId,
        {
          type: "nodes_updated",
          senderId,
          serverTime: nowIso,
          deletedIds: [id],
        },
        senderId,
      );
    }
    res.json({ success: true, id });
  } catch (err: any) {
    console.error("[deleteNode Error]:", err);
    res
      .status(500)
      .json({ message: "Ошибка удаления ноды" });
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
  } catch (err: any) {
    console.error("[getQuickTargets Error]:", err);
    res
      .status(500)
      .json({ message: "Ошибка получения списка целей" });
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
    let customUserId: any =
      (req as AuthRequest).user?.id || req.headers["x-user-id"];
    let customS: number | undefined;

    if (typeof req.body === "string") {
      rawText = req.body.trim();
    } else if (req.body && typeof req.body === "object") {
      rawText = (req.body.text || req.body.t || req.body.title || "").toString().trim();
      customParentTitle =
        typeof req.body.parentTitle === "string" ? req.body.parentTitle.trim() : undefined;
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
    const channelId =
      targetDesk === "root" && customUserId
        ? `root:${customUserId}`
        : targetDesk;
    sseService.broadcastToDesk(channelId, {
      type: "nodes_updated",
      serverTime: new Date().toISOString(),
    });
    if (targetDesk === "root") {
      sseService.broadcastToDesk("root", {
        type: "nodes_updated",
        serverTime: new Date().toISOString(),
      });
    }

    res.status(201).json({
      success: true,
      node,
    });
  } catch (err: any) {
    console.error("[quickAddNode Error]:", err);
    res
      .status(500)
      .json({ message: "Ошибка быстрого добавления ноды" });
  }
};

