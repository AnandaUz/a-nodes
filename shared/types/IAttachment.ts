export type AttachmentProvider = "gcs" | "s3";

export type AttachmentStatus = "pending" | "ready" | "deleted";

export interface INodeAttachmentMeta {
  attachmentId: string;
  objectKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string | undefined;
  provider?: AttachmentProvider | undefined;
  bucket?: string | undefined;
  createdAt?: string | undefined;
}

export interface IStorageQuotaInfo {
  usedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
}

export interface IAttachmentUploadRequest {
  nodeId?: string | undefined;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string | undefined;
}

export interface IAttachmentUploadResponse {
  attachmentId: string;
  objectKey: string;
  bucket: string;
  provider: AttachmentProvider;
  uploadUrl: string;
  expiresAt: string;
  headers: Record<string, string>;
}
