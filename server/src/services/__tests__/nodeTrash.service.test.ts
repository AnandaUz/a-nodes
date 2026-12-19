import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  extractLIDFromS,
  packL,
  patchLIDInS,
  unpackL,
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
    findOne: vi.fn(),
    bulkWrite: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    updateMany: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    deleteOne: vi.fn().mockResolvedValue({ deletedCount: 1 }),
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 1 }),
  },
}));

vi.mock("../../models/DeskChange", () => ({
  DeskChange: {
    deleteMany: vi.fn().mockResolvedValue({ deletedCount: 0 }),
  },
}));

vi.mock("../../models/NodeBody", () => ({
  NodeBody: {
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

vi.mock("../node.service", () => ({
  cascadeTouchAffectedPages: vi.fn().mockResolvedValue(new Set()),
}));

vi.mock("../nodeOutProjection.service", () => ({
  invalidatePageOutCache: vi.fn(),
}));

import { Node } from "../../models/Node";
import { DeskChange } from "../../models/DeskChange";
import { invalidatePageOutCache } from "../nodeOutProjection.service";
import { restoreTrashNode, purgeTrashNode } from "../nodeTrash.service";

describe("Блок 3.1–3.2: restoreTrashNode и каскадная физическая очистка", () => {
  const userId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("восстановление ветки из корзины разрешает коллизию lID с активной нодой и не захватывает чужие давно удалённые ноды", async () => {
    const pageId = new mongoose.Types.ObjectId();
    const rootId = new mongoose.Types.ObjectId();
    const childId = new mongoose.Types.ObjectId();
    const staleChildId = new mongoose.Types.ObjectId();
    const activeOccupantId = new mongoose.Types.ObjectId();

    const deletedAt = new Date("2026-04-01T12:00:00.000Z");
    const staleDeletedAt = new Date("2026-03-01T12:00:00.000Z");

    const rootDoc = {
      _id: rootId,
      pI: pageId,
      UI: new mongoose.Types.ObjectId(userId),
      T: 1,
      s: patchLIDInS(0, 5),
      L: packL(1, 0, undefined),
      lU: deletedAt,
      inTrash: true,
    };

    const childDoc = {
      _id: childId,
      pI: pageId,
      s: patchLIDInS(0, 6),
      L: packL(1, 0, 5),
      f: [5],
      lU: new Date(deletedAt.getTime() + 500),
      inTrash: true,
    };

    // Чужая давно удалённая нода со старым переиспользованным parentLID = 5
    const staleChildDoc = {
      _id: staleChildId,
      pI: pageId,
      s: patchLIDInS(0, 99),
      L: packL(1, 0, 5),
      lU: staleDeletedAt,
      inTrash: true,
    };

    // Активная нода на доске уже заняла lID = 5 и maxLID = 10
    const activeNodes = [
      { _id: activeOccupantId, s: patchLIDInS(0, 5) },
      { _id: new mongoose.Types.ObjectId(), s: patchLIDInS(0, 10) },
    ];

    (Node.findById as ReturnType<typeof vi.fn>).mockImplementation(() =>
      createChainableQuery(rootDoc),
    );
    (Node.find as ReturnType<typeof vi.fn>).mockImplementation(
      (filter: Record<string, unknown>) => {
        if (filter.inTrash === true) {
          return createChainableQuery([childDoc, staleChildDoc]);
        }
        return createChainableQuery(activeNodes);
      },
    );

    const res = await restoreTrashNode(rootId.toString(), userId);

    // Восстановлены только корень и его близкий по времени ребёнок, но не старый чужой узел
    expect(res.restoredIds).toEqual([rootId.toString(), childId.toString()]);
    expect(res.restoredIds).not.toContain(staleChildId.toString());

    // Проверяем bulkWrite: корень получил новый свободный lID = 11, ребёнок перепривязан в L и f
    expect(Node.bulkWrite).toHaveBeenCalledTimes(1);
    const bulkOps = (Node.bulkWrite as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Array<{
      updateOne: {
        filter: { _id: mongoose.Types.ObjectId };
        update: {
          $unset?: Record<string, unknown>;
          $set: Record<string, unknown>;
          $inc?: { v: number };
        };
      };
    }>;
    expect(bulkOps).toHaveLength(2);

    const rootOp = bulkOps.find((op) => String(op.updateOne.filter._id) === rootId.toString())!;
    expect(rootOp.updateOne.update.$unset).toEqual({ inTrash: "" });
    expect(rootOp.updateOne.update.$inc).toEqual({ v: 1 });
    const newRootLID = extractLIDFromS(rootOp.updateOne.update.$set.s as number);
    expect(newRootLID).toBe(11);

    const childOp = bulkOps.find((op) => String(op.updateOne.filter._id) === childId.toString())!;
    expect(childOp.updateOne.update.$unset).toEqual({ inTrash: "" });
    expect(unpackL(childOp.updateOne.update.$set.L as number).parentLID).toBe(11);
    expect(childOp.updateOne.update.$set.f).toEqual([11]);

    // Устаревшие записи DeskChange op: "delete" очищены
    expect(DeskChange.deleteMany).toHaveBeenCalledWith({
      nodeId: { $in: [rootId, childId] },
      op: "delete",
    });
  });

  it("физическое удаление страницы T === 4 каскадно удаляет ноды внутри неё и её подстраниц, очищает DeskChange и кэш", async () => {
    const parentPageId = new mongoose.Types.ObjectId();
    const page1Id = new mongoose.Types.ObjectId();
    const subPage2Id = new mongoose.Types.ObjectId();
    const innerNode1Id = new mongoose.Types.ObjectId();
    const innerNode2Id = new mongoose.Types.ObjectId();

    const page1Doc = {
      _id: page1Id,
      T: 4,
      pI: parentPageId,
      UI: new mongoose.Types.ObjectId(userId),
      t: "Страница 1",
      inTrash: true,
    };

    (Node.findById as ReturnType<typeof vi.fn>).mockImplementation(() =>
      createChainableQuery(page1Doc),
    );
    (Node.find as ReturnType<typeof vi.fn>).mockImplementation(
      (filter: Record<string, unknown>) => {
        // Проверка живых клонов
        if (filter.c) {
          return createChainableQuery([]);
        }
        const pIIn = (filter.pI as { $in?: mongoose.Types.ObjectId[] })?.$in ?? [];
        const pIStrs = pIIn.map((id) => String(id));
        if (pIStrs.includes(page1Id.toString())) {
          return createChainableQuery([
            { _id: innerNode1Id, T: 1, pI: page1Id, t: "Текст 1" },
            { _id: subPage2Id, T: 4, pI: page1Id, t: "Подстраница 2" },
          ]);
        }
        if (pIStrs.includes(subPage2Id.toString())) {
          return createChainableQuery([
            { _id: innerNode2Id, T: 1, pI: subPage2Id, t: "Текст 2" },
          ]);
        }
        return createChainableQuery([]);
      },
    );
    (Node.deleteMany as ReturnType<typeof vi.fn>).mockResolvedValue({
      deletedCount: 4,
    });

    const res = await purgeTrashNode(page1Id.toString(), userId);

    expect(res.deletedCount).toBe(4);
    expect(Node.deleteMany).toHaveBeenCalledTimes(1);
    const deletedIdsArg = (Node.deleteMany as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      _id: { $in: mongoose.Types.ObjectId[] };
    };
    const deletedStrs = deletedIdsArg._id.$in.map((id) => String(id));
    expect(deletedStrs).toEqual(
      expect.arrayContaining([
        page1Id.toString(),
        innerNode1Id.toString(),
        subPage2Id.toString(),
        innerNode2Id.toString(),
      ]),
    );
    expect(DeskChange.deleteMany).toHaveBeenCalled();
    expect(invalidatePageOutCache).toHaveBeenCalledWith(
      expect.arrayContaining([
        parentPageId.toString(),
        page1Id.toString(),
        subPage2Id.toString(),
      ]),
    );
  });
});
