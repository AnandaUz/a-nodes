import type { Request, Response } from "express";
import type { AuthRequest } from "../middleware/auth.middleware";
import {
  confirmAttachmentUpload,
  deleteAttachment,
  getAttachmentDownloadUrl,
  getUserStorageQuota,
  requestAttachmentUpload,
} from "../services/attachment.service";

function handleAttachmentError(res: Response, err: unknown, fallbackMessage: string) {
  const status = (err as { status?: number })?.status;
  if (status) {
    return res.status(status).json({ message: (err as Error).message });
  }
  console.error(`[Attachment Error]:`, err);
  return res.status(500).json({ message: fallbackMessage });
}

export const getQuotaController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const quota = await getUserStorageQuota(userId);
    return res.json(quota);
  } catch (err) {
    return handleAttachmentError(res, err, "Ошибка получения квоты хранилища");
  }
};

export const requestUploadUrlController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const result = await requestAttachmentUpload(userId, req.body);
    return res.status(201).json(result);
  } catch (err) {
    return handleAttachmentError(res, err, "Ошибка создания ссылки загрузки");
  }
};

export const confirmUploadController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const id = String(req.params.id || "");
    const result = await confirmAttachmentUpload(userId, id, req.body);
    return res.json(result);
  } catch (err) {
    return handleAttachmentError(res, err, "Ошибка подтверждения загрузки");
  }
};

export const getDownloadUrlController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const id = String(req.params.id || "");
    const result = await getAttachmentDownloadUrl(userId, id);
    return res.json(result);
  } catch (err) {
    return handleAttachmentError(res, err, "Ошибка получения ссылки скачивания");
  }
};

export const deleteAttachmentController = async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthRequest).user?.id;
    if (!userId) {
      return res.status(401).json({ message: "Требуется авторизация" });
    }
    const id = String(req.params.id || "");
    const result = await deleteAttachment(userId, id);
    return res.json(result);
  } catch (err) {
    return handleAttachmentError(res, err, "Ошибка удаления вложения");
  }
};
