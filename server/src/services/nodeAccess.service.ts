import mongoose from "mongoose";
import { Node } from "../models/Node";
import { User } from "../models/User";

export function isValidObjectId(id: string): boolean {
  return Boolean(id && mongoose.Types.ObjectId.isValid(id));
}

const envPublicPages = process.env.PUBLIC_READONLY_PAGE_IDS
  ? process.env.PUBLIC_READONLY_PAGE_IDS.split(",").map((s) => s.trim()).filter(Boolean)
  : ["6a38c536ddc2e09f58fe390f"];

export const PUBLIC_READONLY_PAGE_IDS = new Set(envPublicPages);

export interface NodeOwnershipFields {
  _id: string | mongoose.Types.ObjectId;
  pI?: string | mongoose.Types.ObjectId | null;
  UI?: string | mongoose.Types.ObjectId | null;
}

export async function isNodeOwnedByUser(
  node: NodeOwnershipFields,
  userId: string,
  ownedPages?: Set<string>,
): Promise<boolean> {
  const pages = ownedPages ?? (await getUserOwnedPageIds(userId));
  let isOwned = node.pI
    ? pages.has(String(node.pI))
    : (node.UI && String(node.UI) === userId) || pages.has(String(node._id));

  if (!isOwned && node.pI && isValidObjectId(String(node.pI))) {
    isOwned = await canUserAccessPage(String(node.pI), userId, "write");
    if (isOwned) pages.add(String(node.pI));
  }
  return isOwned;
}

export async function assertNodeOwned(
  node: NodeOwnershipFields,
  userId: string,
  ownedPages?: Set<string>,
): Promise<void> {
  const isOwned = await isNodeOwnedByUser(node, userId, ownedPages);
  if (!isOwned) {
    const err: any = new Error("Нет прав на редактирование ноды");
    err.status = 403;
    throw err;
  }
}

export async function getUserPageIds(userId: string): Promise<Set<string>> {
  const owned = new Set<string>();
  if (!isValidObjectId(userId)) return owned;
  const userObjId = new mongoose.Types.ObjectId(userId);

  // Прямой индексный поиск страниц пользователя (T === 4 и UI: userId)
  const pages = await Node.find({ T: 4, UI: userObjId }).select("_id").lean();
  for (const p of pages) {
    owned.add(String(p._id));
  }

  // Резервная проверка homeId для легаси записей
  const userDoc = await User.findById(userObjId).select("settings.homeId").lean();
  const rawHomeId = userDoc?.settings?.homeId
    ? String(userDoc.settings.homeId)
    : null;
  if (rawHomeId && isValidObjectId(rawHomeId) && !owned.has(rawHomeId)) {
    owned.add(rawHomeId);
  }

  return owned;
}

export const getUserOwnedPageIds = getUserPageIds;

const MAX_PAGE_ACCESS_DEPTH = 20;

export async function canUserAccessPage(
  nodeId: string,
  userId?: string,
  mode: "read" | "write" = "read",
  visited: Set<string> = new Set(),
  depth: number = 0,
): Promise<boolean> {
  if (!userId || !isValidObjectId(userId)) return false;
  if (nodeId === "root") return true;
  if (mode === "read" && PUBLIC_READONLY_PAGE_IDS.has(nodeId)) return true;

  if (!isValidObjectId(nodeId)) return false;
  if (depth > MAX_PAGE_ACCESS_DEPTH || visited.has(nodeId)) return false;
  visited.add(nodeId);

  const pageObjId = new mongoose.Types.ObjectId(nodeId);
  const userObjId = new mongoose.Types.ObjectId(userId);

  // Прямая проверка по индексу: документ существует и принадлежит пользователю
  const pageDoc = await Node.findOne({ _id: pageObjId })
    .select("UI T pI")
    .lean();

  if (!pageDoc) return false;

  // Если UI напрямую совпадает с пользователем
  if (pageDoc.UI && String(pageDoc.UI) === userId) {
    return true;
  }

  // Авто-миграция/проверка родителя, если UI на дочерней странице еще не проставлен
  if (!pageDoc.UI && pageDoc.pI && isValidObjectId(String(pageDoc.pI))) {
    const parentId = String(pageDoc.pI);
    const parentWriteAccess = await canUserAccessPage(
      parentId,
      userId,
      "write",
      new Set(visited),
      depth + 1,
    );
    if (parentWriteAccess) {
      if (pageDoc.T === 4) {
        await Node.updateOne({ _id: pageObjId }, { $set: { UI: userObjId } });
      }
      return true;
    }
    if (mode === "read") {
      return await canUserAccessPage(
        parentId,
        userId,
        "read",
        new Set(visited),
        depth + 1,
      );
    }
  }

  // Резервная проверка для homeId в профиле пользователя
  const userDoc = await User.findById(userObjId).select("settings.homeId").lean();
  if (userDoc?.settings?.homeId === nodeId) {
    if (pageDoc.T === 4 && !pageDoc.UI) {
      await Node.updateOne({ _id: pageObjId }, { $set: { UI: userObjId } });
    }
    return true;
  }

  return false;
}
