import mongoose from "mongoose";
import { Node } from "../models/Node";
import { User } from "../models/User";
import { DeskChange } from "../models/DeskChange";
import {
  isValidObjectId,
  PUBLIC_READONLY_PAGE_IDS,
  getUserOwnedPageIds,
  canUserAccessPage,
} from "./nodeAccess.service";
import { buildPagesOutProjections } from "./nodeOutProjection.service";

export async function getNodesAndPageByNodeId(
  nodeId: string,
  userId?: string,
  since?: Date,
) {
  const serverTime = new Date();
  const isRoot = nodeId === "root";
  if (!isRoot && !isValidObjectId(nodeId)) {
    const err = new Error("Некорректный ID страницы") as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (!(await canUserAccessPage(nodeId, userId, "read"))) {
    const err = new Error("Доступ к этой странице запрещён") as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  const pageFilter = isRoot ? null : new mongoose.Types.ObjectId(nodeId);

  const nodeQuery: Record<string, unknown> = {
    pI: pageFilter,
  };
  if (isRoot && userId && isValidObjectId(userId)) {
    nodeQuery.UI = new mongoose.Types.ObjectId(userId);
  }

  // Дельта-синхронизация: возвращаем изменившиеся/удаленные после since с безопасным окном перекрытия (1000мс)
  if (since && !isNaN(since.getTime())) {
    const OVERLAP_MS = 1000;
    const overlapSince = new Date(Math.max(0, since.getTime() - OVERLAP_MS));
    nodeQuery.lU = { $gte: overlapSince };
  } else {
    nodeQuery.inTrash = { $ne: true };
  }

  const exStr = since ? "-__v -UI" : "-__v -inTrash -UI";

  const pageQuery: Record<string, unknown> | null = isRoot
    ? null
    : { _id: new mongoose.Types.ObjectId(nodeId) };

  const [nodes, pageNode] = await Promise.all([
    Node.find(nodeQuery).select(exStr).lean(),
    pageQuery ? Node.findOne(pageQuery).select("-__v").lean() : null,
  ]);

  if (pageNode && PUBLIC_READONLY_PAGE_IDS.has(nodeId)) {
    delete (pageNode as unknown as Record<string, unknown>).UI;
  }

  const isDelta = Boolean(since && !isNaN(since.getTime()));
  let removedIds: string[] = [];

  if (isDelta) {
    const OVERLAP_MS = 1000;
    const overlapSince = new Date(Math.max(0, since!.getTime() - OVERLAP_MS));
    const scopedDeskKey = isRoot ? `root:${userId}` : nodeId;
    try {
      const changes = await DeskChange.find({
        deskId: scopedDeskKey,
        at: { $gte: overlapSince },
      })
        .select("nodeId at")
        .lean();
      if (changes && changes.length > 0) {
        const liveUpdatedAtById = new Map<string, number>();
        for (const n of nodes as Array<{ _id?: unknown; inTrash?: boolean; lU?: Date | string | null }>) {
          if (n._id && !n.inTrash && n.lU) {
            const ts = new Date(n.lU).getTime();
            if (Number.isFinite(ts)) {
              liveUpdatedAtById.set(String(n._id), ts);
            }
          }
        }
        const filteredIds: string[] = [];
        for (const c of changes as Array<{ nodeId?: unknown; at?: Date | string | null }>) {
          const cid = c.nodeId?.toString();
          if (!cid) continue;
          const liveTs = liveUpdatedAtById.get(cid);
          const changeTs = c.at ? new Date(c.at).getTime() : 0;
          if (liveTs !== undefined && liveTs >= changeTs) {
            continue;
          }
          filteredIds.push(cid);
        }
        removedIds = Array.from(new Set(filteredIds));
      }
    } catch {}

    const isPageUnchanged =
      Boolean(pageNode) &&
      (!pageNode?.lU || new Date(pageNode.lU).getTime() < overlapSince.getTime());

    if (nodes.length === 0 && removedIds.length === 0 && isPageUnchanged) {
      return {
        nodes: [],
        pageNode: null,
        serverTime,
        breadcrumbs: undefined,
        removedIds: [],
        unchanged: true,
      };
    }
  }

  // Подгрузка оригиналов для клонов (поле `c`), если оригиналы находятся на других страницах
  const loadedIds = new Set(nodes.map((n) => String(n._id)));
  const cloneSourceIds = new Set<string>();
  for (const n of nodes as unknown as Record<string, unknown>[]) {
    if (n.c && !loadedIds.has(String(n.c))) {
      cloneSourceIds.add(String(n.c));
    }
  }
  const missingSourceIds = [...cloneSourceIds]
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (missingSourceIds.length > 0 && userId) {
    const ownedPages = await getUserOwnedPageIds(userId);
    const ownedPageObjIds = [...ownedPages]
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    const sourcePageFilters: Record<string, unknown>[] = [{ pI: { $in: ownedPageObjIds } }];
    if (isValidObjectId(userId)) {
      sourcePageFilters.push({
        pI: null,
        UI: new mongoose.Types.ObjectId(userId),
      });
    }
    const publicPageObjIds = [...PUBLIC_READONLY_PAGE_IDS]
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    if (publicPageObjIds.length > 0) {
      sourcePageFilters.push({ pI: { $in: publicPageObjIds } });
    }

    const missingSources = await Node.find({
      _id: { $in: missingSourceIds },
      $or: sourcePageFilters,
      inTrash: { $ne: true },
    })
      .select(exStr)
      .lean();

    for (const src of missingSources) {
      if (!loadedIds.has(String(src._id))) {
        loadedIds.add(String(src._id));
        nodes.push({ ...src, isExternalCloneSource: true } as typeof src);
      }
    }
  }

  // Прикрепление динамической проекции out к узлам страниц (T === 4)
  const pageNodesToProject: Record<string, unknown>[] = [];
  for (const n of nodes as unknown as Record<string, unknown>[]) {
    if (n.T === 4 && n._id) {
      pageNodesToProject.push(n);
    }
  }
  if (pageNode && (pageNode as unknown as Record<string, unknown>).T === 4 && (pageNode as unknown as Record<string, unknown>)._id) {
    pageNodesToProject.push(pageNode as unknown as Record<string, unknown>);
  }

  if (pageNodesToProject.length > 0) {
    const pageIds = pageNodesToProject.map((p) => String(p._id));
    const projections = await buildPagesOutProjections(pageIds, userId);
    for (const p of pageNodesToProject) {
      p.out = projections.get(String(p._id)) ?? [];
    }
  }

  if (isDelta) {
    return {
      nodes,
      pageNode,
      serverTime,
      breadcrumbs: undefined,
      ...(removedIds.length > 0 ? { removedIds } : {}),
    };
  }

  const breadcrumbs: { id: string; title: string }[] = [];
  const [ownedPagesForBreadcrumbs, userDoc] = await Promise.all([
    userId ? getUserOwnedPageIds(userId) : Promise.resolve(new Set<string>()),
    userId && isValidObjectId(userId)
      ? User.findById(new mongoose.Types.ObjectId(userId))
          .select("settings.homeId")
          .lean()
      : Promise.resolve(null),
  ]);
  const userHomeId = userDoc?.settings?.homeId
    ? String(userDoc.settings.homeId)
    : null;

  let targetPageNode: Record<string, unknown> | null = pageNode as unknown as (Record<string, unknown> | null);
  if (!targetPageNode && !isRoot && isValidObjectId(nodeId)) {
    const ownedPageObjIds = [...ownedPagesForBreadcrumbs]
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));
    targetPageNode = (await Node.findOne({
      pI: { $in: ownedPageObjIds },
      $or: [{ "exData.url": nodeId }, { "exData.url": `/desk/${nodeId}` }],
    })
      .select("_id t pI")
      .lean()) as unknown as (Record<string, unknown> | null);
  }

  if (targetPageNode && !isRoot) {
    const targetIdStr = String(targetPageNode._id);
    const isTargetHome =
      (userHomeId && targetIdStr === userHomeId) ||
      (() => {
        const raw = String(targetPageNode?.t || targetPageNode?.title || "");
        const clean = raw
          .replace(/^[^\p{L}\p{N}]+/u, "")
          .trim()
          .toLowerCase();
        return (
          clean === "главная" ||
          clean === "главная страница" ||
          clean === "home"
        );
      })();

    if (!isTargetHome) {
      breadcrumbs.unshift({
        id: targetIdStr,
        title: String(targetPageNode.t || targetPageNode.title || ""),
      });
    }

    const firstParentId = targetPageNode.pI as mongoose.Types.ObjectId | string | null;
    if (firstParentId && isValidObjectId(firstParentId.toString())) {
      const collectionName = Node.collection?.name || "nodes";
      const aggResult = await Node.aggregate([
        {
          $match: {
            _id: new mongoose.Types.ObjectId(firstParentId.toString()),
          },
        },
        {
          $graphLookup: {
            from: collectionName,
            startWith: "$pI",
            connectFromField: "pI",
            connectToField: "_id",
            as: "ancestors",
            maxDepth: 19,
          },
        },
        {
          $project: {
            _id: 1,
            t: 1,
            pI: 1,
            "ancestors._id": 1,
            "ancestors.t": 1,
            "ancestors.pI": 1,
          },
        },
      ]);

      const firstDoc = aggResult[0];
      if (firstDoc) {
        const ancestorsMap = new Map<string, { _id: mongoose.Types.ObjectId; t?: string; title?: string; pI?: mongoose.Types.ObjectId | null; ancestors?: unknown[] }>();
        ancestorsMap.set(firstDoc._id.toString(), firstDoc);
        for (const anc of firstDoc.ancestors || []) {
          ancestorsMap.set(anc._id.toString(), anc);
        }

        let currentParentId: mongoose.Types.ObjectId | string | null = firstParentId;
        const visited = new Set<string>([String(targetPageNode._id)]);
        let depth = 0;

        while (
          currentParentId &&
          isValidObjectId(currentParentId.toString()) &&
          depth < 20
        ) {
          depth++;
          const parentIdStr = currentParentId.toString();
          if (visited.has(parentIdStr)) break;
          visited.add(parentIdStr);

          if (!ownedPagesForBreadcrumbs.has(parentIdStr)) break;
          const parentNode = ancestorsMap.get(parentIdStr);
          if (!parentNode) break;

          const rawTitle = parentNode.t || parentNode.title || "";
          const cleanTitle = rawTitle
            .replace(/^[^\p{L}\p{N}]+/u, "")
            .trim()
            .toLowerCase();
          const isHomeDesk =
            (userHomeId && parentIdStr === userHomeId) ||
            cleanTitle === "главная" ||
            cleanTitle === "главная страница" ||
            cleanTitle === "home";

          if (!isHomeDesk) {
            breadcrumbs.unshift({
              id: parentNode._id.toString(),
              title: rawTitle,
            });
          }

          currentParentId = parentNode.pI ?? null;
        }
      }
    }
  }

  return { nodes, pageNode, serverTime, breadcrumbs };
}

export async function getDeskManifest(
  nodeId: string,
  userId?: string,
): Promise<{ versions: Record<string, number>; serverTime: string }> {
  const isRoot = nodeId === "root";
  const now = new Date();
  const pageFilter = isRoot ? null : new mongoose.Types.ObjectId(nodeId);

  const query: Record<string, unknown> = {
    pI: pageFilter,
    inTrash: { $ne: true },
  };
  if (isRoot && userId && isValidObjectId(userId)) {
    query.UI = new mongoose.Types.ObjectId(userId);
  }

  const docs = await Node.find(query).select("_id v").lean();
  const versions: Record<string, number> = {};
  for (const doc of docs) {
    if (doc._id) {
      versions[doc._id.toString()] = typeof doc.v === "number" ? doc.v : 1;
    }
  }

  return {
    versions,
    serverTime: now.toISOString(),
  };
}
