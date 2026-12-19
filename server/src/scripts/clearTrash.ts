import dns from "dns";
import mongoose from "mongoose";
import "../config";
import {
  S_BITMASKS,
  extractLIDFromS,
  patchLIDInS,
  patchMainNodeLIDInA,
} from "../../../shared/types/INodeDB";

dns.setServers(["8.8.8.8", "1.1.1.1"]);

const DB_URL = process.env.MONGODB_URI_CLOUD;
const DB_NAME = process.env.MONGODB_BASE_NAME || "a-nodes";

interface ScriptNodeDoc {
  _id: mongoose.Types.ObjectId;
  T?: number;
  pI?: mongoose.Types.ObjectId | null;
  UI?: mongoose.Types.ObjectId | null;
  t?: string | null;
  x?: number;
  y?: number;
  s?: number | null;
  A?: number | null;
  D?: number | null;
  c?: mongoose.Types.ObjectId | null;
}

async function cleanup() {
  if (!process.env.CONFIRM_CLEAN_TRASH) {
    throw new Error("Очистка корзины в облачной БД требует флага подтверждения CONFIRM_CLEAN_TRASH=1");
  }
  if (!DB_URL) {
    throw new Error("MONGODB_URI_CLOUD не задан в переменных окружения (.env)");
  }
  const conn = await mongoose
    .createConnection(DB_URL, { dbName: DB_NAME })
    .asPromise();

  if (!conn.db) return;
  const Node = conn.db.collection<ScriptNodeDoc>("nodes");
  const DeskChange = conn.db.collection("deskchanges");

  const filter = {
    inTrash: true,
    D: { $exists: false },
    "exData.repeatMode": { $exists: false },
    "exData.repeatDay": { $exists: false },
  };

  const initialDocs = await Node.find(filter, {
    projection: { _id: 1, T: 1, pI: 1, UI: 1, t: 1, x: 1, y: 1, s: 1, D: 1 },
  }).toArray();

  const purgedMap = new Map<string, ScriptNodeDoc>();
  const visitedPageIds = new Set<string>();
  let frontierPageIds: mongoose.Types.ObjectId[] = [];

  for (const doc of initialDocs) {
    const idStr = String(doc._id);
    purgedMap.set(idStr, doc);
    if (doc.T === 4 && !visitedPageIds.has(idStr)) {
      visitedPageIds.add(idStr);
      frontierPageIds.push(doc._id);
    }
  }

  while (frontierPageIds.length > 0) {
    const children = await Node.find(
      { pI: { $in: frontierPageIds } },
      { projection: { _id: 1, T: 1, pI: 1, UI: 1, t: 1, x: 1, y: 1, s: 1, D: 1 } },
    ).toArray();

    const nextFrontier: mongoose.Types.ObjectId[] = [];
    for (const ch of children) {
      const chIdStr = String(ch._id);
      if (!purgedMap.has(chIdStr)) {
        purgedMap.set(chIdStr, ch);
      }
      if (ch.T === 4 && !visitedPageIds.has(chIdStr)) {
        visitedPageIds.add(chIdStr);
        nextFrontier.push(ch._id);
      }
    }
    frontierPageIds = nextFrontier;
  }

  const allPurgedDocs = Array.from(purgedMap.values());
  const allPurgedObjIds = allPurgedDocs.map((d) => d._id);
  console.log(`Будет удалено (включая вложенные страницы): ${allPurgedObjIds.length}`);

  if (allPurgedObjIds.length > 0) {
    const survivingClones = await Node.find({
      c: { $in: allPurgedObjIds },
      inTrash: { $ne: true },
    }).toArray();

    const clonesByOrig = new Map<string, ScriptNodeDoc[]>();
    for (const cl of survivingClones) {
      if (purgedMap.has(String(cl._id)) || !cl.c) continue;
      const key = String(cl.c);
      const list = clonesByOrig.get(key) ?? [];
      list.push(cl);
      clonesByOrig.set(key, list);
    }

    const now = new Date();
    for (const orig of allPurgedDocs) {
      const clones = clonesByOrig.get(String(orig._id));
      if (!clones || clones.length === 0) continue;

      const origPI = orig.pI ? String(orig.pI) : "root";
      const samePage = clones.filter(
        (cl) => (cl.pI ? String(cl.pI) : "root") === origPI,
      );
      const pool = samePage.length > 0 ? samePage : clones;
      pool.sort((a, b) => {
        if (samePage.length > 0) {
          const dA = ((a.x ?? 0) - (orig.x ?? 0)) ** 2 + ((a.y ?? 0) - (orig.y ?? 0)) ** 2;
          const dB = ((b.x ?? 0) - (orig.x ?? 0)) ** 2 + ((b.y ?? 0) - (orig.y ?? 0)) ** 2;
          if (dA !== dB) return dA - dB;
        }
        return String(a._id).localeCompare(String(b._id));
      });

      const winner = pool[0]!;
      let winnerLID = extractLIDFromS(winner.s);
      if (winnerLID === 0) {
        const pageFilter: Record<string, unknown> = {
          pI: winner.pI ?? null,
          inTrash: { $ne: true },
        };
        if (!winner.pI && winner.UI) pageFilter.UI = winner.UI;
        const pageDocs = await Node.find(pageFilter, { projection: { s: 1 } }).toArray();
        const used = new Set<number>();
        let maxLID = 0;
        for (const pd of pageDocs) {
          const lid = extractLIDFromS(pd.s);
          if (lid > 0) {
            used.add(lid);
            if (lid > maxLID) maxLID = lid;
          }
        }
        let cand = Math.max(1, maxLID + 1);
        while (cand <= S_BITMASKS.LID_MASK && used.has(cand)) cand++;
        if (cand <= S_BITMASKS.LID_MASK) winnerLID = cand;
      }

      const winnerS = winnerLID > 0 ? patchLIDInS(winner.s, winnerLID) : winner.s;
      const winnerTitle = orig.t && orig.t.length > 0 ? orig.t : (winner.t ?? "");
      const winnerSet: Record<string, unknown> = { T: 1, t: winnerTitle, lU: now };
      if (winnerS !== undefined && winnerS !== null) winnerSet["s"] = winnerS;
      if (winner.D === undefined && orig.D !== undefined) winnerSet["D"] = orig.D;

      await Node.updateOne(
        { _id: winner._id },
        { $set: winnerSet, $unset: { c: "", A: "" }, $inc: { v: 1 } },
      );

      const winnerPI = winner.pI ? String(winner.pI) : "root";
      for (const cl of clones) {
        if (String(cl._id) === String(winner._id)) continue;
        const clPI = cl.pI ? String(cl.pI) : "root";
        const nextA =
          clPI === winnerPI && winnerLID > 0
            ? patchMainNodeLIDInA(cl.A, winnerLID)
            : null;
        const clUpdate: Record<string, unknown> = {
          $set: { c: winner._id, lU: now },
          $inc: { v: 1 },
        };
        if (nextA !== null) {
          (clUpdate.$set as Record<string, unknown>).A = nextA;
        } else {
          clUpdate.$unset = { A: "" };
        }
        await Node.updateOne({ _id: cl._id }, clUpdate);
      }
    }

    const result = await Node.deleteMany({ _id: { $in: allPurgedObjIds } });
    console.log(`Удалено нод: ${result.deletedCount}`);

    const deskChangeOr: Record<string, unknown>[] = [
      { nodeId: { $in: allPurgedObjIds } },
    ];
    if (visitedPageIds.size > 0) {
      deskChangeOr.push({ deskId: { $in: Array.from(visitedPageIds) } });
    }
    await DeskChange.deleteMany({ $or: deskChangeOr });
  }

  await conn.close();
}

cleanup().catch(console.error);
