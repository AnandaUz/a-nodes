import mongoose from "mongoose";
import { Node } from "../models/Node";
import { User } from "../models/User";
import { DeskChange } from "../models/DeskChange";
import {
  S_BITMASKS,
  extractLIDFromS,
  unpackL,
  packL,
  unpackP,
  packP,
  extractMainNodeLIDFromA,
  patchMainNodeLIDInA,
} from "../../../shared/types/INodeDB";
import { isValidObjectId } from "./nodeAccess.service";
import { touchPagesForOutDelta } from "./nodeOutProjection.service";
import { applySessionToQuery, sessionArgs, sessionOptions } from "../utils/mongoTransaction";

interface LeanLIDMetaDoc {
  maxLID?: number;
  deskSeq?: number;
  T?: number;
}

interface LeanNodeSRow {
  _id: mongoose.Types.ObjectId;
  s?: number | null;
}

export interface DeskChangeEntry {
  deskId: string;
  nodeId: mongoose.Types.ObjectId | string;
  op: "delete" | "move_out";
}

/** Выполняет lean-запрос, безопасно поддерживая неполные моки в unit-тестах. */
async function execSelectLean<T>(
  queryOrPromise: unknown,
  fields?: string,
): Promise<T | null> {
  if (!queryOrPromise) return null;
  let current: any = queryOrPromise;
  if (fields && typeof current.select === "function") {
    current = current.select(fields);
  }
  if (current && typeof current.lean === "function") {
    return (await current.lean()) as T | null;
  }
  return (await current) as T | null;
}

/** Преобразует идентификатор доски в ключ для коллекции DeskChange. */
export function formatScopedDeskId(deskId: string, userId?: string): string {
  if (deskId === "root" && userId) {
    return `root:${userId}`;
  }
  return deskId;
}

/** Формирует Mongo-фильтр активных (не удалённых в корзину) нод доски. */
export function buildDeskActiveFilter(
  deskId: string,
  userId?: string,
): Record<string, unknown> {
  if (deskId === "root") {
    const filter: Record<string, unknown> = {
      pI: null,
      inTrash: { $ne: true },
    };
    if (userId && isValidObjectId(userId)) {
      filter.UI = new mongoose.Types.ObjectId(userId);
    }
    return filter;
  }
  return {
    pI: new mongoose.Types.ObjectId(deskId),
    inTrash: { $ne: true },
  };
}

/** Выделяет следующий свободный lID на основе занятых lID и текущего maxLID. */
export function allocateNextFreeLID(
  usedLIDs: Set<number> | Map<number, string>,
  currentMaxLID: number,
): { lid: number; maxLID: number } {
  let candidate = Math.max(1, currentMaxLID + 1);
  while (candidate <= S_BITMASKS.LID_MASK && usedLIDs.has(candidate)) {
    candidate++;
  }
  if (candidate > S_BITMASKS.LID_MASK) {
    candidate = 1;
    while (candidate <= S_BITMASKS.LID_MASK && usedLIDs.has(candidate)) {
      candidate++;
    }
  }
  if (candidate <= S_BITMASKS.LID_MASK && !usedLIDs.has(candidate)) {
    return {
      lid: candidate,
      maxLID: Math.max(currentMaxLID, candidate),
    };
  }
  return { lid: 0, maxLID: currentMaxLID };
}

/** Загружает карту занятых lID -> nodeId и текущий максимум на доске. */
export async function loadDeskUsedLIDs(
  deskId: string,
  userId?: string,
  session?: mongoose.ClientSession,
): Promise<{ usedMap: Map<number, string>; maxLID: number }> {
  if (deskId !== "root" && !isValidObjectId(deskId)) {
    return { usedMap: new Map<number, string>(), maxLID: 0 };
  }
  const filter = buildDeskActiveFilter(deskId, userId);
  const deskDocs =
    (await execSelectLean<LeanNodeSRow[]>(
      applySessionToQuery(Node.find(filter), session),
      "_id s",
    )) || [];
  const usedMap = new Map<number, string>();
  let maxLID = 0;
  if (Array.isArray(deskDocs)) {
    for (const d of deskDocs) {
      const lid = extractLIDFromS(d.s);
      if (lid > 0) {
        usedMap.set(lid, String(d._id));
        if (lid > maxLID) maxLID = lid;
      }
    }
  }
  return { usedMap, maxLID };
}

/** Проверяет, что метод модели можно вызывать (замокан или есть активное подключение к БД). */
function isModelCallable(model: unknown, methodName: string): boolean {
  const m = model as Record<string, any> | undefined;
  if (!m || typeof m[methodName] !== "function") return false;
  if ("mock" in m[methodName] || typeof m[methodName].mockReturnValue === "function") {
    return true;
  }
  const readyState = m.db?.readyState;
  if (typeof readyState === "number" && readyState === 0) {
    return false;
  }
  return true;
}

/**
 * Читает текущий счётчик ревизии доски deskSeq (User для root, Node T===4 для страницы).
 */
export async function getDeskSeq(
  deskId: string,
  userId?: string,
): Promise<number> {
  try {
    if (deskId === "root") {
      if (userId && isValidObjectId(userId) && isModelCallable(User, "findById")) {
        const userMeta = await execSelectLean<LeanLIDMetaDoc>(
          User.findById(userId),
          "deskSeq",
        );
        if (userMeta && typeof userMeta.deskSeq === "number") {
          return userMeta.deskSeq;
        }
      }
      return 0;
    }
    if (isValidObjectId(deskId) && isModelCallable(Node, "findById")) {
      const pageMeta = await execSelectLean<LeanLIDMetaDoc>(
        Node.findById(deskId),
        "deskSeq T",
      );
      if (pageMeta && typeof pageMeta.deskSeq === "number") {
        return pageMeta.deskSeq;
      }
    }
  } catch {
    // Fallback на 0 при ошибке чтения метаданных
  }
  return 0;
}

/**
 * Атомарно инкрементирует и возвращает новый счётчик ревизии доски deskSeq.
 */
export async function allocateDeskSeq(
  deskId: string,
  userId?: string,
  session?: mongoose.ClientSession,
): Promise<number> {
  try {
    if (deskId === "root") {
      if (
        userId &&
        isValidObjectId(userId) &&
        isModelCallable(User, "findOneAndUpdate")
      ) {
        const updated = await execSelectLean<LeanLIDMetaDoc>(
          User.findOneAndUpdate(
            { _id: new mongoose.Types.ObjectId(userId) },
            { $inc: { deskSeq: 1 } },
            { returnDocument: "after", ...sessionOptions(session) },
          ),
          "deskSeq",
        );
        if (updated && typeof updated.deskSeq === "number") {
          return updated.deskSeq;
        }
      }
      return 0;
    }
    if (isValidObjectId(deskId) && isModelCallable(Node, "findOneAndUpdate")) {
      const updated = await execSelectLean<LeanLIDMetaDoc>(
        Node.findOneAndUpdate(
          { _id: new mongoose.Types.ObjectId(deskId), T: 4 },
          { $inc: { deskSeq: 1 } },
          { returnDocument: "after", ...sessionOptions(session) },
        ),
        "deskSeq",
      );
      if (updated && typeof updated.deskSeq === "number") {
        return updated.deskSeq;
      }
    }
  } catch {
    // Fallback на 0 при отсутствии метаданных или в unit-тестах с неполными моками
  }
  return 0;
}

/**
 * Атомарно инкрементирует deskSeq для набора уникальных досок.
 */
export async function allocateDeskSeqs(
  deskIds: Iterable<string>,
  userId?: string,
  session?: mongoose.ClientSession,
): Promise<Map<string, number>> {
  const uniqueDesks = Array.from(new Set(deskIds)).filter(Boolean);
  const seqByDesk = new Map<string, number>();
  if (uniqueDesks.length === 0) return seqByDesk;

  const entries = await Promise.all(
    uniqueDesks.map(async (dId) => {
      const seq = await allocateDeskSeq(dId, userId, session);
      return [dId, seq] as const;
    }),
  );
  for (const [dId, seq] of entries) {
    if (seq > 0) {
      seqByDesk.set(dId, seq);
    }
  }
  return seqByDesk;
}

/**
 * Атомарно повышает счётчик maxLID в метаданных страницы (T === 4) или пользователя (root). */
export async function persistDeskMaxLID(
  deskId: string,
  userId: string | undefined,
  maxLID: number,
  session?: mongoose.ClientSession,
): Promise<void> {
  if (!Number.isFinite(maxLID) || maxLID <= 0) return;
  try {
    if (deskId === "root") {
      if (
        userId &&
        isValidObjectId(userId) &&
        typeof User.updateOne === "function"
      ) {
        await User.updateOne(
          { _id: new mongoose.Types.ObjectId(userId) },
          { $max: { maxLID } },
          ...sessionArgs(session),
        );
      }
    } else if (isValidObjectId(deskId) && typeof Node.updateOne === "function") {
      await Node.updateOne(
        { _id: new mongoose.Types.ObjectId(deskId), T: 4 },
        { $max: { maxLID } },
        ...sessionArgs(session),
      );
    }
  } catch {
    // Метаданные maxLID — кэш-ускоритель, сбой записи не должен ломать основную мутацию
  }
}

/**
 * Читает maxLID из метаданных доски (User для root, Node T===4 для страницы).
 * При отсутствии метаданных лениво инициализирует их по текущему максимуму s на доске.
 */
export async function getOrInitDeskMaxLID(
  deskId: string,
  userId?: string,
  session?: mongoose.ClientSession,
): Promise<{ maxLID: number; usedMap?: Map<number, string>; fromMetadata: boolean }> {
  try {
    if (deskId === "root") {
      if (userId && isValidObjectId(userId) && typeof User.findById === "function") {
        const userMeta = await execSelectLean<LeanLIDMetaDoc>(
          applySessionToQuery(User.findById(userId), session),
          "maxLID",
        );
        if (
          userMeta &&
          typeof userMeta.maxLID === "number" &&
          userMeta.maxLID >= 0
        ) {
          return { maxLID: userMeta.maxLID, fromMetadata: true };
        }
      }
    } else if (isValidObjectId(deskId) && typeof Node.findById === "function") {
      const pageMeta = await execSelectLean<LeanLIDMetaDoc>(
        applySessionToQuery(Node.findById(deskId), session),
        "maxLID T",
      );
      if (
        pageMeta &&
        pageMeta.T === 4 &&
        typeof pageMeta.maxLID === "number" &&
        pageMeta.maxLID >= 0
      ) {
        return { maxLID: pageMeta.maxLID, fromMetadata: true };
      }
    }
  } catch {
    // Fallback на скан доски ниже
  }

  const { usedMap, maxLID } = await loadDeskUsedLIDs(deskId, userId, session);
  await persistDeskMaxLID(deskId, userId, maxLID, session);
  return { maxLID, usedMap, fromMetadata: false };
}

/**
 * Выделяет один свободный lID на доске, используя счётчик maxLID в метаданных.
 * Не сканирует всю доску, если maxLID уже инициализирован и не достиг LID_MASK.
 */
export async function allocateDeskFreeLID(
  deskId: string,
  userId: string | undefined,
  extraUsedLIDs?: Set<number>,
  session?: mongoose.ClientSession,
): Promise<number> {
  const state = await getOrInitDeskMaxLID(deskId, userId, session);
  let effectiveMax = state.maxLID;
  if (extraUsedLIDs) {
    for (const extra of extraUsedLIDs) {
      if (extra > effectiveMax) effectiveMax = extra;
    }
  }

  if (state.usedMap) {
    const mergedUsed = new Set<number>(state.usedMap.keys());
    if (extraUsedLIDs) {
      for (const extra of extraUsedLIDs) mergedUsed.add(extra);
    }
    const allocated = allocateNextFreeLID(mergedUsed, effectiveMax);
    if (allocated.lid > 0) {
      extraUsedLIDs?.add(allocated.lid);
      await persistDeskMaxLID(deskId, userId, allocated.maxLID, session);
    }
    return allocated.lid;
  }

  // Быстрый путь: maxLID получен из метаданных, есть запас до LID_MASK
  if (effectiveMax < S_BITMASKS.LID_MASK) {
    const candidate = Math.max(1, effectiveMax + 1);
    extraUsedLIDs?.add(candidate);
    await persistDeskMaxLID(deskId, userId, candidate, session);
    return candidate;
  }

  // Переполнение LID_MASK — полный скан для поиска дырок
  const { usedMap, maxLID } = await loadDeskUsedLIDs(deskId, userId, session);
  const mergedUsed = new Set<number>(usedMap.keys());
  if (extraUsedLIDs) {
    for (const extra of extraUsedLIDs) mergedUsed.add(extra);
  }
  const allocated = allocateNextFreeLID(mergedUsed, maxLID);
  if (allocated.lid > 0) {
    extraUsedLIDs?.add(allocated.lid);
    await persistDeskMaxLID(deskId, userId, allocated.maxLID, session);
  }
  return allocated.lid;
}

export interface DeskLIDAllocator {
  resolveLID: (
    desk: string,
    idStr: string | undefined,
    incomingLID: number,
    isExistingUnchangedLID: boolean,
  ) => Promise<{ finalLID: number; reassignedFrom?: number }>;
  invalidateDesks: (desks: Iterable<string>) => void;
  flushMaxLIDs: () => Promise<void>;
}

/**
 * Ленивый менеджер аллокации lID для батчевых сохранений (bulkSaveNodes).
 * Пропускает чтение доски при обновлении существующих нод без смены lID
 * и использует метаданные maxLID при добавлении новых lID > maxLID.
 */
export function createDeskLIDAllocator(userId?: string): DeskLIDAllocator {
  const usedLIDToIdByDesk = new Map<string, Map<number, string>>();
  const maxLIDByDesk = new Map<string, number>();
  const dirtyMaxLIDDesks = new Set<string>();

  const ensureMaxLID = async (desk: string): Promise<number> => {
    const cached = maxLIDByDesk.get(desk);
    if (cached !== undefined) return cached;
    const init = await getOrInitDeskMaxLID(desk, userId);
    maxLIDByDesk.set(desk, init.maxLID);
    if (init.usedMap) {
      usedLIDToIdByDesk.set(desk, init.usedMap);
    }
    return init.maxLID;
  };

  const ensureUsedMap = async (desk: string): Promise<Map<number, string>> => {
    const cached = usedLIDToIdByDesk.get(desk);
    if (cached) return cached;
    const loaded = await loadDeskUsedLIDs(desk, userId);
    usedLIDToIdByDesk.set(desk, loaded.usedMap);
    const prevMax = maxLIDByDesk.get(desk) ?? 0;
    const nextMax = Math.max(prevMax, loaded.maxLID);
    maxLIDByDesk.set(desk, nextMax);
    if (nextMax > prevMax) {
      dirtyMaxLIDDesks.add(desk);
    }
    return loaded.usedMap;
  };

  const resolveLID = async (
    desk: string,
    idStr: string | undefined,
    incomingLID: number,
    isExistingUnchangedLID: boolean,
  ): Promise<{ finalLID: number; reassignedFrom?: number }> => {
    if (incomingLID <= 0) {
      return { finalLID: incomingLID };
    }

    // Существующая нода не меняла lID — скан и метаданные доски не нужны
    if (isExistingUnchangedLID) {
      const usedMap = usedLIDToIdByDesk.get(desk);
      if (usedMap && idStr) {
        usedMap.set(incomingLID, idStr);
      }
      const prevMax = maxLIDByDesk.get(desk);
      if (prevMax !== undefined && incomingLID > prevMax) {
        maxLIDByDesk.set(desk, incomingLID);
        dirtyMaxLIDDesks.add(desk);
      }
      return { finalLID: incomingLID };
    }

    const currentMax = await ensureMaxLID(desk);
    let usedMap = usedLIDToIdByDesk.get(desk);

    // Быстрый путь: incomingLID строго больше maxLID доски -> коллизии невозможны
    if (!usedMap && incomingLID > currentMax) {
      maxLIDByDesk.set(desk, incomingLID);
      dirtyMaxLIDDesks.add(desk);
      return { finalLID: incomingLID };
    }

    if (!usedMap) {
      usedMap = await ensureUsedMap(desk);
    }

    const latestMax = maxLIDByDesk.get(desk) ?? currentMax;
    const currentOccupant = usedMap.get(incomingLID);
    if (currentOccupant && currentOccupant !== idStr) {
      const allocated = allocateNextFreeLID(usedMap, latestMax);
      const newLID = allocated.lid > 0 ? allocated.lid : incomingLID;
      usedMap.set(newLID, idStr ?? "");
      maxLIDByDesk.set(desk, Math.max(latestMax, newLID));
      dirtyMaxLIDDesks.add(desk);
      return { finalLID: newLID, reassignedFrom: incomingLID };
    }

    if (idStr) {
      usedMap.set(incomingLID, idStr);
    }
    if (incomingLID > latestMax) {
      maxLIDByDesk.set(desk, incomingLID);
      dirtyMaxLIDDesks.add(desk);
    }
    return { finalLID: incomingLID };
  };

  const invalidateDesks = (desks: Iterable<string>): void => {
    for (const desk of desks) {
      usedLIDToIdByDesk.delete(desk);
      maxLIDByDesk.delete(desk);
      dirtyMaxLIDDesks.delete(desk);
    }
  };

  const flushMaxLIDs = async (): Promise<void> => {
    const desks = Array.from(dirtyMaxLIDDesks);
    dirtyMaxLIDDesks.clear();
    for (const desk of desks) {
      const maxLID = maxLIDByDesk.get(desk);
      if (maxLID && maxLID > 0) {
        await persistDeskMaxLID(desk, userId, maxLID);
      }
    }
  };

  return { resolveLID, invalidateDesks, flushMaxLIDs };
}

/** Каскадно ремаппит ссылки на переназначенные lID в полях L, f, A, K и P. */
export function remapNodeReferencesInFields(
  setFields: Record<string, any>,
  unsetFields: Record<string, string> | undefined,
  deskRemap?: Map<number, number>,
  ownDeskRemap?: Map<number, number>,
): void {
  if (deskRemap && deskRemap.size > 0) {
    const rawL = setFields["L"];
    if (rawL !== undefined && rawL !== null) {
      const unpacked = unpackL(rawL);
      if (unpacked.parentLID && deskRemap.has(unpacked.parentLID)) {
        const newParentLID = deskRemap.get(unpacked.parentLID);
        setFields["L"] = packL(unpacked.tab, unpacked.index, newParentLID);
      }
    }

    const rawF = setFields["f"];
    if (Array.isArray(rawF)) {
      setFields["f"] = rawF.map((pLid: number) => deskRemap.get(pLid) ?? pLid);
    }

    const rawA = setFields["A"];
    if (rawA !== undefined && rawA !== null) {
      const mainLID = extractMainNodeLIDFromA(rawA);
      if (mainLID && deskRemap.has(mainLID)) {
        const newMainLID = deskRemap.get(mainLID);
        setFields["A"] = patchMainNodeLIDInA(rawA, newMainLID);
      }
    }

    const rawK = setFields["K"];
    if (Array.isArray(rawK)) {
      setFields["K"] = rawK.map((link: any) => {
        if (
          link &&
          typeof link === "object" &&
          !link.tId &&
          typeof link.t === "number" &&
          deskRemap.has(link.t)
        ) {
          return { ...link, t: deskRemap.get(link.t) };
        }
        return link;
      });
    }
  }

  if (ownDeskRemap && ownDeskRemap.size > 0) {
    const rawP = setFields["P"];
    if (rawP !== undefined && rawP !== null) {
      const unpackedP = unpackP(rawP);
      if (
        unpackedP.selectedOutLID &&
        ownDeskRemap.has(unpackedP.selectedOutLID)
      ) {
        const newSelectedOutLID = ownDeskRemap.get(unpackedP.selectedOutLID);
        const packedP = packP(newSelectedOutLID, unpackedP.outLimit);
        if (packedP !== null) {
          setFields["P"] = packedP;
        } else {
          delete setFields["P"];
          if (unsetFields) {
            unsetFields["P"] = "";
          }
        }
      }
    }
  }
}

/**
 * Формирует Mongo-обновление с обязательным обновлением lU и инкрементом ревизии v.
 */
export function buildVersionedUpdate(
  setFields: Record<string, unknown>,
  unsetFields: Record<string, string>,
  now: Date,
  options?: { existingV?: unknown; hasExistingDoc?: boolean; seq?: number | undefined },
): Record<string, unknown> {
  const cleanSet: Record<string, unknown> = { ...setFields, lU: now };
  if (typeof options?.seq === "number" && options.seq > 0) {
    cleanSet.seq = options.seq;
  }
  const cleanUnset: Record<string, string> = { ...unsetFields };

  for (const key of Object.keys(cleanSet)) {
    delete cleanUnset[key];
  }

  const hasNonNumericExistingV =
    Boolean(options?.hasExistingDoc) &&
    options?.existingV !== undefined &&
    typeof options.existingV !== "number";

  const update: Record<string, unknown> = {};
  if (hasNonNumericExistingV) {
    cleanSet.v = 1;
  } else {
    update.$inc = { v: 1 };
  }

  if (Object.keys(cleanSet).length > 0) {
    update.$set = cleanSet;
  }
  if (Object.keys(cleanUnset).length > 0) {
    update.$unset = cleanUnset;
  }
  return update;
}

/** Пакетно записывает события удаления/переноса нод в коллекцию DeskChange. */
export async function recordDeskChanges(
  entries: DeskChangeEntry[],
  userId?: string,
  now: Date = new Date(),
  seqByDesk?: Map<string, number> | number,
  session?: mongoose.ClientSession,
): Promise<void> {
  if (entries.length === 0) return;

  const changes: Array<{
    deskId: string;
    nodeId: mongoose.Types.ObjectId;
    op: "delete" | "move_out";
    at: Date;
    seq?: number;
  }> = [];

  for (const entry of entries) {
    const idStr = String(entry.nodeId);
    if (!isValidObjectId(idStr)) continue;
    const resolvedSeq =
      typeof seqByDesk === "number"
        ? seqByDesk
        : seqByDesk?.get(entry.deskId);
    changes.push({
      deskId: formatScopedDeskId(entry.deskId, userId),
      nodeId:
        entry.nodeId instanceof mongoose.Types.ObjectId
          ? entry.nodeId
          : new mongoose.Types.ObjectId(idStr),
      op: entry.op,
      at: now,
      ...(typeof resolvedSeq === "number" && resolvedSeq > 0
        ? { seq: resolvedSeq }
        : {}),
    });
  }

  if (changes.length === 0) return;
  try {
    await DeskChange.insertMany(changes, {
      ordered: false,
      ...sessionOptions(session),
    });
  } catch {
    // Ошибка записи журнала дельт не должна срывать мутацию нод
  }
}

/** Удаляет устаревшие записи DeskChange при восстановлении или физическом удалении. */
export async function clearDeskDeleteChanges(
  nodeIds: Array<mongoose.Types.ObjectId | string>,
  extraDeskIds?: string[],
  session?: mongoose.ClientSession,
): Promise<void> {
  const objIds = nodeIds
    .map((id) =>
      id instanceof mongoose.Types.ObjectId
        ? id
        : isValidObjectId(id)
          ? new mongoose.Types.ObjectId(id)
          : null,
    )
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  const validExtraDesks = (extraDeskIds ?? []).filter(Boolean);
  if (objIds.length === 0 && validExtraDesks.length === 0) return;

  try {
    if (validExtraDesks.length > 0) {
      const orClauses: Record<string, unknown>[] = [];
      if (objIds.length > 0) {
        orClauses.push({ nodeId: { $in: objIds } });
      }
      orClauses.push({ deskId: { $in: validExtraDesks } });
      await DeskChange.deleteMany(
        { $or: orClauses },
        ...sessionArgs(session),
      );
    } else {
      await DeskChange.deleteMany(
        {
          nodeId: { $in: objIds },
          op: "delete",
        },
        ...sessionArgs(session),
      );
    }
  } catch {
    // Игнорируем сбои очистки журнала
  }
}

/** Обновляет lU у всех клонов, ссылающихся на изменённые/удалённые оригиналы. */
export async function touchClonesLU(
  nodeIds: Array<string | mongoose.Types.ObjectId>,
  now: Date = new Date(),
  session?: mongoose.ClientSession,
): Promise<void> {
  const validObjIds = nodeIds
    .map((id) =>
      typeof id === "string"
        ? isValidObjectId(id)
          ? new mongoose.Types.ObjectId(id)
          : null
        : id,
    )
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  if (validObjIds.length === 0 || typeof Node.updateMany !== "function") return;
  await Node.updateMany(
    { c: { $in: validObjIds } },
    { $set: { lU: now } },
    ...sessionArgs(session),
  );
}

/**
 * Каскадно обновляет out-метаданные и инвалидирует кэш страниц,
 * затронутых напрямую или через клоны изменённых нод.
 */
export async function cascadeTouchAffectedPages(
  initialPageIds: Iterable<string>,
  nodeIds: (string | mongoose.Types.ObjectId)[],
  now: Date = new Date(),
  session?: mongoose.ClientSession,
): Promise<Set<string>> {
  const affectedPages = new Set<string>(initialPageIds);
  const validObjIds = nodeIds
    .map((id) =>
      typeof id === "string"
        ? isValidObjectId(id)
          ? new mongoose.Types.ObjectId(id)
          : null
        : id,
    )
    .filter((id): id is mongoose.Types.ObjectId => Boolean(id));

  if (validObjIds.length > 0 && typeof Node.distinct === "function") {
    const clonePageIds = await applySessionToQuery(
      Node.distinct("pI", {
        c: { $in: validObjIds },
        inTrash: { $ne: true },
      }),
      session,
    );
    for (const cPid of clonePageIds) {
      if (cPid && isValidObjectId(String(cPid))) {
        affectedPages.add(String(cPid));
      }
    }
  }

  if (affectedPages.size > 0) {
    await touchPagesForOutDelta(Array.from(affectedPages), now, session);
  }
  return affectedPages;
}
