import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";

const createChainableQuery = (resolvedValue: unknown) => {
  const query: Record<string, unknown> = {
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn(),
    updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
  },
}));

vi.mock("../../models/Attachment", () => ({
  Attachment: {
    create: vi.fn(),
    findById: vi.fn(),
  },
}));

import { User } from "../../models/User";
import { Attachment } from "../../models/Attachment";
import { saveNodeItemSchema } from "../../schemas/dto.schemas";
import {
  confirmAttachmentUpload,
  deleteAttachment,
  getAttachmentDownloadUrl,
  requestAttachmentUpload,
} from "../attachment.service";
import {
  GcsObjectStorageAdapter,
  S3ObjectStorageAdapter,
  setObjectStorageAdapter,
} from "../objectStorage.service";
import {
  MAX_ATTACHMENT_SIZE_BYTES,
  containsInlineBase64DataUri,
  validateAttachmentPolicy,
} from "../../../../shared/utils/nodeBody";

describe("Вложения и квоты пользователя (Object Storage GCS/S3)", () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const attachmentId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    setObjectStorageAdapter(
      new GcsObjectStorageAdapter({
        bucket: "test-bucket",
        signingSecret: "test-secret",
      }),
    );
  });

  it("запрещает хранение inline base64 data-URI внутри Nodes.t и exData.url", () => {
    const base64Payload =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    expect(containsInlineBase64DataUri(base64Payload)).toBe(true);
    expect(containsInlineBase64DataUri("https://example.com/image.png")).toBe(
      false,
    );

    const badText = saveNodeItemSchema.safeParse({
      T: 1,
      t: `Картинка: ${base64Payload}`,
    });
    expect(badText.success).toBe(false);

    const badExDataUrl = saveNodeItemSchema.safeParse({
      T: 1,
      t: "Обычный текст",
      exData: { url: base64Payload },
    });
    expect(badExDataUrl.success).toBe(false);

    const validMeta = saveNodeItemSchema.safeParse({
      T: 1,
      t: "Карточка с вложением",
      exData: {
        attachments: [
          {
            attachmentId,
            objectKey: `users/${userId}/attachments/2026/01/img.png`,
            fileName: "img.png",
            mimeType: "image/png",
            sizeBytes: 1024,
            provider: "gcs",
            bucket: "test-bucket",
          },
        ],
      },
    });
    expect(validMeta.success).toBe(true);
  });

  it("валидирует MIME-тип, имя файла и максимальный размер вложения", () => {
    expect(
      validateAttachmentPolicy({
        fileName: "photo.png",
        mimeType: "image/png",
        sizeBytes: 1024,
      }).valid,
    ).toBe(true);

    expect(
      validateAttachmentPolicy({
        fileName: "script.exe",
        mimeType: "application/x-msdownload",
        sizeBytes: 1024,
      }).valid,
    ).toBe(false);

    expect(
      validateAttachmentPolicy({
        fileName: "huge.pdf",
        mimeType: "application/pdf",
        sizeBytes: MAX_ATTACHMENT_SIZE_BYTES + 1,
      }).valid,
    ).toBe(false);
  });

  it("отклоняет загрузку с кодом 413 при превышении квоты пользователя", async () => {
    vi.mocked(User.findById).mockReturnValueOnce(
      createChainableQuery({
        storageUsedBytes: 99 * 1024 * 1024,
        storageQuotaBytes: 100 * 1024 * 1024,
      }) as never,
    );

    await expect(
      requestAttachmentUpload(userId, {
        fileName: "doc.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2 * 1024 * 1024,
      }),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("создаёт signed upload URL (GCS и S3), подтверждает загрузку и освобождает квоту при удалении", async () => {
    vi.mocked(User.findById).mockReturnValue(
      createChainableQuery({
        storageUsedBytes: 1024,
        storageQuotaBytes: 100 * 1024 * 1024,
      }) as never,
    );

    vi.mocked(Attachment.create).mockResolvedValueOnce({
      _id: new mongoose.Types.ObjectId(attachmentId),
    } as never);

    const uploadRes = await requestAttachmentUpload(userId, {
      fileName: "diagram.png",
      mimeType: "image/png",
      sizeBytes: 2048,
    });

    expect(uploadRes.provider).toBe("gcs");
    expect(uploadRes.bucket).toBe("test-bucket");
    expect(uploadRes.uploadUrl).toContain("https://storage.googleapis.com/test-bucket/");
    expect(uploadRes.objectKey).toContain(`users/${userId}/attachments/`);

    const mockAttachmentDoc = {
      _id: new mongoose.Types.ObjectId(attachmentId),
      UI: new mongoose.Types.ObjectId(userId),
      objectKey: uploadRes.objectKey,
      fileName: "diagram.png",
      mimeType: "image/png",
      sizeBytes: 2048,
      provider: "gcs",
      bucket: "test-bucket",
      status: "pending",
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.mocked(Attachment.findById).mockResolvedValueOnce(mockAttachmentDoc as never);

    const confirmed = await confirmAttachmentUpload(userId, attachmentId);
    expect(confirmed.status).toBe("ready");
    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: new mongoose.Types.ObjectId(userId) },
      { $inc: { storageUsedBytes: 2048 } },
    );

    setObjectStorageAdapter(
      new S3ObjectStorageAdapter({
        bucket: "s3-bucket",
        endpoint: "https://s3.example.com",
      }),
    );
    vi.mocked(Attachment.findById).mockReturnValueOnce(
      createChainableQuery({
        ...mockAttachmentDoc,
        status: "ready",
      }) as never,
    );

    const downloadRes = await getAttachmentDownloadUrl(userId, attachmentId);
    expect(downloadRes.provider).toBe("s3");
    expect(downloadRes.downloadUrl).toContain("https://s3.example.com/s3-bucket/");

    vi.mocked(Attachment.findById).mockResolvedValueOnce({
      ...mockAttachmentDoc,
      status: "ready",
    } as never);
    const delRes = await deleteAttachment(userId, attachmentId);
    expect(delRes).toEqual({ deleted: true, freedBytes: 2048 });
  });
});
