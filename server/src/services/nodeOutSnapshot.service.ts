import mongoose from "mongoose";
import { Node } from "../models/Node";
import type {
  IOutFrameData,
  IOutNodeItem,
} from "../../../shared/types/INodeDB";
import {
  extractLIDFromS,
  extractFlagsFromS,
  unpackL,
} from "../../../shared/types/INodeDB";
import { isValidObjectId } from "./nodeAccess.service";

export async function syncPageOutSnapshot(
  pageId: string | mongoose.Types.ObjectId,
): Promise<IOutFrameData[]> {
  const pageIdStr = String(pageId);
  if (!isValidObjectId(pageIdStr)) return [];
  const pageObjId = new mongoose.Types.ObjectId(pageIdStr);

  const rawOutFrames = await Node.find({
    pI: pageObjId,
    o: true,
    inTrash: { $ne: true },
    ok: { $ne: true },
  })
    .sort({ y: 1, x: 1, _id: 1 })
    .lean();

  const outFrames = rawOutFrames.filter((f) => {
    const flags = extractFlagsFromS(f.s);
    return flags.isFrame && !f.ok;
  });

  const pageDoc = await Node.findById(pageObjId).select("out").lean();

  if (outFrames.length === 0) {
    if (pageDoc?.out && pageDoc.out.length > 0) {
      await Node.updateOne(
        { _id: pageObjId },
        { $set: { out: [], lU: new Date() } },
      );
    }
    return [];
  }

  const subNodes = await Node.find({
    pI: pageObjId,
    inTrash: { $ne: true },
    ok: { $ne: true },
  }).lean();

  const nodeByLID = new Map<number, any>();
  for (const n of subNodes) {
    const lid = extractLIDFromS(n.s);
    if (lid > 0) nodeByLID.set(lid, n);
  }
  for (const f of rawOutFrames) {
    const lid = extractLIDFromS(f.s);
    if (lid > 0 && !nodeByLID.has(lid)) nodeByLID.set(lid, f);
  }

  const getAncestors = (startLID: number): string[] => {
    const titles: string[] = [];
    let curLID = startLID;
    const seen = new Set<number>();
    while (curLID > 0 && !seen.has(curLID)) {
      seen.add(curLID);
      const node = nodeByLID.get(curLID);
      if (!node) break;
      const title = (node.t ?? node.title ?? "").trim();
      if (title) titles.push(title);
      if (!node.L) break;
      const { parentLID = 0 } = unpackL(node.L);
      curLID = parentLID ?? 0;
    }
    return titles.reverse();
  };

  type ParsedChild = {
    raw: any;
    nodeLID: number;
    parentLID: number;
    tab: number;
    index: number;
  };

  const childrenByParentLID = new Map<number, ParsedChild[]>();
  for (const n of subNodes) {
    if (n.L === undefined || n.L === null) continue;
    const { tab, index, parentLID } = unpackL(n.L);
    if (!parentLID || parentLID <= 0) continue;
    const nodeLID = extractLIDFromS(n.s);

    let list = childrenByParentLID.get(parentLID);
    if (!list) {
      list = [];
      childrenByParentLID.set(parentLID, list);
    }
    list.push({ raw: n, nodeLID, parentLID, tab, index });
  }

  const out: IOutFrameData[] = [];

  for (const frame of outFrames) {
    const outFrameLID = extractLIDFromS(frame.s);
    if (!outFrameLID) continue;

    const frameParentLID = frame.L ? (unpackL(frame.L).parentLID ?? 0) : 0;
    const frameAncestors = getAncestors(frameParentLID);
    const frameTitle = (frame.t ?? (frame as any).title ?? "").trim();
    const baseAncestors = [...frameAncestors, ...(frameTitle ? [frameTitle] : [])];

    const items: IOutNodeItem[] = [];
    const visited = new Set<number>([outFrameLID]);

    const walk = (pLID: number, parentAncestors: string[]) => {
      const children = childrenByParentLID.get(pLID) || [];
      children.sort((a, b) => a.index - b.index);
      for (const ch of children) {
        const { hiddenBD } = extractFlagsFromS(ch.raw.s);
        if (hiddenBD || ch.nodeLID <= 0) continue;
        const itemTitle = (ch.raw.t ?? ch.raw.title ?? "").trim();
        const ancestors = parentAncestors.length > 0 ? [...parentAncestors] : undefined;
        items.push({
          _id: String(ch.raw._id),
          lID: ch.nodeLID,
          parentLID: pLID,
          t: ch.raw.t ?? ch.raw.title ?? "",
          tab: ch.tab || 1,
          index: ch.index,
          c: ch.raw.c ? String(ch.raw.c) : undefined,
          s: ch.raw.s,
          D: ch.raw.D,
          ancestors,
          outNodeTitle: frameTitle || undefined,
        });
        if (ch.nodeLID > 0 && !visited.has(ch.nodeLID)) {
          visited.add(ch.nodeLID);
          walk(ch.nodeLID, itemTitle ? [...parentAncestors, itemTitle] : parentAncestors);
        }
      }
    };

    walk(outFrameLID, baseAncestors);

    out.push({
      _id: String(frame._id),
      lID: outFrameLID,
      t: frame.t ?? (frame as any).title ?? "",
      ancestors: frameAncestors.length > 0 ? frameAncestors : undefined,
      items,
    });
  }

  const hasChanged = JSON.stringify(pageDoc?.out ?? []) !== JSON.stringify(out);
  if (hasChanged) {
    await Node.updateOne({ _id: pageObjId }, { $set: { out, lU: new Date() } });
  }

  return out;
}
