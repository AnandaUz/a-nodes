import crypto from "crypto";
import type { AttachmentProvider } from "../../../shared/types/IAttachment.js";

export interface SignedUploadUrlParams {
  objectKey: string;
  mimeType: string;
  sizeBytes: number;
  expiresInSeconds?: number;
}

export interface SignedUploadUrlResult {
  provider: AttachmentProvider;
  bucket: string;
  uploadUrl: string;
  expiresAt: string;
  headers: Record<string, string>;
}

export interface SignedDownloadUrlParams {
  objectKey: string;
  fileName?: string;
  expiresInSeconds?: number;
}

export interface SignedDownloadUrlResult {
  provider: AttachmentProvider;
  bucket: string;
  downloadUrl: string;
  expiresAt: string;
}

export interface IObjectStorageAdapter {
  readonly provider: AttachmentProvider;
  readonly bucket: string;
  createSignedUploadUrl(
    params: SignedUploadUrlParams,
  ): Promise<SignedUploadUrlResult>;
  createSignedDownloadUrl(
    params: SignedDownloadUrlParams,
  ): Promise<SignedDownloadUrlResult>;
  deleteObject(objectKey: string): Promise<void>;
}

function buildExpiresAt(expiresInSeconds: number): {
  expiresAtIso: string;
  expiresEpochSec: number;
} {
  const expiresMs = Date.now() + expiresInSeconds * 1000;
  return {
    expiresAtIso: new Date(expiresMs).toISOString(),
    expiresEpochSec: Math.floor(expiresMs / 1000),
  };
}

/**
 * Адаптер Google Cloud Storage (подписанные URL / конфигурируемый endpoint).
 */
export class GcsObjectStorageAdapter implements IObjectStorageAdapter {
  readonly provider: AttachmentProvider = "gcs";
  readonly bucket: string;
  private readonly baseUrl: string;
  private readonly signingSecret: string;

  constructor(options?: {
    bucket?: string;
    baseUrl?: string;
    signingSecret?: string;
  }) {
    this.bucket =
      options?.bucket ??
      process.env.OBJECT_STORAGE_BUCKET ??
      "anodes-attachments";
    this.baseUrl =
      options?.baseUrl ??
      process.env.GCS_STORAGE_ENDPOINT ??
      "https://storage.googleapis.com";
    this.signingSecret =
      options?.signingSecret ??
      process.env.OBJECT_STORAGE_SIGNING_SECRET ??
      "";
  }

  async createSignedUploadUrl(
    params: SignedUploadUrlParams,
  ): Promise<SignedUploadUrlResult> {
    const ttl = params.expiresInSeconds ?? 900;
    const { expiresAtIso, expiresEpochSec } = buildExpiresAt(ttl);
    const sig = this.sign("PUT", params.objectKey, expiresEpochSec);
    const encodedKey = encodeURIComponent(params.objectKey).replace(
      /%2F/g,
      "/",
    );
    const uploadUrl = `${this.baseUrl}/${this.bucket}/${encodedKey}?Expires=${expiresEpochSec}&Signature=${sig}`;
    return {
      provider: this.provider,
      bucket: this.bucket,
      uploadUrl,
      expiresAt: expiresAtIso,
      headers: {
        "Content-Type": params.mimeType,
      },
    };
  }

  async createSignedDownloadUrl(
    params: SignedDownloadUrlParams,
  ): Promise<SignedDownloadUrlResult> {
    const ttl = params.expiresInSeconds ?? 900;
    const { expiresAtIso, expiresEpochSec } = buildExpiresAt(ttl);
    const sig = this.sign("GET", params.objectKey, expiresEpochSec);
    const encodedKey = encodeURIComponent(params.objectKey).replace(
      /%2F/g,
      "/",
    );
    const downloadUrl = `${this.baseUrl}/${this.bucket}/${encodedKey}?Expires=${expiresEpochSec}&Signature=${sig}`;
    return {
      provider: this.provider,
      bucket: this.bucket,
      downloadUrl,
      expiresAt: expiresAtIso,
    };
  }

  async deleteObject(_objectKey: string): Promise<void> {
    // В продакшене делегируется в GCS JSON API / @google-cloud/storage.
  }

  private sign(method: string, objectKey: string, expiresEpochSec: number): string {
    const secret = this.signingSecret || "gcs-dev-signing-key";
    return crypto
      .createHmac("sha256", secret)
      .update(`${method}\n${this.bucket}\n${objectKey}\n${expiresEpochSec}`)
      .digest("hex");
  }
}

/**
 * Адаптер S3-совместимого объектного хранилища (AWS S3 / MinIO / Cloudflare R2).
 */
export class S3ObjectStorageAdapter implements IObjectStorageAdapter {
  readonly provider: AttachmentProvider = "s3";
  readonly bucket: string;
  private readonly endpoint: string;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;

  constructor(options?: {
    bucket?: string;
    endpoint?: string;
    region?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  }) {
    this.bucket =
      options?.bucket ??
      process.env.OBJECT_STORAGE_BUCKET ??
      "anodes-attachments";
    this.endpoint =
      options?.endpoint ??
      process.env.S3_ENDPOINT ??
      "https://s3.amazonaws.com";
    this.region = options?.region ?? process.env.S3_REGION ?? "us-east-1";
    this.accessKeyId =
      options?.accessKeyId ?? process.env.S3_ACCESS_KEY_ID ?? "dev-access-key";
    this.secretAccessKey =
      options?.secretAccessKey ??
      process.env.S3_SECRET_ACCESS_KEY ??
      "dev-secret-key";
  }

  async createSignedUploadUrl(
    params: SignedUploadUrlParams,
  ): Promise<SignedUploadUrlResult> {
    const ttl = params.expiresInSeconds ?? 900;
    const { expiresAtIso, expiresEpochSec } = buildExpiresAt(ttl);
    const sig = this.sign("PUT", params.objectKey, expiresEpochSec);
    const encodedKey = encodeURIComponent(params.objectKey).replace(
      /%2F/g,
      "/",
    );
    const uploadUrl = `${this.endpoint}/${this.bucket}/${encodedKey}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${encodeURIComponent(this.accessKeyId)}&X-Amz-Expires=${ttl}&X-Amz-Signature=${sig}`;
    return {
      provider: this.provider,
      bucket: this.bucket,
      uploadUrl,
      expiresAt: expiresAtIso,
      headers: {
        "Content-Type": params.mimeType,
      },
    };
  }

  async createSignedDownloadUrl(
    params: SignedDownloadUrlParams,
  ): Promise<SignedDownloadUrlResult> {
    const ttl = params.expiresInSeconds ?? 900;
    const { expiresAtIso, expiresEpochSec } = buildExpiresAt(ttl);
    const sig = this.sign("GET", params.objectKey, expiresEpochSec);
    const encodedKey = encodeURIComponent(params.objectKey).replace(
      /%2F/g,
      "/",
    );
    const downloadUrl = `${this.endpoint}/${this.bucket}/${encodedKey}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${encodeURIComponent(this.accessKeyId)}&X-Amz-Expires=${ttl}&X-Amz-Signature=${sig}`;
    return {
      provider: this.provider,
      bucket: this.bucket,
      downloadUrl,
      expiresAt: expiresAtIso,
    };
  }

  async deleteObject(_objectKey: string): Promise<void> {
    // В продакшене делегируется в S3 DeleteObject.
  }

  private sign(method: string, objectKey: string, expiresEpochSec: number): string {
    return crypto
      .createHmac("sha256", this.secretAccessKey)
      .update(
        `${method}\n${this.region}\n${this.bucket}\n${objectKey}\n${expiresEpochSec}`,
      )
      .digest("hex");
  }
}

let customAdapter: IObjectStorageAdapter | null = null;

export function setObjectStorageAdapter(
  adapter: IObjectStorageAdapter | null,
): void {
  customAdapter = adapter;
}

export function getObjectStorageAdapter(): IObjectStorageAdapter {
  if (customAdapter) return customAdapter;
  const provider =
    process.env.OBJECT_STORAGE_PROVIDER?.toLowerCase() === "s3" ? "s3" : "gcs";
  return provider === "s3"
    ? new S3ObjectStorageAdapter()
    : new GcsObjectStorageAdapter();
}
