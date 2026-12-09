import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  daysFromStartDay,
  extractFlagsFromS,
  extractLIDFromS,
  extractMainNodeLIDFromA,
  extractRepeatFromD,
  packD,
  patchFlagInS,
  patchLIDInS,
  patchMainNodeLIDInA,
} from "../../../../shared/types/INodeDB";

const createChainableQuery = (resolvedValue: unknown) => {
  const query: {
    select: ReturnType<typeof vi.fn>;
    sort: ReturnType<typeof vi.fn>;
    lean: ReturnType<typeof vi.fn>;
  } = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => ({
  Node: {
    find: vi.fn(),
    findById: vi.fn(),
    findOne: vi.fn(),
    distinct: vi.fn().mockResolvedValue([]),
    bulkWrite: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    updateMany: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
  },
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    insertMany: vi.fn().mockResolvedValue([]),
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
  },
}));

vi.mock("../nodeAccess.service", async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal();
  return {
    ...actual,
    isNodeOwnedByUser: vi.fn().mockResolvedValue(true),
    getUserOwnedPageIds: vi.fn().mockResolvedValue(new Set()),
  };
});

vi.mock("../nodeOutProjection.service", () => ({
  invalidatePageOutCache: vi.fn(),
  touchPagesForOutDelta: vi.fn().mockResolvedValue(undefined),
}));

import { Node } from "../../models/Node";
import { DeskChange } from "../../models/DeskChange";
import { isNodeOwnedByUser } from "../nodeAccess.service";
import { touchPagesForOutDelta } from "../nodeOutProjection.service";
import {
  deleteNodesWithFamilyLogic,
  applyFamilySnapshots,
  syncCloneFamilyRepeatMode,
} from "../cloneFamily.service";

describe("cloneFamily.service: кросс-страничное удаление, промоут, откат и !репитМод", () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const pageSrcId = new mongoose.Types.ObjectId("6a853fd36e47a98e5f93cc0f");
  const pageCurId = new mongoose.Types.ObjectId("6a202840c694fa28ab705628");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isNodeOwnedByUser).mockResolvedValue(true);
    vi.mocked(Node.distinct).mockResolvedValue([]);
  });

  it("Shift+X (withClones=true) на клоне удаляет оригинал и все клоны на всех страницах, пишет DeskChange и снимки", async () => {
    const origId = new mongoose.Types.ObjectId("6b18f6fefbc78c8b6190a3b5");
    const outCloneId = new mongoose.Types.ObjectId("6b18f7079d24208436b941b2");
    const sibCloneId = new mongoose.Types.ObjectId("6b18f7149df55f629a97703c");
    const curCloneId = new mongoose.Types.ObjectId("6b18f744bec5546e3e11003f");

    const curClone = { _id: curCloneId, pI: pageCurId, T: 3, t: "тест1", c: origId, A: 294 };
    const origDoc = { _id: origId, pI: pageSrcId, T: 1, t: "тест1", s: patchLIDInS(0, 293) };
    const outClone = { _id: outCloneId, pI: pageSrcId, T: 3, t: "тест1", c: origId, A: 293, s: patchLIDInS(0, 294) };
    const sibClone = { _id: sibCloneId, pI: pageSrcId, T: 3, t: "тест1", c: origId, A: 294 };

    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([curClone]) as never)
      .mockReturnValueOnce(createChainableQuery([origDoc, outClone, sibClone, curClone]) as never);

    const res = await deleteNodesWithFamilyLogic([String(curCloneId)], true, userId);

    expect(new Set(res.deletedIds)).toEqual(
      new Set([String(origId), String(outCloneId), String(sibCloneId), String(curCloneId)]),
    );
    expect(res.beforeSnapshots).toHaveLength(4);
    expect(res.afterSnapshots.every((s) => s.inTrash === true)).toBe(true);
    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    expect(DeskChange.insertMany).toHaveBeenCalledTimes(1);
    const insertedChanges = vi.mocked(DeskChange.insertMany).mock.calls[0]?.[0] as Array<{
      deskId: string;
      nodeId: mongoose.Types.ObjectId;
    }>;
    const deskByNode = new Map(insertedChanges.map((c) => [String(c.nodeId), c.deskId]));
    expect(deskByNode.get(String(curCloneId))).toBe(String(pageCurId));
    expect(deskByNode.get(String(outCloneId))).toBe(String(pageSrcId));
    expect(touchPagesForOutDelta).toHaveBeenCalled();
  });

  it("Shift+X (withClones=true) при активном !репитМод прячет всю семью (hiddenBD=true) без отправки в корзину", async () => {
    const origId = new mongoose.Types.ObjectId();
    const cloneId = new mongoose.Types.ObjectId();
    const repeatD = packD(2, new Date(2026, 11, 10));

    const cloneDoc = { _id: cloneId, pI: pageCurId, T: 3, t: "Повтор", c: origId, D: repeatD, s: 0 };
    const origDoc = { _id: origId, pI: pageSrcId, T: 1, t: "Повтор", D: repeatD, s: patchLIDInS(0, 10) };

    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([cloneDoc]) as never)
      .mockReturnValueOnce(createChainableQuery([origDoc, cloneDoc]) as never);

    const res = await deleteNodesWithFamilyLogic([String(cloneId)], true, userId);

    expect(res.deletedIds).toEqual([]);
    expect(new Set(res.updatedIds)).toEqual(new Set([String(origId), String(cloneId)]));
    expect(res.afterSnapshots.every((s) => s.inTrash === false)).toBe(true);
    expect(res.afterSnapshots.every((s) => extractFlagsFromS(s.s).hiddenBD === true)).toBe(true);
    expect(DeskChange.insertMany).not.toHaveBeenCalled();
  });

  it("X (withClones=false) на клоне с активным !репитМод прячет ТОЛЬКО этот клон", async () => {
    const origId = new mongoose.Types.ObjectId();
    const cloneId = new mongoose.Types.ObjectId();
    const repeatD = packD(3, new Date(2026, 11, 12));
    const cloneDoc = { _id: cloneId, pI: pageCurId, T: 3, t: "Повтор", c: origId, D: repeatD, s: 0 };

    vi.mocked(Node.find).mockReturnValueOnce(createChainableQuery([cloneDoc]) as never);

    const res = await deleteNodesWithFamilyLogic([String(cloneId)], false, userId);

    expect(res.deletedIds).toEqual([]);
    expect(res.updatedIds).toEqual([String(cloneId)]);
    expect(Node.find).toHaveBeenCalledTimes(1);
    expect(extractFlagsFromS(res.afterSnapshots[0]?.s).hiddenBD).toBe(true);
  });

  it("X (withClones=false) на оригинале промоутит ближайший клон на той же странице по (x, y) и переподвешивает остальные клоны", async () => {
    const origId = new mongoose.Types.ObjectId();
    const nearCloneId = new mongoose.Types.ObjectId();
    const farCloneId = new mongoose.Types.ObjectId();
    const outerCloneId = new mongoose.Types.ObjectId();

    const origDoc = {
      _id: origId,
      pI: pageSrcId,
      T: 1,
      t: "Главная задача",
      x: 100,
      y: 100,
      s: patchLIDInS(0, 50),
    };
    const farClone = {
      _id: farCloneId,
      pI: pageSrcId,
      T: 3,
      t: "Главная задача",
      x: 500,
      y: 500,
      c: origId,
      A: patchMainNodeLIDInA(0, 50),
    };
    const nearClone = {
      _id: nearCloneId,
      pI: pageSrcId,
      T: 3,
      t: "Главная задача",
      x: 120,
      y: 110,
      c: origId,
      A: patchMainNodeLIDInA(0, 50),
      s: null,
    };
    const outerClone = {
      _id: outerCloneId,
      pI: pageCurId,
      T: 3,
      t: "Главная задача",
      x: 10,
      y: 10,
      c: origId,
      A: null,
    };

    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([origDoc]) as never)
      .mockReturnValueOnce(createChainableQuery([farClone, nearClone, outerClone]) as never)
      .mockReturnValueOnce(createChainableQuery([{ s: patchLIDInS(0, 50) }]) as never);

    const res = await deleteNodesWithFamilyLogic([String(origId)], false, userId);

    expect(res.deletedIds).toEqual([String(origId)]);
    expect(res.promotedIds).toEqual([String(nearCloneId)]);

    const afterById = new Map(res.afterSnapshots.map((s) => [s._id, s]));
    const winnerAfter = afterById.get(String(nearCloneId))!;
    expect(winnerAfter.T).toBe(1);
    expect(winnerAfter.c).toBeNull();
    expect(winnerAfter.A).toBeNull();
    const allocatedLID = extractLIDFromS(winnerAfter.s);
    expect(allocatedLID).toBe(51);

    const farAfter = afterById.get(String(farCloneId))!;
    expect(farAfter.c).toBe(String(nearCloneId));
    expect(extractMainNodeLIDFromA(farAfter.A)).toBe(51);

    const outerAfter = afterById.get(String(outerCloneId))!;
    expect(outerAfter.c).toBe(String(nearCloneId));
    expect(outerAfter.A).toBeNull();
  });

  it("X (withClones=false) на оригинале без клонов на той же странице промоутит самый ранний клон с другой страницы", async () => {
    const origId = new mongoose.Types.ObjectId();
    const earlierId = new mongoose.Types.ObjectId("6b1800000000000000000001");
    const laterId = new mongoose.Types.ObjectId("6b1800000000000000000009");

    const origDoc = { _id: origId, pI: pageSrcId, T: 1, t: "Источник", s: patchLIDInS(0, 10) };
    const laterClone = { _id: laterId, pI: pageCurId, T: 3, c: origId, s: patchLIDInS(0, 88) };
    const earlierClone = { _id: earlierId, pI: pageCurId, T: 3, c: origId, s: patchLIDInS(0, 77) };

    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([origDoc]) as never)
      .mockReturnValueOnce(createChainableQuery([laterClone, earlierClone]) as never);

    const res = await deleteNodesWithFamilyLogic([String(origId)], false, userId);

    expect(res.promotedIds).toEqual([String(earlierId)]);
  });

  it("applyFamilySnapshots откатывает удаление и промоут, очищая DeskChange для восстановленных нод", async () => {
    const origId = new mongoose.Types.ObjectId().toString();
    const cloneId = new mongoose.Types.ObjectId().toString();

    vi.mocked(Node.find).mockReturnValueOnce(
      createChainableQuery([
        { _id: new mongoose.Types.ObjectId(origId), pI: pageSrcId, T: 1, inTrash: true },
        { _id: new mongoose.Types.ObjectId(cloneId), pI: pageCurId, T: 1, inTrash: false },
      ]) as never,
    );

    const res = await applyFamilySnapshots(
      [
        { _id: origId, inTrash: false, T: 1, t: "Ориг", c: null, A: null, s: 10, D: null },
        { _id: cloneId, inTrash: false, T: 3, t: "Ориг", c: origId, A: null, s: 11, D: null },
      ],
      userId,
    );

    expect(res.updatedIds).toEqual([origId, cloneId]);
    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    expect(DeskChange.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("syncCloneFamilyRepeatMode синхронизирует mode, date, hiddenBD и clear по всем страницам семейства", async () => {
    const origId = new mongoose.Types.ObjectId();
    const cloneId = new mongoose.Types.ObjectId();
    const origDoc = { _id: origId, pI: pageSrcId, T: 1, t: "Задача", s: patchLIDInS(0, 10), D: null };
    const cloneDoc = { _id: cloneId, pI: pageCurId, T: 3, t: "Задача", c: origId, s: 0, D: null };

    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([cloneDoc]) as never)
      .mockReturnValueOnce(createChainableQuery([origDoc, cloneDoc]) as never);

    const targetDate = new Date(2027, 2, 15).toISOString();
    const res = await syncCloneFamilyRepeatMode(
      { nodeIds: [String(cloneId)], mode: 5, date: targetDate, hiddenBD: true },
      userId,
    );

    expect(new Set(res.updatedIds)).toEqual(new Set([String(origId), String(cloneId)]));
    const bulkArgs = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as Array<{
      updateOne: { update: { $set: { D?: number; s?: number } } };
    }>;
    expect(bulkArgs).toHaveLength(2);
    for (const op of bulkArgs) {
      const { mode, days } = extractRepeatFromD(op.updateOne.update.$set.D);
      expect(mode).toBe(5);
      const parsed = daysFromStartDay.getDate(days);
      expect(parsed?.getFullYear()).toBe(2027);
      expect(extractFlagsFromS(op.updateOne.update.$set.s).hiddenBD).toBe(true);
    }

    // Проверка clear
    vi.clearAllMocks();
    vi.mocked(isNodeOwnedByUser).mockResolvedValue(true);
    vi.mocked(Node.find)
      .mockReturnValueOnce(createChainableQuery([cloneDoc]) as never)
      .mockReturnValueOnce(createChainableQuery([origDoc, cloneDoc]) as never);

    await syncCloneFamilyRepeatMode(
      { nodeIds: [String(cloneId)], clear: true },
      userId,
    );
    const clearBulkArgs = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as Array<{
      updateOne: { update: { $unset?: Record<string, string>; $set: { s?: number } } };
    }>;
    expect(clearBulkArgs[0]?.updateOne.update.$unset?.D).toBe("");
    expect(extractFlagsFromS(clearBulkArgs[0]?.updateOne.update.$set.s).hiddenBD).toBe(false);
  });

  it("multi-tenancy: игнорирует чужие ноды", async () => {
    const foreignId = new mongoose.Types.ObjectId();
    vi.mocked(Node.find).mockReturnValueOnce(
      createChainableQuery([{ _id: foreignId, pI: pageSrcId, T: 1 }]) as never,
    );
    vi.mocked(isNodeOwnedByUser).mockResolvedValue(false);

    const res = await deleteNodesWithFamilyLogic([String(foreignId)], true, userId);
    expect(res.deletedIds).toEqual([]);
    expect(Node.bulkWrite).not.toHaveBeenCalled();
  });
});
