import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  extractLIDFromS,
  packD,
  packL,
  patchLIDInS,
} from "../../../../shared/types/INodeDB";

const createChainableQuery = (resolvedValue: unknown) => {
  const query: {
    select: ReturnType<typeof vi.fn>;
    sort: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    lean: ReturnType<typeof vi.fn>;
  } = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => ({
  Node: {
    find: vi.fn(),
    findById: vi.fn(),
    distinct: vi.fn(),
    bulkWrite: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    updateMany: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 1 }),
    findOneAndUpdate: vi.fn().mockResolvedValue({ deskSeq: 10 }),
  },
}));

vi.mock("../../models/User", () => ({
  User: {
    findById: vi.fn(),
    updateOne: vi.fn().mockResolvedValue({ acknowledged: true }),
    findOneAndUpdate: vi.fn().mockResolvedValue({ deskSeq: 10 }),
  },
}));

vi.mock("../../models/NodeBody", () => ({
  NodeBody: {
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
  },
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
    insertMany: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../nodeOutProjection.service", () => ({
  invalidatePageOutCache: vi.fn(),
  touchPagesForOutDelta: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../cloneFamily.service", () => ({
  promoteSurvivingClonesForPurgedOriginals: vi
    .fn()
    .mockResolvedValue({ promotedIds: [], updatedIds: [], affectedPageIds: [] }),
}));

import { Node } from "../../models/Node";
import { DeskChange } from "../../models/DeskChange";
import { promoteSurvivingClonesForPurgedOriginals } from "../cloneFamily.service";
import {
  invalidatePageOutCache,
  touchPagesForOutDelta,
} from "../nodeOutProjection.service";
import {
  isFutureDelayedTask,
  purgeExpiredTrash,
  runGraphIntegrityAudit,
} from "../dbIntegrity.service";

describe("Блок 9: Фоновый сборщик мусора и самодиагностика целостности графа", () => {
  const userId = new mongoose.Types.ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Node.distinct).mockResolvedValue([]);
    vi.mocked(Node.find).mockImplementation(() => createChainableQuery([]) as any);
  });

  describe("9.1 Автоочистка корзины по возрасту", () => {
    it("корректно определяет отложенные задачи с датой в будущем по D и exData.repeatDay", () => {
      const now = new Date("2026-06-15T12:00:00.000Z");
      const futureDate = new Date("2026-06-20T00:00:00.000Z");
      const pastDate = new Date("2026-06-01T00:00:00.000Z");

      const futureD = packD(1, futureDate);
      const pastD = packD(1, pastDate);

      expect(isFutureDelayedTask({ D: futureD }, now)).toBe(true);
      expect(isFutureDelayedTask({ D: pastD }, now)).toBe(false);
      expect(
        isFutureDelayedTask({ exData: { repeatDay: futureDate } }, now),
      ).toBe(true);
      expect(
        isFutureDelayedTask({ exData: { repeatDay: pastDate } }, now),
      ).toBe(false);
    });

    it("удаляет старую корзину с каскадным захватом вложенных подстраниц, но пропускает будущие отложенные задачи", async () => {
      const now = new Date("2026-06-15T12:00:00.000Z");
      const trashedPageId = new mongoose.Types.ObjectId();
      const nestedChildPageId = new mongoose.Types.ObjectId();
      const nestedLeafId = new mongoose.Types.ObjectId();
      const futureDelayedId = new mongoose.Types.ObjectId();

      const futureD = packD(2, new Date("2026-06-25T00:00:00.000Z"));

      vi.mocked(Node.find)
        .mockImplementationOnce(() =>
          createChainableQuery([
            {
              _id: trashedPageId,
              T: 4,
              pI: null,
              UI: userId,
              s: patchLIDInS(0, 1),
            },
            {
              _id: futureDelayedId,
              T: 1,
              pI: null,
              UI: userId,
              D: futureD,
              s: patchLIDInS(0, 2),
            },
          ]) as any,
        )
        .mockImplementationOnce(() =>
          createChainableQuery([
            {
              _id: nestedChildPageId,
              T: 4,
              pI: trashedPageId,
              UI: userId,
              s: patchLIDInS(0, 3),
            },
          ]) as any,
        )
        .mockImplementationOnce(() =>
          createChainableQuery([
            {
              _id: nestedLeafId,
              T: 1,
              pI: nestedChildPageId,
              UI: userId,
              s: patchLIDInS(0, 4),
            },
          ]) as any,
        );

      vi.mocked(Node.deleteMany).mockResolvedValueOnce({
        acknowledged: true,
        deletedCount: 3,
      } as any);

      const res = await purgeExpiredTrash({ retentionDays: 30, now });

      expect(res.purgedCount).toBe(3);
      expect(res.skippedFutureDelayedCount).toBe(1);
      expect(promoteSurvivingClonesForPurgedOriginals).toHaveBeenCalledTimes(1);

      const deleteCall = vi.mocked(Node.deleteMany).mock.calls[0]?.[0] as {
        _id: { $in: mongoose.Types.ObjectId[] };
      };
      const deletedStrs = deleteCall._id.$in.map(String);
      expect(deletedStrs).toEqual(
        expect.arrayContaining([
          String(trashedPageId),
          String(nestedChildPageId),
          String(nestedLeafId),
        ]),
      );
      expect(deletedStrs).not.toContain(String(futureDelayedId));
      expect(DeskChange.deleteMany).toHaveBeenCalled();
      expect(invalidatePageOutCache).toHaveBeenCalled();
    });
  });

  describe("9.2 Аудит и лечение целостности графа", () => {
    it("находит и удаляет осиротевшие ноды, чей pI указывает на несуществующую страницу", async () => {
      const missingPageId = new mongoose.Types.ObjectId();
      const existingPageId = new mongoose.Types.ObjectId();
      const orphanNodeId = new mongoose.Types.ObjectId();

      vi.mocked(Node.distinct)
        .mockResolvedValueOnce([missingPageId, existingPageId])
        .mockResolvedValueOnce([existingPageId]);

      vi.mocked(Node.find)
        // Фаза 1: проверка existingPages
        .mockImplementationOnce(() =>
          createChainableQuery([{ _id: existingPageId }]) as any,
        )
        // Фаза 1: выборка сирот с pI: missingPageId
        .mockImplementationOnce(() =>
          createChainableQuery([
            {
              _id: orphanNodeId,
              T: 1,
              pI: missingPageId,
              UI: userId,
              s: patchLIDInS(0, 1),
            },
          ]) as any,
        )
        // Фаза 1 (pass 2): проверка existingPages для remaining existingPageId
        .mockImplementationOnce(() =>
          createChainableQuery([{ _id: existingPageId }]) as any,
        )
        // Фаза 2: liveClones
        .mockImplementationOnce(() => createChainableQuery([]) as any)
        // Фаза 3: activeNodes
        .mockImplementationOnce(() => createChainableQuery([]) as any);

      vi.mocked(Node.deleteMany).mockResolvedValueOnce({
        acknowledged: true,
        deletedCount: 1,
      } as any);

      const result = await runGraphIntegrityAudit();

      expect(result.orphanedNodesDeleted).toBe(1);
      expect(Node.deleteMany).toHaveBeenCalledWith({
        _id: { $in: [orphanNodeId] },
      });
      expect(invalidatePageOutCache).toHaveBeenCalledWith(
        expect.arrayContaining([String(missingPageId)]),
      );
    });

    it("промоутит живых клонов без оригинала в самостоятельные ноды (T: 1, c: unset) и перепривязывает сиблингов", async () => {
      const pageId = new mongoose.Types.ObjectId();
      const missingOrigId = new mongoose.Types.ObjectId();
      const clone1Id = new mongoose.Types.ObjectId("650000000000000000000001");
      const clone2Id = new mongoose.Types.ObjectId("650000000000000000000002");

      vi.mocked(Node.distinct).mockResolvedValueOnce([]);
      vi.mocked(Node.find)
        // Фаза 2: liveClones
        .mockImplementationOnce(() =>
          createChainableQuery([
            {
              _id: clone1Id,
              pI: pageId,
              UI: userId,
              T: 2,
              s: patchLIDInS(0, 10),
              c: missingOrigId,
              v: 3,
            },
            {
              _id: clone2Id,
              pI: pageId,
              UI: userId,
              T: 2,
              s: patchLIDInS(0, 11),
              c: missingOrigId,
              v: 2,
            },
          ]) as any,
        )
        // Фаза 2: existingOrigs (пусто -> оригинал удалён)
        .mockImplementationOnce(() => createChainableQuery([]) as any)
        // Фаза 3: activeNodes
        .mockImplementationOnce(() => createChainableQuery([]) as any);

      const result = await runGraphIntegrityAudit();

      expect(result.danglingClonesPromoted).toBe(1);
      expect(result.danglingClonesRelinked).toBe(1);
      expect(Node.bulkWrite).toHaveBeenCalledTimes(1);

      const ops = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as Array<{
        updateOne: { filter: { _id: mongoose.Types.ObjectId }; update: any };
      }>;
      expect(ops).toHaveLength(2);
      expect(ops[0]!.updateOne.update.$set.T).toBe(1);
      expect(ops[0]!.updateOne.update.$unset).toEqual({ c: "", A: "" });
      expect(String(ops[1]!.updateOne.update.$set.c)).toBe(String(clone1Id));
    });

    it("обнаруживает и лечит дублирующиеся lID и циклы parentLID внутри одной доски", async () => {
      const pageId = new mongoose.Types.ObjectId();
      const nodeAId = new mongoose.Types.ObjectId("650000000000000000000011");
      const nodeBId = new mongoose.Types.ObjectId("650000000000000000000012");
      const nodeCId = new mongoose.Types.ObjectId("650000000000000000000013");

      // A и B имеют дубль lID = 5; также A(lID=5) -> C(lID=6) -> A(lID=5) (цикл parentLID)
      const s5 = patchLIDInS(0, 5);
      const s6 = patchLIDInS(0, 6);
      const lPointTo6 = packL(1, 0, 6);
      const lPointTo5 = packL(1, 0, 5);

      vi.mocked(Node.distinct).mockResolvedValueOnce([]);
      vi.mocked(Node.find)
        // Фаза 2: liveClones
        .mockImplementationOnce(() => createChainableQuery([]) as any)
        // Фаза 3: activeNodes
        .mockImplementationOnce(() =>
          createChainableQuery([
            { _id: nodeAId, pI: pageId, UI: userId, s: s5, L: lPointTo6, v: 1 },
            { _id: nodeBId, pI: pageId, UI: userId, s: s5, v: 1 },
            { _id: nodeCId, pI: pageId, UI: userId, s: s6, L: lPointTo5, v: 1 },
          ]) as any,
        );

      const result = await runGraphIntegrityAudit();

      expect(result.duplicateLIDsFixed).toBe(1);
      expect(result.parentLIDCyclesFixed).toBe(1);
      expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
      expect(touchPagesForOutDelta).toHaveBeenCalled();

      const ops = vi.mocked(Node.bulkWrite).mock.calls[0]?.[0] as Array<{
        updateOne: { filter: { _id: mongoose.Types.ObjectId }; update: any };
      }>;
      const opForB = ops.find((o) => String(o.updateOne.filter._id) === String(nodeBId));
      const opForC = ops.find((o) => String(o.updateOne.filter._id) === String(nodeCId));

      expect(opForB).toBeDefined();
      expect(extractLIDFromS(opForB!.updateOne.update.$set.s)).toBe(7);

      expect(opForC).toBeDefined();
      expect(opForC!.updateOne.update.$unset).toEqual({ L: "" });
    });

    it("в режиме dryRun не выполняет мутаций БД, но возвращает метрики", async () => {
      const missingPageId = new mongoose.Types.ObjectId();
      const orphanId = new mongoose.Types.ObjectId();

      vi.mocked(Node.distinct).mockResolvedValueOnce([missingPageId]);
      vi.mocked(Node.find)
        .mockImplementationOnce(() => createChainableQuery([]) as any)
        .mockImplementationOnce(() =>
          createChainableQuery([
            { _id: orphanId, T: 1, pI: missingPageId, UI: userId },
          ]) as any,
        )
        .mockImplementationOnce(() => createChainableQuery([]) as any)
        .mockImplementationOnce(() => createChainableQuery([]) as any)
        .mockImplementationOnce(() => createChainableQuery([]) as any);

      const result = await runGraphIntegrityAudit({ dryRun: true });

      expect(result.dryRun).toBe(true);
      expect(result.orphanedNodesDeleted).toBe(1);
      expect(Node.deleteMany).not.toHaveBeenCalled();
      expect(Node.bulkWrite).not.toHaveBeenCalled();
    });
  });
});
