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
import {
  extractFlagsFromS,
  extractLIDFromS,
  unpackL,
} from "../../../shared/types/INodeDB";
import { buildPagesOutProjections } from "./nodeOutProjection.service";
import { getDeskSeq } from "./nodeMutation.helper";

export async function getNodesAndPageByNodeId(
  nodeId: string,
  userId?: string,
  since?: Date,
  afterSeq?: number,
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

  const hasAfterSeq =
    typeof afterSeq === "number" && Number.isInteger(afterSeq) && afterSeq >= 0;
  let currentDeskSeq: number | undefined;

  if (hasAfterSeq) {
    currentDeskSeq = await getDeskSeq(nodeId, userId);
    if (afterSeq === currentDeskSeq) {
      return {
        nodes: [],
        pageNode: null,
        serverTime,
        breadcrumbs: undefined,
        removedIds: [],
        unchanged: true,
        deskSeq: currentDeskSeq,
      };
    }
  }

  const isSeqDelta =
    hasAfterSeq &&
    currentDeskSeq !== undefined &&
    afterSeq! < currentDeskSeq;
  const isSinceDelta =
    !hasAfterSeq && Boolean(since && !isNaN(since.getTime()));
  const isDelta = isSeqDelta || isSinceDelta;

  const pageFilter = isRoot ? null : new mongoose.Types.ObjectId(nodeId);

  const nodeQuery: Record<string, unknown> = {
    pI: pageFilter,
  };
  if (isRoot && userId && isValidObjectId(userId)) {
    nodeQuery.UI = new mongoose.Types.ObjectId(userId);
  }

  // Дельта-синхронизация: по точному курсору seq (без окна перекрытия) либо fallback по since - 1000ms
  if (isSeqDelta) {
    nodeQuery.seq = { $gt: afterSeq };
  } else if (isSinceDelta) {
    const OVERLAP_MS = 1000;
    const overlapSince = new Date(Math.max(0, since!.getTime() - OVERLAP_MS));
    nodeQuery.lU = { $gte: overlapSince };
  } else {
    nodeQuery.inTrash = { $ne: true };
  }

  const exStr = isDelta ? "-__v -UI" : "-__v -inTrash -UI";

  const pageQuery: Record<string, unknown> | null = isRoot
    ? null
    : { _id: new mongoose.Types.ObjectId(nodeId) };

  const [nodes, pageNode] = await Promise.all([
    Node.find(nodeQuery).select(exStr).lean(),
    pageQuery ? Node.findOne(pageQuery).select("-__v").lean() : null,
  ]);

  if (currentDeskSeq === undefined) {
    if (isRoot) {
      currentDeskSeq = await getDeskSeq("root", userId);
    } else {
      const rawSeq = (pageNode as { deskSeq?: unknown } | null)?.deskSeq;
      currentDeskSeq = typeof rawSeq === "number" ? rawSeq : 0;
    }
  }

  if (pageNode && PUBLIC_READONLY_PAGE_IDS.has(nodeId)) {
    delete (pageNode as unknown as Record<string, unknown>).UI;
  }

  let removedIds: string[] = [];

  if (isDelta) {
    const scopedDeskKey = isRoot ? `root:${userId}` : nodeId;
    try {
      const changeQuery: Record<string, unknown> = { deskId: scopedDeskKey };
      if (isSeqDelta) {
        changeQuery.seq = { $gt: afterSeq };
      } else {
        const OVERLAP_MS = 1000;
        const overlapSince = new Date(Math.max(0, since!.getTime() - OVERLAP_MS));
        changeQuery.at = { $gte: overlapSince };
      }

      const changes = await DeskChange.find(changeQuery)
        .select("nodeId at seq")
        .lean();
      if (changes && changes.length > 0) {
        if (isSeqDelta) {
          const liveSeqById = new Map<string, number>();
          for (const n of nodes as Array<{ _id?: unknown; inTrash?: boolean; seq?: number | null }>) {
            if (n._id && !n.inTrash && typeof n.seq === "number") {
              liveSeqById.set(String(n._id), n.seq);
            }
          }
          const filteredIds: string[] = [];
          for (const c of changes as Array<{ nodeId?: unknown; seq?: number | null }>) {
            const cid = c.nodeId?.toString();
            if (!cid) continue;
            const liveSeq = liveSeqById.get(cid);
            const changeSeq = typeof c.seq === "number" ? c.seq : 0;
            if (liveSeq !== undefined && liveSeq >= changeSeq) {
              continue;
            }
            filteredIds.push(cid);
          }
          removedIds = Array.from(new Set(filteredIds));
        } else {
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
      }
    } catch {}

    if (isSinceDelta) {
      const OVERLAP_MS = 1000;
      const overlapSince = new Date(Math.max(0, since!.getTime() - OVERLAP_MS));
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
          deskSeq: currentDeskSeq,
        };
      }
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
      deskSeq: currentDeskSeq,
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

  return { nodes, pageNode, serverTime, breadcrumbs, deskSeq: currentDeskSeq };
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

function extractTargetPageIdFromPageDoc(doc: {
  _id: unknown;
  exData?: { url?: string | null | undefined } | null | undefined;
}): string {
  const rawUrl = typeof doc.exData?.url === "string" ? doc.exData.url.trim() : "";
  if (rawUrl) {
    if (/^[a-f0-9]{24}$/i.test(rawUrl)) {
      return rawUrl;
    }
    const deskMatch = /^\/desk\/([a-f0-9]{24})(?:[/?#]|$)/i.exec(rawUrl);
    if (deskMatch?.[1]) {
      return deskMatch[1];
    }
  }
  return doc._id ? String(doc._id) : "";
}

export interface PlanSubtreeBreadcrumbItem {
  title: string;
  sepBefore?: "frame" | "parent";
}

export async function getPlanSubtreeNodes(
  nodeId: string,
  userId?: string,
): Promise<{
  nodes: Array<Record<string, unknown>>;
  pageBreadcrumbs: Record<string, PlanSubtreeBreadcrumbItem[]>;
  listAncestorsByNodeId: Record<string, PlanSubtreeBreadcrumbItem[]>;
}> {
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

  const ownedPageIds =
    userId && isValidObjectId(userId)
      ? await getUserOwnedPageIds(userId)
      : new Set<string>();

  const visitedPageIds = new Set<string>([nodeId]);
  const pageInfoMap = new Map<string, { title: string; parentPageId: string }>();
  let frontier: string[] = [nodeId];
  const MAX_DEPTH = 20;

  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const nextFrontier: string[] = [];
    const hasRoot = frontier.includes("root");
    const objIds = frontier
      .filter((id) => id !== "root" && isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    type LeanPageNode = {
      _id: unknown;
      pI?: unknown;
      t?: string | null | undefined;
      exData?: { url?: string | null | undefined } | null | undefined;
    };
    const queries: Array<PromiseLike<LeanPageNode[]>> = [];

    if (hasRoot && userId && isValidObjectId(userId)) {
      queries.push(
        Node.find({
          pI: null,
          UI: new mongoose.Types.ObjectId(userId),
          T: 4,
          inTrash: { $ne: true },
        })
          .select("_id pI t exData")
          .lean<LeanPageNode[]>(),
      );
    }

    if (objIds.length > 0) {
      queries.push(
        Node.find({
          pI: { $in: objIds },
          T: 4,
          inTrash: { $ne: true },
        })
          .select("_id pI t exData")
          .lean<LeanPageNode[]>(),
      );
    }

    if (queries.length === 0) break;
    const batches = await Promise.all(queries);

    for (const pageDocs of batches) {
      for (const pageDoc of pageDocs) {
        const targetPageId = extractTargetPageIdFromPageDoc(pageDoc);
        if (!targetPageId || visitedPageIds.has(targetPageId)) continue;

        const canRead =
          ownedPageIds.has(targetPageId) ||
          PUBLIC_READONLY_PAGE_IDS.has(targetPageId) ||
          (await canUserAccessPage(targetPageId, userId, "read"));
        if (!canRead) continue;

        visitedPageIds.add(targetPageId);
        const parentPageId = pageDoc.pI ? String(pageDoc.pI) : "root";
        const rawTitle = typeof pageDoc.t === "string" ? pageDoc.t.trim() : "";
        pageInfoMap.set(targetPageId, {
          title: rawTitle || "Без названия",
          parentPageId,
        });
        nextFrontier.push(targetPageId);
      }
    }

    frontier = nextFrontier;
  }

  const childPageIds = Array.from(pageInfoMap.keys());
  if (childPageIds.length === 0) {
    return {
      nodes: [],
      pageBreadcrumbs: {},
      listAncestorsByNodeId: {},
    };
  }

  const pageBreadcrumbs: Record<string, PlanSubtreeBreadcrumbItem[]> = {};
  for (const pageId of childPageIds) {
    const chain: PlanSubtreeBreadcrumbItem[] = [];
    const seen = new Set<string>();
    let curr: string | undefined = pageId;
    while (curr && curr !== nodeId && !seen.has(curr)) {
      seen.add(curr);
      const info = pageInfoMap.get(curr);
      if (!info) break;
      chain.unshift({ title: info.title, sepBefore: "parent" });
      curr = info.parentPageId;
    }
    pageBreadcrumbs[pageId] = chain;
  }

  const childPageObjectIds = childPageIds
    .filter((id) => isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  if (childPageObjectIds.length === 0) {
    return {
      nodes: [],
      pageBreadcrumbs,
      listAncestorsByNodeId: {},
    };
  }

  const deadlineNodes = await Node.find({
    pI: { $in: childPageObjectIds },
    inTrash: { $ne: true },
    $or: [{ deadline: { $ne: null } }, { T: 5 }],
  })
    .select("-__v -inTrash -UI")
    .lean();

  const pagesNeedingAncestors = new Set<string>();
  for (const doc of deadlineNodes) {
    const parentLID = unpackL(typeof doc.L === "number" ? doc.L : 0).parentLID ?? 0;
    if (parentLID > 0 && doc.pI) {
      pagesNeedingAncestors.add(String(doc.pI));
    }
  }

  const listAncestorsByNodeId: Record<string, PlanSubtreeBreadcrumbItem[]> = {};
  if (pagesNeedingAncestors.size > 0) {
    const ancestorPageObjIds = Array.from(pagesNeedingAncestors)
      .filter((id) => isValidObjectId(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    const pageNodes = await Node.find({
      pI: { $in: ancestorPageObjIds },
      inTrash: { $ne: true },
    })
      .select("_id pI s L t")
      .lean();

    const byPageAndLID = new Map<string, Map<number, { s: number; L: number; t: string }>>();
    for (const pn of pageNodes) {
      if (!pn.pI) continue;
      const pId = String(pn.pI);
      const sVal = typeof pn.s === "number" ? pn.s : 0;
      const lID = extractLIDFromS(sVal);
      if (!lID) continue;
      let map = byPageAndLID.get(pId);
      if (!map) {
        map = new Map();
        byPageAndLID.set(pId, map);
      }
      map.set(lID, {
        s: sVal,
        L: typeof pn.L === "number" ? pn.L : 0,
        t: typeof pn.t === "string" ? pn.t : "",
      });
    }

    for (const doc of deadlineNodes) {
      if (!doc._id || !doc.pI) continue;
      const pId = String(doc.pI);
      const pageMap = byPageAndLID.get(pId);
      if (!pageMap) continue;

      let currParentLID =
        unpackL(typeof doc.L === "number" ? doc.L : 0).parentLID ?? 0;
      if (!currParentLID) continue;

      const ancestors: Array<{ title: string; isFrame: boolean }> = [];
      const visitedLIDs = new Set<number>();
      let depth = 20;
      while (currParentLID > 0 && !visitedLIDs.has(currParentLID) && depth-- > 0) {
        visitedLIDs.add(currParentLID);
        const anc = pageMap.get(currParentLID);
        if (!anc) break;
        const title = anc.t.trim();
        const isFrame = extractFlagsFromS(anc.s).isFrame;
        if (title) {
          ancestors.unshift({ title, isFrame });
        }
        currParentLID = unpackL(anc.L).parentLID ?? 0;
      }

      if (ancestors.length > 0) {
        listAncestorsByNodeId[String(doc._id)] = ancestors.map((anc, idx) => ({
          title: anc.title,
          sepBefore:
            idx > 0
              ? ancestors[idx - 1]?.isFrame
                ? "frame"
                : "parent"
              : "parent",
        }));
      }
    }
  }

  return {
    nodes: deadlineNodes as unknown as Array<Record<string, unknown>>,
    pageBreadcrumbs,
    listAncestorsByNodeId,
  };
}
