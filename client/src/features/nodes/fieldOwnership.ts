/**
 * Модель владения полями ноды при наложении серверного состояния на живую ноду.
 *
 * Единственное место, где описано «кто владеет полем»:
 * - `server`   — значение всегда берётся из серверного состояния;
 * - `client`   — значение принадлежит клиенту, пока выполняется условие `keepLocalWhen`
 *                (иначе берётся с сервера);
 * - `computed` — значение вычисляется клиентом (раскладка списка), серверное `null`
 *                не должно его обнулять.
 *
 * `applyServerState` читает эту таблицу и не содержит хардкода по полям.
 */
export type FieldOwner = "server" | "client" | "computed";

export interface OwnershipContext {
  /** Нода редактируется (isEditMode / фокус в DOM / явно передано вызывающим). */
  isEditing: boolean;
  /** Вызывающий явно просит сохранить локальный title (применение отложенного апдейта). */
  preserveTitle: boolean;
  /** Нода — ребёнок или родитель списка (позицию задаёт `setPositionForChildren`). */
  isListMember: boolean;
  /** Сервер прислал `x == null && y == null`. */
  serverHasNoPosition: boolean;
  /** Локальный lID был назначен до применения. */
  hadLocalLID: boolean;
  /** После распаковки серверного состояния lID не определён (сервер его не прислал). */
  serverLIDMissing: boolean;
}

/** Поля, значения которых клиент может сохранить поверх серверного состояния. */
export type OwnedField = "title" | "lID" | "x" | "y";

export interface FieldRule {
  field: OwnedField;
  owner: FieldOwner;
  /** Когда локальное значение остаётся (для owner = client | computed). */
  keepLocalWhen: (ctx: OwnershipContext) => boolean;
}

export const NODE_FIELD_OWNERSHIP: readonly FieldRule[] = [
  {
    field: "title",
    owner: "client",
    keepLocalWhen: (c) => c.isEditing || c.preserveTitle,
  },
  {
    field: "lID",
    owner: "client",
    // lID — локальный идентификатор графа: в edit-режиме он неизменен, а если
    // сервер его не прислал — остаётся прежним. Иначе допускается нормализация с сервера.
    keepLocalWhen: (c) => c.hadLocalLID && (c.isEditing || c.serverLIDMissing),
  },
  {
    field: "x",
    owner: "computed",
    keepLocalWhen: (c) => c.isListMember && (c.serverHasNoPosition || c.isEditing),
  },
  {
    field: "y",
    owner: "computed",
    keepLocalWhen: (c) => c.isListMember && (c.serverHasNoPosition || c.isEditing),
  },
];

/** Поля, которыми владеет сервер (справочно, для документации и тестов). */
export const SERVER_OWNED_FIELDS = [
  "_id",
  "v",
  "baseV",
  "exData",
  "inTrash",
  "out",
  "L",
  "s",
  "A",
  "P",
  "D",
] as const;

export function rulesToKeepLocal(ctx: OwnershipContext): OwnedField[] {
  return NODE_FIELD_OWNERSHIP.filter(
    (r) => r.owner !== "server" && r.keepLocalWhen(ctx),
  ).map((r) => r.field);
}
