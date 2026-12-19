import { z } from "zod";
import { containsInlineBase64DataUri } from "../../../shared/utils/nodeBody";

const noInlineBase64Message =
  "Inline base64 вложения запрещены в тексте и exData. Используйте загрузку вложений в объектное хранилище.";

const noInlineBase64String = (maxLen: number) =>
  z
    .string()
    .max(maxLen)
    .refine((val) => !containsInlineBase64DataUri(val), noInlineBase64Message);

export const objectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "Некорректный ObjectId");

export const finiteNumberSchema = z
  .number()
  .refine(Number.isFinite, "Число должно быть конечным");

export const uint32Schema = z
  .number()
  .int()
  .min(0)
  .max(0xffffffff)
  .refine(Number.isFinite, "Значение должно быть конечным uint32");

export const coordinateSchema = z
  .union([
    z.null(),
    z.number().refine(Number.isFinite, "Координата должна быть конечным числом").transform((val) => Math.round(val)),
  ]);

export const dirtyFieldGroupSchema = z.enum([
  "text",
  "pos",
  "structure",
  "flags",
  "styles",
  "sFlags",
  "repeat",
  "pageSettings",
  "io",
  "links",
  "deadline",
  "plan",
]);

export const linkItemSchema = z.object({
  t: uint32Schema,
  tId: objectIdSchema.optional(),
  c: z.string().max(64).optional(),
  w: finiteNumberSchema.min(0.1).max(100).optional(),
  a: z.union([z.literal(0), z.literal(1)]).optional(),
  d: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
});

export const exDataDtoSchema = z.object({
  ownerNodesIds: z.array(objectIdSchema).max(64).nullable().optional(),
  bgColor: z.string().max(64).nullable().optional(),
  tColor: z.string().max(64).nullable().optional(),
  repeatMode: z.string().max(128).nullable().optional(),
  repeatDay: z
    .union([
      z.date().refine((d) => !Number.isNaN(d.getTime()), "Некорректная дата repeatDay"),
      z
        .string()
        .max(64)
        .refine((val) => !Number.isNaN(Date.parse(val)), "Некорректная дата repeatDay"),
      z.null(),
    ])
    .optional(),
  url: noInlineBase64String(4096).nullable().optional(),
  h: z.string().max(64).nullable().optional(),
  hh: finiteNumberSchema.nullable().optional(),
  shape: z.string().max(64).nullable().optional(),
  attachments: z
    .array(
      z.object({
        attachmentId: objectIdSchema,
        objectKey: z.string().min(1).max(512),
        fileName: z.string().min(1).max(255),
        mimeType: z.string().min(1).max(128),
        sizeBytes: z.number().int().min(1),
        sha256: z.string().max(128).optional(),
        provider: z.enum(["gcs", "s3"]).optional(),
        bucket: z.string().max(128).optional(),
        createdAt: z.string().max(64).optional(),
      }),
    )
    .max(32)
    .nullable()
    .optional(),
});

export const saveNodeItemSchema = z.object({
  _id: z.union([objectIdSchema, z.literal(""), z.null()]).optional(),
  pI: z.union([objectIdSchema, z.literal("root"), z.literal(""), z.null()]).optional(),
  pageId: z.union([objectIdSchema, z.literal("root"), z.literal(""), z.null()]).optional(),
  inTrash: z.boolean().nullable().optional(),
  lU: z.union([z.string(), z.date(), z.null()]).optional(),
  T: z.number().int().min(0).max(20).nullable().optional(),
  type: z.number().int().min(0).max(20).nullable().optional(),
  x: coordinateSchema.optional(),
  y: coordinateSchema.optional(),
  t: noInlineBase64String(200000).nullable().optional(),
  title: noInlineBase64String(200000).nullable().optional(),
  hasBody: z.boolean().nullable().optional(),
  L: uint32Schema.nullable().optional(),
  s: uint32Schema.nullable().optional(),
  A: uint32Schema.nullable().optional(),
  P: uint32Schema.nullable().optional(),
  D: uint32Schema.nullable().optional(),
  K: z.array(linkItemSchema).nullable().optional(),
  deadline: z
    .union([
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Неверный формат даты дедлайна (YYYY-MM-DD)"),
      z.null(),
    ])
    .optional(),
  dayCount: z.number().int().min(0).nullable().optional(),
  planY: coordinateSchema.optional(),
  planReroute: z.boolean().nullable().optional(),
  c: z.union([objectIdSchema, z.literal(""), z.null()]).optional(),
  exData: exDataDtoSchema.nullable().optional(),
  f: z
    .union([z.array(uint32Schema).max(64), uint32Schema, z.null()])
    .transform((v) => (typeof v === "number" ? [v] : v))
    .optional(),
  i: z.union([z.boolean(), finiteNumberSchema, z.null()]).optional(),
  o: z.union([z.boolean(), finiteNumberSchema, z.null()]).optional(),
  v: z.number().int().min(0).nullable().optional(),
  baseV: z.number().int().min(0).nullable().optional(),
  baseS: uint32Schema.nullable().optional(),
  baseT: noInlineBase64String(200000).nullable().optional(),
  dirtyFields: z.array(dirtyFieldGroupSchema).max(12).nullable().optional(),
  restore: z.boolean().nullable().optional(),
  w: finiteNumberSchema.nullable().optional(),
  h: finiteNumberSchema.nullable().optional(),
});

export const saveNodesDtoSchema = z.object({
  nodes: z
    .array(saveNodeItemSchema)
    .min(1, "Массив нод не может быть пустым")
    .max(2000, "Превышен максимальный лимит батча нод (2000)"),
});

export const updateSettingsDtoSchema = z.object({
  settings: z.object({
    homeId: objectIdSchema.optional(),
    theme: z.string().max(50).optional(),
  }),
});

export const registerUserDtoSchema = z.object({
  name: z.string().trim().min(2, "Имя должно содержать минимум 2 символа").max(100, "Имя слишком длинное"),
});

export const quickAddNodeDtoSchema = z.union([
  z.string().trim().min(1, "Текст ноды не может быть пустым"),
  z.object({
    text: z.string().optional(),
    t: z.string().optional(),
    title: z.string().optional(),
    parentTitle: z.string().trim().optional(),
    pI: z.union([objectIdSchema, z.literal("root")]).optional(),
    pageId: z.union([objectIdSchema, z.literal("root")]).optional(),
    parentLID: z.number().int().refine(Number.isFinite).optional(),
    tab: z.number().int().min(0).max(7).optional(),
    index: z.number().int().min(0).optional(),
    s: uint32Schema.optional(),
    UI: objectIdSchema.optional(),
    userId: objectIdSchema.optional(),
  }).refine((data) => {
    const raw = (data.text || data.t || data.title || "").trim();
    return raw.length > 0;
  }, "Текст ноды не может быть пустым"),
]);

export const deleteNodesDtoSchema = z.object({
  ids: z
    .array(objectIdSchema)
    .min(1, "Список id не может быть пустым")
    .max(1000, "Превышен лимит на удаление нод"),
});

export const reorderOutDtoSchema = z.object({
  targetPageId: objectIdSchema,
  updates: z
    .array(
      z.object({
        nodeId: objectIdSchema,
        parentLID: z.number().int().min(1).max(131071),
        tab: z.number().int().min(0).max(7),
        index: z.number().int().min(0).max(4095),
      }),
    )
    .min(1, "Список обновлений не может быть пустым")
    .max(500, "Превышен лимит на обновление порядка"),
});

export const deleteFamilyDtoSchema = z.object({
  ids: z
    .array(objectIdSchema)
    .min(1, "Список id не может быть пустым")
    .max(1000, "Превышен лимит на удаление нод"),
  withClones: z.boolean().default(false),
});

export const nodeMutationSnapshotSchema = z.object({
  _id: objectIdSchema,
  inTrash: z.boolean(),
  T: z.number().int().optional(),
  t: z.string().optional(),
  c: objectIdSchema.nullable().optional(),
  A: uint32Schema.nullable().optional(),
  s: uint32Schema.nullable().optional(),
  D: uint32Schema.nullable().optional(),
});

export const applyFamilySnapshotsDtoSchema = z.object({
  snapshots: z
    .array(nodeMutationSnapshotSchema)
    .min(1, "Список снимков не может быть пустым")
    .max(2000, "Превышен лимит снимков"),
});

export const repeatFamilyDtoSchema = z.object({
  nodeIds: z
    .array(objectIdSchema)
    .min(1, "Список nodeIds не может быть пустым")
    .max(500, "Превышен лимит нод"),
  mode: z.number().int().min(0).max(7).optional(),
  date: z.string().nullable().optional(),
  hiddenBD: z.boolean().optional(),
  clear: z.boolean().optional(),
});

export const requestAttachmentUploadDtoSchema = z.object({
  nodeId: objectIdSchema.optional(),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(128),
  sizeBytes: z.number().int().min(1),
  sha256: z.string().trim().max(128).optional(),
});

export const confirmAttachmentUploadDtoSchema = z.object({
  sizeBytes: z.number().int().min(1).optional(),
  sha256: z.string().trim().max(128).optional(),
});
