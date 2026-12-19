export const NODE_BODY_THRESHOLD_BYTES = 4096;
export const NODE_BODY_PREVIEW_MAX_CHARS = 500;
export const NODE_BODY_PREVIEW_MAX_LINES = 5;

export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_USER_STORAGE_QUOTA_BYTES = 100 * 1024 * 1024; // 100 MiB

export const ALLOWED_ATTACHMENT_MIME_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "application/json",
]);

const utf8Encoder = new TextEncoder();

export function getUtf8ByteLength(text: string): number {
  if (!text) return 0;
  return utf8Encoder.encode(text).byteLength;
}

export function isNodeBodyOverThreshold(
  text: string,
  thresholdBytes = NODE_BODY_THRESHOLD_BYTES,
): boolean {
  if (!text) return false;
  return getUtf8ByteLength(text) > thresholdBytes;
}

/**
 * Формирует компактное превью для длинного текста (первые строки, не более maxChars символов).
 */
export function buildNodeBodyPreview(
  text: string,
  maxChars = NODE_BODY_PREVIEW_MAX_CHARS,
  maxLines = NODE_BODY_PREVIEW_MAX_LINES,
): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  const selectedLines: string[] = [];
  let charCount = 0;

  for (let i = 0; i < lines.length && selectedLines.length < maxLines; i++) {
    const line = lines[i] ?? "";
    const separatorCost = selectedLines.length > 0 ? 1 : 0;
    if (charCount + separatorCost + line.length <= maxChars) {
      selectedLines.push(line);
      charCount += separatorCost + line.length;
    } else {
      const remaining = Math.max(0, maxChars - charCount - separatorCost);
      if (remaining > 0 || selectedLines.length === 0) {
        selectedLines.push(line.slice(0, Math.max(1, remaining)));
      }
      break;
    }
  }

  let preview = selectedLines.join("\n");
  if (preview.length > maxChars) {
    preview = preview.slice(0, maxChars);
  }
  return preview;
}

const INLINE_BASE64_DATA_URI_RE =
  /data:[a-zA-Z0-9.+/-]+(?:;[a-zA-Z0-9=._-]+)*;base64,[A-Za-z0-9+/=]{16,}/i;

/**
 * Проверяет наличие встроенного base64 data-URI (например, data:image/png;base64,...).
 */
export function containsInlineBase64DataUri(value: string | null | undefined): boolean {
  if (!value || typeof value !== "string") return false;
  return INLINE_BASE64_DATA_URI_RE.test(value);
}

export interface AttachmentPolicyValidationResult {
  valid: boolean;
  reason?: string;
}

export function validateAttachmentPolicy(input: {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}): AttachmentPolicyValidationResult {
  const fileName = (input.fileName ?? "").trim();
  if (!fileName || fileName.length > 255) {
    return {
      valid: false,
      reason: "Имя файла должно быть от 1 до 255 символов",
    };
  }

  const normalizedMime = (input.mimeType ?? "").trim().toLowerCase();
  if (!ALLOWED_ATTACHMENT_MIME_TYPES.has(normalizedMime)) {
    return {
      valid: false,
      reason: `Недопустимый MIME-тип вложения: ${input.mimeType}`,
    };
  }

  if (
    typeof input.sizeBytes !== "number" ||
    !Number.isFinite(input.sizeBytes) ||
    input.sizeBytes <= 0
  ) {
    return {
      valid: false,
      reason: "Размер файла должен быть положительным числом",
    };
  }

  if (input.sizeBytes > MAX_ATTACHMENT_SIZE_BYTES) {
    return {
      valid: false,
      reason: `Размер файла превышает лимит ${Math.round(MAX_ATTACHMENT_SIZE_BYTES / (1024 * 1024))} МБ`,
    };
  }

  return { valid: true };
}
