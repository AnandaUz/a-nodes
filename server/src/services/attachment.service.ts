import crypto from "crypto";
import mongoose from "mongoose";
import { Attachment } from "../models/Attachment";
import { User } from "../models/User";
import { isValidObjectId } from "./nodeAccess.service";
import { getObjectStorageAdapter } from "./objectStorage.service";
import {
  DEFAULT_USER_STORAGE_QUOTA_BYTES,
  validateAttachmentPolicy,
} from "../../../shared/utils/nodeBody";
import type {
  IAttachmentUploadRequest,
  IAttachmentUploadResponse,
  IStorageQuotaInfo,
} from "../../../shared/types/IAttachment.js";

function sanitizeFileName(fileName: string): string {
  const base = fileName.trim().replace(/[\\/]/g, "_");
  const safe = base.replace(/[^a-zA-Z0-9._-]/g, "_");
  return safe.slice(0, 100) || "file";
}

export function buildAttachmentObjectKey(
  userId: string,
  fileName: string,
  now = new Date(),
): string {
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const uid = crypto.randomUUID();
  const safeName = sanitizeFileName(fileName);
  return `users/${userId}/attachments/${year}/${month}/${uid}-${safeName}`;
}

export async function getUserStorageQuota(
  userId: string,
): Promise<IStorageQuotaInfo> {
  if (!isValidObjectId(userId)) {
    const err = new Error("Некорректный ID пользователя") as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const user = await User.findById(userId)
    .select("storageUsedBytes storageQuotaBytes")
    .lean();

  if (!user) {
    const err = new Error("Пользователь не найден") as Error & {
      status?: number;
    };
    err.status = 404;
    throw err;
  }

  const usedBytes = Math.max(0, Number(user.storageUsedBytes ?? 0));
  const quotaBytes =
    typeof user.storageQuotaBytes === "number" && user.storageQuotaBytes > 0
      ? user.storageQuotaBytes
      : DEFAULT_USER_STORAGE_QUOTA_BYTES;

  return {
    usedBytes,
    quotaBytes,
    remainingBytes: Math.max(0, quotaBytes - usedBytes),
  };
}

export async function requestAttachmentUpload(
  userId: string,
  input: IAttachmentUploadRequest,
): Promise<IAttachmentUploadResponse> {
  const policyCheck = validateAttachmentPolicy({
    fileName: input.fileName,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
  });

  if (!policyCheck.valid) {
    const err = new Error(
      policyCheck.reason ?? "Нарушена политика вложений",
    ) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const quota = await getUserStorageQuota(userId);
  if (quota.usedBytes + input.sizeBytes > quota.quotaBytes) {
    const err = new Error(
      `Превышена квота хранилища пользователя (${quota.usedBytes + input.sizeBytes} > ${quota.quotaBytes} байт)`,
    ) as Error & { status?: number };
    err.status = 413;
    throw err;
  }

  const adapter = getObjectStorageAdapter();
  const objectKey = buildAttachmentObjectKey(userId, input.fileName);
  const signed = await adapter.createSignedUploadUrl({
    objectKey,
    mimeType: input.mimeType.trim().toLowerCase(),
    sizeBytes: input.sizeBytes,
  });

  const attachment = await Attachment.create({
    UI: new mongoose.Types.ObjectId(userId),
    nodeId:
      input.nodeId && isValidObjectId(input.nodeId)
        ? new mongoose.Types.ObjectId(input.nodeId)
        : null,
    objectKey,
    bucket: signed.bucket,
    provider: signed.provider,
    fileName: input.fileName.trim(),
    mimeType: input.mimeType.trim().toLowerCase(),
    sizeBytes: input.sizeBytes,
    ...(input.sha256 ? { sha256: input.sha256 } : {}),
    status: "pending",
  });

  return {
    attachmentId: String(attachment._id),
    objectKey,
    bucket: signed.bucket,
    provider: signed.provider,
    uploadUrl: signed.uploadUrl,
    expiresAt: signed.expiresAt,
    headers: signed.headers,
  };
}

export async function confirmAttachmentUpload(
  userId: string,
  attachmentId: string,
  actual?: { sizeBytes?: number | undefined; sha256?: string | undefined },
) {
  if (!isValidObjectId(attachmentId)) {
    const err = new Error("Некорректный ID вложения") as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const attachment = await Attachment.findById(attachmentId);
  if (!attachment || String(attachment.UI) !== String(userId)) {
    const err = new Error("Вложение не найдено") as Error & {
      status?: number;
    };
    err.status = 404;
    throw err;
  }

  if (attachment.status === "deleted") {
    const err = new Error("Вложение уже удалено") as Error & {
      status?: number;
    };
    err.status = 410;
    throw err;
  }

  if (attachment.status === "ready") {
    return {
      attachmentId: String(attachment._id),
      objectKey: attachment.objectKey,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      sha256: attachment.sha256,
      provider: attachment.provider,
      bucket: attachment.bucket,
      status: attachment.status,
    };
  }

  const finalSize = actual?.sizeBytes ?? attachment.sizeBytes;
  const quota = await getUserStorageQuota(userId);
  if (quota.usedBytes + finalSize > quota.quotaBytes) {
    const err = new Error("Превышена квота хранилища при подтверждении") as Error & {
      status?: number;
    };
    err.status = 413;
    throw err;
  }

  attachment.sizeBytes = finalSize;
  if (actual?.sha256) {
    attachment.sha256 = actual.sha256;
  }
  attachment.status = "ready";
  await attachment.save();

  await User.updateOne(
    { _id: new mongoose.Types.ObjectId(userId) },
    { $inc: { storageUsedBytes: finalSize } },
  );

  return {
    attachmentId: String(attachment._id),
    objectKey: attachment.objectKey,
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    sha256: attachment.sha256,
    provider: attachment.provider,
    bucket: attachment.bucket,
    status: attachment.status,
  };
}

export async function getAttachmentDownloadUrl(
  userId: string,
  attachmentId: string,
) {
  if (!isValidObjectId(attachmentId)) {
    const err = new Error("Некорректный ID вложения") as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const attachment = await Attachment.findById(attachmentId).lean();
  if (
    !attachment ||
    attachment.status !== "ready" ||
    String(attachment.UI) !== String(userId)
  ) {
    const err = new Error("Вложение не найдено") as Error & {
      status?: number;
    };
    err.status = 404;
    throw err;
  }

  const adapter = getObjectStorageAdapter();
  const signed = await adapter.createSignedDownloadUrl({
    objectKey: attachment.objectKey,
    fileName: attachment.fileName,
  });

  return {
    attachmentId: String(attachment._id),
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    ...signed,
  };
}

export async function deleteAttachment(
  userId: string,
  attachmentId: string,
): Promise<{ deleted: boolean; freedBytes: number }> {
  if (!isValidObjectId(attachmentId)) {
    const err = new Error("Некорректный ID вложения") as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const attachment = await Attachment.findById(attachmentId);
  if (!attachment || String(attachment.UI) !== String(userId)) {
    const err = new Error("Вложение не найдено") as Error & {
      status?: number;
    };
    err.status = 404;
    throw err;
  }

  if (attachment.status === "deleted") {
    return { deleted: true, freedBytes: 0 };
  }

  const wasReady = attachment.status === "ready";
  const freedBytes = wasReady ? attachment.sizeBytes : 0;

  const adapter = getObjectStorageAdapter();
  await adapter.deleteObject(attachment.objectKey);

  attachment.status = "deleted";
  await attachment.save();

  if (freedBytes > 0) {
    await User.updateOne(
      { _id: new mongoose.Types.ObjectId(userId) },
      [
        {
          $set: {
            storageUsedBytes: {
              $max: [
                0,
                {
                  $subtract: [
                    { $ifNull: ["$storageUsedBytes", 0] },
                    freedBytes,
                  ],
                },
              ],
            },
          },
        },
      ],
    );
  }

  return { deleted: true, freedBytes };
}
