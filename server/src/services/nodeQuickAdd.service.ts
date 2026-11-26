import mongoose from "mongoose";
import { Node } from "../models/Node";
import { User } from "../models/User";
import {
  extractLIDFromS,
  patchLIDInS,
  packL,
  unpackL,
} from "../../../shared/types/INodeDB";
import { isValidObjectId, getUserOwnedPageIds } from "./nodeAccess.service";
import { touchPagesForOutDelta } from "./nodeOutProjection.service";

export interface QuickAddNodeInput {
  rawText: string;
  customParentTitle?: string | undefined;
  customPageId?: string | undefined;
  customParentLID?: number | undefined;
  customTab?: number | undefined;
  customIndex?: number | undefined;
  customUserId?: any;
  customS?: number | undefined;
}

export interface QuickTargetItem {
  _id: any;
  title: string;
  cleanTitle: string;
  parentLID: number;
  pageId: string;
}

export async function findQuickTargets(
  marker: string = ">>",
  pageId?: string,
  userId?: string,
): Promise<QuickTargetItem[]> {
  const safeMarker = String(marker || ">>").slice(0, 64);
  const escapedMarker = safeMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const query: any = {
    t: { $regex: escapedMarker },
    inTrash: { $ne: true },
  };

  if (pageId) {
    if (pageId === "root") {
      query.pI = null;
    } else if (isValidObjectId(pageId)) {
      query.pI = new mongoose.Types.ObjectId(pageId);
    }
  } else if (userId && isValidObjectId(userId)) {
    const ownedPages = await getUserOwnedPageIds(userId);
    const ownedObjIds = [...ownedPages]
      .filter(isValidObjectId)
      .map((id) => new mongoose.Types.ObjectId(id));
    query.$or = [
      { pI: { $in: ownedObjIds } },
      { pI: null, UI: new mongoose.Types.ObjectId(userId) },
    ];
  }

  const nodes = await Node.find(query).select("_id t pI s L").lean();

  return nodes.map((n) => {
    const rawTitle = n.t || "";
    const cleanTitle = rawTitle.replace(safeMarker, "").trim();
    const parentLID = extractLIDFromS(n.s);
    return {
      _id: n._id,
      title: rawTitle,
      cleanTitle: cleanTitle || rawTitle,
      parentLID,
      pageId: n.pI ? n.pI.toString() : "root",
    };
  });
}

export async function createQuickNode(input: QuickAddNodeInput) {
  const {
    rawText,
    customParentTitle,
    customPageId,
    customParentLID,
    customTab,
    customIndex,
    customUserId,
    customS,
  } = input;

  const cleanText = String(rawText || "").trim();
  if (!cleanText) {
    throw new Error("Текст ноды не может быть пустым");
  }

  const resolvedUserId =
    customUserId && isValidObjectId(String(customUserId))
      ? String(customUserId)
      : process.env.ADMIN_USER_ID;

  let targetPageId = customPageId;
  if (!targetPageId && resolvedUserId && isValidObjectId(resolvedUserId)) {
    const userDoc = await User.findById(resolvedUserId)
      .select("settings.homeId")
      .lean();
    targetPageId = userDoc?.settings?.homeId || "root";
  }
  if (!targetPageId) targetPageId = "root";

  let targetParentLID =
    typeof customParentLID === "number" && !isNaN(customParentLID)
      ? customParentLID
      : undefined;
  const targetTab =
    typeof customTab === "number" && !isNaN(customTab)
      ? Math.max(0, Math.min(7, customTab))
      : 1;

  // Поиск родителя по названию
  if (
    typeof customParentTitle === "string" &&
    customParentTitle.trim() &&
    targetParentLID === undefined
  ) {
    const cleanParentSearch = customParentTitle.trim();
    const escaped = cleanParentSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const parentFilter: any = {
      t: { $regex: escaped, $options: "i" },
      inTrash: { $ne: true },
    };
    if (targetPageId !== "root" && isValidObjectId(targetPageId)) {
      parentFilter.pI = new mongoose.Types.ObjectId(targetPageId);
    } else if (targetPageId === "root") {
      parentFilter.pI = null;
    }
    const parentNode = await Node.findOne(parentFilter);
    if (parentNode) {
      targetPageId = parentNode.pI ? parentNode.pI.toString() : "root";
      let pLID = extractLIDFromS(parentNode.s);
      if (!pLID) {
        const pageNodesForLID = await Node.find({
          pI: parentNode.pI ?? null,
          inTrash: { $ne: true },
        })
          .select("s")
          .lean();
        let maxLID = 0;
        for (const n of pageNodesForLID) {
          const curLID = extractLIDFromS(n.s);
          if (curLID > maxLID) maxLID = curLID;
        }
        pLID = Math.min(131071, maxLID + 1);
        parentNode.s = patchLIDInS(parentNode.s, pLID);
        await parentNode.save();
      }
      targetParentLID = pLID;
    }
  }

  const isRoot = !targetPageId || targetPageId === "root";
  const pageFilter = isRoot ? null : new mongoose.Types.ObjectId(targetPageId);

  const targetUserId: any = isRoot ? resolvedUserId : undefined;

  // Ищем детей целевого родителя, чтобы вычислить следующий index
  const pageNodes = await Node.find({
    pI: pageFilter as any,
    inTrash: { $ne: true },
  })
    .select("L")
    .lean();

  let maxChildIndex = -1;
  for (const n of pageNodes) {
    if (typeof n.L === "number") {
      const { parentLID: pLID, index: cIdx } = unpackL(n.L);
      if (pLID === targetParentLID) {
        if (cIdx > maxChildIndex) maxChildIndex = cIdx;
      }
    }
  }

  const finalIndex =
    typeof customIndex === "number" && !isNaN(customIndex)
      ? customIndex
      : maxChildIndex !== -1
        ? maxChildIndex + 1
        : 0;

  const newL = packL(targetTab, finalIndex, targetParentLID);

  const nodeData: Record<string, any> = {
    t: cleanText,
    T: 1, // TEXT_EDIT
    pI: pageFilter,
    L: newL,
    lU: new Date(),
  };

  if (typeof customS === "number" && !isNaN(customS)) {
    nodeData.s = customS >>> 0;
  }

  if (targetUserId && isValidObjectId(targetUserId)) {
    nodeData.UI = new mongoose.Types.ObjectId(targetUserId);
  }

  const newNode = new Node(nodeData);
  await newNode.save();

  if (!isRoot && isValidObjectId(targetPageId)) {
    await touchPagesForOutDelta([targetPageId]);
  }

  return {
    _id: newNode._id,
    title: newNode.t,
    type: newNode.T,
    L: newL,
    parentLID: targetParentLID,
    tab: targetTab,
    index: finalIndex,
    pageId: targetPageId,
  };
}
